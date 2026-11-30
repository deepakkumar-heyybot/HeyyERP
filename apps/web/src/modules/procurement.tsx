import { useRef, useState, type FormEvent } from "react";
import { Link, Route, Routes, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, type Schemas } from "../api/client";
import { compareDecimals } from "../lib/decimal";
import { useDraft } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Card, Dialog, ErrorAlert, Field, Notice, PageHeader, Spinner, StatusBadge, useToast } from "../components/ui";
import { call } from "../kit/http";
import { ActionButton, CreatePage, DetailPage, ListPage, useOpenAfterSave, type ActionDef } from "../kit/Resource";
import { RefPicker, type Overrides } from "../kit/SchemaForm";
import { dateTime, fromLocalInput, money, qty } from "../lib/format";
import { useListReturnState, useReturnToList } from "../lib/listOrigin";
import { LinesCard, Panel, Summary, Tabbed, isStatus, lineOptions, useMine } from "./common";
import { RfqComparison } from "./procurement-rfq-comparison";
import { checkPoDeliveries, milli, poLineForEdit } from "./schedules";

const poOverrides: Overrides = {
  "lines.due_date": { label: "Due date (single delivery)" },
  "lines.schedule": { label: "Schedule", hint: "Several delivery dates instead of one due date; they must add up to the ordered quantity." },
  "lines.schedule.quantity": { label: "Quantity" },
};
type Row = Record<string, unknown>;
const tabs = [
  { to: "/procurement/indents", label: "Indents" },
  { to: "/procurement/rfqs", label: "RFQs" },
  { to: "/procurement/purchase-orders", label: "Purchase orders" },
  { to: "/procurement/late", label: "Late deliveries" },
];

/* ---------------- Indents ---------------- */
const indentsPath = "/procurement/indents";
const indentPath = "/procurement/indents/{indent_id}";
const myIndentsPath = "/procurement/my-indents";
const indentsCrumb = { label: "Indents", to: indentsPath };
const myIndentsCrumb = { label: "My Indents", to: myIndentsPath };
const createIndent = { to: `${indentsPath}/new`, label: "New indent", permission: "indent.raise" };
const indentColumns = [
  { key: "indent_no", label: "Indent" }, { key: "indent_type", label: "Type" },
  { key: "unit_code", label: "Plant" }, { key: "requester_name", label: "Requested by" },
  { key: "needed_by" }, { key: "status" }, { key: "created_at", label: "Created" },
];
const indentLink = (r: Row) => `${indentsPath}/${r.indent_id}`;
const indentSubtitle = (r: Row) => `${r.indent_type} indent · ${r.unit_code} · by ${r.requester_name}`;
const submitIndent: ActionDef = {
  label: "Submit for approval", method: "POST", path: `${indentPath}/submit`, permission: "indent.raise", tone: "primary",
  when: isStatus("DRAFT"),
  confirm: "Submit this indent? It goes to the approvers set by the approval rules.",
};

const Indents = () => (
  <Tabbed title="Procurement" tabs={tabs}>
    <ListPage embedded mobileCards title="Indents" path={indentsPath} plantParam="unit_id" filters={["status", "indent_type", { name: "mine", kind: "bool", label: "Only mine" }]}
      columns={indentColumns} rowLink={indentLink} create={createIndent} />
  </Tabbed>
);

function MyIndents() {
  return <ListPage mobileCards title="My Indents" path={indentsPath} plantParam="unit_id" query={{ mine: true }}
    filters={["status", "indent_type"]} columns={indentColumns.filter((c) => c.key !== "requester_name")}
    rowLink={indentLink} create={createIndent} />;
}

function NewIndent() {
  const { hasModule } = useSession();
  const from = useListReturnState()?.listOrigin.pathname;
  const crumb = hasModule("procurement") && from !== myIndentsPath ? indentsCrumb : myIndentsCrumb;
  return <CreatePage title="New indent" subtitle="Save a draft, then submit it for approval from the indent."
    path={indentsPath} crumbs={[crumb]} then={indentLink}
    successMessage={(r) => r.indent_no ? `Indent ${r.indent_no} saved as a draft.` : "Indent saved as a draft."} />;
}

function OwnIndentDetail() {
  const { id } = useParams();
  const { me, scopeVersion } = useSession();
  const restore = useReturnToList();
  const crumbs = [{ ...myIndentsCrumb, to: restore(myIndentsPath) }];
  // This GET checks requester and plant on the server when the session lacks Procurement.
  const indent = useQuery({
    queryKey: ["own-indent", me.user_id, scopeVersion, id],
    queryFn: () => call<Schemas["IndentOut"]>("GET", indentPath, { params: { indent_id: id } }),
    retry: false,
  });
  if (indent.isPending) return <Spinner label="Loading indent" />;
  if (indent.isError) return <>
    <PageHeader title="Indent unavailable" crumbs={crumbs} />
    <ErrorAlert error={indent.error} onRetry={() => void indent.refetch()} />
  </>;
  const r = indent.data;
  return <>
    <PageHeader crumbs={crumbs}
      title={<span className="row">{r.indent_no}<StatusBadge status={r.status} /></span>}
      subtitle={indentSubtitle(r)}
      actions={<ActionButton action={submitIndent} record={r} />} />
    <IndentContents record={r} />
  </>;
}

function ProcurementIndentDetail() {
  const { id } = useParams();
  const { can } = useSession();
  const from = useListReturnState()?.listOrigin.pathname;
  // Only the requester (or an admin) changes an indent in the API; `mine` comes from the API's own filter.
  const mine = useMine("/procurement/indents", "indent_id", id);
  const owner = mine === true || can("admin");
  return (
  <DetailPage path={indentPath} idParam="indent_id" crumbs={[from === myIndentsPath ? myIndentsCrumb : indentsCrumb]}
    title={(r) => String(r.indent_no)} subtitle={indentSubtitle}
    actions={[
      { label: "Edit", method: "PUT", path: "/procurement/indents/{indent_id}", permission: "indent.raise", when: (r) => owner && r.status === "DRAFT", initial: (r) => r },
      { ...submitIndent, when: (r) => owner && r.status === "DRAFT" },
      { label: "Raise purchase order", method: "POST", path: "/procurement/purchase-orders/from-indents", permission: "po.create", tone: "primary", when: isStatus("APPROVED"),
        initial: (r) => ({ indent_ids: [r.indent_id], prices: ((r.lines as Row[]) ?? []).filter((l) => l.item_id).map((l) => ({ item_id: l.item_id })) }),
        then: (res) => `/procurement/purchase-orders/${res.po_id}` },
      { label: "Cancel indent", method: "POST", path: "/procurement/indents/{indent_id}/cancel", permission: "indent.raise", tone: "danger", when: (r) => owner && ["DRAFT", "APPROVED"].includes(String(r.status)), confirm: "Cancel this indent?" },
    ]}
    render={(r) => <IndentContents record={r} />} />
  );
}

function IndentContents({ record: r }: { record: Row }) {
  return <>
    {r.status === "PENDING_APPROVAL" && <Notice>Waiting for approval. A purchase order can be raised once it is approved.</Notice>}
    <Summary data={r} omit={["indent_no", "status"]} />
    <LinesCard title="Lines" rows={(r.lines as Row[]) ?? []} columns={["line_no", "item_code", "item_name", "requested_qty", "uom_code", "purpose", "capital_description", "capital_value"]} />
    {r.approval_id ? <Panel title="Approval" path="/approvals/{approval_id}" params={{ approval_id: String(r.approval_id) }} render={(d) => <ApprovalSteps data={d as Row} />} /> : null}
  </>;
}

function ApprovalSteps({ data }: { data: Row }) {
  return <LinesCard title={`Route · ${String(data.status).toLowerCase().replace(/_/g, " ")}`} rows={(data.steps as Row[]) ?? []} columns={["seq", "label", "role", "state", "decided_by", "decided_at", "note"]} />;
}

/* ---------------- RFQs ---------------- */
function RfqDue({ rfq }: { rfq: Row }) {
  const deadline = rfq.response_due_at as string | null | undefined;
  if (!deadline) return <span className="muted">—</span>;
  const overdue = rfq.status === "SENT" && Date.parse(deadline) < Date.now();
  return <>{dateTime(deadline)}{overdue && <span className="small"> · Past due</span>}</>;
}

const Rfqs = () => (
  <Tabbed title="Procurement" tabs={tabs}>
    <ListPage embedded mobileCards title="RFQs" path="/procurement/rfqs" plantParam="unit_id" filters={["status"]}
      columns={[{ key: "rfq_no", label: "RFQ" }, { key: "unit_code", label: "Plant" }, { key: "status" }, { key: "response_due_at", label: "Responses due", render: (r) => <RfqDue rfq={r} /> }, { key: "created_by_name", label: "Created by" }, { key: "created_at", label: "Created" }]}
      rowLink={(r) => `/procurement/rfqs/${r.rfq_id}`} create={{ to: "/procurement/rfqs/new", label: "New RFQ", permission: "po.create" }} />
  </Tabbed>
);
function RfqDetail() {
  return (
    <DetailPage path="/procurement/rfqs/{rfq_id}" idParam="rfq_id" crumbs={[{ label: "RFQs", to: "/procurement/rfqs" }]}
      title={(r) => String(r.rfq_no)} subtitle={(r) => `${r.unit_code} · by ${r.created_by_name}`}
      actions={[
        { label: "Edit", method: "PUT", path: "/procurement/rfqs/{rfq_id}", permission: "po.create", when: isStatus("DRAFT"), initial: (r) => r },
        { label: "Invite vendors", method: "POST", path: "/procurement/rfqs/{rfq_id}/vendors", permission: "po.create", when: isStatus("DRAFT", "SENT"),
          overrides: { vendor_ids: { lookupQuery: { vendor_status: "APPROVED" }, hint: "Only approved vendors can be invited." } } },
        { label: "Send to vendors", method: "POST", path: "/procurement/rfqs/{rfq_id}/send", permission: "po.create", tone: "primary", when: isStatus("DRAFT") },
        { label: "Record a quote", method: "POST", path: "/procurement/rfqs/{rfq_id}/quotes", permission: "po.create", when: isStatus("SENT"),
          overrides: (r) => ({
            vendor_id: { options: lineOptions(r.invitations, "vendor_id", (x) => `${x.vendor_code} · ${x.vendor_name}`) },
            rfq_line_id: { label: "RFQ line", options: lineOptions(r.lines, "rfq_line_id", (x) => `${x.line_no}. ${x.item_code} · ${qty(x.quantity as string, x.uom_code as string)}`) },
          }),
          initial: (r) => ({ lines: ((r.lines as Row[]) ?? []).map((l) => ({ rfq_line_id: l.rfq_line_id, quoted_qty: l.quantity })) }) },
        { label: "Award", method: "POST", path: "/procurement/rfqs/{rfq_id}/award", permission: "po.create", tone: "primary", when: isStatus("SENT"),
          overrides: (r) => ({ vendor_id: { options: lineOptions(((r.invitations as Row[]) ?? []).filter((i) => Number(i.quotes_received) > 0), "vendor_id", (x) => `${x.vendor_code} · ${x.vendor_name}`) } }),
          then: (res) => (res.po_id ? `/procurement/purchase-orders/${res.po_id}` : undefined) },
        { label: "Cancel RFQ", method: "POST", path: "/procurement/rfqs/{rfq_id}/cancel", permission: "po.create", tone: "danger", when: isStatus("DRAFT", "SENT"), confirm: "Cancel this RFQ?" },
      ]}
      render={(r) => (
        <>
          <Summary data={r} />
          <LinesCard title="Lines" rows={(r.lines as Row[]) ?? []} columns={["line_no", "item_code", "item_name", "quantity", "uom_code", "required_by"]} />
          <LinesCard title="Invited vendors" rows={(r.invitations as Row[]) ?? []} columns={["vendor_code", "vendor_name", "response_status", "invited_at", "quotes_received"]} />
          {r.status !== "DRAFT" && <RfqComparison id={String(r.rfq_id)} />}
        </>
      )} />
  );
}

/* ---------------- Purchase orders ---------------- */
const poDetailPath = "/procurement/purchase-orders/{po_id}";
const receivableStatuses = ["OPEN", "PARTIALLY_RECEIVED"];

function Pos() {
  const canOpen = useCanOpen();
  return <Tabbed title="Procurement" tabs={tabs}>
    <ListPage embedded mobileCards title="Purchase orders" path="/procurement/purchase-orders" plantParam="unit_id" filters={["status", "vendor_id"]}
      columns={[
        { key: "po_no", label: "PO" }, { key: "vendor_name", label: "Vendor" }, { key: "unit_code", label: "Plant" },
        { key: "status" }, { key: "approval_id", label: "Approval", render: (r) => {
          if (!r.approval_id) return "—";
          const to = `/approvals/${r.approval_id}`;
          return canOpen(to) ? <Link to={to} aria-label={`Open approval for ${r.po_no}`}>Open approval</Link> : "Recorded";
        } },
        { key: "rfq_no", label: "RFQ" }, { key: "created_by_name", label: "Created by" }, { key: "created_at", label: "Created" },
      ]}
      rowLink={(r) => `/procurement/purchase-orders/${r.po_id}`} create={{ to: "/procurement/purchase-orders/new", label: "New purchase order", permission: "po.create" }} />
  </Tabbed>;
}

/**
 * Receive goods against a PO (FE-P1-012): shows ordered, received, pending and the most the
 * company tolerance allows for each line; only lines with a quantity are sent.
 */
type ReceivingLine = { po_line_id: string; line_no: number; item_code: string; ordered_qty: string; received_qty: string; pending_qty: string; max_receivable_qty: string };
export type ReceiptDraft = { supplier_dc_no: string; received_at: string; store_id: string; lines: Record<string, { qty: string; lot: string }> };

export function receiptBody(poId: string, d: ReceiptDraft, lines: ReceivingLine[]): { body: Row | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!d.supplier_dc_no.trim()) errors.supplier_dc_no = "Enter the supplier's delivery challan number.";
  if (!d.store_id) errors.store_id = "Choose the store the goods go into.";
  const chosen = lines.filter((l) => (d.lines[l.po_line_id]?.qty ?? "").trim() !== "");
  if (chosen.length === 0) errors.lines = "Enter a quantity on at least one line.";
  for (const l of chosen) {
    const q = milli(d.lines[l.po_line_id].qty);
    const max = milli(l.max_receivable_qty);
    if (q === null || q <= 0n) errors[`line.${l.po_line_id}`] = "Enter a quantity above 0 (up to 3 decimals).";
    else if (max !== null && q > max) errors[`line.${l.po_line_id}`] = `At most ${l.max_receivable_qty} (pending ${l.pending_qty} plus tolerance).`;
  }
  if (Object.keys(errors).length) return { body: null, errors };
  return {
    errors,
    body: {
      po_id: poId,
      supplier_dc_no: d.supplier_dc_no.trim(),
      ...(d.received_at ? { received_at: fromLocalInput(d.received_at) } : {}),
      lines: chosen.map((l) => ({
        po_line_id: l.po_line_id, store_id: d.store_id, received_qty: d.lines[l.po_line_id].qty.trim(),
        ...(d.lines[l.po_line_id].lot.trim() ? { supplier_lot_no: d.lines[l.po_line_id].lot.trim() } : {}),
      })),
    },
  };
}

function ReceiveGoods({ po }: { po: Row }) {
  const { can } = useSession();
  const openAfterSave = useOpenAfterSave();
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ReceiptDraft>({ supplier_dc_no: "", received_at: "", store_id: "", lines: {} });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const formRef = useRef<HTMLFormElement>(null);
  const dirty = !!(draft.supplier_dc_no || draft.received_at || draft.store_id || Object.values(draft.lines).some((line) => line.qty || line.lot));
  const { markClean, confirmDiscard } = useDraft(formRef, open && dirty);
  const poId = String(po.po_id);
  const receiving = useQuery({ queryKey: ["receiving", poId], queryFn: () => call<ReceivingLine[]>("GET", "/procurement/purchase-orders/{po_id}/receiving", { params: { po_id: poId } }), enabled: open });
  const post = useMutation({
    mutationFn: (body: Row) => call<Row>("POST", "/inventory/grns", { body }),
    onSuccess: (r) => {
      markClean();
      setOpen(false);
      toast(r.grn_no ? `${r.grn_no} recorded. The lots wait for QA.` : "Goods received. The lots wait for QA.");
      void qc.invalidateQueries();
      openAfterSave(`/inventory/grns/${r.grn_id}`, "stay");
    },
  });
  const refresh = useMutation({
    mutationFn: async () => {
      const [current] = await Promise.all([
        call<Pick<Schemas["PoOut"], "status">>("GET", poDetailPath, { params: { po_id: poId } }),
        receiving.refetch({ throwOnError: true }),
      ]);
      return current.status;
    },
    onSuccess: () => {
      setErrors({});
      post.reset();
    },
  });
  const receivable = receivableStatuses.includes(String(po.status))
    && (refresh.data === undefined || receivableStatuses.includes(refresh.data));
  if (!can("grn.post") || (!receivable && !open)) return null;
  const lines = receiving.data ?? [];
  const conflict = post.error instanceof ApiError && post.error.status === 409;
  const refreshing = receiving.isFetching || refresh.isPending;
  const blocked = !receivable || post.isPending || conflict || refreshing || receiving.isError;
  const setLine = (id: string, k: "qty" | "lot", v: string) => setDraft({ ...draft, lines: { ...draft.lines, [id]: { qty: draft.lines[id]?.qty ?? "", lot: draft.lines[id]?.lot ?? "", [k]: v } } });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (blocked) return;
    const { body, errors: errs } = receiptBody(poId, draft, lines);
    setErrors(errs);
    if (body) post.mutate(body);
  };
  return (
    <>
      {receivable && <button type="button" className="btn btn-primary" onClick={() => {
        post.reset();
        refresh.reset();
        setErrors({});
        setDraft({ supplier_dc_no: "", received_at: "", store_id: "", lines: {} });
        setOpen(true);
      }}>Receive goods</button>}
      <Dialog open={open} title={`Goods receipt for ${po.po_no}`} onClose={() => setOpen(false)}>
        {receiving.isPending ? <Spinner /> : receiving.isError ? <ErrorAlert error={receiving.error}
          onRetry={() => { if (conflict) refresh.mutate(); else void receiving.refetch(); }} /> : (
          <form ref={formRef} className="stack" onSubmit={submit} noValidate>
            <ErrorAlert error={post.error} />
            <ErrorAlert error={refresh.error} />
            {!receivable && <Notice tone="warn">This purchase order can no longer receive goods.</Notice>}
            {conflict && <div>
              <p className="small">Refresh the order status and receiving quantities, then review your draft.</p>
              <button type="button" className="btn" disabled={refreshing} onClick={() => refresh.mutate()}>
                {refreshing ? "Refreshing…" : "Refresh receiving quantities"}
              </button>
            </div>}
            <p className="small muted" style={{ margin: 0 }}>Plant: <span className="strong">{String(po.unit_code)}</span> · Vendor: {String(po.vendor_name)}</p>
            <div className="form">
              <Field label="Supplier DC number *" error={errors.supplier_dc_no}><input className="input" value={draft.supplier_dc_no} maxLength={60} onChange={(e) => setDraft({ ...draft, supplier_dc_no: e.target.value })} /></Field>
              <Field label="Received at" hint="Leave empty for now."><input className="input" type="datetime-local" value={draft.received_at} onChange={(e) => setDraft({ ...draft, received_at: e.target.value })} /></Field>
              <div className="field">
                <label className="label" htmlFor="grn-store">Into store *</label>
                <RefPicker id="grn-store" name="store_id" value={draft.store_id} onChange={(v) => setDraft({ ...draft, store_id: v })} lookupQuery={{ unit_id: po.unit_id }} invalid={!!errors.store_id} />
                {errors.store_id && <span className="error" role="alert">{errors.store_id}</span>}
              </div>
            </div>
            <div className="table-wrap" tabIndex={0} aria-label="Lines to receive">
              <table className="table">
                <thead><tr><th>Line</th><th className="num">Ordered</th><th className="num">Received</th><th className="num">Pending</th><th className="num">Most allowed</th><th>Receive now</th><th>Supplier lot</th></tr></thead>
                <tbody>{lines.map((l) => (
                  <tr key={l.po_line_id}>
                    <td>{l.line_no}. {l.item_code}</td>
                    <td className="num">{qty(l.ordered_qty)}</td><td className="num">{qty(l.received_qty)}</td><td className="num">{qty(l.pending_qty)}</td><td className="num">{qty(l.max_receivable_qty)}</td>
                    <td style={{ minWidth: 120 }}>
                      <input className="input num" inputMode="decimal" aria-label={`Receive now, line ${l.line_no} ${l.item_code}`} disabled={compareDecimals(l.max_receivable_qty, 0) !== 1 && !draft.lines[l.po_line_id]?.qty}
                        aria-invalid={!!errors[`line.${l.po_line_id}`] || undefined} value={draft.lines[l.po_line_id]?.qty ?? ""} onChange={(e) => setLine(l.po_line_id, "qty", e.target.value)} />
                      {errors[`line.${l.po_line_id}`] && <span className="error small" role="alert">{errors[`line.${l.po_line_id}`]}</span>}
                    </td>
                    <td style={{ minWidth: 120 }}><input className="input" maxLength={60} aria-label={`Supplier lot, line ${l.line_no}`} value={draft.lines[l.po_line_id]?.lot ?? ""} onChange={(e) => setLine(l.po_line_id, "lot", e.target.value)} /></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {errors.lines && <span className="error" role="alert">{errors.lines}</span>}
            <p className="small muted" style={{ margin: 0 }}>Leave a line empty to receive nothing on it. Received lots go on QA hold until Quality releases them.</p>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => { if (confirmDiscard()) setOpen(false); }}>Cancel</button>
              <button className="btn btn-primary" disabled={blocked}>{post.isPending ? "Saving…" : "Record receipt"}</button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}

function PoDetail() {
  const { hasModule, scopeVersion } = useSession();
  const canOpen = useCanOpen();
  return (
    <DetailPage path={poDetailPath} idParam="po_id" crumbs={[{ label: "Purchase orders", to: "/procurement/purchase-orders" }]}
      title={(r) => String(r.po_no)} subtitle={(r) => `${r.vendor_name} · ${r.unit_code} · created by ${r.created_by_name}`}
      actions={[
        // Draft only: approved orders stay read-only (no amendment API). Schedules come back as `scheduled_qty`
        // and are sent as `quantity`, so every delivery date survives an edit (FE-P1-002).
        { label: "Edit", method: "PUT", path: "/procurement/purchase-orders/{po_id}", permission: "po.create", when: isStatus("DRAFT"),
          initial: (r) => ({ payment_term_id: r.payment_term_id, lines: ((r.lines as Row[]) ?? []).map(poLineForEdit) }),
          overrides: poOverrides, check: (body) => checkPoDeliveries(body) },
        { label: "Submit for approval", method: "POST", path: "/procurement/purchase-orders/{po_id}/submit", permission: "po.create", tone: "primary", when: isStatus("DRAFT") },
        { label: "Close", method: "POST", path: "/procurement/purchase-orders/{po_id}/close", permission: "po.create", when: isStatus("PARTIALLY_RECEIVED", "RECEIVED"), confirm: "Close this order? Nothing more can be received against it." },
        { label: "Cancel", method: "POST", path: "/procurement/purchase-orders/{po_id}/cancel", permission: "po.create", tone: "danger", when: isStatus("DRAFT", "OPEN"), confirm: "Cancel this purchase order?" },
      ]}
      render={(r) => (
        <>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            {r.approval_id && canOpen(`/approvals/${r.approval_id}`) ? <Link className="btn" to={`/approvals/${r.approval_id}`}>Open approval</Link> : null}
            <ReceiveGoods key={`${r.po_id}/${scopeVersion}`} po={r} />
          </div>
          <Summary data={r} omit={["net_total", "gst_total", "gross_total", "indents", "rfq_no"]} />
          <PoTotals record={r} />
          <PoSources record={r} />
          <LinesCard title="Lines" rows={(r.lines as Row[]) ?? []} columns={["line_no", "item_code", "item_name", "ordered_qty", "received_qty", "uom_code", "unit_price", "tax_code", "net", "gst", "gross"]} />
          <LinesCard title="Delivery schedule" rows={((r.lines as Row[]) ?? []).flatMap((l) => ((l.schedule as Row[]) ?? []).map((sc) => ({ line_no: l.line_no, item_code: l.item_code, ...sc })))} columns={["line_no", "item_code", "due_date", "scheduled_qty", "received_qty"]} />
          {["OPEN", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"].includes(String(r.status)) && (
            <Panel title="Receiving" path="/procurement/purchase-orders/{po_id}/receiving" params={{ po_id: String(r.po_id) }}
              columns={["line_no", "item_code", "ordered_qty", "received_qty", "pending_qty", "max_receivable_qty"]} />
          )}
          {hasModule("inventory") && <Panel title="Goods receipts" path="/inventory/grns" query={{ po_id: r.po_id }} columns={["grn_no", "supplier_dc_no", "received_at", "status"]} rowLink={(x) => `/inventory/grns/${x.grn_id}`}
            moreTo={`/inventory/grns?po_id=${encodeURIComponent(String(r.po_id))}`} notFound="Nothing received yet." />}
          <Panel title="History" path="/procurement/purchase-orders/{po_id}/history" params={{ po_id: String(r.po_id) }} />
        </>
      )} />
  );
}

function PoTotals({ record }: { record: Row }) {
  const currency = typeof record.currency_code === "string" ? record.currency_code : "";
  const totals = [
    { label: "Net", amount: record.net_total },
    { label: "GST", amount: record.gst_total },
    { label: "Gross", amount: record.gross_total },
  ];
  if (totals.every(({ amount }) => amount == null)) return null;
  return <Card title="Order totals">
    <dl className="facts">
      {totals.map(({ label, amount }) => <div key={label}>
        <dt>{label}</dt>
        <dd>{amount == null ? "—" : [currency, money(String(amount), { symbol: false })].filter(Boolean).join(" ")}</dd>
      </div>)}
    </dl>
  </Card>;
}

function PoSources({ record }: { record: Row }) {
  const canOpen = useCanOpen();
  const indents = (record.indents as Row[] | undefined) ?? [];
  const rfqTo = record.rfq_id ? `/procurement/rfqs/${record.rfq_id}` : "";
  if (!record.rfq_no && indents.length === 0) return null;
  return <Card title="Source documents">
    <dl className="facts">
      {typeof record.rfq_no === "string" && <div>
        <dt>RFQ</dt>
        <dd>{rfqTo && canOpen(rfqTo) ? <Link to={rfqTo}>{record.rfq_no}</Link> : record.rfq_no}</dd>
      </div>}
      {indents.length > 0 && <div>
        <dt>Indents</dt>
        <dd><ul>
          {indents.map((indent) => {
            const to = indentLink(indent);
            return <li key={String(indent.indent_id)}>
              {canOpen(to) ? <Link to={to}>{String(indent.indent_no)}</Link> : String(indent.indent_no)}
            </li>;
          })}
        </ul></dd>
      </div>}
    </dl>
  </Card>;
}

const Late = () => (
  <Tabbed title="Procurement" tabs={tabs}>
    <Panel title="Late supplier deliveries" path="/procurement/purchase-orders/late-lines" notFound="No late deliveries."
      columns={["po_no", "vendor_name", "item_code", "due_date", "days_late", "pending_qty"]} rowLink={(r) => `/procurement/purchase-orders/${r.po_id}`} />
  </Tabbed>
);

export function ProcurementModule() {
  const { hasModule } = useSession();
  return (
    <Routes>
      <Route index element={<Indents />} />
      <Route path="indents" element={<Indents />} />
      <Route path="my-indents" element={<MyIndents />} />
      <Route path="indents/new" element={<NewIndent />} />
      <Route path="indents/:id" element={hasModule("procurement") ? <ProcurementIndentDetail /> : <OwnIndentDetail />} />
      <Route path="rfqs" element={<Rfqs />} />
      <Route path="rfqs/new" element={<CreatePage title="New RFQ" path="/procurement/rfqs" crumbs={[{ label: "RFQs", to: "/procurement/rfqs" }]} then={(r) => `/procurement/rfqs/${r.rfq_id}`}
        overrides={{ vendor_ids: { lookupQuery: { vendor_status: "APPROVED" } } }} />} />
      <Route path="rfqs/:id" element={<RfqDetail />} />
      <Route path="purchase-orders" element={<Pos />} />
      <Route path="purchase-orders/new" element={<CreatePage title="New purchase order" subtitle="Only approved vendors. Every line needs a tax code. Give each line one due date, or a schedule of up to 24 dates that adds up to the ordered quantity." path="/procurement/purchase-orders" crumbs={[{ label: "Purchase orders", to: "/procurement/purchase-orders" }]} then={(r) => `/procurement/purchase-orders/${r.po_id}`}
        overrides={{ vendor_id: { lookupQuery: { vendor_status: "APPROVED" } }, ...poOverrides }} check={(body) => checkPoDeliveries(body)} />} />
      <Route path="purchase-orders/:id" element={<PoDetail />} />
      <Route path="late" element={<Late />} />
    </Routes>
  );
}
