import { useRef, useState } from "react";
import { Link, Route, Routes, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { useDraft, useDraftConfirmation } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Badge, Card, Dialog, EmptyState, ErrorAlert, Field, Notice, PageHeader, Spinner, StatusBadge, useToast } from "../components/ui";
import { AutoTable } from "../kit/AutoView";
import { call, rowsOf } from "../kit/http";
import { NCR_SOURCES } from "../kit/lookups";
import { ActionButton, CreatePage, DetailPage, isListShape, ListPage, QueryView, useOpenAfterSave } from "../kit/Resource";
import { RefPicker, SchemaForm } from "../kit/SchemaForm";
import { useGuardedReturn } from "../lib/listOrigin";
import { dateTime } from "../lib/format";
import { qualityQueueOptions } from "../lib/queries";
import { compareDecimals } from "./finance-decimals";
import { LinesCard, Summary, Tabbed, editAction, isStatus } from "./common";

type Row = Record<string, unknown>;
type Schema = components["schemas"];
const tabs = [
  { to: "/quality/queue", label: "QA queue" },
  { to: "/quality/inspections", label: "Inspections" },
  { to: "/quality/holds", label: "Holds" },
  { to: "/quality/ncrs", label: "NCRs" },
  { to: "/quality/plans", label: "Inspection plans" },
  { to: "/quality/instruments", label: "Instruments" },
];
const T = ({ children }: { children: React.ReactNode }) => <Tabbed title="Quality" tabs={tabs}>{children}</Tabbed>;

const KIND: Record<string, string> = { GRN_LINE: "INCOMING", COMPOUND_BATCH: "IN_PROCESS", PROD_LOT: "IN_PROCESS", STOCK_LOT: "INCOMING" };
const SUBJECT: Record<string, string> = { GRN_LINE: "Goods receipt line", COMPOUND_BATCH: "Compound batch", PROD_LOT: "Production lot", STOCK_LOT: "Stock lot" };
const QUEUE_SUBJECTS = ["GRN_LINE", "COMPOUND_BATCH", "PROD_LOT"] as const;

/** Where a subject is released after it is inspected (FE-P1-017): inspection records, release decides. */
export function releaseStep(subjectType: string, subjectId: string): { text: string; to: string | null } {
  switch (subjectType) {
    case "GRN_LINE": return { text: "Release it with QA release on the goods receipt line (accept, part or reject).", to: "/inventory/grns" };
    case "COMPOUND_BATCH": return { text: "Record the batch QA result on the batch.", to: `/manufacturing/batches/${subjectId}` };
    case "PROD_LOT": return { text: "Pass the QA gate from the lot or the stage board.", to: `/manufacturing/lots/${subjectId}` };
    case "STOCK_LOT": return { text: "Quarantine or release the lot from its stock page.", to: `/inventory/lots/${subjectId}` };
    default: return { text: "", to: null };
  }
}

/** Resolve the item the API uses for each subject before checking for a plan. */
async function inspectionItem(row: Schema["QueueRow"], canReadManufacturing: boolean): Promise<string | null | undefined> {
  if (row.subject_type === "COMPOUND_BATCH") {
    if (!canReadManufacturing) return undefined;
    const batch = await call<Schema["BatchOut"]>("GET", "/manufacturing/batches/{batch_id}", { params: { batch_id: row.subject_id } });
    const compound = await call<Schema["CompoundOut"]>("GET", "/manufacturing/compounds/{compound_id}", { params: { compound_id: batch.compound_id } });
    return compound.output_item_id;
  }
  if (!row.item_code) return undefined;
  const limit = 50;
  for (let offset = 0; ; offset += limit) {
    const page = rowsOf<Row>(await call("GET", "/product/items", { query: { q: row.item_code, limit, offset } }));
    const item = page.rows.find((i) => i.code === row.item_code);
    if (typeof item?.item_id === "string") return item.item_id;
    if (page.total === null || !page.rows.length || offset + limit >= page.total) break;
  }
  throw new Error(`The inspection item ${row.item_code} could not be resolved.`);
}

/** Out-of-limit values, for a warning before the API judges them. */
export function outOfLimits(params: Row[], measurements: Row[]): string[] {
  return measurements.flatMap((m) => {
    const p = params.find((x) => x.parameter_code === m.parameter_code);
    if (!p || m.value === undefined || m.value === "") return [];
    const low = compareDecimals(m.value, p.min_value) === -1;
    const high = compareDecimals(m.value, p.max_value) === 1;
    return low || high ? [`${p.name ?? p.parameter_code}: ${m.value} is outside ${p.min_value ?? "−"}–${p.max_value ?? "+"}${p.is_key ? " (key parameter)" : ""}`] : [];
  });
}

function InspectionForm({ row, onClose }: { row: Schema["QueueRow"]; onClose: () => void }) {
  const { hasModule, scopeVersion } = useSession();
  const [kind, setKind] = useState(KIND[row.subject_type]);
  const qc = useQueryClient();
  const toast = useToast();
  const openAfterSave = useOpenAfterSave();
  const formArea = useRef<HTMLDivElement>(null);
  const confirmDiscard = useDraftConfirmation();
  const canReadManufacturing = hasModule("manufacturing");
  const plan = useQuery({
    queryKey: ["plan-for-inspection", row.subject_type, row.subject_id, kind, scopeVersion, canReadManufacturing],
    queryFn: async () => {
      const itemId = await inspectionItem(row, canReadManufacturing);
      if (itemId === undefined) return { state: "unavailable" } as const;
      if (itemId === null) return { state: "none" } as const;
      const response = await call("GET", "/quality/plans", { query: { item_id: itemId, kind, active: true, limit: 1 } });
      if (!isListShape(response)) throw new Error("The inspection plan list was incomplete.");
      const active = rowsOf<Row>(response).rows[0];
      if (!active) return { state: "none" } as const;
      const data = await call<Row>("GET", "/quality/plans/{plan_id}", { params: { plan_id: String(active.plan_id) } });
      return { state: "active", data } as const;
    },
    retry: false,
    refetchOnWindowFocus: false,
  });
  const post = useMutation({
    mutationFn: (body: Row) => call<Schema["InspectionOut"]>("POST", "/quality/inspections", { body }),
  });
  const data = plan.data?.state === "active" ? plan.data.data : null;
  const params = (data?.params as Row[]) ?? [];
  return (
    <div ref={formArea} className="stack">
      <Field label="Inspection kind" hint="Changing the kind reloads the plan and clears the measurement form.">
        <select className="select" value={kind} disabled={post.isPending} onChange={(e) => {
          if (!confirmDiscard(formArea.current)) return;
          post.reset();
          setKind(e.target.value);
        }}>
          <option value="INCOMING">Incoming</option><option value="IN_PROCESS">In process</option><option value="FINAL">Final</option>
        </select>
      </Field>
      {plan.isPending ? <Spinner label="Looking up the inspection plan" />
        : plan.error ? <ErrorAlert title="Could not load the inspection plan" error={plan.error} onRetry={() => void plan.refetch()} />
        : <SchemaForm key={kind} method="POST" path="/quality/inspections" plantField={false} submitLabel="Record inspection"
          overrides={{ subject_type: { hidden: true, default: row.subject_type }, subject_id: { hidden: true, default: row.subject_id },
            kind: { hidden: true, default: kind }, instrument_id: { lookupQuery: { unit_id: row.unit_id, active: true } },
            "measurements.parameter_code": params.length ? { label: "Parameter", options: params.map((x) => ({ value: String(x.parameter_code), label: `${x.name ?? x.parameter_code}${x.is_key ? " *" : ""}` })) } : { label: "Parameter" } }}
          initial={{ kind, measurements: params.map((x) => ({ parameter_code: x.parameter_code, unit: x.unit })) }}
          busy={post.isPending} error={post.error} onCancel={onClose}
          extra={<div className="stack">
            {data ? <p>Measure every parameter of <strong>{String(data.name)}</strong>.</p>
              : plan.data?.state === "none" ? <p>No active plan for this inspection kind.</p>
              : <Notice tone="warn">Plan details are unavailable for this subject. The server checks the applicable plan when you save.</Notice>}
            {params.length > 0 && <AutoTable rows={params} columns={["parameter_code", "name", "unit", "min_value", "max_value", "is_key"]} label="Inspection limits" />}
          </div>}
          check={(body): Record<string, string> | null => {
            const measured = (body.measurements as Row[]) ?? [];
            const codes = measured.map((m) => String(m.parameter_code).toUpperCase());
            if (new Set(codes).size !== codes.length) return { measurements: "Measure each parameter once." };
            const missing = params.filter((p) => !codes.includes(String(p.parameter_code)));
            if (missing.length) return { measurements: `Measure every plan parameter: ${missing.map((p) => p.name ?? p.parameter_code).join(", ")}.` };
            const bad = outOfLimits(params, measured);
            if (bad.length && ["ACCEPT", "PARTIAL"].includes(String(body.result))) return { result: `Record Reject or Hold for measurements outside the limits. ${bad.join(". ")}` };
            return null;
          }}
          onSubmit={async (body) => {
            const res = await post.mutateAsync(body);
            return () => {
              onClose();
              toast("Inspection recorded");
              void qc.invalidateQueries();
              openAfterSave(`/quality/inspections/${res.inspection_id}`, "stay");
            };
          }} />}
    </div>
  );
}

function Queue() {
  const { plantId, scopeVersion, can } = useSession();
  const canOpen = useCanOpen();
  const [params, setParams] = useSearchParams();
  const [inspection, setInspection] = useState<{ row: Schema["QueueRow"]; scope: number } | null>(null);
  const selected = params.get("subject_type") ?? "";
  const subject = QUEUE_SUBJECTS.find((value) => value === selected) ?? "";
  const q = useQuery({
    ...qualityQueueOptions,
    ...(subject ? {
      queryKey: [...qualityQueueOptions.queryKey, subject],
      queryFn: () => call<Schema["QueueRow"][]>("GET", "/quality/queue", { query: { subject_type: subject } }),
    } : {}),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const rows = (q.data ?? []).filter((r) => !plantId || r.unit_id === plantId)
    .sort((a, b) => Date.parse(a.waiting_since) - Date.parse(b.waiting_since));
  const active = can("qa.approve") && inspection?.scope === scopeVersion ? inspection.row : null;
  const closeInspection = () => setInspection(null);
  return (
    <T>
      <p className="muted" style={{ margin: 0 }}>Record an inspection here, then make the release decision on the receipt, batch or lot.</p>
      <div className="filters">
        <Field label="Subject type">
          <select className="select" value={subject} onChange={(e) => {
            const next = new URLSearchParams(params);
            if (e.target.value) next.set("subject_type", e.target.value);
            else next.delete("subject_type");
            setParams(next);
          }}>
            <option value="">All subjects</option>
            {QUEUE_SUBJECTS.map((value) => <option key={value} value={value}>{SUBJECT[value]}</option>)}
          </select>
        </Field>
      </div>
      {q.isPending ? <Spinner label="Loading QA queue" /> : q.error ? <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />
        : rows.length === 0 ? <EmptyState title="Nothing waiting for QA" /> : (
          <div className="stack">
            {rows.map((r) => {
              const next = releaseStep(r.subject_type, r.subject_id);
              return <Card key={`${r.subject_type}/${r.subject_id}`} title={r.reference}
                actions={<>
                  {next.to && canOpen(next.to) && <Link className="btn btn-sm" to={next.to}>
                    {r.subject_type === "GRN_LINE" ? "Open goods receipts" : `Open ${SUBJECT[r.subject_type]?.toLowerCase()}`}
                  </Link>}
                  {can("qa.approve") && KIND[r.subject_type] && <button type="button" className="btn btn-primary btn-sm"
                    onClick={() => setInspection({ row: r, scope: scopeVersion })}>Inspect</button>}
                </>}>
                <div className="row">
                  <span>{SUBJECT[r.subject_type] ?? r.subject_type}</span>
                  {r.item_code && <strong>{r.item_code}</strong>}
                  <span>{r.quantity}{r.subject_type === "COMPOUND_BATCH" ? " kg" : ""}</span>
                  {r.stage && <span>{r.stage}</span>}
                  <span className="small muted">Waiting since {dateTime(r.waiting_since)}</span>
                  <Badge tone={r.inspected ? "ok" : "warn"}>{r.inspected ? "Inspection recorded" : "Awaiting inspection"}</Badge>
                </div>
              </Card>;
            })}
          </div>
        )}
      <Dialog open={!!active} title={active ? `Inspect ${active.reference}` : "Inspect"} onClose={closeInspection}>
        {active && <InspectionForm row={active} onClose={closeInspection} />}
      </Dialog>
    </T>
  );
}

const Inspections = () => (
  <T>
    <ListPage embedded title="Inspections" path="/quality/inspections" filters={["kind", "subject_type", "result"]}
      columns={[{ key: "inspection_no", label: "Inspection" }, { key: "kind" }, { key: "subject_type", label: "Subject" }, { key: "result" }, { key: "source" }, { key: "inspected_by_name", label: "By" }, { key: "inspected_at", label: "When" }]}
      rowLink={(r) => `/quality/inspections/${r.inspection_id}`} />
  </T>
);
function InspectionDetail() {
  const canOpen = useCanOpen();
  return <DetailPage path="/quality/inspections/{inspection_id}" idParam="inspection_id" crumbs={[{ label: "Inspections", to: "/quality/inspections" }]}
    title={(r) => String(r.inspection_no)} status={(r) => String(r.result)} subtitle={(r) => `${SUBJECT[String(r.subject_type)] ?? r.subject_type} · ${String(r.kind).toLowerCase().replace("_", "-")} inspection`}
    render={(r) => {
      const next = releaseStep(String(r.subject_type), String(r.subject_id));
      const failed = ((r.measurements as Row[]) ?? []).filter((m) => m.result === "FAIL");
      return (
        <>
          <Notice tone={r.result === "ACCEPT" ? "ok" : "warn"}>
            This inspection records the result ({String(r.result).toLowerCase()}); it does not release anything by itself. {next.text}{" "}
            {next.to && canOpen(next.to) && <Link to={next.to}>Go there</Link>}
            {failed.length > 0 && <div className="small">Out of limits: {failed.map((m) => String(m.parameter_code)).join(", ")}.</div>}
          </Notice>
          <Summary data={r} omit={["measurements"]} />
          <LinesCard title="Measurements" rows={(r.measurements as Row[]) ?? []} columns={["parameter_code", "measured_value", "unit", "min_value", "max_value", "result"]} />
        </>
      );
    }} />;
}

/** Raise an NCR against a chosen record, picked by type rather than typed as an id (FE-P1-017). */
function NewNcr() {
  const navigate = useNavigate();
  const returnPath = useGuardedReturn("/quality/ncrs");
  const form = useRef<HTMLFormElement>(null);
  const openAfterSave = useOpenAfterSave();
  const canOpen = useCanOpen();
  const toast = useToast();
  const qc = useQueryClient();
  const { plantId, scopeVersion } = useSession();
  const [sourceScope, setSourceScope] = useState(scopeVersion);
  const [f, setF] = useState({ source_type: "", source_id: "", title: "", description: "", severity: "MINOR", hold: false });
  const [err, setErr] = useState<Record<string, string>>({});
  const { confirmDiscard, markClean } = useDraft(form, !!(f.source_type || f.source_id || f.title || f.description || f.hold || f.severity !== "MINOR"));
  const m = useMutation({
    mutationFn: (body: Row) => call<Row>("POST", "/quality/ncrs", { body }),
    onSuccess: (r) => {
      if (!form.current?.isConnected) return;
      markClean();
      toast("NCR raised");
      void qc.invalidateQueries();
      openAfterSave(`/quality/ncrs/${r.ncr_id}`);
    },
  });
  const source = f.source_type ? NCR_SOURCES[f.source_type] : undefined;
  const goods = ["GRN_LINE", "STOCK_LOT", "COMPOUND_BATCH", "PROD_LOT"].includes(f.source_type);
  const needsSource = goods && !!f.source_id && sourceScope !== scopeVersion;
  const sourceId = needsSource ? "" : f.source_id;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (m.isPending) return;
    const x: Record<string, string> = {};
    if (!f.source_type) x.source_type = "Choose what the problem is about.";
    if (!sourceId) x.source_id = "Choose the record.";
    if (f.title.trim().length < 3) x.title = "At least 3 characters.";
    setErr(x);
    if (Object.keys(x).length) return;
    m.mutate({ source_type: f.source_type, source_id: sourceId, title: f.title.trim(), severity: f.severity, ...(f.description.trim() ? { description: f.description.trim() } : {}), ...(goods ? { hold: f.hold } : {}) });
  };
  return (
    <>
      <PageHeader crumbs={[...(canOpen("/quality/ncrs") ? [{ label: "NCRs", to: "/quality/ncrs" }] : []), { label: "Raise NCR" }]} title="Raise NCR" subtitle="From a lot, batch or goods receipt line it is quicker to use Raise NCR on that record: the source is filled in." />
      <Card>
        <form ref={form} className="stack" onSubmit={submit} noValidate>
          <ErrorAlert error={m.error} />
          {needsSource && <Notice tone="warn">The plant changed. Select the goods record again before saving.</Notice>}
          <fieldset className="schema-form-fields form" disabled={m.isPending}>
            <Field label="About *" error={err.source_type}>
              <select className="select" value={f.source_type} onChange={(e) => setF({ ...f, source_type: e.target.value, source_id: "", hold: false })}>
                <option value="">Choose…</option>
                <option value="STOCK_LOT">Stock lot</option><option value="COMPOUND_BATCH">Compound batch</option><option value="PROD_LOT">Production lot</option>
                <option value="SUPPLIER">Supplier</option><option value="CUSTOMER_COMPLAINT">Customer complaint</option><option value="GRN_LINE">Goods receipt line</option>
              </select>
            </Field>
            <div className="field">
              <label className="label" htmlFor="ncr-src">Record *</label>
              {f.source_type === "GRN_LINE" ? <span className="small muted">Open the goods receipt and use Raise NCR on the line.</span>
                : source ? <RefPicker key={f.source_type + (goods ? ":" + scopeVersion : "")} id="ncr-src" name={`ncr_source_${f.source_type}`}
                    scopeUnit={goods ? plantId : undefined} value={sourceId} onChange={(v) => {
                      setSourceScope(scopeVersion);
                      setF({ ...f, source_id: v, hold: needsSource ? false : f.hold });
                    }} invalid={!!err.source_id} />
                : <span className="small muted">Choose what it is about first.</span>}
              {err.source_id && <span className="error" role="alert">{err.source_id}</span>}
            </div>
            <Field label="Title *" error={err.title}><input className="input" maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field label="Severity"><select className="select" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}><option>MINOR</option><option>MAJOR</option><option>CRITICAL</option></select></Field>
            <Field label="Description" full><textarea className="textarea" maxLength={2000} rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
            {goods && <label className="check"><input type="checkbox" checked={!needsSource && f.hold} disabled={needsSource} onChange={(e) => setF({ ...f, hold: e.target.checked })} />Put the goods on QA hold too</label>}
          </fieldset>
          <div className="form-actions">
            <button type="button" className="btn" disabled={m.isPending} onClick={() => { if (confirmDiscard()) { markClean(); navigate(returnPath); } }}>Cancel</button>
            <button className="btn btn-primary" disabled={m.isPending || f.source_type === "GRN_LINE"}>{m.isPending ? "Saving…" : "Raise NCR"}</button>
          </div>
        </form>
      </Card>
    </>
  );
}

const Holds = () => (
  <T>
    <ListPage embedded title="Holds" path="/quality/holds" filters={[{ name: "active", kind: "bool", label: "Still on hold" }, "subject_type"]}
      columns={[{ key: "subject_label", label: "What" }, { key: "subject_type", label: "Type" }, { key: "reason" }, { key: "placed_by_name", label: "Placed by" }, { key: "placed_at", label: "Placed" },
        { key: "active", label: "State", render: (r) => <StatusBadge status={r.active ? "HOLD" : "RELEASED"} label={r.active ? "On hold" : "Released"} /> }]}
      rowLink={(r) => `/quality/holds/${r.hold_id}`}
      actions={<ActionButton action={{ label: "Place a hold", method: "POST", path: "/quality/holds", permission: "qa.approve", tone: "primary", then: (res) => `/quality/holds/${res.hold_id}` }} record={{}} />} />
  </T>
);
const HoldDetail = () => (
  <DetailPage path="/quality/holds/{hold_id}" idParam="hold_id" crumbs={[{ label: "Holds", to: "/quality/holds" }]}
    title={(r) => String(r.subject_label ?? "Hold")} status={(r) => (r.active ? "HOLD" : "RELEASED")}
    actions={[
      { label: "Release", method: "POST", path: "/quality/holds/{hold_id}/release", permission: "qa.approve", tone: "primary", when: (r) => !!r.active },
      { label: "Raise NCR", method: "POST", path: "/quality/ncrs", permission: "ncr", when: (r) => !!r.active && !r.ncr_id, then: (res) => `/quality/ncrs/${res.ncr_id}`,
        overrides: (r) => ({ source_type: { hidden: true, default: r.subject_type }, source_id: { hidden: true, default: r.subject_id }, hold: { hidden: true, default: false } }) },
    ]} />
);

const GOODS = ["GRN_LINE", "STOCK_LOT", "COMPOUND_BATCH", "PROD_LOT"];
/** What is still missing before the API will close an NCR. */
export function ncrClosePrerequisites(r: Row): string[] {
  const out: string[] = [];
  const open = ((r.steps as Row[]) ?? []).filter((s) => !s.completed_at).map((s) => String(s.step_code));
  if (open.length) out.push(`complete steps ${open.join(", ")}`);
  if (GOODS.includes(String(r.source_type)) && !r.disposition) out.push("record the disposition");
  return out;
}

const Ncrs = () => (
  <T>
    <ListPage embedded title="NCRs" path="/quality/ncrs" filters={["status", "source_type", "severity"]}
      columns={[{ key: "ncr_no", label: "NCR" }, { key: "title" }, { key: "severity" }, { key: "source_type", label: "Source" }, { key: "status" }, { key: "disposition" }, { key: "owner_name", label: "Owner" }, { key: "opened_at", label: "Opened" }]}
      rowLink={(r) => `/quality/ncrs/${r.ncr_id}`} create={{ to: "/quality/ncrs/new", label: "Raise NCR", permission: "ncr" }} />
  </T>
);
const NcrDetail = () => (
  <DetailPage path="/quality/ncrs/{ncr_id}" idParam="ncr_id" crumbs={[{ label: "NCRs", to: "/quality/ncrs" }]}
    title={(r) => `${r.ncr_no} · ${r.title}`} subtitle={(r) => `${r.severity} · ${r.source_label ?? r.source_type} · owner ${r.owner_name ?? "—"}`}
    actions={[
      { label: "Disposition", method: "POST", path: "/quality/ncrs/{ncr_id}/disposition", permission: "ncr", tone: "primary", when: isStatus("OPEN", "IN_PROGRESS") },
      // The API closes only when every 8D step is complete and, for goods, a disposition is recorded (FE-P2-006).
      { label: "Close", method: "POST", path: "/quality/ncrs/{ncr_id}/close", permission: "ncr", when: (r) => isStatus("OPEN", "IN_PROGRESS")(r) && ncrClosePrerequisites(r).length === 0,
        confirm: "Close the NCR? Every 8D step is complete. An open hold must be released first." },
      { label: "Cancel", method: "POST", path: "/quality/ncrs/{ncr_id}/cancel", permission: "ncr", tone: "danger", when: isStatus("OPEN", "IN_PROGRESS"), confirm: "Cancel this NCR? An open hold must be released first." },
    ]}
    render={(r, refetch) => (
      <>
        {["OPEN", "IN_PROGRESS"].includes(String(r.status)) && ncrClosePrerequisites(r).length > 0 && (
          <Notice>Before it can be closed: {ncrClosePrerequisites(r).join("; ")}.</Notice>
        )}
        <Summary data={r} />
        <LinesCard title="8D steps (complete in order)" rows={[...((r.steps as Row[]) ?? [])].sort((a, b) => String(a.step_code).localeCompare(String(b.step_code)))} onDone={refetch} record={{ ncr_id: r.ncr_id }}
          columns={["step_code", "title", "owner_name", "due_at", "action_text", "evidence_ref", "completed_at", "completed_by_name"]}
          actions={[{ label: "Update", method: "PATCH", path: "/quality/ncrs/{ncr_id}/steps/{step_code}", permission: "ncr", when: (s) => !s.completed_at && ["OPEN", "IN_PROGRESS"].includes(String(r.status)),
            initial: (s) => ({ action_text: s.action_text, evidence_ref: s.evidence_ref, due_at: s.due_at }), title: "Update 8D step" }]} />
      </>
    )} />
);

const Plans = () => (
  <T>
    <ListPage embedded title="Inspection plans" path="/quality/plans" filters={["item_id", "kind", { name: "active", kind: "bool" }]}
      columns={[{ key: "name" }, { key: "item_code", label: "Item" }, { key: "kind" }, { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "RETIRED"} /> }, { key: "created_at", label: "Created" }]}
      rowLink={(r) => `/quality/plans/${r.plan_id}`} create={{ to: "/quality/plans/new", label: "New plan", permission: "qa.approve" }} />
  </T>
);
const PlanDetail = () => (
  <DetailPage path="/quality/plans/{plan_id}" idParam="plan_id" crumbs={[{ label: "Inspection plans", to: "/quality/plans" }]}
    title={(r) => String(r.name)} status={(r) => (r.active ? "ACTIVE" : "RETIRED")} subtitle={(r) => `${r.item_code} · ${r.kind}`}
    actions={[{ label: "Retire", method: "POST", path: "/quality/plans/{plan_id}/retire", permission: "qa.approve", tone: "danger", when: (r) => !!r.active, confirm: "Retire this plan?" }]}
    tableColumns={{ params: ["parameter_code", "name", "unit", "min_value", "max_value", "is_key"] }} />
);

const Instruments = () => (
  <T>
    <ListPage embedded title="Instruments" path="/quality/instruments" plantParam="unit_id" filters={["calibration_status", { name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "calibration_status", label: "Calibration" }, { key: "last_calibrated_at", label: "Last calibrated" }, { key: "due_at", label: "Due" }, { key: "days_to_due", label: "Days to due", num: true }]}
      rowLink={(r) => `/quality/instruments/${r.instrument_id}`} create={{ to: "/quality/instruments/new", label: "New instrument", permission: "qa.approve" }} />
    <QueryView embedded title="Due for calibration" path="/quality/calibration/due" inputs={[{ name: "within_days", label: "Due within days" }]} columns={["code", "name", "calibration_status", "due_at", "days_to_due"]} empty="Nothing due." />
  </T>
);
const InstrumentDetail = () => (
  <DetailPage path="/quality/instruments/{instrument_id}" idParam="instrument_id" crumbs={[{ label: "Instruments", to: "/quality/instruments" }]}
    title={(r) => `${r.code} · ${r.name}`} status={(r) => String(r.calibration_status)}
    actions={[editAction("/quality/instruments/{instrument_id}", "qa.approve"), { label: "Record calibration", method: "POST", path: "/quality/instruments/{instrument_id}/calibrations", permission: "qa.approve", tone: "primary" }]} />
);

export function QualityModule() {
  return (
    <Routes>
      <Route index element={<Queue />} />
      <Route path="queue" element={<Queue />} />
      <Route path="inspections" element={<Inspections />} />
      <Route path="inspections/:id" element={<InspectionDetail />} />
      <Route path="holds" element={<Holds />} />
      <Route path="holds/:id" element={<HoldDetail />} />
      <Route path="ncrs" element={<Ncrs />} />
      <Route path="ncrs/new" element={<NewNcr />} />
      <Route path="ncrs/:id" element={<NcrDetail />} />
      <Route path="plans" element={<Plans />} />
      <Route path="plans/new" element={<CreatePage title="New inspection plan" subtitle="Parameters with limits; a failing value can't be recorded as accepted." path="/quality/plans" crumbs={[{ label: "Inspection plans", to: "/quality/plans" }]} then={(r) => `/quality/plans/${r.plan_id}`} />} />
      <Route path="plans/:id" element={<PlanDetail />} />
      <Route path="instruments" element={<Instruments />} />
      <Route path="instruments/new" element={<CreatePage title="New instrument" path="/quality/instruments" crumbs={[{ label: "Instruments", to: "/quality/instruments" }]} then={(r) => `/quality/instruments/${r.instrument_id}`} />} />
      <Route path="instruments/:id" element={<InstrumentDetail />} />
    </Routes>
  );
}
