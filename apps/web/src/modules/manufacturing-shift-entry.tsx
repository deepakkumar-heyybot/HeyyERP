import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { components } from "../api/schema";
import { useDraft } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Card, ErrorAlert, Field, Notice, PageHeader, Spinner, useToast } from "../components/ui";
import { AutoTable } from "../kit/AutoView";
import { call } from "../kit/http";
import { businessDate, humanize } from "../lib/format";
import { useGuardedReturn, useListOrigin, useListReturnState } from "../lib/listOrigin";
import { decimalUnits } from "./finance-decimals";

type Schema = components["schemas"];
type ShiftIn = Schema["heyyerp_api__manufacturing__shopfloor__ShiftIn"];
type ShiftCode = ShiftIn["shift_code"];
type Machine = Schema["MachineOut"];
type ShiftPrefill = { work_date?: string; shift_code?: string; machine_id?: string; unit_id?: string };
type LossDraft = { key: number; reason: string; value: string };
type LossKind = "Reject" | "Downtime";
type ShiftDraft = {
  date: string; shift: ShiftCode | ""; machine: string; order: string; good: string;
  mould: string; shots: string; rejects: LossDraft[]; downtime: LossDraft[];
};
type Choice = { id: string; label: string };
type Page<T> = { items: T[]; total: number };
type OrderStatus = typeof orderStatuses[number];

export const shiftListPath = "/manufacturing/shift-entries";
export const shiftEntryPath = shiftListPath + "/new";
const machinePath = "/manufacturing/machines";
const mouldPath = "/manufacturing/moulds";
const orderPath = "/manufacturing/work-orders";
const missingPath = shiftListPath + "/missing";
const shifts = ["A", "B", "C"] as const;
const orderStatuses = ["RELEASED", "IN_PROGRESS", "COMPLETED"] as const;
const pageSize = 50;
const shiftMinutes = 480;
const maxLosses = 30;
const isShift = (value: unknown): value is ShiftCode => shifts.some((shift) => shift === value);

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function NewShiftLink({ label = "New shift entry", prefill, primary = true }: {
  label?: string; prefill?: ShiftPrefill; primary?: boolean;
}) {
  const canOpen = useCanOpen();
  const origin = useListOrigin();
  return canOpen(shiftEntryPath) ? <Link className={primary ? "btn btn-primary" : "btn"} to={shiftEntryPath}
    state={{ ...origin, prefill }}>{label}</Link> : null;
}

export function ShiftHistoryCreate() {
  const [params] = useSearchParams();
  const date = params.get("date_from");
  return <NewShiftLink prefill={{
    work_date: validDate(date) && date === params.get("date_to") ? date : undefined,
    machine_id: params.get("machine_id") || undefined,
  }} />;
}

export function MissingShiftEntries() {
  const { plantId, plants } = useSession();
  const canOpen = useCanOpen();
  const [params, setParams] = useSearchParams();
  const dateParam = params.get("work_date");
  const workDate = dateParam === null ? businessDate() : (validDate(dateParam) ? dateParam : "");
  const shiftParam = params.get("shift_code");
  const shift = isShift(shiftParam) ? shiftParam : "";
  const query = { work_date: workDate, ...(shift ? { shift_code: shift } : {}) };
  const missing = useQuery({
    queryKey: ["view", missingPath, query],
    queryFn: ({ signal }) => call<Schema["Missing"][]>("GET", missingPath, { query, signal }),
    enabled: !!workDate,
  });
  const update = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value || name === "work_date") next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const rows = (missing.data ?? []).filter((row) => !plantId || row.unit_id === plantId);
  return <Card title="Missing shift entries">
    <div className="stack">
      <div className="filters">
        <Field label="Missing on date"><input className="input" type="date" value={workDate} onChange={(event) => update("work_date", event.target.value)} /></Field>
        <Field label="Missing shift">
          <select className="select" value={shift} onChange={(event) => update("shift_code", event.target.value)}>
            <option value="">All shifts</option>{shifts.map((code) => <option key={code}>{code}</option>)}
          </select>
        </Field>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        Active machines that ran in the previous seven days. {plantId ? "Showing the selected plant." : "Showing all plants you can access."}
      </p>
      {!workDate ? <p className="muted">Choose a date to check for missing entries.</p>
        : missing.isPending ? <Spinner /> : missing.error ? <ErrorAlert error={missing.error} onRetry={() => void missing.refetch()} />
        : <AutoTable label="Missing shift entries" rows={rows.map((row) => ({
          ...row, machine: row.machine_code, plant: plants.find((p) => p.unit_id === row.unit_id)?.code ?? row.unit_id,
        }))} columns={["work_date", "shift_code", "machine", "plant"]} empty="No missing entries."
          rowActions={canOpen(shiftEntryPath) ? (row) => <NewShiftLink label={`Record shift for ${row.machine}`} primary={false}
            prefill={{ work_date: String(row.work_date), shift_code: String(row.shift_code), machine_id: String(row.machine_id), unit_id: String(row.unit_id) }} /> : undefined} />}
    </div>
  </Card>;
}

function useChoicePage<T>(path: string, plantId: string, offset: number, conditions: Record<string, unknown>, enabled = true) {
  const query = { unit_id: plantId, ...conditions, offset, limit: pageSize };
  return useQuery({
    queryKey: ["list", path, query],
    queryFn: ({ signal }) => call<Page<T>>("GET", path, { query, signal }),
    enabled: !!plantId && enabled,
  });
}

function ChoiceField({ label, value, options, selected, onChange, required, error, pending, retry, offset, total, setOffset }: {
  label: string; value: string; options: Choice[]; selected?: Choice;
  onChange: (choice: Choice | undefined) => void; required?: boolean;
  error: unknown; pending: boolean; retry: () => void;
  offset: number; total: number; setOffset: (offset: number) => void;
}) {
  const all = selected && !options.some((option) => option.id === selected.id) ? [selected, ...options] : options;
  return <div className="stack" style={{ gap: 6, minWidth: 0 }}>
    <Field label={label}>
      <select className="select" value={value} required={required} disabled={pending || !!error}
        onChange={(event) => onChange(all.find((option) => option.id === event.target.value))}>
        <option value="">{pending ? "Loading choices…" : all.length ? "Choose…" : "No choices available"}</option>
        {all.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </Field>
    {!!error && <ErrorAlert error={error} onRetry={retry} />}
    {(offset > 0 || total > pageSize) && <div className="row" aria-label={`${label} choice pages`}>
      <button type="button" className="btn btn-sm" disabled={!offset || pending} onClick={() => setOffset(offset - pageSize)}>Previous</button>
      <button type="button" className="btn btn-sm" disabled={offset + pageSize >= total || pending} onClick={() => setOffset(offset + pageSize)}>Next</button>
      <span className="small muted" role="status">Page {offset / pageSize + 1}</span>
    </div>}
  </div>;
}

function validQuantity(value: string, min: bigint, max: bigint) {
  const units = decimalUnits(value, 3);
  return units !== null && units >= min && units <= max;
}

function integer(value: string, max: number) {
  return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= max;
}

function validateShift(draft: ShiftDraft, useMould: boolean, choices: { machine: boolean; order: boolean; mould: boolean }): string | undefined {
  if (!validDate(draft.date) || draft.date > businessDate()) return "Choose a work date that is today or earlier.";
  if (!draft.shift || !choices.machine || !choices.order) return "Choose a shift, an active machine and an eligible work order for this plant.";
  if (!validQuantity(draft.good, 0n, 1_000_000_000_000n)) return "Enter a good quantity from 0 to 1,000,000,000 with up to 3 decimal places.";
  if (draft.rejects.some((row) => row.reason.trim().length < 2 || !validQuantity(row.value, 1n, 1_000_000_000n))) {
    return "Each reject needs a reason and a quantity above 0 and up to 1,000,000, with up to 3 decimal places.";
  }
  if (draft.downtime.some((row) => row.reason.trim().length < 2 || !integer(row.value, shiftMinutes))) {
    return "Each downtime row needs a reason and 1 to 480 whole minutes.";
  }
  if (draft.downtime.reduce((total, row) => total + Number(row.value), 0) > shiftMinutes) return "Downtime cannot exceed 480 minutes for the shift.";
  if (useMould && (!choices.mould || !integer(draft.shots, 10_000_000))) return "Enter mould and shots together. Shots must be a whole number from 1 to 10,000,000.";
  if (decimalUnits(draft.good, 3) === 0n && !draft.rejects.length && !draft.downtime.length) return "Record good pieces, rejects or downtime.";
}

export function ShiftEntry() {
  const { plantId, plants, scopeVersion } = useSession();
  const canOpen = useCanOpen();
  const location = useLocation();
  const prefill = (location.state as { prefill?: ShiftPrefill } | null)?.prefill;
  const handed = prefill?.unit_id && !plants.some((plant) => plant.unit_id === prefill.unit_id) ? undefined : prefill;
  const initial = handed?.unit_id && plantId && handed.unit_id !== plantId ? undefined : handed;
  if (!canOpen(shiftEntryPath)) return <Notice tone="warn">You do not have permission to record shift entries.</Notice>;
  return <ShiftEditor key={`${location.key}/${scopeVersion}`} initial={initial} />;
}

function ShiftEditor({ initial }: { initial?: ShiftPrefill }) {
  const { plantId, plants } = useSession();
  const canOpen = useCanOpen();
  const navigate = useNavigate();
  const listReturn = useGuardedReturn(shiftListPath);
  const origin = useListReturnState()?.listOrigin;
  const returnTo = origin?.pathname === "/manufacturing/reports" ? origin.pathname + origin.search : listReturn;
  const client = useQueryClient();
  const toast = useToast();
  const form = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  const nextKey = useRef(0);
  const goodQuantityHint = useId();
  const [plant, setPlant] = useState(plantId ?? initial?.unit_id ?? (plants.length === 1 ? plants[0].unit_id : null));
  const [draft, setDraft] = useState<ShiftDraft>(() => ({
    date: validDate(initial?.work_date) ? initial.work_date : businessDate(),
    shift: isShift(initial?.shift_code) ? initial.shift_code : "", machine: initial?.machine_id ?? "",
    order: "", good: "", mould: "", shots: "", rejects: [], downtime: [],
  }));
  const [dirty, setDirty] = useState(false);
  const { markClean } = useDraft(form, dirty);
  const [status, setStatus] = useState<OrderStatus>("IN_PROGRESS");
  const [useMould, setUseMould] = useState(false);
  const [offsets, setOffsets] = useState({ machine: 0, order: 0, mould: 0 });
  const [picked, setPicked] = useState<Partial<Record<"machine" | "order" | "mould", Choice>>>({});
  const [invalid, setInvalid] = useState<string>();
  const handedMachine = useQuery({
    queryKey: ["record", machinePath + "/{machine_id}", initial?.machine_id],
    queryFn: ({ signal }) => call<Machine>("GET", machinePath + "/{machine_id}", { params: { machine_id: initial?.machine_id }, signal }),
    enabled: !!initial?.machine_id && draft.machine === initial.machine_id,
  });
  const inferred = handedMachine.data?.active ? plants.find((p) => p.unit_id === handedMachine.data?.unit_id)?.unit_id : undefined;
  const scope = plant ?? inferred ?? "";
  const machines = useChoicePage<Machine>(machinePath, scope, offsets.machine, { active: true });
  const orders = useChoicePage<Schema["WorkOrderSummary"]>(orderPath, scope, offsets.order, { status });
  const moulds = useChoicePage<Schema["MouldOut"]>(mouldPath, scope, offsets.mould, { active: true }, useMould);
  const machineChoices = (machines.data?.items ?? []).filter((row) => row.unit_id === scope && row.active)
    .map((row) => ({ id: row.machine_id, label: `${row.code} · ${row.name}` }));
  const orderChoices = (orders.data?.items ?? []).filter((row) => row.unit_id === scope && row.status === status)
    .map((row) => ({ id: row.work_order_id, label: `${row.work_order_no} · ${row.item_code}` }));
  const mouldChoices = (moulds.data?.items ?? []).filter((row) => row.unit_id === scope && row.active)
    .map((row) => ({ id: row.mould_id, label: row.part_code ? `${row.code} · ${row.part_code}` : row.code }));
  const handed = handedMachine.data;
  const fromMachine = handed?.unit_id === scope && handed.active ? { id: handed.machine_id, label: `${handed.code} · ${handed.name}` } : undefined;
  const selectedMachine = picked.machine ?? (fromMachine?.id === draft.machine ? fromMachine : undefined);
  const showHandoffError = !!draft.machine && draft.machine === initial?.machine_id && !selectedMachine
    && !machineChoices.some((choice) => choice.id === draft.machine) && (handedMachine.isError || !!handed);
  const save = useMutation({
    mutationFn: (body: ShiftIn) => call("POST", shiftListPath, { body }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ["list", shiftListPath] });
      void client.invalidateQueries({ queryKey: ["view", missingPath] });
      void client.invalidateQueries({ queryKey: ["view", "/manufacturing/oee"] });
      void client.invalidateQueries({ queryKey: ["panel", shiftListPath] });
      void client.invalidateQueries({ queryKey: ["panel", "/maintenance/moulds/{mould_id}/life"] });
    },
    onSettled: () => { saving.current = false; },
  });
  const update = (patch: Partial<ShiftDraft>) => {
    setDirty(true);
    setInvalid(undefined);
    setDraft((old) => ({ ...old, ...patch }));
  };
  const setOffset = (key: keyof typeof offsets, offset: number) => setOffsets((old) => ({ ...old, [key]: offset }));
  const pick = (key: keyof typeof offsets, choice?: Choice) => {
    setPicked((old) => ({ ...old, [key]: choice }));
    update({ [key]: choice?.id ?? "" });
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving.current || !scope) return;
    const error = validateShift(draft, useMould, {
      machine: !!draft.machine && !machines.isError && (selectedMachine?.id === draft.machine || machineChoices.some((choice) => choice.id === draft.machine)),
      order: !!draft.order && !orders.isError && (picked.order?.id === draft.order || orderChoices.some((choice) => choice.id === draft.order)),
      mould: !!draft.mould && !moulds.isError && (picked.mould?.id === draft.mould || mouldChoices.some((choice) => choice.id === draft.mould)),
    });
    setInvalid(error);
    if (error || !draft.shift) return;
    saving.current = true;
    save.mutate({
      work_order_id: draft.order, machine_id: draft.machine, work_date: draft.date, shift_code: draft.shift,
      good_qty: draft.good.trim(),
      rejects: draft.rejects.map((row) => ({ reason: row.reason.trim(), quantity: row.value.trim() })),
      downtime: draft.downtime.map((row) => ({ reason: row.reason.trim(), minutes: Number(row.value) })),
      ...(useMould ? { mould_id: draft.mould, shots: Number(draft.shots) } : {}),
    }, { onSuccess: () => {
      markClean();
      toast("Shift entry recorded");
      navigate(returnTo);
    } });
  };

  return <>
    <PageHeader title="Shift entry" crumbs={[...(canOpen(shiftListPath) ? [{ label: "Shift entries", to: listReturn }] : []), { label: "New shift entry" }]} />
    <form ref={form} className="stack" onSubmit={submit} noValidate>
      <fieldset className="schema-form-fields" disabled={save.isPending}>
        <Card title="Shift and equipment">
          <div className="stack">
            <div className="form">
              <Field label="Work date"><input className="input" type="date" required max={businessDate()} value={draft.date}
                onChange={(event) => update({ date: event.target.value })} /></Field>
              <Field label="Shift"><select className="select" required value={draft.shift}
                onChange={(event) => { const value = event.target.value; update({ shift: isShift(value) ? value : "" }); }}>
                <option value="">Choose shift…</option>{shifts.map((shift) => <option key={shift}>{shift}</option>)}
              </select></Field>
              {plantId ? <Field label="Plant"><span>{plants.find((p) => p.unit_id === plantId)?.code ?? plantId}</span></Field>
                : <Field label="Plant"><select className="select" required value={scope} onChange={(event) => {
                  setPlant(event.target.value); setPicked({}); setOffsets({ machine: 0, order: 0, mould: 0 });
                  update({ machine: "", order: "", mould: "", shots: "" });
                }}>
                  <option value="">Choose plant…</option>{plants.map((p) => <option key={p.unit_id} value={p.unit_id}>{p.code} · {p.name}</option>)}
                </select></Field>}
            </div>
            {showHandoffError && <Notice tone="warn">The prefilled machine is unavailable for this plant. Choose an active machine below.</Notice>}
            {scope ? <div className="form">
              <ChoiceField label="Machine" required value={draft.machine} selected={selectedMachine} options={machineChoices}
                onChange={(value) => pick("machine", value)} error={machines.error} pending={machines.isPending} retry={() => void machines.refetch()}
                offset={offsets.machine} total={machines.data?.total ?? 0} setOffset={(offset) => setOffset("machine", offset)} />
              <Field label="Work order status"><select className="select" value={status} onChange={(event) => {
                const next = orderStatuses.find((option) => option === event.target.value);
                if (next) { setStatus(next); setOffset("order", 0); pick("order"); }
              }}>{orderStatuses.map((option) => <option key={option} value={option}>{humanize(option)}</option>)}</select></Field>
              <ChoiceField label="Work order" required value={draft.order} selected={picked.order} options={orderChoices}
                onChange={(value) => pick("order", value)} error={orders.error} pending={orders.isPending} retry={() => void orders.refetch()}
                offset={offsets.order} total={orders.data?.total ?? 0} setOffset={(offset) => setOffset("order", offset)} />
            </div> : <p className="small muted" style={{ margin: 0 }}>Choose a plant to see its machines and work orders.</p>}
          </div>
        </Card>
        <Card title="Production">
          <div className="stack">
            <div className="form">
              <div className="stack" style={{ gap: 6 }}>
                <Field label="Good quantity">
                  <input className="input num" aria-describedby={goodQuantityHint} required inputMode="decimal" value={draft.good}
                    onChange={(event) => update({ good: event.target.value })} />
                </Field>
                <span id={goodQuantityHint} className="small muted">Enter 0 for a shift with only rejects or downtime.</span>
              </div>
            </div>
            <LossRows kind="Reject" rows={draft.rejects} change={(rejects) => update({ rejects })} nextKey={() => nextKey.current++} />
          </div>
        </Card>
        <Card title="Downtime">
          <LossRows kind="Downtime" rows={draft.downtime} change={(downtime) => update({ downtime })} nextKey={() => nextKey.current++} />
        </Card>
        <Card title="Mould and shots">
          {!useMould ? <button type="button" className="btn" onClick={() => setUseMould(true)}>Add mould and shots</button> : <div className="stack">
            {scope ? <div className="form">
              <ChoiceField label="Mould" value={draft.mould} selected={picked.mould} options={mouldChoices}
                onChange={(value) => pick("mould", value)} error={moulds.error} pending={moulds.isPending} retry={() => void moulds.refetch()}
                offset={offsets.mould} total={moulds.data?.total ?? 0} setOffset={(offset) => setOffset("mould", offset)} />
              <Field label="Shots"><input className="input num" inputMode="numeric" value={draft.shots} onChange={(event) => update({ shots: event.target.value })} /></Field>
            </div> : <p className="small muted" style={{ margin: 0 }}>Choose the plant above to see its moulds.</p>}
            <div><button type="button" className="btn" onClick={() => {
              setUseMould(false); pick("mould"); update({ shots: "" });
            }}>Remove mould and shots</button></div>
          </div>}
        </Card>
        {invalid && <Notice tone="warn">{invalid}</Notice>}
        {save.error && <ErrorAlert error={save.error} />}
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => navigate(returnTo)}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!scope}>{save.isPending ? "Recording…" : "Record shift"}</button>
        </div>
      </fieldset>
    </form>
  </>;
}

function LossRows({ kind, rows, change, nextKey }: {
  kind: LossKind; rows: LossDraft[]; change: (rows: LossDraft[]) => void; nextKey: () => number;
}) {
  const noun = kind.toLowerCase();
  const update = (key: number, patch: Partial<LossDraft>) => change(rows.map((row) => row.key === key ? { ...row, ...patch } : row));
  return <div className="stack" style={{ gap: 10 }}>
    {rows.map((row, index) => <div key={row.key} className="form" role="group" aria-label={`${kind} ${index + 1}`}>
      <Field label={`${kind} reason ${index + 1}`}><input className="input" required maxLength={100} value={row.reason}
        onChange={(event) => update(row.key, { reason: event.target.value })} /></Field>
      <Field label={`${kind === "Reject" ? "Reject quantity" : "Minutes"} ${index + 1}`}>
        <input className="input num" inputMode={kind === "Reject" ? "decimal" : "numeric"} required value={row.value}
          onChange={(event) => update(row.key, { value: event.target.value })} />
      </Field>
      <div style={{ alignSelf: "end" }}>
        <button className="btn" type="button" aria-label={`Remove ${noun} ${index + 1}`}
          onClick={() => change(rows.filter((item) => item.key !== row.key))}>Remove</button>
      </div>
    </div>)}
    <div><button className="btn" type="button" disabled={rows.length >= maxLosses}
      onClick={() => change([...rows, { key: nextKey(), reason: "", value: "" }])}>Add {noun}</button></div>
  </div>;
}
