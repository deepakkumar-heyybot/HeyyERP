import { useMemo } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { call, rowsOf } from "../kit/http";
import { useCanOpen, useSession } from "../app/session";
import { Card, EmptyState, ErrorAlert, Notice, PageHeader, Spinner, StatusBadge } from "../components/ui";
import { DashboardStatus } from "../components/dashboard/DashboardWidgets";
import { countBy } from "../lib/dashboardData";
import { date, money } from "../lib/format";
import type { Schemas } from "../api/client";
import { NotFound } from "../pages/Status";

type Transfer = Schemas["TransferSummary"];
type Pending = Schemas["PendingTransfer"];

const PAGE = 200;
const MAX_PAGES = 5;

/**
 * Read up to MAX_PAGES pages of transfers. GET /inventory/transfers has no plant or "inter-plant" filter,
 * so inter-plant rows are those whose from_unit_id differs from to_unit_id (both fields are in the contract).
 */
async function loadTransfers(): Promise<{ rows: Transfer[]; truncated: boolean }> {
  const rows: Transfer[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await call("GET", "/inventory/transfers", { query: { limit: PAGE, offset: rows.length } });
    const { rows: items, total } = rowsOf<Transfer>(data);
    rows.push(...items);
    if (!items.length || total === null || rows.length >= total) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

function usePlantLabel() {
  const { plants } = useSession();
  return useMemo(() => {
    const names = Object.fromEntries(plants.map((plant) => [plant.unit_id, `${plant.code} · ${plant.name}`]));
    return (id: string | null | undefined) => (id && names[id]) || "Plant outside your list";
  }, [plants]);
}

function TransfersSection() {
  const { can } = useSession();
  const plantLabel = usePlantLabel();
  const transfers = useQuery({ queryKey: ["inter-unit", "transfers"], queryFn: loadTransfers });
  const rows = (transfers.data?.rows ?? []).filter((row) => row.from_unit_id && row.to_unit_id && row.from_unit_id !== row.to_unit_id);
  const statuses = countBy(rows, (row) => row.status);
  return (
    <Card title="Transfers between plants" bodyless
      actions={<>{can("inv.transfer") && <Link className="btn btn-sm btn-primary" to="/inventory/transfers/new">New transfer</Link>}<Link to="/inventory/transfers">All transfers</Link></>}>
      <div className="card-body stack" style={{ gap: 12 }}>
        <p className="small muted" style={{ margin: 0 }}>Stock moved from a store in one plant to a store in another. Dispatching sends the stock; the receiving plant confirms receipt. A dispatched inter-plant transfer then needs an inter-unit invoice (BRD RULE-14).</p>
        {transfers.isPending && <Spinner label="Loading transfers" />}
        {transfers.error && <ErrorAlert error={transfers.error} onRetry={() => void transfers.refetch()} />}
        {transfers.data && statuses.length > 0 && <div className="row" aria-label="Inter-plant transfers by status">
          {statuses.map((status) => <DashboardStatus key={status.label} tone={status.tone}>{status.value} {status.label.toLowerCase().replaceAll("_", " ")}</DashboardStatus>)}
        </div>}
        {transfers.data?.truncated && <Notice tone="warn">Showing the first {PAGE * MAX_PAGES} transfers only. Open All transfers to page through the rest.</Notice>}
      </div>
      {transfers.data && !rows.length && <EmptyState title="No transfers between plants">Transfers inside one plant are listed under Inventory › Transfers.</EmptyState>}
      {rows.length > 0 && <div className="table-wrap" role="region" aria-label="Transfers between plants" tabIndex={0}>
        <table className="table" style={{ minWidth: 720 }}>
          <thead><tr><th scope="col">Transfer</th><th scope="col">From</th><th scope="col" aria-label="direction" /><th scope="col">To</th><th scope="col">Status</th><th scope="col">Dispatched</th><th scope="col">Received</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={row.transfer_id}>
            <td><Link className="mono strong" to={`/inventory/transfers/${row.transfer_id}`}>{row.transfer_no}</Link></td>
            <td>{plantLabel(row.from_unit_id)}<div className="small muted">{row.from_store_code}</div></td>
            <td aria-hidden="true"><ArrowRight size={16} /></td>
            <td>{plantLabel(row.to_unit_id)}<div className="small muted">{row.to_store_code}</div></td>
            <td><StatusBadge status={row.status} /></td>
            <td>{row.dispatched_at ? date(row.dispatched_at.slice(0, 10)) : <span className="muted">—</span>}</td>
            <td>{row.received_at ? date(row.received_at.slice(0, 10)) : <span className="muted">—</span>}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </Card>
  );
}

function InvoicingSection() {
  const plantLabel = usePlantLabel();
  const canOpen = useCanOpen();
  const pending = useQuery({ queryKey: ["inter-unit", "pending"], queryFn: async () => (await call<Pending[]>("GET", "/sales/inter-unit-invoices/pending")) ?? [] });
  const invoices = useQuery({ queryKey: ["inter-unit", "invoices"], queryFn: async () => rowsOf<Schemas["InterUnitOut"]>(await call("GET", "/sales/inter-unit-invoices", { query: { limit: 10, offset: 0 } })) });
  return (
    <div className="grid-2">
      <Card title="Waiting for an inter-unit invoice" bodyless actions={canOpen("/sales/inter-unit") ? <Link to="/sales/inter-unit">Raise invoices</Link> : undefined}>
        {pending.isPending ? <div className="card-body"><Spinner /></div>
          : pending.error ? <div className="card-body"><ErrorAlert error={pending.error} onRetry={() => void pending.refetch()} /></div>
            : !pending.data.length ? <EmptyState title="Nothing waiting">Every dispatched inter-plant transfer has an invoice.</EmptyState>
              : <div className="dashboard-record-list">{pending.data.map((row) => <Link key={row.transfer_id} className="dashboard-record-row" to={`/inventory/transfers/${row.transfer_id}`}>
                <span><strong>{row.transfer_no}</strong><small>{plantLabel(row.from_unit_id)} → {plantLabel(row.to_unit_id)}{row.dispatched_at ? ` · dispatched ${date(row.dispatched_at.slice(0, 10))}` : ""}</small></span>
                <span className="dashboard-record-values">{money(row.value)}</span>
              </Link>)}</div>}
      </Card>
      <Card title="Recent inter-unit invoices" bodyless actions={canOpen("/sales/inter-unit") ? <Link to="/sales/inter-unit">All invoices</Link> : undefined}>
        {invoices.isPending ? <div className="card-body"><Spinner /></div>
          : invoices.error ? <div className="card-body"><ErrorAlert error={invoices.error} onRetry={() => void invoices.refetch()} /></div>
            : !invoices.data.rows.length ? <EmptyState title="No inter-unit invoices yet" />
              : <div className="dashboard-record-list">{invoices.data.rows.map((row) => <Link key={row.inter_unit_invoice_id} className="dashboard-record-row" to={`/sales/inter-unit/${row.inter_unit_invoice_id}`}>
                <span><strong>{row.invoice_no}</strong><small>{plantLabel(row.from_unit_id)} → {plantLabel(row.to_unit_id)} · {date(row.issue_date)}</small></span>
                <span className="row" style={{ gap: 8 }}><span className="dashboard-record-values">{money(row.taxable_amount)} + GST {money(row.tax_amount)}</span><StatusBadge status={row.status} /></span>
              </Link>)}</div>}
      </Card>
    </div>
  );
}

/** One place for movements between V-Rub's plants (separate GSTINs): transfers and their inter-unit invoices. */
export function InterUnitHub() {
  const { hasModule } = useSession();
  return (
    <div className="stack">
      <PageHeader title="Inter-unit" subtitle="Stock transfers between plants and the inter-unit invoices they need (separate GSTINs)" />
      {hasModule("inventory") && <TransfersSection />}
      {hasModule("sales") && <InvoicingSection />}
      {!hasModule("sales") && <Notice>Inter-unit invoices are in the Sales module, which your role does not include.</Notice>}
      <Notice>
        IRN and e-way bill generation for inter-unit invoices is not available in this release: those API operations are not in the
        frontend's API contract. References already issued by the GST provider can be recorded on each invoice with the GST permission.
      </Notice>
    </div>
  );
}

export function InterUnitModule() {
  return <Routes><Route index element={<InterUnitHub />} /><Route path="*" element={<NotFound />} /></Routes>;
}
