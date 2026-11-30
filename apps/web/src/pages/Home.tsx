import { Link } from "react-router-dom";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Clock, PackageCheck, TrendingUp } from "lucide-react";
import { api, unwrap, type Schemas } from "../api/client";
import { useApprovalCount } from "../app/AppShell";
import { plantScopeLabel, ROLE_NAMES, useCanOpen, useSession } from "../app/session";
import { Badge, Card, EmptyState, ErrorAlert, Notice, PageHeader, Spinner } from "../components/ui";
import { DashboardBarChart, DashboardMetric, DashboardPanel, DashboardStatus, DashboardUnavailable } from "../components/dashboard/DashboardWidgets";
import { OrderToCashFlow, WorkQueuesCard, type FlowDatasets } from "../components/dashboard/WorkQueues";
import { countBy, loadAllPages, numericValue, statusTone, stockTone, sumField } from "../lib/dashboardData";
import { qualityQueueOptions } from "../lib/queries";
import { date, dateTime, duration, money, qty, relativeDays } from "../lib/format";

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

type TileQuery<T> = Pick<UseQueryResult<T>, "data" | "isPending" | "isError" | "isFetching" | "refetch">;

function Tile<T>({ to, label, query, summarize, scopeNote }: {
  to: string;
  label: string;
  query: TileQuery<T>;
  summarize: (data: T) => { value: number | string; note?: React.ReactNode; tone?: "good" | "attention" | "critical" | "brand" | "neutral"; status?: string };
  scopeNote?: string;
}) {
  const { data, isPending, isError, isFetching, refetch } = query;
  const summary = !isPending && !isError && data !== undefined ? summarize(data) : undefined;
  return (
    <article className="dashboard-kpi card">
      <Link to={to} className="dashboard-kpi-content">
        <span className="dashboard-kpi-label">{label}</span>
        {isPending ? <span className="skeleton dashboard-kpi-skeleton" role="status" aria-label="Loading" />
          : isError ? <span className="dashboard-kpi-error" role="status">Could not load</span>
            : <strong className="dashboard-kpi-value">{summary?.value ?? "—"}</strong>}
        {summary?.note && <span className="dashboard-kpi-note">{summary.note}</span>}
        {isError && data !== undefined && <span className="dashboard-kpi-note">Latest refresh failed.</span>}
        {scopeNote && <span className="dashboard-kpi-note">{scopeNote}</span>}
        {summary && <DashboardStatus tone={summary.tone ?? "neutral"}>{summary.status ?? "Status unavailable"}</DashboardStatus>}
      </Link>
      {isError && <button type="button" className="btn btn-sm dashboard-kpi-retry" aria-label={`Retry ${label}`} disabled={isFetching}
        onClick={() => void refetch()}>Retry</button>}
    </article>
  );
}

const SUBJECT: Record<string, string> = { GRN_LINE: "GRN lots", COMPOUND_BATCH: "batches", PROD_LOT: "stage lots", STOCK_LOT: "stock lots" };
const PAGE_SIZE = 100;
const QUICK: { label: string; to: string; permission?: string }[] = [
  { label: "New indent", to: "/procurement/indents/new" },
  { label: "Receive goods", to: "/procurement/purchase-orders?status=OPEN", permission: "grn.post" },
  { label: "Issue material", to: "/inventory/issues/new" },
  { label: "QA queue", to: "/quality/queue", permission: "qa.approve" },
  { label: "Stage board", to: "/manufacturing/board" },
  { label: "Shift entry", to: "/manufacturing/shift-entries/new" },
  { label: "New sales order", to: "/sales/orders/new" },
  { label: "Enter supplier bill", to: "/finance/bills/new" },
  { label: "Report breakdown", to: "/maintenance/breakdowns/new" },
  { label: "Apply for leave", to: "/my/leave", permission: "leave.apply" },
  { label: "Submit a kaizen idea", to: "/kaizen/new" },
];

const OVERVIEW_TITLE: Record<string, string> = {
  PLANT_HEAD: "Plant overview", OPERATOR: "Production route overview", PROD: "Production overview", QA: "Quality overview",
  STORES: "Stores overview", PURCHASE: "Procurement overview", SALES: "Sales & dispatch overview", ACCOUNTS: "Finance overview",
  HR: "People overview", MAINT: "Maintenance overview", ADMIN: "Organisation overview", MD: "Organisation overview",
};

function currentMonthRange() {
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), 1);
  const toDate = (value: Date) => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
  return { from: toDate(from), to: toDate(now), month: toDate(from).slice(0, 7) };
}

function sumWip(rows: Schemas["WipRow"][]) {
  return Object.values(rows.reduce<Record<string, { route: string; stage: string; lots: number }>>((acc, row) => {
    const key = `${row.route_code}:${row.stage_code}`;
    const current = acc[key] ?? { route: row.route_code, stage: row.stage_name, lots: 0 };
    current.lots += row.lots;
    acc[key] = current;
    return acc;
  }, {}));
}

function plantRows<T extends { unit_id?: string | null }>(rows: T[] | undefined, plantId: string | null) {
  return (rows ?? []).filter((row) => !plantId || row.unit_id === plantId);
}

function moneyTotal<T>(rows: readonly T[], getValue: (row: T) => number | string | null | undefined) {
  const total = sumField(rows, getValue);
  return total === null ? null : total;
}

function StatusList({ rows, emptyText }: { rows: { label: string; value: number; tone: "good" | "attention" | "critical" | "brand" | "neutral" }[]; emptyText: string }) {
  if (!rows.length) return <EmptyState title={emptyText} />;
  return <ul className="dashboard-status-list">{rows.map((row) => <li key={row.label}>
    <span>{row.label.replaceAll("_", " ")}</span><DashboardStatus tone={row.tone}>{row.value}</DashboardStatus>
  </li>)}</ul>;
}

export function HomePage() {
  const { me, hasModule, plantId, plant, plants, can } = useSession();
  const canOpen = useCanOpen();
  const quick = QUICK.filter((q) => canOpen(q.to) && (!q.permission || can(q.permission)));
  const priority: Readonly<Record<string, string>> = {
    PURCHASE: "New indent", STORES: "Receive goods", QA: "QA queue", PROD: "Stage board",
    SALES: "New sales order", ACCOUNTS: "Enter supplier bill", HR: "Apply for leave", MAINT: "Report breakdown",
  };
  const primaryAction = quick.find((action) => action.label === priority[me.role]);
  const unit = plantId ? { unit_id: plantId } : {};
  const plantIndependent = "Plant selection does not apply";
  const clientPlantScope = plantId ? "Filtered to the selected plant on this dashboard" : "Plant scope follows the API response.";
  const range = currentMonthRange();
  const showWorkOrders = hasModule("manufacturing") && ["PLANT_HEAD", "PROD"].includes(me.role);

  const approvalCount = useApprovalCount(hasModule("approvals"));
  const approvals = useQuery({
    queryKey: ["approvals", "mine", "PENDING", 0, 5],
    queryFn: () => unwrap(api.GET("/api/v1/approvals", { params: { query: { scope: "mine", state: "PENDING", limit: 5 } } })),
    enabled: hasModule("approvals"),
  });
  const qaQueue = useQuery({ ...qualityQueueOptions, enabled: hasModule("quality") });
  const late = useQuery({
    queryKey: ["procurement", "late-lines"],
    queryFn: () => unwrap(api.GET("/api/v1/procurement/purchase-orders/late-lines")),
    enabled: hasModule("procurement"),
  });
  const reorder = useQuery({
    queryKey: ["inventory", "reorder", plantId],
    queryFn: () => unwrap(api.GET("/api/v1/inventory/reorder", { params: { query: unit } })),
    enabled: hasModule("inventory"),
  });
  const expiring = useQuery({
    queryKey: ["inventory", "expiring", 30],
    queryFn: () => unwrap(api.GET("/api/v1/inventory/expiring", { params: { query: { within_days: 30 } } })),
    enabled: hasModule("inventory"),
  });
  const wip = useQuery({
    queryKey: ["manufacturing", "wip", plantId],
    queryFn: () => unwrap(api.GET("/api/v1/manufacturing/wip", { params: { query: unit } })),
    enabled: hasModule("manufacturing"),
  });
  const workOrders = useQuery({
    queryKey: ["dashboard", "manufacturing", "work-orders", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/manufacturing/work-orders", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: showWorkOrders,
  });
  const shifts = useQuery({
    queryKey: ["dashboard", "manufacturing", "shift-entries", plantId, range.from, range.to],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/manufacturing/shift-entries", { params: { query: { date_from: range.from, date_to: range.to, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("manufacturing") && me.role === "PROD",
  });
  const inspections = useQuery({
    queryKey: ["dashboard", "quality", "inspections", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/quality/inspections", { params: { query: { limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("quality") && me.role === "QA",
  });
  const ncrs = useQuery({
    queryKey: ["dashboard", "quality", "ncrs", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/quality/ncrs", { params: { query: { limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("quality") && me.role === "QA",
  });
  const indents = useQuery({
    queryKey: ["dashboard", "procurement", "indents", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/procurement/indents", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("procurement") && me.role === "PURCHASE",
  });
  const purchaseOrders = useQuery({
    queryKey: ["dashboard", "procurement", "purchase-orders", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/procurement/purchase-orders", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("procurement") && ["PLANT_HEAD", "PURCHASE"].includes(me.role),
  });
  const stock = useQuery({
    queryKey: ["dashboard", "inventory", "stock", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/inventory/stock", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("inventory") && me.role === "STORES",
  });
  const salesOrders = useQuery({
    queryKey: ["dashboard", "sales", "orders"],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/sales/orders", { params: { query: { limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("sales") && me.role === "SALES",
  });
  const dispatches = useQuery({
    queryKey: ["dashboard", "sales", "dispatches"],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/sales/dispatches", { params: { query: { limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("sales") && me.role === "SALES",
  });
  const invoices = useQuery({
    queryKey: ["dashboard", "sales", "invoices"],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/sales/invoices", { params: { query: { limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("sales") && me.role === "SALES",
  });
  const bills = useQuery({
    queryKey: ["dashboard", "finance", "bills", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/finance/bills", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("finance") && me.role === "ACCOUNTS",
  });
  const receipts = useQuery({
    queryKey: ["dashboard", "finance", "receipts", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/finance/receipts", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("finance") && me.role === "ACCOUNTS",
  });
  const attendance = useQuery({
    queryKey: ["dashboard", "hr", "attendance-summary", plantId, range.month],
    queryFn: () => unwrap(api.GET("/api/v1/hr/attendance/summary", { params: { query: { unit_id: plantId!, month: range.month } } })),
    enabled: hasModule("hr") && me.role === "HR" && plantId !== null,
  });
  const pmPlans = useQuery({
    queryKey: ["dashboard", "maintenance", "pm-plans", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/maintenance/pm-plans", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("maintenance") && me.role === "MAINT",
  });
  const breakdowns = useQuery({
    queryKey: ["dashboard", "maintenance", "breakdowns", plantId],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/maintenance/breakdowns", { params: { query: { ...unit, limit, offset } } })), PAGE_SIZE),
    enabled: hasModule("maintenance") && me.role === "MAINT",
  });
  const activity = useQuery({
    queryKey: ["dashboard", "audit-log", 8],
    queryFn: () => unwrap(api.GET("/api/v1/admin/audit-log", { params: { query: { limit: 8, offset: 0 } } })),
    enabled: hasModule("admin") && can("admin"),
  });
  const reliability = useQuery({
    queryKey: ["dashboard", "maintenance", "reliability", plantId],
    queryFn: () => unwrap(api.GET("/api/v1/maintenance/reliability", { params: { query: { unit_id: plantId!, date_from: range.from, date_to: range.to } } })),
    enabled: hasModule("maintenance") && me.role === "MAINT" && plantId !== null,
  });

  const filteredQueue = plantRows(qaQueue.data, plantId);
  const filteredNcrs = plantRows(ncrs.data, plantId);
  const filteredInspections = plantRows(inspections.data, plantId);
  const filteredShifts = plantRows(shifts.data, plantId);
  const filteredOrders = plantRows(salesOrders.data, plantId);
  const filteredDispatches = plantRows(dispatches.data, plantId);
  const filteredInvoices = plantRows(invoices.data, plantId);
  const stages = sumWip(wip.data ?? []);
  const openNcrCount = ncrs.data
    ? filteredNcrs.filter((row) => !["CLOSED", "RESOLVED"].includes(row.status.toUpperCase())).length
    : null;
  const outstandingBillTotal = bills.data ? moneyTotal(bills.data, (row) => row.outstanding) : null;
  const outstandingBillSummary = !bills.data?.length
    ? { tone: "neutral" as const, status: "No bills returned", note: "The API returned no supplier bills." }
    : outstandingBillTotal === null
      ? { tone: "neutral" as const, status: "Amount unavailable", note: "An outstanding amount is missing from the returned bills." }
      : outstandingBillTotal > 0
        ? { tone: "attention" as const, status: "Outstanding", note: "Outstanding amount in the current bill list." }
        : { tone: "good" as const, status: "Settled", note: "No outstanding amount in the current bill list." };
  const pmStatusValues = (pmPlans.data ?? []).map((row) => String(row.pm_status ?? "").toUpperCase());
  const pmOverdueCount = pmStatusValues.filter((status) => status === "OVERDUE").length;
  const pmDueSoonCount = pmStatusValues.filter((status) => status === "DUE_SOON").length;
  const pmStatusesKnown = pmStatusValues.every((status) => ["OVERDUE", "DUE_SOON", "OK"].includes(status));
  const pmAlertSummary = !pmPlans.data
    ? { tone: "neutral" as const, status: "Status unavailable" }
    : !pmStatusValues.length
      ? { tone: "neutral" as const, status: "No plans returned" }
      : pmOverdueCount
        ? { tone: "critical" as const, status: "Overdue" }
        : pmDueSoonCount
          ? { tone: "attention" as const, status: "Due soon" }
          : pmStatusesKnown
            ? { tone: "good" as const, status: "On schedule" }
            : { tone: "neutral" as const, status: "Status unavailable" };
  const firstName = (me.display_name || "").split(" ")[0];
  const now = Date.now();
  const role = me.role;
  const isExecutive = ["PLANT_HEAD", "ADMIN", "MD"].includes(role);

  const kpis = isExecutive ? (
    <div className="dashboard-kpis">
      {hasModule("approvals") && <Tile to="/approvals" label="Waiting for your approval" query={approvalCount} scopeNote={plantId ? plantIndependent : undefined}
        summarize={({ pending, overdue }) => ({ value: pending, tone: overdue ? "critical" : pending ? "attention" : "good", status: overdue ? `${overdue} overdue` : pending ? "Pending" : "Up to date",
          note: overdue ? <span className="row"><Clock size={14} aria-hidden="true" />{overdue} past their SLA</span> : "None overdue" })} />}
      {hasModule("quality") && <Tile to="/quality/queue" label="QA queue" query={qaQueue} scopeNote={plantId ? clientPlantScope : undefined}
        summarize={() => {
          const breakdown = Object.entries(filteredQueue.reduce<Record<string, number>>((counts, row) => { counts[row.subject_type] = (counts[row.subject_type] ?? 0) + 1; return counts; }, {}));
          const note = breakdown.map(([key, count]) => `${count} ${SUBJECT[key] ?? key}`).join(" · ");
          return { value: filteredQueue.length, note: note || "Nothing waiting",
            tone: filteredQueue.length ? "attention" : "good", status: filteredQueue.length ? "Pending" : "Clear" };
        }} />}
      {hasModule("procurement") && <Tile to="/procurement/purchase-orders" label="Late supplier deliveries" query={late} scopeNote={plantId ? plantIndependent : undefined}
        summarize={(data) => ({ value: data.length, note: data.length ? `across ${new Set(data.map((line) => line.po_id)).size} purchase order${new Set(data.map((line) => line.po_id)).size > 1 ? "s" : ""}` : "All on time",
          tone: data.length ? "critical" : "good", status: data.length ? "Overdue" : "On track" })} />}
      {hasModule("inventory") && <Tile to="/inventory" label="Items below reorder point" query={reorder}
        summarize={(data) => ({ value: data.length, note: data.length ? "Stock needs attention" : "Stock is above every reorder point",
          tone: data.some((row) => numericValue(row.available) === 0) ? "critical" : data.length ? "attention" : "good",
          status: data.length ? "Reorder" : "Healthy" })} />}
    </div>
  ) : (
    <div className="dashboard-kpis">
      {role === "OPERATOR" && hasModule("manufacturing") && <DashboardMetric label="Lots in production routes" query={wip} value={wip.data?.reduce((total, row) => total + row.lots, 0) ?? null}
        note="Current work in progress" tone={wip.data?.length ? "brand" : "neutral"} status={wip.data?.length ? "In progress" : "No route data"} to="/manufacturing/board" />}
      {role === "PROD" && hasModule("manufacturing") && <>
        <DashboardMetric label="Work orders" query={workOrders} value={workOrders.data?.length ?? null} note="Current work order records" tone="brand" status="Current list" to="/manufacturing/work-orders" />
        <DashboardMetric label="Lots in production routes" query={wip} value={wip.data?.reduce((total, row) => total + row.lots, 0) ?? null} note="Current work in progress" tone="brand" status="Current WIP" to="/manufacturing/board" />
      </>}
      {role === "QA" && <>
        <DashboardMetric label="Quality queue" query={qaQueue} value={qaQueue.data ? filteredQueue.length : null} note="Items waiting for a QA decision" tone={filteredQueue.length ? "attention" : "good"} status={filteredQueue.length ? "Pending" : "Clear"} to="/quality/queue" />
        <DashboardMetric label="Open NCRs" query={ncrs} value={openNcrCount} note="Current nonconformance records" tone={openNcrCount === null ? "neutral" : openNcrCount ? "attention" : "good"} status={openNcrCount === null ? "Status unavailable" : openNcrCount ? "Open" : "Clear"} to="/quality/ncrs" />
      </>}
      {role === "STORES" && <>
        <DashboardMetric label="Items below reorder point" query={reorder} value={reorder.data?.length ?? null} note="Current reorder list" tone={reorder.data?.some((row) => numericValue(row.available) === 0) ? "critical" : reorder.data?.length ? "attention" : "good"} status={reorder.data?.length ? "Reorder" : "Healthy"} to="/inventory" />
        <DashboardMetric label="Stock records" query={stock} value={stock.data?.length ?? null} note="Current stock list" tone="brand" status="Current list" to="/inventory" />
      </>}
      {role === "PURCHASE" && <>
        <DashboardMetric label="Purchase indents" query={indents} value={indents.data?.length ?? null} note="Current indent records" tone="brand" status="Current list" to="/procurement/indents" />
        <DashboardMetric label="Purchase orders" query={purchaseOrders} value={purchaseOrders.data?.length ?? null} note="Current purchase order records" tone="brand" status="Current list" to="/procurement/purchase-orders" />
        <DashboardMetric label="Late supplier lines" query={late} value={late.data?.length ?? null} note={late.data?.length ? "Late delivery follow-up required" : "All on time"} tone={late.data?.length ? "critical" : "good"} status={late.data?.length ? "Overdue" : "On track"} to="/procurement/purchase-orders" />
      </>}
      {role === "SALES" && <>
        <DashboardMetric label="Sales orders" query={salesOrders} value={filteredOrders.length} note="Current order list" tone="brand" status="Current list" to="/sales" />
        <DashboardMetric label="Dispatches" query={dispatches} value={filteredDispatches.length} note="Current dispatch list" tone="brand" status="Current list" to="/sales/dispatches" />
        <DashboardMetric label="Invoices" query={invoices} value={filteredInvoices.length} note="Current invoice list" tone="brand" status="Current list" to="/sales/invoices" />
      </>}
      {role === "ACCOUNTS" && <>
        <DashboardMetric label="Supplier bills" query={bills} value={bills.data?.length ?? null} note="Current bill list" tone="brand" status="Current list" to="/finance" />
        <DashboardMetric label="Outstanding bills" query={bills} value={outstandingBillTotal} format={(value) => money(Number(value))} note={outstandingBillSummary.note} tone={outstandingBillSummary.tone} status={outstandingBillSummary.status} to="/finance" />
        <DashboardMetric label="Receipts" query={receipts} value={receipts.data?.length ?? null} note="Current receipt list" tone="brand" status="Current list" to="/finance/receipts" />
      </>}
      {role === "HR" && <DashboardMetric label="Employees in attendance summary" query={plantId ? attendance : undefined} value={attendance.data?.length ?? null} note={plantId ? `Attendance summary · ${range.month}` : "Choose a plant to load the required summary"} tone={plantId ? "brand" : "neutral"} status={plantId ? "Monthly summary" : "Plant required"} to="/hr/attendance" />}
      {role === "MAINT" && <>
        <DashboardMetric label="Breakdown records" query={breakdowns} value={breakdowns.data?.length ?? null} note="Current breakdown list" tone="brand" status="Current list" to="/maintenance/breakdowns" />
        <DashboardMetric label="Preventive maintenance plans" query={pmPlans} value={pmPlans.data?.length ?? null} note="Current plan list" tone="brand" status="Current list" to="/maintenance" />
        <DashboardMetric label="Machines in reliability summary" query={plantId ? reliability : undefined} value={reliability.data?.machines.length ?? null} note={plantId ? `Reliability · ${range.from} to ${range.to}` : "Choose a plant to load the required summary"} tone={plantId ? "brand" : "neutral"} status={plantId ? "Period summary" : "Plant required"} to="/maintenance" />
      </>}
    </div>
  );

  const title = OVERVIEW_TITLE[role] ?? "Department overview";
  const scopeLabel = plantScopeLabel(plants, plant, me.all_plants);
  const pageHeader = <div className="dashboard-hero">
    <PageHeader title={`${greeting()}${firstName ? `, ${firstName}` : ""}`}
      subtitle={`${ROLE_NAMES[role] ?? role} · ${scopeLabel} · ${new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" })}`} />
    <p className="dashboard-hero-note">Command center for your role. Every figure below is read from the ERP; nothing is estimated or sample data.</p>
  </div>;
  const flowDatasets: FlowDatasets = {
    qaGrnLots: { value: qaQueue.data ? filteredQueue.filter((row) => row.subject_type === "GRN_LINE").length : null, pending: qaQueue.isPending, error: qaQueue.isError, refetch: () => void qaQueue.refetch() },
    reorder: { value: reorder.data ? reorder.data.length : null, pending: reorder.isPending, error: reorder.isError, refetch: () => void reorder.refetch() },
    wip: { value: wip.data ? wip.data.reduce((total, row) => total + row.lots, 0) : null, pending: wip.isPending, error: wip.isError, refetch: () => void wip.refetch() },
  };

  return (
    <div className="dashboard-page">
      {pageHeader}
      {plants.length === 0 && <Notice tone="info">{me.all_plants ? "An administrator can check whether any plants are active." : "An administrator can check your plant assignments."}</Notice>}

      <OrderToCashFlow datasets={flowDatasets} />

      <section className="dashboard-section" aria-label="Key performance indicators">{kpis}</section>

      <WorkQueuesCard />

      <div className="dashboard-work-grid">
        <Card title="My Work Today" actions={hasModule("approvals") ? <>{plantId && <span className="small muted">{plantIndependent}</span>}<Link to="/approvals">View inbox <span aria-hidden="true">→</span></Link></> : undefined} className="dashboard-work-card" bodyless>
          {!hasModule("approvals") && <div className="card-body"><DashboardUnavailable message="Personal work is not available from the current APIs for this role." /></div>}
          {hasModule("approvals") && approvals.isPending && <div className="card-body"><Spinner label="Loading your approval tasks" /></div>}
          {hasModule("approvals") && approvals.error && <div className="card-body"><ErrorAlert error={approvals.error} onRetry={() => void approvals.refetch()} /></div>}
          {hasModule("approvals") && !approvals.isPending && !approvals.error && approvals.data?.items.length === 0 && <EmptyState title="Nothing waiting for you">New approval tasks assigned to your current step appear here.</EmptyState>}
          {hasModule("approvals") && approvals.data?.items.map((approval) => {
            const due = approval.due_at ? new Date(approval.due_at).getTime() - now : null;
            return <Link key={approval.approval_id} to={`/approvals/${approval.approval_id}`} className="dashboard-work-row">
              <span className="dashboard-work-icon"><PackageCheck size={18} aria-hidden="true" /></span>
              <span className="dashboard-work-copy"><strong>{approval.title}</strong><span>{approval.step_label} · from {approval.submitted_by_name}</span></span>
              <DashboardStatus tone={approval.overdue ? "critical" : due !== null && due < 24 * 60 * 60 * 1000 ? "attention" : "neutral"}>{approval.overdue ? "Overdue" : due !== null ? `Due in ${duration(due)}` : "Pending"}</DashboardStatus>
            </Link>;
          })}
        </Card>

        <Card title="Quick actions" className="dashboard-quick-card">
          {quick.length ? <nav className="dashboard-quick-actions" aria-label="Quick actions">
            {quick.map((action) => <Link key={action.to} to={action.to} className={action === primaryAction ? "btn btn-primary" : "btn"}>{action.label}</Link>)}
          </nav> : <EmptyState title="No quick actions available" />}
        </Card>
      </div>

      {hasModule("admin") && can("admin") && <Card title="Recent activity" className="dashboard-activity-card" bodyless actions={<Link to="/admin/audit-log">Open audit log</Link>}>
        {activity.isPending ? <div className="card-body"><Spinner label="Loading recent activity" /></div>
          : activity.error ? <div className="card-body"><ErrorAlert error={activity.error} onRetry={() => void activity.refetch()} /></div>
            : !activity.data.items.length ? <EmptyState title="No recorded activity yet" />
              : <ol className="dashboard-record-list" aria-label="Recent audit entries" style={{ margin: 0, padding: 0, listStyle: "none" }}>{activity.data.items.map((entry) => <li key={entry.audit_id} className="dashboard-record-row">
                <span><strong>{entry.action}</strong><small>{entry.entity_type}{entry.actor ? ` · ${entry.actor}` : ""}{entry.actor_role_code ? ` (${entry.actor_role_code})` : ""}</small></span>
                <span className="dashboard-record-values small">{dateTime(entry.occurred_at)}</span>
              </li>)}</ol>}
      </Card>}

      <section className="dashboard-section" aria-labelledby="dashboard-performance-title">
        <div className="dashboard-section-heading"><div><h2 id="dashboard-performance-title">Performance &amp; Progress</h2><p>Current API data only; no targets or unsupported metrics are inferred.</p></div><TrendingUp size={20} aria-hidden="true" /></div>
        <div className="dashboard-chart-grid">
          {hasModule("manufacturing") && ["PLANT_HEAD", "ADMIN", "MD", "OPERATOR", "PROD"].includes(role) && <DashboardPanel title="Work in progress by route stage" subtitle="Current WIP counts" query={wip} empty={!stages.length} emptyTitle="No lots in production">
            <DashboardBarChart ariaLabel="Lots by production route stage" rows={stages.map((row) => ({ label: `${row.route} · ${row.stage}`, bars: [{ label: "Lots", value: row.lots, tone: "brand" as const }] }))} />
          </DashboardPanel>}
          {role === "PROD" && <DashboardPanel title="Recorded output by work date" subtitle={`Shift entries · ${range.from} to ${range.to}${plantId ? ` · ${clientPlantScope}` : ""}`} query={shifts} empty={!filteredShifts.length} emptyTitle="No shift entries in this period">
            <DashboardBarChart ariaLabel="Recorded good and rejected quantities by work date" rows={Object.entries(filteredShifts.reduce<Record<string, { good: number; reject: number }>>((acc, row) => {
              const current = acc[row.work_date] ?? { good: 0, reject: 0 };
              current.good += Number(row.good_qty); current.reject += Number(row.reject_qty); acc[row.work_date] = current; return acc;
            }, {})).sort(([a], [b]) => a.localeCompare(b)).map(([day, value]) => ({ label: day, bars: [
              { label: "Good quantity", value: value.good, tone: "good" as const }, { label: "Rejected quantity", value: value.reject, tone: value.reject ? "critical" as const : "neutral" as const },
            ] }))} />
          </DashboardPanel>}
          {role === "QA" && <DashboardPanel title="Quality queue by subject" query={qaQueue} empty={!filteredQueue.length} emptyTitle="Nothing waiting in the quality queue">
            <DashboardBarChart ariaLabel="Quality queue counts by subject" rows={countBy(filteredQueue, (row) => row.subject_type).map((row) => ({ label: SUBJECT[row.label] ?? row.label, bars: [{ label: "Waiting", value: row.value, tone: "attention" as const }] }))} />
          </DashboardPanel>}
          {role === "STORES" && <DashboardPanel title="Available stock versus reorder point" query={reorder} empty={!reorder.data?.length} emptyTitle="No items below their reorder point">
            <p className="dashboard-chart-note">Each row is returned by the reorder API. Values use the item's own reorder point.</p>
            <DashboardBarChart ariaLabel="Available quantity and reorder point for returned items" rows={(reorder.data ?? []).slice(0, 8).map((row) => ({ label: row.item_code, bars: [
              { label: "Available", value: numericValue(row.available), tone: stockTone(row.available, row.reorder_point) },
              { label: "Reorder point", value: numericValue(row.reorder_point), tone: "brand" },
            ] }))} />
          </DashboardPanel>}
          {role === "PURCHASE" && <DashboardPanel title="Purchase orders by status" query={purchaseOrders} empty={!purchaseOrders.data?.length} emptyTitle="No purchase orders returned">
            <DashboardBarChart ariaLabel="Purchase order counts by API status" rows={countBy(purchaseOrders.data ?? [], (row) => row.status).map((row) => ({ label: row.label.replaceAll("_", " "), bars: [{ label: row.label.replaceAll("_", " "), value: row.value, tone: row.tone }] }))} />
          </DashboardPanel>}
          {role === "SALES" && <DashboardPanel title="Sales invoices by status" query={invoices} empty={!filteredInvoices.length} emptyTitle="No invoices returned for this plant scope">
            <DashboardBarChart ariaLabel="Invoice counts by API status" rows={countBy(filteredInvoices, (row) => row.status).map((row) => ({ label: row.label.replaceAll("_", " "), bars: [{ label: row.label.replaceAll("_", " "), value: row.value, tone: row.tone }] }))} />
          </DashboardPanel>}
          {role === "ACCOUNTS" && <DashboardPanel title="Supplier bills by status" query={bills} empty={!bills.data?.length} emptyTitle="No supplier bills returned">
            <DashboardBarChart ariaLabel="Supplier bill counts by API status" rows={countBy(bills.data ?? [], (row) => row.status).map((row) => ({ label: row.label.replaceAll("_", " "), bars: [{ label: row.label.replaceAll("_", " "), value: row.value, tone: row.tone }] }))} />
          </DashboardPanel>}
          {role === "HR" && (plantId ? <DashboardPanel title="Attendance days in the selected plant" query={attendance} empty={!attendance.data?.length} emptyTitle="No attendance summary rows returned">
            <DashboardBarChart ariaLabel="Present and absent days returned by the attendance summary" rows={[{ label: range.month, bars: [
              { label: "Present days", value: sumField(attendance.data ?? [], (row) => row.present_days), tone: "good" },
              { label: "Absent days", value: sumField(attendance.data ?? [], (row) => row.absent_days), tone: sumField(attendance.data ?? [], (row) => row.absent_days) === 0 ? "good" : sumField(attendance.data ?? [], (row) => row.absent_days) === null ? "neutral" : "attention" },
            ] }]} />
          </DashboardPanel> : <Card title="Attendance summary"><DashboardUnavailable message="Choose a specific plant; the attendance summary endpoint requires unit_id." /></Card>)}
          {role === "MAINT" && (plantId ? <DashboardPanel title="Reliability by machine" query={reliability} empty={!reliability.data?.machines.length} emptyTitle="No machine reliability rows returned">
            <DashboardBarChart ariaLabel="Machine breakdowns and downtime from the reliability endpoint" rows={(reliability.data?.machines ?? []).map((machine) => ({ label: machine.machine_code, bars: [
              { label: "Breakdowns", value: machine.breakdowns, tone: "brand" as const },
              { label: "Downtime hours", value: machine.downtime_hours, tone: "brand" as const },
            ] }))} />
          </DashboardPanel> : <Card title="Reliability summary"><DashboardUnavailable message="Choose a specific plant; the reliability endpoint requires unit_id." /></Card>)}
        </div>
        {role === "OPERATOR" && <p className="dashboard-footnote">Route-stage counts are plant-scope WIP. The current API does not identify which lots are assigned to this Operator.</p>}
      </section>

      <section className="dashboard-section" aria-labelledby="dashboard-department-title">
        <div className="dashboard-section-heading"><div><h2 id="dashboard-department-title">Department overview</h2><h3 className="dashboard-role-overview-title">{title}</h3><p>Selected scope and available API records.</p></div></div>
        <div className="dashboard-overview-grid">
          {hasModule("manufacturing") && ["PLANT_HEAD", "ADMIN", "MD", "OPERATOR", "PROD"].includes(role) && <Card title={role === "OPERATOR" ? "Route stage counts" : "Work in progress by stage"} actions={<Link to="/manufacturing/board">Open production board</Link>}>
            {wip.isPending ? <Spinner /> : wip.error ? <ErrorAlert error={wip.error} onRetry={() => void wip.refetch()} /> : !stages.length ? <EmptyState title="No lots in production" /> : <div className="dashboard-record-list">{stages.map((stage) => <div className="dashboard-record-row" key={`${stage.route}:${stage.stage}`}><span><strong>{stage.stage}</strong><small>{stage.route}</small></span><DashboardStatus tone="brand">{stage.lots} {stage.lots === 1 ? "lot" : "lots"}</DashboardStatus></div>)}</div>}
          </Card>}
          {role === "QA" && <Card title="Quality records" actions={<Link to="/quality/ncrs">Open NCRs</Link>}>
            <div className="dashboard-facts"><div><span>Waiting for QA</span><strong>{qaQueue.isPending || qaQueue.isError ? "—" : filteredQueue.length}</strong></div><div><span>Recorded inspections</span><strong>{inspections.isPending || inspections.isError ? "—" : filteredInspections.length}</strong></div><div><span>Open NCRs</span><strong>{ncrs.isPending || ncrs.isError ? "—" : filteredNcrs.filter((row) => !["CLOSED", "RESOLVED"].includes(row.status.toUpperCase())).length}</strong></div></div>
            {plantId && <p className="dashboard-chart-note">Quality queue, inspection and NCR rows are filtered to the selected plant after load.</p>}
            {inspections.error && <ErrorAlert error={inspections.error} onRetry={() => void inspections.refetch()} />}{ncrs.error && <ErrorAlert error={ncrs.error} onRetry={() => void ncrs.refetch()} />}
          </Card>}
          {role === "STORES" && <Card title="Stock and replenishment" actions={<Link to="/inventory">Open inventory</Link>}>
            {reorder.isPending || stock.isPending ? <Spinner /> : reorder.error ? <ErrorAlert error={reorder.error} onRetry={() => void reorder.refetch()} /> : !reorder.data?.length ? <EmptyState title="No items below reorder point" /> : <div className="dashboard-record-list">{reorder.data.slice(0, 6).map((row) => <div className="dashboard-record-row" key={row.item_id}><span><strong>{row.item_code}</strong><small>{row.item_name} · available {qty(row.available)} · reorder point {qty(row.reorder_point)}</small></span><DashboardStatus tone={stockTone(row.available, row.reorder_point)}>{numericValue(row.available) === 0 ? "Critical" : "Below reorder"}</DashboardStatus></div>)}</div>}
          </Card>}
          {role === "PURCHASE" && <Card title="Procurement flow" actions={<Link to="/procurement/purchase-orders">Open purchase orders</Link>}>
            {purchaseOrders.isPending || indents.isPending ? <Spinner /> : purchaseOrders.error ? <ErrorAlert error={purchaseOrders.error} onRetry={() => void purchaseOrders.refetch()} /> : <div className="dashboard-facts"><div><span>Purchase indents</span><strong>{indents.data?.length ?? "—"}</strong></div><div><span>Purchase orders</span><strong>{purchaseOrders.data?.length ?? "—"}</strong></div><div><span>Late delivery lines <small>(plant independent)</small></span><strong className={late.data?.length ? "dashboard-value-critical" : ""}>{late.data?.length ?? "—"}</strong></div></div>}
            {indents.error && <ErrorAlert error={indents.error} onRetry={() => void indents.refetch()} />}
          </Card>}
          {role === "SALES" && <Card title="Sales and dispatch records" actions={<Link to="/sales">Open sales</Link>}>
            {[salesOrders, dispatches, invoices].some((query) => query.isPending) ? <Spinner /> : [salesOrders, dispatches, invoices].some((query) => query.isError) ? <ErrorAlert error={salesOrders.error ?? dispatches.error ?? invoices.error} onRetry={() => { void salesOrders.refetch(); void dispatches.refetch(); void invoices.refetch(); }} /> : <div className="dashboard-facts"><div><span>Sales orders</span><strong>{filteredOrders.length}</strong></div><div><span>Dispatches</span><strong>{filteredDispatches.length}</strong></div><div><span>Invoices</span><strong>{filteredInvoices.length}</strong></div></div>}
            <p className="dashboard-chart-note">These list endpoints do not accept unit_id; selected-plant totals are filtered from returned rows. {clientPlantScope}</p>
          </Card>}
          {role === "ACCOUNTS" && <Card title="Finance records" actions={<Link to="/finance">Open finance</Link>}>
            {bills.isPending || receipts.isPending ? <Spinner /> : bills.error ? <ErrorAlert error={bills.error} onRetry={() => void bills.refetch()} /> : receipts.error ? <ErrorAlert error={receipts.error} onRetry={() => void receipts.refetch()} /> : <div className="dashboard-facts"><div><span>Supplier bills</span><strong>{bills.data?.length ?? 0}</strong></div><div><span>Outstanding</span><strong>{money(moneyTotal(bills.data ?? [], (row) => row.outstanding) ?? 0)}</strong></div><div><span>Receipts</span><strong>{receipts.data?.length ?? 0}</strong></div></div>}
          </Card>}
          {role === "HR" && <Card title="People and attendance" actions={<Link to="/hr/attendance">Open attendance</Link>}>
            {plantId ? attendance.isPending ? <Spinner /> : attendance.error ? <ErrorAlert error={attendance.error} onRetry={() => void attendance.refetch()} /> : <div className="dashboard-facts"><div><span>Employees in summary</span><strong>{attendance.data?.length ?? 0}</strong></div><div><span>Present days</span><strong>{sumField(attendance.data ?? [], (row) => row.present_days) ?? 0}</strong></div><div><span>Absent days</span><strong>{sumField(attendance.data ?? [], (row) => row.absent_days) ?? 0}</strong></div></div> : <DashboardUnavailable message="Choose a specific plant; the attendance summary endpoint requires unit_id." />}
          </Card>}
          {role === "MAINT" && <Card title="Maintenance health" actions={<Link to="/maintenance">Open maintenance</Link>}>
            {plantId ? reliability.isPending || pmPlans.isPending || breakdowns.isPending ? <Spinner /> : reliability.error ? <ErrorAlert error={reliability.error} onRetry={() => void reliability.refetch()} /> : <div className="dashboard-facts"><div><span>Machines in reliability window</span><strong>{reliability.data?.machines.length ?? 0}</strong></div><div><span>Breakdown records</span><strong>{breakdowns.data?.length ?? 0}</strong></div><div><span>PM plans</span><strong>{pmPlans.data?.length ?? 0}</strong></div></div> : <DashboardUnavailable message="Choose a specific plant; reliability data requires unit_id." />}
          </Card>}
        </div>
      </section>

      <section className="dashboard-section" aria-labelledby="dashboard-alerts-title">
        <div className="dashboard-section-heading"><div><h2 id="dashboard-alerts-title">Alerts &amp; exceptions</h2><p>Only API-returned conditions are highlighted; unsupported severity remains neutral.</p></div></div>
        <div className="dashboard-alert-grid">
          {hasModule("approvals") && <Link to="/approvals" className="dashboard-alert-card"><span>Approvals</span>{approvalCount.isPending ? <span className="skeleton dashboard-alert-skeleton" role="status" aria-label="Loading approvals" /> : approvalCount.error ? <strong>Could not load</strong> : <><strong>{approvalCount.data?.overdue ?? 0} overdue</strong><DashboardStatus tone={approvalCount.data?.overdue ? "critical" : approvalCount.data?.pending ? "attention" : "good"}>{approvalCount.data?.overdue ? "Overdue" : approvalCount.data?.pending ? "Pending" : "Clear"}</DashboardStatus></>}</Link>}
          {hasModule("quality") && <Link to="/quality/queue" className="dashboard-alert-card"><span>Quality queue</span>{qaQueue.isPending ? <span className="skeleton dashboard-alert-skeleton" role="status" aria-label="Loading quality queue" /> : qaQueue.error ? <strong>Could not load</strong> : <><strong>{filteredQueue.length} waiting</strong><DashboardStatus tone={filteredQueue.length ? "attention" : "good"}>{filteredQueue.length ? "Action required" : "Clear"}</DashboardStatus></>}</Link>}
          {hasModule("procurement") && <Link to="/procurement/purchase-orders" className="dashboard-alert-card"><span>Late supplier lines</span>{late.isPending ? <span className="skeleton dashboard-alert-skeleton" role="status" aria-label="Loading late supplier lines" /> : late.error ? <strong>Could not load</strong> : <><strong>{late.data?.length ?? 0} late</strong><DashboardStatus tone={late.data?.length ? "critical" : "good"}>{late.data?.length ? "Overdue" : "Clear"}</DashboardStatus>{plantId && <small>{plantIndependent}</small>}</>}</Link>}
          {hasModule("inventory") && <Link to="/inventory" className="dashboard-alert-card"><span>Below reorder point</span>{reorder.isPending ? <span className="skeleton dashboard-alert-skeleton" role="status" aria-label="Loading reorder list" /> : reorder.error ? <strong>Could not load</strong> : <><strong>{reorder.data?.length ?? 0} items</strong><DashboardStatus tone={reorder.data?.some((row) => numericValue(row.available) === 0) ? "critical" : reorder.data?.length ? "attention" : "good"}>{reorder.data?.some((row) => numericValue(row.available) === 0) ? "Zero available" : reorder.data?.length ? "Reorder" : "Healthy"}</DashboardStatus></>}</Link>}
          {hasModule("inventory") && <Link to="/inventory" className="dashboard-alert-card"><span>Lots expiring within 30 days</span>{expiring.isPending ? <span className="skeleton dashboard-alert-skeleton" role="status" aria-label="Loading expiring lots" /> : expiring.error ? <strong>Could not load</strong> : <><strong>{expiring.data?.length ?? 0} lots</strong><DashboardStatus tone={expiring.data?.some((row) => row.days_left <= 7) ? "critical" : expiring.data?.length ? "attention" : "good"}>{expiring.data?.some((row) => row.days_left <= 7) ? "Within 7 days" : expiring.data?.length ? "Upcoming" : "Clear"}</DashboardStatus>{plantId && <small>{plantIndependent}</small>}</>}</Link>}
          {role === "MAINT" && <Link to="/maintenance" className="dashboard-alert-card"><span>Preventive maintenance</span>{pmPlans.isPending ? <span className="skeleton dashboard-alert-skeleton" role="status" aria-label="Loading maintenance plans" /> : pmPlans.error ? <strong>Could not load</strong> : <><strong>{pmOverdueCount} overdue</strong><DashboardStatus tone={pmAlertSummary.tone}>{pmAlertSummary.status}</DashboardStatus></>}</Link>}
          {!hasModule("approvals") && !hasModule("quality") && !hasModule("procurement") && !hasModule("inventory") && role !== "MAINT" && <DashboardUnavailable message="No alert feeds are available to this role from its current module grants." />}
        </div>
      </section>

      {role === "PROD" && filteredShifts.length > 0 && <Card title="Shift entry details" actions={<Link to="/manufacturing/shift-entries">Open shift entries</Link>}>
        <p className="dashboard-chart-note">Production quantities are shown by work date. The API exposes operator display names, but not stable user IDs; this is not presented as personal work. {plantId ? clientPlantScope : ""}</p>
        <div className="dashboard-record-list">{filteredShifts.slice(0, 5).map((row) => <div className="dashboard-record-row" key={row.shift_entry_id}><span><strong>{row.work_order_no} · {row.machine_code}</strong><small>{date(row.work_date)} · {row.operator}</small></span><span className="dashboard-record-values">Good {qty(row.good_qty)} · Reject {qty(row.reject_qty)}</span></div>)}</div>
      </Card>}

      {role === "QA" && filteredInspections.length > 0 ? <Card title="Recent inspection results" actions={<Link to="/quality/inspections">Open inspections</Link>}>
        <div className="dashboard-record-list">{filteredInspections.slice(0, 5).map((row) => <div className="dashboard-record-row" key={row.inspection_id}><span><strong>{row.inspection_no}</strong><small>{row.kind ?? "Inspection"} · {date(row.inspected_at)}</small></span><DashboardStatus tone={statusTone(row.result)}>{row.result}</DashboardStatus></div>)}</div>
      </Card> : null}

      {role === "PURCHASE" && late.data?.length ? <Card title="Late supplier deliveries" actions={<>{plantId && <span className="small muted">{plantIndependent}</span>}<Link to="/procurement/purchase-orders">Purchase orders</Link></>}>
        <div className="dashboard-record-list">{late.data.slice(0, 6).map((row, index) => <Link key={`${row.po_id}-${index}`} to={`/procurement/purchase-orders/${row.po_id}`} className="dashboard-record-row"><span><strong>{row.po_no} · {row.item_code}</strong><small>{row.vendor_name} · {qty(row.pending_qty)} pending</small></span><DashboardStatus tone="critical">{row.days_late} day{row.days_late === 1 ? "" : "s"} late</DashboardStatus></Link>)}</div>
      </Card> : null}

      {role === "STORES" && expiring.data?.length ? <Card title="Lots expiring in the next 30 days" actions={<><span className="small muted">{plantIndependent}</span><Link to="/inventory">All stock</Link></>}>
        <div className="table-wrap"><table className="table" style={{ minWidth: 640 }}><thead><tr><th>Lot</th><th>Item</th><th>Store</th><th className="num">On hand</th><th>Expires</th></tr></thead><tbody>
          {expiring.data.slice(0, 8).map((row) => <tr key={row.lot_id}><td className="mono strong">{row.lot_no}</td><td>{row.item_code}</td><td>{row.store_code}</td><td className="num strong">{qty(row.on_hand)}</td><td><Badge tone={row.days_left <= 7 ? "bad" : row.days_left <= 15 ? "warn" : "neutral"}>{relativeDays(row.expiry_at)}</Badge> <span className="small muted">{date(row.expiry_at)}</span></td></tr>)}
        </tbody></table></div>
      </Card> : null}

      {role === "SALES" && filteredInvoices.length > 0 && <Card title="Invoice payment status" actions={<Link to="/sales/invoices">Open invoices</Link>}>
        <div className="dashboard-record-list">{filteredInvoices.slice(0, 6).map((row) => <div key={row.invoice_id} className="dashboard-record-row"><span><strong>{row.invoice_no}</strong><small>{date(row.issue_date)} · {row.customer_code}</small></span><span className="dashboard-record-values">{money(Number(row.gross_amount))} · outstanding {money(Number(row.outstanding))}</span></div>)}</div>
      </Card>}

      {role === "ACCOUNTS" && bills.data?.length ? <Card title="Supplier bill balances" actions={<Link to="/finance">Open supplier bills</Link>}>
        <div className="dashboard-record-list">{bills.data.slice(0, 6).map((row) => <div key={row.bill_id} className="dashboard-record-row"><span><strong>{row.supplier_invoice_no}</strong><small>{row.vendor_code} · {row.status}</small></span><span className="dashboard-record-values">{money(Number(row.outstanding))} outstanding</span></div>)}</div>
      </Card> : null}

      {role === "MAINT" && breakdowns.data?.length ? <Card title="Breakdown status" actions={<Link to="/maintenance/breakdowns">Open breakdowns</Link>}>
        <StatusList rows={countBy(breakdowns.data, (row) => row.status)} emptyText="No breakdown records returned" />
      </Card> : null}
    </div>
  );
}
