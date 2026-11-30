import { Route, Routes, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { useSession } from "../app/session";
import { Card, EmptyState, ErrorAlert, Field, Notice, Spinner, StatusBadge } from "../components/ui";
import { AutoTable } from "../kit/AutoView";
import { call } from "../kit/http";
import { ActionButton, CreatePage, DetailPage, ListPage, NeedInput } from "../kit/Resource";
import { businessDate, businessMonth, date, dateTime, humanize, money } from "../lib/format";
import { compareDecimals } from "./finance-decimals";
import { AccountLedger, amountColumn, BillMatch, checkJournal, CustomerStatementPage, FinanceFacts, FinanceLink, FinanceStatements, FinanceTable, ManualJournalPreview, ReceivablesViews } from "./finance-views";
import { NewReceipt, PaymentAllocations, PaymentProposals, ReceiptAllocations } from "./finance-payments";
import { GstReconcileAction, GstReconciliation, isGstReconciliation } from "./finance-gst";
import { useListParams } from "../lib/useListParams";
import { LinesCard, Panel, Summary, Tabbed, editAction, isStatus } from "./common";

type Row = Record<string, unknown>;
type Schemas = components["schemas"];
const tabs = [
  { to: "/finance/bills", label: "Supplier bills" },
  { to: "/finance/payments", label: "Payments" },
  { to: "/finance/receipts", label: "Receipts" },
  { to: "/finance/receivables", label: "Receivables" },
  { to: "/finance/journals", label: "Journals" },
  { to: "/finance/accounts", label: "Accounts" },
  { to: "/finance/periods", label: "Periods" },
  { to: "/finance/assets", label: "Fixed assets" },
  { to: "/finance/tds", label: "TDS" },
  { to: "/finance/statements", label: "Trial balance" },
];
const T = ({ children }: { children: React.ReactNode }) => <Tabbed title="Finance" tabs={tabs}>{children}</Tabbed>;

/* ---------------- Bills ---------------- */
/** The API cancels MATCHED, EXCEPTION, REJECTED, APPROVED and unpaid BOOKED bills only (FE-P1-038). */
export const billCancellable = (r: Row) =>
  ["MATCHED", "EXCEPTION", "REJECTED", "APPROVED"].includes(String(r.status))
  || (r.status === "BOOKED" && compareDecimals(r.paid_amount ?? 0, 0) === 0);

const Bills = () => (
  <T>
    <ListPage embedded title="Supplier bills" path="/finance/bills" plantParam="unit_id" filters={["vendor_id", "status", { name: "due_by", kind: "date", label: "Due by" }]}
      columns={[{ key: "supplier_invoice_no", label: "Supplier invoice" }, { key: "vendor_code", label: "Vendor" }, { key: "invoice_date" }, { key: "due_date" }, { key: "gross_amount", label: "Amount" }, { key: "outstanding" }, { key: "status" }, { key: "msme_flag", label: "MSME" }]}
      rowLink={(r) => `/finance/bills/${r.bill_id}`} create={{ to: "/finance/bills/new", label: "Enter a bill", permission: "fin.bill" }} />
  </T>
);
const BillDetail = () => (
  <DetailPage path="/finance/bills/{bill_id}" idParam="bill_id" crumbs={[{ label: "Supplier bills", to: "/finance/bills" }]}
    title={(r) => `${r.vendor_code} · ${r.supplier_invoice_no}`} subtitle={(r) => `Three-way match against PO and goods receipt · due ${date(r.due_date as string | null)}`}
    actions={[
      { label: "Send exception for approval", method: "POST", path: "/finance/bills/{bill_id}/submit", permission: "fin.bill", tone: "primary", when: isStatus("EXCEPTION", "UNMATCHED") },
      { label: "Book", method: "POST", path: "/finance/bills/{bill_id}/book", permission: "fin.bill", tone: "primary", when: isStatus("MATCHED", "APPROVED"), confirm: "Book this bill to the ledger?" },
      { label: "Deduct TDS", method: "POST", path: "/finance/tds", permission: "fin.bill", when: isStatus("BOOKED"), initial: (r) => ({ bill_id: r.bill_id }) },
      { label: "Cancel", method: "POST", path: "/finance/bills/{bill_id}/cancel", permission: "fin.bill", tone: "danger", when: billCancellable,
        confirm: (r) => r.status === "BOOKED"
          ? `Cancel this booked bill? A reversal journal is posted for ${money(r.gross_amount as string)} so the ledger no longer shows it.`
          : "Cancel this bill? It has not been booked, so nothing changes in the ledger." },
    ]}
    render={(r) => (
      <>
        <Summary data={r} omit={["exception_note", "gross_amount", "taxable_amount", "tax_amount", "paid_amount", "outstanding"]} />
        <BillMatch bill={r as Schemas["BillOut"]} />
        {(r.journal_id || r.approval_id) ? <Card title="Related records"><FinanceFacts values={{
          ...(r.approval_id ? { Approval: <FinanceLink to={`/approvals/${r.approval_id}`}>Exception approval</FinanceLink> } : {}),
          ...(r.journal_id ? { Journal: <FinanceLink to={`/finance/journals/${r.journal_id}`}>Bill posting</FinanceLink> } : {}),
        }} /></Card> : null}
      </>
    )} />
);

/* ---------------- Payments ---------------- */
const Payments = () => (
  <T>
    <div className="stack">
      <PaymentProposals />
      <ListPage embedded title="Payments" path="/finance/payments" plantParam="unit_id" filters={["vendor_id", "status"]}
        columns={[{ key: "payment_no", label: "Payment" }, { key: "vendor_code", label: "Vendor" }, { key: "amount" }, { key: "payment_date" }, { key: "status" }, { key: "bank_reference", label: "Bank ref" }, { key: "paid_at", label: "Paid" }]}
        rowLink={(r) => `/finance/payments/${r.payment_id}`} actions={<ActionButton action={{ label: "Single payment", method: "POST", path: "/finance/payments", permission: "fin.pay" }} record={{}} />} />
    </div>
  </T>
);
const PaymentDetail = () => (
  <DetailPage path="/finance/payments/{payment_id}" idParam="payment_id" crumbs={[{ label: "Payments", to: "/finance/payments" }]}
    title={(r) => String(r.payment_no)} subtitle={(r) => `${r.vendor_code} · ${money(r.amount as string)}`}
    actions={[
      { label: "Mark paid", method: "POST", path: "/finance/payments/{payment_id}/pay", permission: "fin.pay", tone: "primary", when: isStatus("PROPOSED") },
      { label: "Bank file", method: "GET", path: "/finance/payment-runs/{run_id}/bank-file", download: "/finance/payment-runs/{run_id}/bank-file", permission: "fin.pay",
        when: (r) => !!r.run_id && r.status !== "CANCELLED", downloadName: (r) => `payment-run-${r.run_id}.csv` },
      { label: "Cancel", method: "POST", path: "/finance/payments/{payment_id}/cancel", permission: "fin.pay", tone: "danger", when: isStatus("PROPOSED"), confirm: "Cancel this payment?" },
    ]}
    render={(r) => <>
      <Summary data={r} omit={["amount"]} />
      <PaymentAllocations payment={r as Schemas["PaymentOut"]} />
    </>} />
);

/* ---------------- Receipts & receivables ---------------- */
const Receipts = () => (
  <T>
    <ListPage embedded title="Receipts" path="/finance/receipts" plantParam="unit_id" filters={["customer_id", "status", { name: "unapplied", kind: "bool", label: "Unapplied only" }]}
      columns={[{ key: "receipt_no", label: "Receipt" }, { key: "customer_code", label: "Customer" }, { key: "amount" }, { key: "applied" }, { key: "on_account", label: "On account" }, { key: "receipt_date" }, { key: "reference" }, { key: "status" }]}
      rowLink={(r) => `/finance/receipts/${r.payment_id}`} create={{ to: "/finance/receipts/new", label: "Record receipt", permission: "fin.voucher" }} />
  </T>
);
const ReceiptDetail = () => (
  <DetailPage path="/finance/receipts/{payment_id}" idParam="payment_id" crumbs={[{ label: "Receipts", to: "/finance/receipts" }]}
    title={(r) => String(r.receipt_no)} subtitle={(r) => `${r.customer_code} · ${money(r.amount as string)} · ${money(r.on_account as string)} on account`}
    actions={[
      { label: "Reverse", method: "POST", path: "/finance/receipts/{payment_id}/reverse", permission: "fin.voucher", tone: "danger", when: (r) => r.status !== "CANCELLED",
        overrides: { reason: { hint: "Recorded with the reversal journal (at least 3 characters)." } } },
    ]}
    render={(r, refetch) => <>
      <Summary data={r} omit={["amount", "applied", "on_account"]} />
      <ReceiptAllocations receipt={r as Schemas["ReceiptOut"]} onDone={refetch} />
    </>} />
);
const Receivables = () => <T><ReceivablesViews /></T>;

/* ---------------- Journals, accounts, periods ---------------- */
const Journals = () => (
  <T>
    <ListPage embedded title="Journals" path="/finance/journals" plantParam="unit_id" filters={["status", "source_type", "account_id", { name: "date_from", kind: "date" }, { name: "date_to", kind: "date" }]}
      columns={[{ key: "journal_no", label: "Journal" }, { key: "journal_date", label: "Date" }, { key: "source_type", label: "Source" }, { key: "narration" }, { key: "total_debit", label: "Debit" }, { key: "total_credit", label: "Credit" }, { key: "status" }]}
      rowLink={(r) => `/finance/journals/${r.journal_id}`} create={{ to: "/finance/journals/new", label: "Manual journal", permission: "fin.voucher" }} />
  </T>
);
const JournalDetail = () => (
  <DetailPage path="/finance/journals/{journal_id}" idParam="journal_id" crumbs={[{ label: "Journals", to: "/finance/journals" }]}
    title={(r) => String(r.journal_no)} subtitle={(r) => String(r.narration ?? "")}
    actions={[
      { label: "Edit", method: "PUT", path: "/finance/journals/{journal_id}", permission: "fin.voucher", when: isStatus("DRAFT"), initial: (r) => r, check: checkJournal },
      { label: "Post", method: "POST", path: "/finance/journals/{journal_id}/post", permission: "fin.voucher", tone: "primary", when: isStatus("DRAFT"), confirm: "Post this journal and record it in the ledger?",
        extra: (r) => <FinanceFacts values={{ Date: date(r.journal_date as string), Debit: money(r.total_debit as string), Credit: money(r.total_credit as string) }} /> },
      { label: "Reverse", method: "POST", path: "/finance/journals/{journal_id}/reverse", permission: "fin.voucher", tone: "danger", when: isStatus("POSTED") },
    ]}
    render={(r) => {
      const journal = r as Schemas["JournalOut"];
      return <>
        <Summary data={r} omit={["total_debit", "total_credit"]} />
        <Card title="Journal lines">
          <FinanceFacts values={{ "Total debit": money(journal.total_debit), "Total credit": money(journal.total_credit) }} />
          <FinanceTable rows={journal.lines ?? []} empty="No journal lines" columns={[
            { label: "Account", cell: (line) => <FinanceLink to={`/finance/accounts/${line.account_id}`}>{line.account_code} · {line.account_name}</FinanceLink> },
            { label: "Description", cell: (line) => line.description ?? "—" },
            amountColumn("Debit", "debit"), amountColumn("Credit", "credit"),
          ]} />
        </Card>
      </>;
    }} />
);
const Accounts = () => (
  <T>
    <ListPage embedded title="Chart of accounts" path="/finance/accounts" plantParam="unit_id" filters={["account_type", { name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "account_type", label: "Type" }, { key: "roles", label: "Used for" }, { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> }]}
      rowLink={(r) => `/finance/accounts/${r.account_id}`}
      actions={<>
        <ActionButton action={{ label: "Load standard chart", method: "POST", path: "/finance/accounts/seed-default", permission: "fin.voucher" }} record={{}} />
        <ActionButton action={{ label: "New account", method: "POST", path: "/finance/accounts", permission: "fin.voucher", tone: "primary" }} record={{}} />
      </>} />
    <AccountRoles />
  </T>
);
/** Current role → account mapping for the chosen plant, editable row by row (FE-P1-034). */
const AccountRoles = () => (
  <Panel title="Account roles (which ledger account each posting uses)" path="/finance/account-roles" notFound="No account roles are set for this plant."
    columns={["role", "account_code", "account_name"]}
    rowActions={[{ label: "Change", method: "PUT", path: "/finance/account-roles", permission: "fin.voucher", title: "Change the account for this role",
      initial: (r) => ({ unit_id: r.unit_id, role: r.role, account_id: r.account_id }),
      overrides: (r) => ({ unit_id: { hidden: true, default: r.unit_id }, role: { hidden: true, default: r.role }, account_id: { lookupQuery: { unit_id: r.unit_id } } }),
      extra: (r) => <p className="small muted" style={{ margin: 0 }}>Role <span className="strong">{String(r.role)}</span>, now {String(r.account_code)} · {String(r.account_name)}</p> }]} />
);
const AccountDetail = () => (
  <DetailPage path="/finance/accounts/{account_id}" idParam="account_id" crumbs={[{ label: "Accounts", to: "/finance/accounts" }]}
    title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")} actions={[editAction("/finance/accounts/{account_id}", "fin.voucher")]}
    render={(r) => <><Summary data={r} /><AccountLedger accountId={String(r.account_id)} unitId={String(r.unit_id)} /></>} />
);
function Periods() {
  const { plantId, plants, scopeVersion } = useSession();
  const { filters, setFilter } = useListParams({ status: "" });
  return <T>
    <div className="filters">
      <Field label="Period status"><select className="select" value={filters.status} onChange={(e) => setFilter("status", e.target.value)}>
        <option value="">All</option><option value="OPEN">Open</option><option value="CLOSED">Closed</option>
      </select></Field>
    </div>
    <Panel key={scopeVersion} title="Accounting periods" path="/finance/periods" query={{ unit_id: plantId, status: filters.status }}
      render={(data) => <FinanceTable rows={data as Schemas["PeriodOut"][]} empty="No periods for these filters" columns={[
        { label: "Month", cell: (r) => r.year_month.slice(0, 7) },
        { label: "Plant", cell: (r) => plants.find((p) => p.unit_id === r.unit_id)?.code ?? "—" },
        { label: "Status", cell: (r) => <StatusBadge status={r.status} /> },
        { label: "Lock date", cell: (r) => <>{date(r.lock_date)}{r.locked_by_date && " · Passed"}</> },
        { label: "Draft journals", cell: (r) => r.draft_journals, numeric: true },
        { label: "Closed", cell: (r) => r.closed_at ? dateTime(r.closed_at) : "—" },
        { label: "Closed by", cell: (r) => r.closed_by_name ?? "—" },
      ]} />}
      actions={[
        { label: "Close a month", method: "POST", path: "/finance/periods/close", permission: "fin.voucher", tone: "primary",
          initial: () => ({ unit_id: plantId, month: businessDate().slice(0, 7) }), overrides: { month: { hint: "YYYY-MM, e.g. 2026-10" } }, extra: () => <Notice>Resolve any draft journals in the month before closing it to new postings.</Notice> },
        // Reopening is an administrator's decision in the API (FE-P1-018).
        { label: "Reopen a month", method: "POST", path: "/finance/periods/reopen", permission: "admin", title: "Reopen a closed month", initial: () => ({ unit_id: plantId }),
          overrides: { month: { hint: "YYYY-MM. Postings into this plant and month become possible again; the audit log records who reopened it." } } },
      ]} />
  </T>;
}

/* ---------------- Assets ---------------- */
const Assets = () => (
  <T>
    <div className="stack">
      <ListPage embedded title="Fixed assets" path="/finance/assets" plantParam="unit_id" filters={["status", "category"]}
        columns={[{ key: "asset_code", label: "Asset" }, { key: "description" }, { key: "category" }, { key: "acquisition_date", label: "Acquired" }, { key: "acquisition_cost", label: "Cost" }, { key: "book_value", label: "Book value" }, { key: "status" }]}
        rowLink={(r) => `/finance/assets/${r.asset_id}`} create={{ to: "/finance/assets/new", label: "New asset", permission: "asset.manage" }} />
      <DepreciationRuns />
    </div>
  </T>
);
function DepreciationRuns() {
  const { plantId, scopeVersion } = useSession();
  const { filters, setFilter } = useListParams({ books: "" });
  return <div className="stack">
    <Field label="Depreciation books"><select className="select" value={filters.books} onChange={(e) => setFilter("books", e.target.value)}>
      <option value="">All books</option>
      <option value="COMPANIES_ACT">Companies Act</option>
      <option value="INCOME_TAX">Income tax</option>
    </select></Field>
    <Panel key={scopeVersion} title="Depreciation runs" path="/finance/depreciation-runs" query={{ books: filters.books }}
      columns={["month", "books", "total", "status"]} rowLink={(r) => `/finance/depreciation-runs/${r.depreciation_run_id}`}
      actions={[{ label: "Run depreciation", method: "POST", path: "/finance/depreciation-runs", permission: "asset.manage", tone: "primary",
        initial: () => ({ unit_id: plantId, books: filters.books || "COMPANIES_ACT" }),
        then: (res) => `/finance/depreciation-runs/${res.depreciation_run_id}` }]} />
  </div>;
}

const AssetDetail = () => (
  <DetailPage path="/finance/assets/{asset_id}" idParam="asset_id" crumbs={[{ label: "Fixed assets", to: "/finance/assets" }]}
    title={(r) => `${r.asset_code} · ${r.description}`}
    actions={[editAction("/finance/assets/{asset_id}", "asset.manage"), { label: "Dispose", method: "POST", path: "/finance/assets/{asset_id}/dispose", permission: "asset.manage", tone: "danger", when: isStatus("ACTIVE"),
      extra: () => <Notice>Disposal records a final value and ends active depreciation for this asset.</Notice> }]}
    render={(r) => {
      const asset = r as Schemas["AssetOut"];
      return <>
        <Summary data={r} omit={["book_value", "tax_value", "accumulated_depreciation", "tax_accumulated", "wdv_rate", "it_rate"]} />
        <Card title="Companies Act book"><FinanceFacts values={{
          "Carrying value": money(asset.book_value), "Accumulated depreciation": money(asset.accumulated_depreciation),
          "Written-down value rate": asset.wdv_rate ? `${asset.wdv_rate}%` : "—",
        }} /></Card>
        <Card title="Income tax book"><FinanceFacts values={{
          "Carrying value": money(asset.tax_value), "Accumulated depreciation": money(asset.tax_accumulated),
          "Income tax rate": asset.it_rate ? `${asset.it_rate}%` : "—",
        }} /></Card>
      </>;
    }} />
);
const RunDetail = () => (
  <DetailPage path="/finance/depreciation-runs/{run_id}" idParam="run_id" crumbs={[{ label: "Fixed assets", to: "/finance/assets" }]}
    title={(r) => `Depreciation ${r.month} · ${r.books}`}
    actions={[
      { label: "Post", method: "POST", path: "/finance/depreciation-runs/{run_id}/post", permission: "asset.manage", tone: "primary", when: isStatus("DRAFT"), confirm: "Post this depreciation run?" },
      { label: "Cancel", method: "POST", path: "/finance/depreciation-runs/{run_id}/cancel", permission: "asset.manage", tone: "danger", when: isStatus("DRAFT"), confirm: "Cancel this run?" },
    ]}
    render={(r) => <Card title="Depreciation by asset">
      <FinanceFacts values={{
        Books: humanize(r.books as string), Total: money(r.total as string),
        ...(r.journal_id ? { Journal: <FinanceLink to={`/finance/journals/${r.journal_id}`}>Depreciation posting</FinanceLink> } : {}),
      }} />
      <FinanceTable rows={(r.lines as Schemas["RunLine"][]) ?? []} empty="No assets were included in this run" columns={[
        { label: "Asset", cell: (line) => <FinanceLink to={`/finance/assets/${line.asset_id}`}>{line.asset_code}</FinanceLink> },
        amountColumn("Opening value", "opening_value"), amountColumn("Depreciation", "depreciation_amount"),
        amountColumn("Accumulated", "accumulated_amount"), amountColumn("Closing value", "closing_value"),
      ]} />
    </Card>} />
);

/* ---------------- TDS & statements ---------------- */
const Tds = () => (
  <T>
    <div className="stack">
      <ListPage embedded title="TDS register" path="/finance/tds" plantParam="unit_id" filters={["status", "vendor_id"]}
        columns={[{ key: "vendor_code", label: "Vendor" }, { key: "supplier_invoice_no", label: "Bill" }, { key: "section_code", label: "Section" }, { key: "rate", label: "Rate", render: (r) => r.rate ? `${r.rate}%` : "—" }, { key: "taxable_base", label: "Base" }, { key: "deducted_amount", label: "Deducted" }, { key: "status" }, { key: "challan_no", label: "Challan" },
          { key: "x", label: "", render: (r) => r.status === "OPEN" ? <ActionButton action={{ label: "Cancel", method: "POST", path: "/finance/tds/{entry_id}/cancel", permission: "fin.bill", tone: "danger", params: () => ({ entry_id: String(r.tds_entry_id) }) }} record={r} /> : null }]}
        actions={<ActionButton action={{ label: "Record deposit", method: "POST", path: "/finance/tds/deposit", permission: "fin.bill", tone: "primary" }} record={{}} />} />
      <TdsSummary />
      <TdsPrepare />
    </div>
  </T>
);
function TdsSummary() {
  const { plantId } = useSession();
  const { filters, setFilter } = useListParams({ month: "" });
  const requestedMonth = filters.month || businessMonth();
  const summary = useQuery({
    queryKey: ["tds-summary", plantId, requestedMonth],
    queryFn: () => call<Schemas["SectionRow"][]>("GET", "/finance/tds/summary", { query: { unit_id: plantId, month: requestedMonth } }),
    enabled: !!plantId, retry: false,
  });
  return <Card title="TDS summary by section">
    <Field label="Summary month"><input className="input" type="month" value={requestedMonth.slice(0, 7)} onChange={(e) => setFilter("month", e.target.value ? `${e.target.value}-01` : "")} /></Field>
    {!plantId ? <NeedInput missing={["unit_id"]} /> : summary.isPending ? <Spinner />
      : summary.error ? <ErrorAlert error={summary.error} onRetry={() => void summary.refetch()} />
      : <FinanceTable rows={summary.data} empty="No deductions this month" columns={[
        { label: "Section", cell: (row) => row.section_code }, { label: "Entries", cell: (row) => row.entries, numeric: true },
        amountColumn("Taxable base", "taxable_base"), amountColumn("Deducted", "deducted_amount"), amountColumn("Deposited", "deposited_amount"),
      ]} />}
  </Card>;
}

/** Store the month's summary as the TDS return (FE-P1-035): POST with unit_id and month as query, no body. */
function TdsPrepare() {
  const { plantId, plant, scopeVersion } = useSession();
  const [search] = useSearchParams();
  return (
    <Card title="Prepare the TDS return" actions={plantId &&
      <ActionButton key={scopeVersion} action={{ label: "Prepare return", method: "POST", path: "/finance/tds/summary/prepare", permission: "fin.bill", tone: "primary",
        query: () => ({ unit_id: plantId }), queryInputs: [{ name: "month", label: "Month (any day in it)", type: "date", default: () => search.get("month") || businessMonth() }],
        confirm: `Keep this month's TDS summary${plant ? ` for ${plant.code}` : ""} as the return data? It is rebuilt each time until the return is marked filed.`,
        then: () => "/gst?return_type=TDS" }} record={{}} />
    }>
      {plantId ? <span className="muted small">Preparing saves the monthly TDS return data for {plant?.code}. A filed month is locked.</span>
        : <NeedInput missing={["unit_id"]} />}
    </Card>
  );
}

const Statements = () => <T><FinanceStatements /></T>;

export function FinanceModule() {
  return (
    <Routes>
      <Route index element={<Bills />} />
      <Route path="bills" element={<Bills />} />
      <Route path="bills/new" element={<CreatePage title="Enter a supplier bill" subtitle="Lines are matched to the PO and goods receipt; differences beyond tolerance become an exception for approval." path="/finance/bills" crumbs={[{ label: "Supplier bills", to: "/finance/bills" }]} then={(r) => `/finance/bills/${r.bill_id}`} />} />
      <Route path="bills/:id" element={<BillDetail />} />
      <Route path="payments" element={<Payments />} />
      <Route path="payments/:id" element={<PaymentDetail />} />
      <Route path="receipts" element={<Receipts />} />
      <Route path="receipts/new" element={<NewReceipt />} />
      <Route path="receipts/:id" element={<ReceiptDetail />} />
      <Route path="receivables" element={<Receivables />} />
      <Route path="receivables/:id/statement" element={<CustomerStatementPage />} />
      <Route path="journals" element={<Journals />} />
      <Route path="journals/new" element={<ManualJournalPreview>{(preview) => <CreatePage title="Manual journal" subtitle="Save a balanced draft, then post it to the ledger." path="/finance/journals"
        crumbs={[{ label: "Journals", to: "/finance/journals" }]} then={(r) => `/finance/journals/${r.journal_id}`} check={checkJournal} {...preview} />}</ManualJournalPreview>} />
      <Route path="journals/:id" element={<JournalDetail />} />
      <Route path="accounts" element={<Accounts />} />
      <Route path="accounts/:id" element={<AccountDetail />} />
      <Route path="periods" element={<Periods />} />
      <Route path="assets" element={<Assets />} />
      <Route path="assets/new" element={<CreatePage title="New fixed asset" path="/finance/assets" crumbs={[{ label: "Fixed assets", to: "/finance/assets" }]} then={(r) => `/finance/assets/${r.asset_id}`} />} />
      <Route path="assets/:id" element={<AssetDetail />} />
      <Route path="depreciation-runs/:id" element={<RunDetail />} />
      <Route path="tds" element={<Tds />} />
      <Route path="statements" element={<Statements />} />
    </Routes>
  );
}

/* ---------------- GST ---------------- */
const GstReturns = () => (
  <>
    <ListPageGst />
  </>
);
function ListPageGst() {
  return (
    <Tabbed title="GST & TDS" subtitle="Prepare ERP return data, reconcile supplied GSTR-2B invoices and record filing references." tabs={[{ to: "/gst", label: "GST returns", end: true }, { to: "/finance/tds", label: "TDS" }]}>
      <ListPage embedded title="GST returns" path="/gst/returns" plantParam="unit_id" filters={["return_type"]}
        columns={[{ key: "month" }, { key: "return_type", label: "Return" }, { key: "status" }, { key: "generated_at", label: "Prepared" }, { key: "filed_reference", label: "Filed ref" }]}
        rowLink={(r) => `/gst/returns/${r.return_data_id}`}
        actions={<>
          <GstReconcileAction />
          <ActionButton action={{ label: "Prepare return data", method: "POST", path: "/gst/returns", permission: "gst", tone: "primary",
            overrides: { return_type: { options: [{ value: "GSTR1", label: "GSTR-1" }, { value: "GSTR3B", label: "GSTR-3B" }] } },
            extra: () => <Notice>Preparing a return saves or rebuilds the ERP data for the month. Filing is completed on the GST portal.</Notice>,
            then: (res) => `/gst/returns/${res.return_data_id}` }} record={{}} />
        </>} />
    </Tabbed>
  );
}

/** A saved return's payload: its lists as tables (e.g. GSTR-2B matched / mismatched / missing), the rest as facts. */
export function ReturnPayload({ payload, returnType }: { payload: Row; returnType: string }) {
  if (returnType === "GSTR2B" && isGstReconciliation(payload)) return <GstReconciliation result={payload} />;
  const lists = Object.entries(payload ?? {}).filter(([, v]) => Array.isArray(v));
  const scalars = Object.fromEntries(Object.entries(payload ?? {}).filter(([, v]) => !Array.isArray(v) && (v === null || typeof v !== "object")));
  const objects = Object.entries(payload ?? {}).filter(([, v]) => v && typeof v === "object" && !Array.isArray(v));
  if (!lists.length && !objects.length && !Object.keys(scalars).length) return <Card><EmptyState title="This return has no data" /></Card>;
  return (
    <div className="stack">
      {objects.map(([k, v]) => <Card key={k} title={k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())}><AutoTable rows={[v as Row]} /></Card>)}
      {Object.keys(scalars).length > 0 && <Summary data={scalars} />}
      {lists.map(([k, v]) => <LinesCard key={k} title={k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())} rows={v as Row[]} />)}
    </div>
  );
}

const GstReturnDetail = () => (
  <DetailPage path="/gst/returns/{return_id}" idParam="return_id" crumbs={[{ label: "GST returns", to: "/gst" }]}
    title={(r) => `${r.return_type} · ${String(r.month).slice(0, 7)}`}
    subtitle={(r) => `Saved ${r.generated_at ? dateTime(String(r.generated_at)) : ""}${r.filed_reference ? ` · filed ${r.filed_reference}` : ""}`}
    actions={[{ label: "Mark filed", method: "POST", path: "/gst/returns/{return_id}/file", permission: "gst", tone: "primary", when: isStatus("PREPARED"), extra: () => <Notice>Enter the acknowledgement from a filing already completed on the GST portal.</Notice> }]}
    render={(r) => (
      <>
        <Summary data={r} omit={["payload"]} />
        <ReturnPayload payload={(r.payload as Row) ?? {}} returnType={String(r.return_type)} />
      </>
    )} />
);

export function GstModule() {
  return (
    <Routes>
      <Route index element={<GstReturns />} />
      <Route path="returns/:id" element={<GstReturnDetail />} />
    </Routes>
  );
}
