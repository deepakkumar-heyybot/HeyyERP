import { useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { components } from "../api/schema";
import { useDraft } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Card, Dialog, ErrorAlert, Field, Notice, PageHeader, Pager, Spinner, StatusBadge, useToast } from "../components/ui";
import { call } from "../kit/http";
import { useOpenAfterSave } from "../kit/Resource";
import { dateTime } from "../lib/format";
import { useReturnToList } from "../lib/listOrigin";
import { Summary } from "./common";
import { decimalUnits } from "./finance-decimals";

type Count = components["schemas"]["heyyerp_api__inventory__counts__CountOut"];
type CountLine = components["schemas"]["CountLine"];
type CountEdit = { value: string; saved: string | null };
type Lifecycle = "submit" | "cancel" | "recount";
type CountWrite = { action: "lines"; body: components["schemas"]["CountedIn"] } | { action: Lifecycle };

const path = "/inventory/counts/{count_id}";
const listPath = "/inventory/counts";
const saveLimit = 2000;
const pageSize = 50;
const lifecycle = {
  submit: { label: "Submit", message: "Submit this count? Differences go for approval." },
  cancel: { label: "Cancel", message: "Cancel this count?" },
  recount: { label: "Recount", message: "Start a fresh count of this store?" },
};

function validate(line: CountLine, edit: CountEdit): string | undefined {
  if (line.counted_qty !== edit.saved) return "The saved quantity changed. Discard this edit before entering a new count.";
  if (!edit.value.trim()) return "Enter a quantity, or use 0 if none was found.";
  const units = decimalUnits(edit.value, 3);
  if (units === null || units < 0n || units > 1_000_000_000_000n) {
    return "Enter a quantity from 0 to 1,000,000,000 with up to 3 decimal places.";
  }
}

export function CountDetail() {
  const { id } = useParams();
  const { scopeVersion } = useSession();
  return id ? <CountSheet key={`${id}/${scopeVersion}`} id={id} /> : null;
}

function CountSheet({ id }: { id: string }) {
  const { can } = useSession();
  const canOpen = useCanOpen();
  const restore = useReturnToList();
  const openAfterSave = useOpenAfterSave();
  const toast = useToast();
  const client = useQueryClient();
  const key = ["record", path, id];
  const params = { count_id: id };
  const count = useQuery({ queryKey: key, queryFn: ({ signal }) => call<Count>("GET", path, { params, signal }) });
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [edits, setEdits] = useState<Record<string, CountEdit>>({});
  const [confirmation, setConfirmation] = useState<Lifecycle | null>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const dirty = Object.keys(edits).length > 0;
  const { markClean, confirmDiscard } = useDraft(sheet, dirty);
  const write = useMutation({
    mutationFn: async (request: CountWrite) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      return request.action === "lines"
        ? call<Count>("PUT", path + "/lines", { params, body: request.body })
        : call<Count>("POST", path + "/" + request.action, { params });
    },
    onSuccess: async (result, request) => {
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(["record", path, result.count_id], result);
      if (request.action === "lines") {
        setEdits((current) => {
          const remaining = { ...current };
          for (const line of request.body.lines) delete remaining[line.count_line_id];
          return remaining;
        });
        toast("Counts saved");
      } else {
        setConfirmation(null);
        toast(`${lifecycle[request.action].label}: done`);
      }
      void client.invalidateQueries({ queryKey: ["list", listPath] });
      if (request.action === "submit") {
        void client.invalidateQueries({ queryKey: ["approvals"] });
        void client.invalidateQueries({ queryKey: ["notifications"] });
        if (result.status === "POSTED") {
          void client.invalidateQueries({ queryKey: ["list", "/inventory/stock"] });
          void client.invalidateQueries({ queryKey: ["record", "/inventory/lots/{lot_id}"] });
          void client.invalidateQueries({ queryKey: ["panel", "/inventory/lots/{lot_id}/trace"] });
          void client.invalidateQueries({ queryKey: ["view", "/inventory/expiring"] });
          for (const report of ["valuation", "reorder", "reconciliation"]) {
            void client.invalidateQueries({ queryKey: ["panel", `/inventory/${report}`] });
          }
        }
      }
    },
    onSettled: () => { saving.current = false; },
  });
  const term = search.trim().toLowerCase();
  const rows = count.data?.lines;
  const matches = useMemo(() => (rows ?? []).filter((row) =>
    !term || row.item_code.toLowerCase().includes(term) || row.lot_no.toLowerCase().includes(term)), [rows, term]);
  const crumbs = canOpen(listPath) ? [{ label: "Counts", to: restore(listPath) }] : [];
  if (!count.data) {
    return count.isPending ? <Spinner /> : <>
      <PageHeader title="Count unavailable" crumbs={crumbs} />
      <ErrorAlert error={count.error} onRetry={() => void count.refetch()} />
    </>;
  }

  const { lines, ...summary } = count.data;
  const editable = can("inv.count") && summary.status === "DRAFT";
  const editCount = Object.keys(edits).length;
  const uncounted = lines.filter((row) => row.counted_qty == null).length;
  const editedRows = lines.filter((row) => edits[row.count_line_id]);
  const invalid = editedRows.length !== editCount || editedRows.some((row) => validate(row, edits[row.count_line_id]));
  const busy = write.isPending;
  const mayWrite = !busy && !count.isFetching && !count.error;
  const canSave = editable && mayWrite && dirty && !invalid;
  const canSubmit = editable && mayWrite && !dirty && uncounted === 0;
  const pageOffset = Math.min(offset, Math.max(0, Math.ceil(matches.length / pageSize) - 1) * pageSize);

  const run = (request: CountWrite) => {
    if (saving.current) return;
    saving.current = true;
    write.mutate(request, { onSuccess: (result) => {
      if (request.action === "recount") openAfterSave(`${listPath}/${result.count_id}`, "stay");
    } });
  };
  const change = (line: CountLine, value: string) => {
    setEdits((current) => {
      const next = { ...current };
      const original = next[line.count_line_id];
      if (value === (line.counted_qty ?? "")) delete next[line.count_line_id];
      else next[line.count_line_id] = { value, saved: original ? original.saved : line.counted_qty };
      return next;
    });
  };
  const cancelEdit = () => {
    if (!confirmDiscard()) return;
    setEdits({});
    markClean();
    write.reset();
  };

  return <div className="stack" ref={sheet}>
    <PageHeader crumbs={[...crumbs, { label: summary.count_no }]} title={<span className="row">{summary.count_no} <StatusBadge status={summary.status} /></span>}
      subtitle={`Store ${summary.store_code}`}
      actions={<>
        {editable && <>
          <button type="button" className="btn" disabled={!canSubmit} onClick={() => { write.reset(); setConfirmation("submit"); }}>Submit</button>
          <button type="button" className="btn btn-danger" disabled={!mayWrite || dirty} onClick={() => { write.reset(); setConfirmation("cancel"); }}>Cancel</button>
        </>}
        {can("inv.count") && summary.status === "RECOUNT" &&
          <button type="button" className="btn" disabled={!mayWrite || dirty} onClick={() => { write.reset(); setConfirmation("recount"); }}>Recount</button>}
      </>} />
    <Summary data={summary} omit={["count_no", "store_code", "status"]} />
    {count.error && <ErrorAlert error={count.error} onRetry={() => void count.refetch()} />}
    {write.error && !confirmation && <div className="stack" style={{ gap: 6 }}>
      <ErrorAlert error={write.error} />
      <div><button type="button" className="btn" disabled={count.isFetching} onClick={() => void count.refetch()}>Refresh saved counts</button></div>
    </div>}
    {dirty && !editable && <Notice tone="warn">This count can no longer be edited. Your unsaved quantities are shown below.</Notice>}
    <Card title="Count lines">
      <div className="stack">
        <div className="filters">
          <Field label="Find item or lot">
            <input type="search" className="input" value={search}
              onChange={(event) => { setSearch(event.target.value); setOffset(0); }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && editable) sheet.current?.querySelector<HTMLInputElement>("[data-count-quantity]")?.focus();
              }} />
          </Field>
          <span className="small muted" role="status">{matches.length} of {lines.length} lines · {uncounted} awaiting a saved count</span>
        </div>
        {(editable || dirty) && <div className="stack" style={{ gap: 8 }}>
          {editable && <p className="small muted" style={{ margin: 0 }}>Enter 0 for a lot with no stock. Save every line before submitting.</p>}
          <div className="row">
            {editable && <button type="button" className="btn btn-primary" disabled={!canSave} onClick={() => {
              if (!canSave) return;
              run({ action: "lines", body: { lines: editedRows.slice(0, saveLimit).map(({ count_line_id }) => ({
                count_line_id, counted_qty: edits[count_line_id].value.trim(),
              })) } });
            }}>{busy ? "Saving…" : "Save counts"}</button>}
            {dirty && <button type="button" className="btn" disabled={busy} onClick={cancelEdit}>Discard edits</button>}
            {dirty && <span className="small muted" role="status">{editCount} unsaved across this sheet</span>}
          </div>
          {invalid && <Notice tone="warn">Review invalid or changed quantities before saving. Check other pages or clear the search if needed.</Notice>}
          {editCount > saveLimit && <Notice>Save up to 2,000 edits at a time. Remaining edits stay in this sheet.</Notice>}
        </div>}
        {matches.length ? <>
          <div className="table-wrap" role="region" aria-label="Count lines" tabIndex={0}>
            <table className="table mobile-records" aria-label="Count lines" role="table">
              <thead role="rowgroup"><tr role="row">
                {["Item", "Lot", "System quantity", "Counted quantity", "Saved variance", "Counted at"].map((label) =>
                  <th key={label} scope="col" role="columnheader">{label}</th>)}
              </tr></thead>
              <tbody role="rowgroup">
                {matches.slice(pageOffset, pageOffset + pageSize).map((row) =>
                  <CountRow key={row.count_line_id} row={row} edit={edits[row.count_line_id]}
                    editable={editable} disabled={busy || !!confirmation} onChange={(value) => change(row, value)} />)}
              </tbody>
            </table>
          </div>
          {matches.length > pageSize && <Pager total={matches.length} offset={pageOffset} limit={pageSize} onChange={setOffset} />}
        </> : <p className="muted">{term ? "No matching item or lot." : "No count lines."}</p>}
      </div>
    </Card>
    {confirmation && <Dialog open title={lifecycle[confirmation].label} onClose={() => { if (!busy) setConfirmation(null); }}
      footer={<>
        <button type="button" className="btn" disabled={busy} onClick={() => setConfirmation(null)}>Go back</button>
        <button type="button" className={confirmation === "cancel" ? "btn btn-danger" : "btn btn-primary"}
          disabled={!mayWrite || dirty || (confirmation === "submit" ? !canSubmit : confirmation === "cancel" ? !editable : !can("inv.count") || summary.status !== "RECOUNT")}
          onClick={() => run({ action: confirmation })}>{lifecycle[confirmation].label}</button>
      </>}>
      <p>{lifecycle[confirmation].message}</p>
      {write.error && <ErrorAlert error={write.error} />}
    </Dialog>}
  </div>;
}

function CountRow({ row, edit, editable, disabled, onChange }: {
  row: CountLine; edit?: CountEdit; editable: boolean; disabled: boolean; onChange: (value: string) => void;
}) {
  const canOpen = useCanOpen();
  const lotPath = row.lot_id && `/inventory/lots/${row.lot_id}`;
  const errorId = useId();
  const error = edit && validate(row, edit);
  return <tr role="row">
    <td role="cell"><span className="mobile-record-label" aria-hidden="true">Item</span>{row.item_code}</td>
    <td role="cell"><span className="mobile-record-label" aria-hidden="true">Lot</span>
      {lotPath && canOpen(lotPath) ? <Link to={lotPath}>{row.lot_no}</Link> : row.lot_no}
    </td>
    <td role="cell" className="num"><span className="mobile-record-label" aria-hidden="true">System quantity</span>{row.system_qty}</td>
    <td role="cell"><span className="mobile-record-label" aria-hidden="true">Counted quantity</span>
      <div className="field" style={editable ? { minWidth: "min(9rem, 100%)" } : undefined}>
        {editable ? <input className="input num" inputMode="decimal" data-count-quantity
          aria-label={`Counted quantity for ${row.item_code}, ${row.lot_no}`} aria-invalid={!!error}
          aria-describedby={error ? errorId : undefined} disabled={disabled}
          value={edit?.value ?? row.counted_qty ?? ""} onChange={(event) => onChange(event.target.value)} />
          : row.counted_qty ?? "—"}
        {edit && !editable && <span className="small muted">Unsaved {edit.value || "(blank)"}</span>}
        {error && <span id={errorId} className="error">{error}</span>}
      </div>
    </td>
    <td role="cell" className="num"><span className="mobile-record-label" aria-hidden="true">Saved variance</span>{row.variance ?? "—"}</td>
    <td role="cell"><span className="mobile-record-label" aria-hidden="true">Counted at</span>{dateTime(row.counted_at)}</td>
  </tr>;
}
