import { useState } from "react";
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { landingPath } from "../app/routeAccess";
import { useCanOpen, useSession } from "../app/session";
import type { components } from "../api/schema";
import { Card, EmptyState, ErrorAlert, Notice, PageHeader, useToast } from "../components/ui";
import { AutoTable } from "../kit/AutoView";
import { call } from "../kit/http";
import { ActionButton, CreatePage, DetailPage, ListPage, QueryView, ScopeNote, useOpenAfterSave, useRecord } from "../kit/Resource";
import { SchemaForm } from "../kit/SchemaForm";
import { dateTime, qty } from "../lib/format";
import { useReturnToList } from "../lib/listOrigin";
import { LinesCard, ObjectView, Panel, Summary, Tabbed, holdAction, isStatus, ncrAction } from "./common";
import { CountDetail } from "./inventory-count-sheet";
import { StockLotTrace } from "./inventory-stock-trace";
import { decimalUnits } from "./finance-decimals";

type Row = Record<string, unknown>;
const tabs = [
  { to: "/inventory/stock", label: "Stock" },
  { to: "/inventory/grns", label: "Goods receipts" },
  { to: "/inventory/issues", label: "Issues" },
  { to: "/inventory/transfers", label: "Transfers" },
  { to: "/inventory/counts", label: "Counts" },
  { to: "/inventory/reservations", label: "Reservations" },
  { to: "/inventory/reports", label: "Valuation & alerts" },
];
const T = ({ children }: { children: React.ReactNode }) => <Tabbed title="Inventory" tabs={tabs}>{children}</Tabbed>;

const Stock = () => (
  <T>
    <ListPage embedded mobileCards title="Stock" path="/inventory/stock" plantParam="unit_id" filters={["item_id", "store_id", "lot_status", { name: "in_stock_only", kind: "bool", label: "In stock only" }]}
      columns={[{ key: "lot_no", label: "Lot" }, { key: "item_code", label: "Item" }, { key: "item_name", label: "Name" }, { key: "store_code", label: "Store" }, { key: "lot_status", label: "Status" },
        { key: "on_hand", num: true, render: (r) => qty(r.on_hand as string, r.uom_code as string) }, { key: "reserved", num: true, render: (r) => qty(r.reserved as string) },
        { key: "available", num: true, render: (r) => qty(r.available as string) }, { key: "expiry_at", label: "Expiry" }]}
      rowLink={(r) => `/inventory/lots/${r.lot_id}`}
      actions={<ActionButton action={{ label: "Reserve stock", method: "POST", path: "/inventory/reservations", permission: "inv.issue" }} record={{}} />} />
  </T>
);
const LotDetail = () => (
  <DetailPage path="/inventory/lots/{lot_id}" idParam="lot_id" crumbs={[{ label: "Stock", to: "/inventory/stock" }]}
    title={(r) => String(r.lot_no)} status={(r) => String(r.lot_status)} subtitle={(r) => `${r.item_code} · ${r.item_name} · ${r.store_code}`}
    actions={[
      // The API moves AVAILABLE <-> QUARANTINE only, and only for qa.approve (FE-P1-010).
      { label: "Quarantine", method: "POST", path: "/inventory/lots/{lot_id}/quarantine", permission: "qa.approve", tone: "danger", when: (r) => r.lot_status === "AVAILABLE",
        title: "Quarantine this lot", overrides: { reason: { hint: "Why the lot must not be used; kept in the audit log." } } },
      { label: "Release from quarantine", method: "POST", path: "/inventory/lots/{lot_id}/unquarantine", permission: "qa.approve", when: (r) => r.lot_status === "QUARANTINE",
        title: "Release this lot for use" },
      holdAction("STOCK_LOT", "lot_id", (r) => r.lot_status === "AVAILABLE"),
      ncrAction("STOCK_LOT", "lot_id"),
    ]}
    render={(r) => (
      <>
        <Summary data={r} />
        <Panel title="Lot trace" path="/inventory/lots/{lot_id}/trace" params={{ lot_id: String(r.lot_id) }}
          render={(d) => <StockLotTrace trace={d as components["schemas"]["Trace"]} />} />
      </>
    )} />
);

export function TraceView({ data }: { data: Row }) {
  return <ObjectView data={data} />;
}

/* ---------------- GRNs ---------------- */
function Grns() {
  const { can } = useSession();
  const canOpen = useCanOpen();
  const [params] = useSearchParams();
  const orderId = params.get("po_id");
  const orders = "/procurement/purchase-orders";
  return <T>
    <ListPage embedded mobileCards title="Goods receipts" path="/inventory/grns" filters={["po_id", "status"]}
      columns={[{ key: "grn_no", label: "GRN" }, { key: "po_no", label: "PO" }, { key: "vendor_code", label: "Vendor" }, { key: "unit_code", label: "Plant" }, { key: "supplier_dc_no", label: "Supplier DC" }, { key: "received_at", label: "Received" }, { key: "status" }]}
      rowLink={(r) => `/inventory/grns/${r.grn_id}`}
      actions={can("grn.post") && canOpen(orders) ? <>
        {orderId && <Link className="btn btn-primary" to={`${orders}/${encodeURIComponent(orderId)}`}>Open selected purchase order</Link>}
        <Link className="btn" to={`${orders}?status=OPEN`}>Open purchase orders</Link>
        <Link className="btn" to={`${orders}?status=PARTIALLY_RECEIVED`}>Partially received purchase orders</Link>
      </> : undefined}
      empty="No goods receipts. Receive goods from an open purchase order." />
  </T>;
}
function GrnDetail() {
  const { can } = useSession();
  const canOpen = useCanOpen();
  // The bill needs the vendor and PO prices: read the purchase order this receipt belongs to.
  const { id } = useParams();
  const grn = useRecord("/inventory/grns/{grn_id}", "grn_id", id);
  const billable = ((grn.data?.lines as Row[]) ?? []).filter((line) => line.inspected && (decimalUnits(line.accepted_qty, 3) ?? 0n) > 0n);
  const orderId = grn.data?.po_id as string | undefined;
  const canLoadOrder = orderId && can("fin.bill") && billable.length > 0 && canOpen(`/procurement/purchase-orders/${orderId}`);
  const po = useRecord("/procurement/purchase-orders/{po_id}", "po_id", canLoadOrder ? orderId : undefined);
  const poLines = Object.fromEntries((((po.data?.lines as Row[]) ?? [])).map((l) => [String(l.po_line_id), l]));
  return (
  <DetailPage path="/inventory/grns/{grn_id}" idParam="grn_id" crumbs={[{ label: "Goods receipts", to: "/inventory/grns" }]}
    title={(r) => String(r.grn_no)} subtitle={(r) => `${r.po_no} · ${r.vendor_code} · DC ${r.supplier_dc_no}`}
    actions={[{
      label: "Enter supplier bill", method: "POST", path: "/finance/bills", permission: "fin.bill", tone: "primary",
      title: "Supplier bill for this receipt (matched against the PO and this GRN)",
      overrides: { unit_id: { hidden: true }, vendor_id: { hidden: true }, po_line_id: { hidden: true }, grn_line_id: { hidden: true }, item_id: { hidden: true }, expense_account_id: { hidden: true },
        unit_rate: { label: "Rate on supplier invoice" } },
      when: () => billable.length > 0 && !!po.data,
      initial: (r) => ({ unit_id: r.unit_id, vendor_id: po.data?.vendor_id, lines: billable.map((l) => ({
        description: `${l.item_code} · ${r.grn_no}`, po_line_id: l.po_line_id, grn_line_id: l.grn_line_id, item_id: l.item_id, quantity: l.accepted_qty,
        unit_rate: poLines[String(l.po_line_id)]?.unit_price, tax_code_id: poLines[String(l.po_line_id)]?.tax_code_id })) }),
      then: (res) => `/finance/bills/${res.bill_id}`,
    }]}
    render={(r, refetch) => (
      <>
        <GrnQaNotice grn={r} />
        {r.po_id && canOpen(`/procurement/purchase-orders/${r.po_id}`) ? (
          <div><Link className="btn btn-sm" to={`/procurement/purchase-orders/${r.po_id}`}>Open purchase order {String(r.po_no ?? "")}</Link></div>
        ) : null}
        <Summary data={r} />
        <GrnInspectionLines lines={(r.lines as components["schemas"]["GrnLineOut"][]) ?? []} refetch={refetch} />
      </>
    )} />
  );
}

function GrnInspectionLines({ lines, refetch }: { lines: components["schemas"]["GrnLineOut"][]; refetch: () => void }) {
  const canOpen = useCanOpen();
  return <Card title="Incoming quality" bodyless>
    <AutoTable label="Incoming quality" rows={lines.map((line) => ({
      ...line, lot_id: canOpen(`/inventory/lots/${line.lot_id}`) ? line.lot_id : undefined,
      disposition: !line.inspected ? "Awaiting QA" : decimalUnits(line.accepted_qty, 3) === 0n ? "Rejected"
        : decimalUnits(line.rejected_qty, 3) === 0n ? "Accepted" : "Partially accepted",
      accepted_qty: line.inspected ? line.accepted_qty : null, rejected_qty: line.inspected ? line.rejected_qty : null,
    }))}
      columns={["item_code", "store_code", "lot_no", "lot_status", "disposition", "received_qty", "accepted_qty", "rejected_qty", "expiry_at"]}
      empty="No receipt lines."
      rowActions={(line) => <>
        <ActionButton record={line} onDone={refetch} action={{
          label: "QA release", method: "POST", path: "/inventory/grn-lines/{grn_line_id}/inspect", permission: "qa.approve", tone: "primary",
          when: (r) => !r.inspected, initial: (r) => ({ accepted_qty: r.received_qty }), title: "Inspect received lot",
          overrides: { accepted_qty: { hint: "Enter 0 to reject all, or enter the accepted quantity. The remainder becomes a purchase return." } },
        }} />
        <ActionButton record={line} onDone={refetch} action={ncrAction("GRN_LINE", "grn_line_id")} />
      </>} />
  </Card>;
}

/** After a receipt: what waits for Quality and where QA continues (FE-P1-012). */
function GrnQaNotice({ grn }: { grn: Row }) {
  const { can, hasModule } = useSession();
  const waiting = ((grn.lines as Row[]) ?? []).filter((l) => !l.inspected);
  if (!waiting.length) return <Notice tone="ok">Every line has been through QA.</Notice>;
  return (
    <Notice tone="warn">
      {waiting.length} {waiting.length === 1 ? "line is" : "lines are"} on QA hold ({waiting.map((l) => `${l.item_code} lot ${l.lot_no ?? "—"}`).join(", ")}) and cannot be used until released.
      {can("qa.approve") ? " Use QA release on each line below: accept, accept part (the rest becomes a purchase return) or reject." : " Quality will release them."}
      {hasModule("quality") && <> <Link to="/quality/queue">Open the QA queue</Link></>}
    </Notice>
  );
}

/* ---------------- Issues ---------------- */
const Issues = () => (
  <T>
    <ListPage embedded mobileCards title="Issues" path="/inventory/issues" filters={["store_id"]}
      columns={[{ key: "issue_no", label: "Issue" }, { key: "store_code", label: "Store" }, { key: "purpose" }, { key: "reference" }, { key: "issued_at", label: "Issued" }, { key: "issued_by_name", label: "By" }]}
      rowLink={(r) => `/inventory/issues/${r.issue_id}`} create={{ to: "/inventory/issues/new", label: "Issue material", permission: "inv.issue" }} />
  </T>
);
const IssueDetail = () => (
  <DetailPage path="/inventory/issues/{issue_id}" idParam="issue_id" crumbs={[{ label: "Issues", to: "/inventory/issues" }]} title={(r) => String(r.issue_no)} subtitle={(r) => `${r.store_code} · ${r.purpose ?? ""}`}
    tableColumns={{ lines: ["lot_no", "item_code", "quantity", "cost"] }} />
);
type Plan = { store_id: string; rule: string; can_issue: boolean; lines: { item_id: string; item_code: string; requested: string; shortfall: string; picks: Row[]; blocked: Row[] }[] };

/** The part of an issue draft that decides which lots are picked (FE-P1-009). */
export function planInput(body: Row | null): { store_id: string; lines: { item_id: string; quantity: string }[] } | null {
  if (!body?.store_id || !Array.isArray(body.lines) || body.lines.length === 0) return null;
  const lines = (body.lines as Row[]).map((l) => ({ item_id: String(l.item_id ?? ""), quantity: String(l.quantity ?? "") }));
  if (lines.some((l) => !l.item_id || !l.quantity)) return null;
  return { store_id: String(body.store_id), lines };
}

/**
 * One draft for preview and post (FE-P0-002, FE-P1-009): the lot plan lives in this page's state
 * only, is tied to the exact store/items/quantities it was made for, and is dropped on any edit,
 * on a plant change and on sign-out. Issuing is offered only for a current plan with no shortfall.
 */
function NewIssue() {
  const { scopeVersion, me, hasModule, can } = useSession();
  const canOpen = useCanOpen();
  const navigate = useNavigate();
  const restore = useReturnToList();
  const openAfterSave = useOpenAfterSave();
  const toast = useToast();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Row | null>(null);
  const [plan, setPlan] = useState<{ key: string; data: Plan } | null>(null);
  const input = planInput(draft);
  const key = input ? JSON.stringify([scopeVersion, input]) : null;
  const current = plan && plan.key === key ? plan.data : null;
  const stale = !!plan && plan.key !== key;
  const preview = useMutation({
    mutationFn: (i: NonNullable<typeof input>) => call<Plan>("POST", "/inventory/issues/plan", { body: i }),
    onSuccess: (data, i) => setPlan({ key: JSON.stringify([scopeVersion, i]), data }),
  });
  const post = useMutation({
    mutationFn: (body: Row) => call<Row>("POST", "/inventory/issues", { body }),
  });
  const blocked = !input ? "Choose the store and fill every line, then preview the lots."
    : !current ? (stale ? "The draft changed after the preview. Preview again before issuing." : "Preview which lots will be used before issuing.")
    : !current.can_issue ? "Stock is short on at least one line, so nothing can be issued." : null;
  return (
    <>
      <PageHeader crumbs={[...(canOpen("/inventory/issues") ? [{ label: "Issues", to: "/inventory/issues" }] : []), { label: "Issue material" }]} title="Issue material"
        subtitle="Lots are picked first-expiry-first (or first-in-first-out, per company setting). If stock is short, nothing is issued." />
      <Card>
        <SchemaForm method="POST" path="/inventory/issues" submitLabel="Issue material" busy={post.isPending} error={post.error}
          onValuesChange={(_, body) => setDraft(body)} blockedReason={blocked}
          onCancel={() => navigate(canOpen("/inventory/issues") ? restore("/inventory/issues") : landingPath(me.role, hasModule, can))}
          onSubmit={async (body) => {
            const r = await post.mutateAsync(body);
            return () => {
              setPlan(null);
              toast("Material issued");
              void qc.invalidateQueries();
              openAfterSave(`/inventory/issues/${r.issue_id}`);
            };
          }}
          extra={
            <div className="stack">
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn" disabled={!input || preview.isPending} onClick={() => input && preview.mutate(input)}>
                  {preview.isPending ? "Working out the lots…" : current ? "Preview again" : "Preview which lots will be used"}
                </button>
                {stale && <span className="small" role="status" style={{ color: "var(--warn)" }}>The draft changed; the earlier preview no longer applies.</span>}
              </div>
              <ErrorAlert error={preview.error} />
              {current && <PlanResult plan={current} />}
            </div>
          } />
      </Card>
    </>
  );
}

export function PlanResult({ plan }: { plan: Plan }) {
  return (
    <div className="stack" aria-live="polite">
      <Notice tone={plan.can_issue ? "ok" : "warn"}>
        {plan.can_issue ? `Everything is available (rule: ${plan.rule}).` : `Stock is short (rule: ${plan.rule}). Nothing will be issued until every line is covered.`}
      </Notice>
      {plan.lines.map((l) => (
        <Card key={l.item_id} title={`${l.item_code} · requested ${qty(l.requested)}`} bodyless>
          <AutoTable rows={l.picks} columns={["lot_no", "expiry_at", "received_at", "quantity"]} empty="No lot can be used." />
          {Number(l.shortfall) > 0 && <div className="card-body"><span className="strong" style={{ color: "var(--bad)" }}>Short by {qty(l.shortfall)}</span></div>}
          {l.blocked.length > 0 && (
            <div className="card-body stack" style={{ gap: 4 }}>
              <span className="small strong">Not used (expired or held):</span>
              <AutoTable rows={l.blocked} columns={["lot_no", "expiry_at", "quantity", "reason"]} />
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

/* ---------------- Transfers ---------------- */
const Transfers = () => (
  <T>
    <ListPage embedded mobileCards title="Transfers" path="/inventory/transfers" filters={["status", { name: "store_id", label: "From or to store" }]}
      columns={[{ key: "transfer_no", label: "Transfer" }, { key: "from_store_code", label: "From" }, { key: "to_store_code", label: "To" }, { key: "status" }, { key: "dispatched_at", label: "Dispatched" }, { key: "received_at", label: "Received" }]}
      rowLink={(r) => `/inventory/transfers/${r.transfer_id}`} create={{ to: "/inventory/transfers/new", label: "New transfer", permission: "inv.transfer" }} />
  </T>
);
function TransferDetail() {
  const canOpen = useCanOpen();
  const { plants } = useSession();
  const plant = (id: unknown) => plants.find((p) => p.unit_id === id)?.code;
  return <DetailPage path="/inventory/transfers/{transfer_id}" idParam="transfer_id" crumbs={[{ label: "Transfers", to: "/inventory/transfers" }]}
    title={(r) => String(r.transfer_no)} subtitle={(r) => `${r.from_store_code} → ${r.to_store_code}`}
    actions={[
      { label: "Dispatch", method: "POST", path: "/inventory/transfers/{transfer_id}/dispatch", permission: "inv.transfer", tone: "primary", when: isStatus("DRAFT"), confirm: "Dispatch? Stock leaves the source store now." },
      { label: "Receive", method: "POST", path: "/inventory/transfers/{transfer_id}/receive", permission: "inv.transfer", tone: "primary", when: isStatus("DISPATCHED"), confirm: "Receive everything into the destination store?" },
      { label: "Cancel", method: "POST", path: "/inventory/transfers/{transfer_id}/cancel", permission: "inv.transfer", tone: "danger", when: isStatus("DRAFT"), confirm: "Cancel this transfer?" },
    ]}
    render={(r) => <>
      <Summary data={{ ...r, from_plant: plant(r.from_unit_id), to_plant: plant(r.to_unit_id) }} omit={["dispatched_at", "received_at", "lines"]} />
      {r.from_unit_id && r.to_unit_id && r.from_unit_id !== r.to_unit_id && isStatus("DISPATCHED", "RECEIVED")(r) && canOpen("/sales/inter-unit") ?
        <div><Link className="btn" to="/sales/inter-unit">Inter-unit invoices</Link></div> : null}
      <LinesCard title="Transfer history" rows={[
        ...(r.dispatched_at ? [{ event: "Dispatched", store_code: r.from_store_code, occurred_at: r.dispatched_at }] : []),
        ...(r.received_at ? [{ event: "Received", store_code: r.to_store_code, occurred_at: r.received_at }] : []),
      ]} columns={["event", "store_code", "occurred_at"]} />
      <LinesCard title="Transferred lots" rows={(r.lines as Row[]) ?? []} columns={["lot_no", "item_code", "quantity", "unit_cost"]} />
    </>} />;
}

/* ---------------- Counts ---------------- */
const Counts = () => (
  <T>
    <ListPage embedded mobileCards title="Counts" path="/inventory/counts" filters={["status", "store_id"]}
      columns={[{ key: "count_no", label: "Count" }, { key: "store_code", label: "Store" }, { key: "period_start", label: "Period start" }, { key: "status" }, { key: "started_at", label: "Started" }, { key: "submitted_by_name", label: "Submitted by" }]}
      rowLink={(r) => `/inventory/counts/${r.count_id}`} create={{ to: "/inventory/counts/new", label: "Start a count", permission: "inv.count" }} />
  </T>
);

/* ---------------- Reservations ---------------- */
const Reservations = () => (
  <T>
    <ListPage embedded title="Reservations" path="/inventory/reservations" filters={["reference_type", "reference", "status"]}
      columns={[{ key: "reference_type", label: "For" }, { key: "reference" }, { key: "item_code", label: "Item" }, { key: "lot_no", label: "Lot" }, { key: "quantity", num: true }, { key: "status" }, { key: "created_at", label: "Created" },
        { key: "x", label: "", render: (r) => r.status === "ACTIVE" ? <ActionButton action={{ label: "Release", method: "DELETE", path: "/inventory/reservations/{reservation_id}", permission: "inv.issue", tone: "danger", confirm: "Release this reservation?" }} record={r} /> : null }]}
      actions={<>
        <ActionButton action={{ label: "Release by reference", method: "POST", path: "/inventory/reservations/release", permission: "inv.issue" }} record={{}} />
        <ActionButton action={{ label: "Reserve stock", method: "POST", path: "/inventory/reservations", permission: "inv.issue", tone: "primary" }} record={{}} />
      </>} />
  </T>
);

/* ---------------- Reorder → indent (FE-P1-011) ---------------- */
/** The indent draft a reorder row starts: plant, item and the API's suggested quantity. */
export function indentFromReorder(r: Row): Row {
  return { unit_id: r.unit_id, lines: [{ item_id: r.item_id, requested_qty: r.suggested_qty, purpose: `Below reorder point (${r.available} available, reorder at ${r.reorder_point})` }] };
}
function ReorderPanel() {
  const { plantId } = useSession();
  const canOpen = useCanOpen();
  const navigate = useNavigate();
  return (
    <Panel title="Below reorder point" path="/inventory/reorder" query={plantId ? { unit_id: plantId } : undefined} notFound="Everything is above its reorder point."
      render={(d) => (
        <AutoTable rows={(d as Row[]) ?? []} columns={["unit_code", "item_code", "item_name", "available", "reorder_point", "suggested_qty"]} empty="Everything is above its reorder point."
          rowActions={canOpen("/procurement/indents/new") ? (r) => (
            <button type="button" className="btn btn-sm" aria-label={`Raise indent for ${r.item_code} at ${r.unit_code}`}
              onClick={() => navigate("/procurement/indents/new", { state: { prefill: indentFromReorder(r) } })}>Raise indent</button>
          ) : undefined} />
      )} />
  );
}

/* ---------------- Reports ---------------- */
const inventoryReports = [
  { id: "valuation", label: "Valuation (FIFO)" },
  { id: "expiry", label: "Expiry" },
  { id: "reorder", label: "Reorder" },
  { id: "reconciliation", label: "Reconciliation" },
] as const;

function Reports() {
  const { can, plantId } = useSession();
  const [params] = useSearchParams();
  const available = inventoryReports.filter((r) => r.id !== "reconciliation" || can("inv.count"));
  const report = available.find((r) => r.id === params.get("report"))?.id ?? "valuation";
  return <T>
    <div className="stack">
      <nav className="tabs" aria-label="Inventory reports">
        {available.map((r) => <Link key={r.id} to={`?report=${r.id}`} className={`tab${r.id === report ? " active" : ""}`}
          aria-current={r.id === report ? "page" : undefined}>{r.label}</Link>)}
      </nav>
      {(report === "valuation" || report === "reorder") ? <ScopeNote param="unit_id" />
        : <p className="small muted" role="status">Showing all plants you can access.</p>}
      {report === "expiry" && <QueryView embedded title="Expiring lots" path="/inventory/expiring"
        inputs={[{ name: "within_days", label: "Within days (default 30)" }, { name: "include_expired", kind: "bool", label: "Include expired (default yes)" }]}
        columns={["lot_no", "item_code", "store_code", "on_hand", "expiry_at", "days_left"]} rowLink={(r) => `/inventory/lots/${r.lot_id}`} empty="No lots expire within this range." />}
      {report === "reorder" && <ReorderPanel />}
      {report === "valuation" && <Panel title="Valuation (FIFO)" path="/inventory/valuation" query={plantId ? { unit_id: plantId } : undefined}
        render={(d) => {
          const rows = d as components["schemas"]["ValuationRow"][];
          return rows.length === 0 ? <EmptyState title="No stock with FIFO value" /> : (
            <div className="table-wrap" role="region" aria-label="FIFO valuation" tabIndex={0}>
              <table className="table">
                <thead><tr><th scope="col">Plant</th><th scope="col">Item</th><th scope="col" className="num">Quantity</th>
                  <th scope="col" className="num">Value (₹)</th><th scope="col" className="num">Average cost (₹)</th></tr></thead>
                <tbody>{rows.map((r) => <tr key={`${r.unit_id}/${r.item_id}`}><td>{r.unit_code}</td><th scope="row">{r.item_code}</th>
                  <td className="num">{r.quantity}</td><td className="num">{r.value}</td><td className="num">{r.average_cost ?? "—"}</td>
                </tr>)}</tbody>
              </table>
            </div>
          );
        }} />}
      {report === "reconciliation" && <Panel title="Stock reconciliation" path="/inventory/reconciliation"
        render={(d) => {
          const result = d as components["schemas"]["Reconciliation"];
          return <div className="card-body stack">
            <Notice tone={result.ok ? "ok" : "warn"}>
              {result.ok ? "Ledger, balances, reservations and cost layers agree." : "Stock discrepancies found."}
              {" "}{result.lots_checked} stock balances checked · {dateTime(result.checked_at)}
            </Notice>
            {!!result.problems.length && <AutoTable rows={result.problems} columns={["kind", "detail"]} label="Stock discrepancies" />}
          </div>;
        }} />}
    </div>
  </T>;
}

export function InventoryModule() {
  return (
    <Routes>
      <Route index element={<Stock />} />
      <Route path="stock" element={<Stock />} />
      <Route path="lots/:id" element={<LotDetail />} />
      <Route path="grns" element={<Grns />} />
      <Route path="grns/:id" element={<GrnDetail />} />
      <Route path="issues" element={<Issues />} />
      <Route path="issues/new" element={<NewIssue />} />
      <Route path="issues/:id" element={<IssueDetail />} />
      <Route path="transfers" element={<Transfers />} />
      <Route path="transfers/new" element={<CreatePage title="New transfer" subtitle="Between stores of one plant, or between plants (the cost travels with the stock)." path="/inventory/transfers" crumbs={[{ label: "Transfers", to: "/inventory/transfers" }]} then={(r) => `/inventory/transfers/${r.transfer_id}`} />} />
      <Route path="transfers/:id" element={<TransferDetail />} />
      <Route path="counts" element={<Counts />} />
      <Route path="counts/new" element={<CreatePage title="Start a count" subtitle="Takes a snapshot of the store's stock to count against." path="/inventory/counts" crumbs={[{ label: "Counts", to: "/inventory/counts" }]} then={(r) => `/inventory/counts/${r.count_id}`} />} />
      <Route path="counts/:id" element={<CountDetail />} />
      <Route path="reservations" element={<Reservations />} />
      <Route path="reports" element={<Reports />} />
    </Routes>
  );
}
