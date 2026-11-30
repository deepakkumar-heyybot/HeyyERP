import { useId, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router-dom";
import type { components } from "../api/schema";
import { useCanOpen, useSession } from "../app/session";
import { Card, EmptyState, ErrorAlert, Field, Notice, PageHeader, Spinner, StatusBadge } from "../components/ui";
import { call, toQuery } from "../kit/http";
import { NeedInput } from "../kit/Resource";
import { RefPicker } from "../kit/SchemaForm";
import { date, humanize, qty, money } from "../lib/format";
import { formatPaise, sumPaise } from "./finance-decimals";

type Schemas = components["schemas"];
type Row = Record<string, unknown>;
type Column<T> = { label: string; cell: (row: T) => ReactNode; numeric?: boolean };

export function amountColumn<K extends string>(label: string, key: K): Column<Partial<Record<K, string | number | null>>> {
  return { label, cell: (row) => money(row[key]), numeric: true };
}

export function FinanceTable<T>({ rows, columns, empty }: { rows: T[]; columns: Column<NoInfer<T>>[]; empty: string }) {
  if (!rows.length) return <EmptyState title={empty} />;
  return <div className="table-wrap" role="region" aria-label="Table columns" tabIndex={0}>
    <table className="table">
      <thead><tr>{columns.map(({ label, numeric }) => <th key={label} scope="col" className={numeric ? "num" : undefined}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>
        {columns.map(({ label, cell, numeric }) => <td key={label} className={numeric ? "num" : undefined}>{cell(row)}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function FinanceFacts({ values }: { values: Record<string, ReactNode> }) {
  return <dl className="facts">{Object.entries(values).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

export function FinanceLink({ to, children }: { to?: string; children: ReactNode }) {
  const canOpen = useCanOpen();
  return to && canOpen(to) ? <Link to={to}>{children}</Link> : <>{children}</>;
}

type Period = { date_from: string; date_to: string };

function usePeriod() {
  const [search, setSearch] = useSearchParams();
  const period = { date_from: search.get("date_from") ?? "", date_to: search.get("date_to") ?? "" };
  const invalid = !!period.date_from && !!period.date_to && period.date_from > period.date_to;
  function change(key: keyof Period, value: string) {
    setSearch((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set(key, value);
      else next.delete(key);
      return next;
    }, { replace: true });
  }
  return {
    period, invalid, controls: <div className="filters">
      <Field label="From date"><input type="date" className="input" value={period.date_from} onChange={(e) => change("date_from", e.target.value)} /></Field>
      <Field label="To date"><input type="date" className="input" value={period.date_to} onChange={(e) => change("date_to", e.target.value)} /></Field>
    </div>,
  };
}

function PeriodLabel({ period }: { period: Period }) {
  return <p className="small muted">{date(period.date_from)} to {date(period.date_to)}</p>;
}

export function AccountLedger({ accountId, unitId }: { accountId: string; unitId: string }) {
  const { plantId, plant, scopeVersion } = useSession();
  const { period, invalid, controls } = usePeriod();
  const [search] = useSearchParams();
  const fromTrial = search.has("date_from") || search.has("date_to");
  const statementQuery = toQuery({ ...period, unit_ids: search.getAll("unit_ids") });
  const q = useQuery({
    queryKey: ["account-ledger", accountId, scopeVersion, period],
    queryFn: () => call<Schemas["heyyerp_api__finance__journals__Statement"]>("GET", "/finance/accounts/{account_id}/ledger", { params: { account_id: accountId }, query: period }),
    enabled: !invalid, retry: false,
  });
  return <Card title="Account ledger" actions={fromTrial && unitId === plantId && <FinanceLink to={`/finance/statements${statementQuery}`}>Trial balance for this period</FinanceLink>}>
    {controls}
    {invalid ? <Notice tone="warn">The end date must be on or after the start date.</Notice>
      : q.isPending ? <Spinner /> : q.error ? <ErrorAlert error={q.error} onRetry={() => void q.refetch()} /> : <>
        <PeriodLabel period={q.data} />
        {unitId !== plantId && plant && <p className="small muted">This ledger follows the account’s plant. The selected plant is {plant.code}.</p>}
        <FinanceFacts values={{ Opening: money(q.data.opening), Closing: money(q.data.closing) }} />
        <FinanceTable rows={q.data.lines} empty="No journal entries in this period" columns={[
          { label: "Date", cell: (line) => date(line.journal_date) },
          { label: "Journal", cell: (line) => <FinanceLink to={`/finance/journals/${line.journal_id}`}>{line.journal_no}</FinanceLink> },
          { label: "Description", cell: (line) => line.description ?? line.narration ?? "—" },
          amountColumn("Debit", "debit"), amountColumn("Credit", "credit"),
          amountColumn("Running balance", "balance"),
        ]} />
      </>}
  </Card>;
}

export function FinanceStatements() {
  const { plantId, plants } = useSession();
  const { period, invalid, controls } = usePeriod();
  const [search, setSearch] = useSearchParams();
  const selectedUnits = search.getAll("unit_ids").filter((id) => plants.some((p) => p.unit_id === id));
  const trial = useQuery({
    queryKey: ["trial-balance", plantId, period],
    queryFn: () => call<Schemas["TrialBalance"]>("GET", "/finance/trial-balance", { query: { unit_id: plantId, ...period } }),
    enabled: !!plantId && !invalid, retry: false,
  });
  const consolidation = useQuery({
    queryKey: ["finance-consolidation", period, selectedUnits, plants.map((p) => p.unit_id)],
    queryFn: () => call<Schemas["Consolidation"]>("GET", "/finance/consolidation", { query: { ...period, unit_ids: selectedUnits } }),
    enabled: plants.length > 0 && !invalid, retry: false,
  });
  return <div className="stack">
    <Card title="Reporting period">{controls}
      {invalid && <Notice tone="warn">The end date must be on or after the start date.</Notice>}
    </Card>
    <Card title="Trial balance">
      {!plantId ? <NeedInput missing={["unit_id"]} /> : invalid ? null
        : trial.isPending ? <Spinner /> : trial.error ? <ErrorAlert error={trial.error} onRetry={() => void trial.refetch()} /> : <>
          <PeriodLabel period={trial.data} />
          <FinanceFacts values={{
            Status: <StatusBadge status={trial.data.balanced ? "Balanced" : "Out of balance"} />,
            "Total debit": money(trial.data.total_debit), "Total credit": money(trial.data.total_credit),
          }} />
          <FinanceTable rows={trial.data.rows} empty="No account activity or opening balances" columns={[
            { label: "Account", cell: (r) => <FinanceLink to={`/finance/accounts/${r.account_id}${toQuery({ date_from: trial.data.date_from, date_to: trial.data.date_to, unit_ids: selectedUnits })}`}>{r.code} · {r.name}</FinanceLink> },
            { label: "Type", cell: (r) => humanize(r.account_type) },
            amountColumn("Opening", "opening"), amountColumn("Debit", "debit"),
            amountColumn("Credit", "credit"), amountColumn("Closing", "closing"),
          ]} />
        </>}
    </Card>
    <Card title="Consolidation">
      {plants.length ? <>
        <fieldset className="filters" style={{ border: 0 }}>
          <legend>Plants to consolidate</legend>
          {plants.map((p) => <label key={p.unit_id} className="row">
            <input type="checkbox" checked={selectedUnits.includes(p.unit_id)} onChange={(e) => {
              const units = e.target.checked ? [...selectedUnits, p.unit_id] : selectedUnits.filter((id) => id !== p.unit_id);
              setSearch((current) => {
                const next = new URLSearchParams(current);
                next.delete("unit_ids");
                units.forEach((id) => next.append("unit_ids", id));
                return next;
              }, { replace: true });
            }} />{p.code}
          </label>)}
          {!selectedUnits.length && <span className="muted small">All available plants</span>}
        </fieldset>
        {invalid ? null : consolidation.isPending ? <Spinner />
          : consolidation.error ? <ErrorAlert error={consolidation.error} onRetry={() => void consolidation.refetch()} /> : <>
            <PeriodLabel period={consolidation.data} />
            <FinanceFacts values={{
              Status: <StatusBadge status={consolidation.data.balanced ? "Balanced" : "Out of balance"} />,
              "Receivables / payables difference": money(consolidation.data.receivable_payable_difference),
              "Sales / purchases difference": money(consolidation.data.sales_purchases_difference),
            }} />
            <FinanceTable rows={consolidation.data.rows} empty="No consolidation activity in this period" columns={[
              { label: "Account", cell: (row) => <>{row.code} · {row.name}{row.inter_unit && " (inter-unit)"}</> },
              { label: "Type", cell: (row) => humanize(row.account_type) },
              amountColumn("Debit", "debit"), amountColumn("Credit", "credit"), amountColumn("Combined", "combined"),
              amountColumn("Eliminated", "eliminated"), amountColumn("Consolidated", "consolidated"),
            ]} />
          </>}
      </> : <NeedInput missing={["unit_id"]} />}
    </Card>
  </div>;
}

export function CustomerStatement({ customerId, heading = "Customer statement", unitId }: { customerId: string; heading?: string; unitId?: string | null }) {
  const { plantId, plants } = useSession();
  const selection = unitId ?? plantId;
  const plant = plants.find((option) => option.unit_id === selection);
  const q = useQuery({
    queryKey: ["customer-statement", customerId, plant?.unit_id],
    queryFn: () => call<Schemas["heyyerp_api__finance__receivables__Statement"]>("GET", "/finance/customers/{customer_id}/statement", {
      params: { customer_id: customerId }, query: { unit_id: plant?.unit_id },
    }), enabled: !!customerId && !!plant, retry: false,
  });
  return <Card title={heading}>
    {unitId != null && !plant ? <Notice tone="warn">Customer statement is unavailable for that plant. Check your available plants before trying again.</Notice> : !plant ? <NeedInput missing={["unit_id"]} /> : q.isPending ? <Spinner /> : q.error ? <ErrorAlert error={q.error} onRetry={() => void q.refetch()} /> : <>
      <FinanceFacts values={{
        Customer: <FinanceLink to={`/masters/customers/${q.data.customer_id}`}>{q.data.customer_code}</FinanceLink>,
        Plant: `${plant.code} · ${plant.name}`,
        "Opening (before first entry)": money("0.00"), Closing: money(q.data.balance),
      }} />
      <FinanceTable rows={q.data.lines} empty="No issued invoices or received payments for this plant" columns={[
        { label: "Date", cell: (row) => date(row.date) }, { label: "Type", cell: (row) => humanize(row.kind) },
        { label: "Reference", cell: (row) => row.reference },
        amountColumn("Debit", "debit"), amountColumn("Credit", "credit"), amountColumn("Running balance", "balance"),
      ]} />
    </>}
  </Card>;
}

export function CustomerStatementPage() {
  const { id = "" } = useParams();
  const [search] = useSearchParams();
  const asOf = search.get("as_of");
  const customerFilter = search.get("customer_id");
  return <>
    <PageHeader title="Customer statement" actions={<FinanceLink to={`/finance/receivables${toQuery({ as_of: asOf, customer_id: customerFilter })}`}>Back to receivables</FinanceLink>} />
    <CustomerStatement customerId={id} heading="Statement activity" unitId={search.get("unit_id")} />
  </>;
}

export function ReceivablesViews() {
  const { plantId } = useSession();
  const [search, setSearch] = useSearchParams();
  const asOf = search.get("as_of") ?? "";
  const customerId = search.get("customer_id") ?? "";
  const pickerId = useId();
  const change = (key: string, value: string) => setSearch((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: true });
  const ageing = useQuery({
    queryKey: ["receivable-ageing", plantId, asOf],
    queryFn: () => call<Schemas["Ageing"]>("GET", "/finance/receivables/ageing", { query: { unit_id: plantId, as_of: asOf } }),
    enabled: !!plantId, retry: false,
  });
  const collections = useQuery({
    queryKey: ["receivable-collections", plantId, asOf, customerId],
    queryFn: () => call<Schemas["CollectionRow"][]>("GET", "/finance/receivables/collections", { query: { unit_id: plantId, as_of: asOf, customer_id: customerId } }),
    enabled: !!plantId, retry: false,
  });
  const statement = (id: string) => `/finance/receivables/${id}/statement${toQuery({ as_of: asOf, customer_id: customerId, unit_id: plantId })}`;
  const buckets = {
    not_due: "Not due", d1_30: "1–30 days", d31_60: "31–60 days", d61_90: "61–90 days", over_90: "Over 90 days",
    total: "Total outstanding", on_account: "On account", net: "Net",
  } as const;
  if (!plantId) return <NeedInput missing={["unit_id"]} />;
  return <div className="stack">
    <Card title="Receivables date">
      <Field label="As of"><input className="input" type="date" value={asOf} onChange={(e) => change("as_of", e.target.value)} /></Field>
    </Card>
    <Card title="Ageing by customer">
      {ageing.isPending ? <Spinner /> : ageing.error ? <ErrorAlert error={ageing.error} onRetry={() => void ageing.refetch()} /> : <>
        <p className="small muted">As of {date(ageing.data.as_of)}</p>
        <FinanceFacts values={Object.fromEntries(Object.entries(buckets).map(([key, label]) => [label, money(ageing.data.totals[key])]))} />
        <FinanceTable rows={ageing.data.rows} empty="No receivable balances" columns={[
          { label: "Customer statement", cell: (r) => <FinanceLink to={statement(r.customer_id)}>{r.customer_code} · {r.customer_name}</FinanceLink> },
          ...Object.entries(buckets).map(([key, label]) => amountColumn(label, key as keyof typeof buckets)),
        ]} />
      </>}
    </Card>
    <Card title="Collections">
      <Field label="Filter collections by customer"><RefPicker id={pickerId} name="customer_id" value={customerId} onChange={(value) => change("customer_id", value)} /></Field>
      {collections.isPending ? <Spinner /> : collections.error ? <ErrorAlert error={collections.error} onRetry={() => void collections.refetch()} />
        : <FinanceTable rows={collections.data} empty="No outstanding invoices for these filters" columns={[
          { label: "Invoice", cell: (r) => <FinanceLink to={`/sales/invoices/${r.invoice_id}`}>{r.invoice_no}</FinanceLink> },
          { label: "Customer statement", cell: (r) => <FinanceLink to={statement(r.customer_id)}>{r.customer_code} · {r.customer_name}</FinanceLink> },
          { label: "Issued", cell: (r) => date(r.issue_date) }, { label: "Due", cell: (r) => date(r.due_date) },
          { label: "Days overdue", cell: (r) => r.days_overdue, numeric: true }, amountColumn("Outstanding", "outstanding"),
          { label: "Last receipt", cell: (r) => date(r.last_receipt_date) },
        ]} />}
    </Card>
  </div>;
}

export function BillMatch({ bill }: { bill: Schemas["BillOut"] }) {
  return <Card title="PO, receipt and supplier invoice">
    {bill.exception_note && <Notice tone="warn">{bill.exception_note}</Notice>}
    <FinanceFacts values={{
      "Taxable amount": money(bill.taxable_amount), Tax: money(bill.tax_amount), Gross: money(bill.gross_amount),
      Paid: money(bill.paid_amount), Outstanding: money(bill.outstanding),
    }} />
    <FinanceTable rows={bill.lines ?? []} empty="No invoice lines" columns={[
      { label: "Invoice line", cell: (r) => <>{r.line_no}. {r.description}</> },
      { label: "PO line reference", cell: (r) => r.po_line_id ? <span className="mono small">{r.po_line_id}</span> : "—" },
      { label: "Receipt line reference", cell: (r) => r.grn_line_id ? <span className="mono small">{r.grn_line_id}</span> : "—" },
      { label: "Invoiced quantity", cell: (r) => qty(r.quantity), numeric: true },
      amountColumn("Invoiced rate", "unit_rate"), amountColumn("Taxable amount", "taxable_amount"), amountColumn("Tax", "tax_amount"),
      { label: "Match", cell: (r) => <StatusBadge status={r.match_status} /> },
      { label: "Quantity over receipt", cell: (r) => qty(r.qty_variance), numeric: true },
      amountColumn("Rate difference from PO", "rate_variance"),
    ]} />
    <p className="small muted">The match reports the billed values, linked line references and differences recorded by the ERP.</p>
  </Card>;
}

export function JournalTotals({ lines }: { lines: Row[] }) {
  const debit = sumPaise(lines.map((line) => line.debit ?? 0));
  const credit = sumPaise(lines.map((line) => line.credit ?? 0));
  return <div aria-live="polite"><FinanceFacts values={{
    "Draft debit": debit === null ? "—" : formatPaise(debit), "Draft credit": credit === null ? "—" : formatPaise(credit),
    Difference: debit === null || credit === null ? "—" : formatPaise(debit - credit),
  }} /></div>;
}

export function ManualJournalPreview({ children }: { children: (props: { onValuesChange: (values: Row) => void; extra: ReactNode }) => ReactNode }) {
  const [lines, setLines] = useState<Row[]>([]);
  return children({ onValuesChange: (values) => setLines((values.lines as Row[]) ?? []), extra: <JournalTotals lines={lines} /> });
}

export function checkJournal(body: Row) {
  const lines = (body.lines as Row[]) ?? [];
  const errors: Record<string, string> = {};
  lines.forEach((line, index) => {
    const debit = sumPaise([line.debit ?? 0]);
    const credit = sumPaise([line.credit ?? 0]);
    if (debit === null || credit === null || debit < 0n || credit < 0n || (debit > 0n) === (credit > 0n)) {
      errors[`lines.${index}.debit`] = "Enter a positive amount on one side and zero on the other, with up to two decimal places.";
    }
    if (!!line.party_type !== !!line.party_id) errors[`lines.${index}.party_id`] = "Select both the party type and the party.";
  });
  const debit = sumPaise(lines.map((line) => line.debit ?? 0));
  const credit = sumPaise(lines.map((line) => line.credit ?? 0));
  if (lines.length < 2) errors.lines = "Add at least two journal lines.";
  else if (debit !== null && credit !== null && debit !== credit) {
    errors.lines = `Debit ${formatPaise(debit)} and credit ${formatPaise(credit)} must be equal.`;
  }
  return Object.keys(errors).length ? errors : null;
}
