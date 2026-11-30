import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { ApiError } from "../api/client";
import { useDraft } from "../app/drafts";
import { useSession } from "../app/session";
import { Card, Dialog, ErrorAlert, Notice, Pager, useToast } from "../components/ui";
import { call } from "../kit/http";
import { useOpenAfterSave } from "../kit/Resource";
import { errorMap } from "../kit/SchemaForm";
import { businessMonth, money } from "../lib/format";
import { decimalUnits } from "./finance-decimals";
import { amountColumn, FinanceFacts, FinanceLink, FinanceTable } from "./finance-views";

type Schemas = components["schemas"];
const fields = {
  supplier_gstin: "Supplier GSTIN",
  invoice_no: "Supplier invoice number",
  invoice_date: "Invoice date",
  taxable_amount: "Taxable amount",
  tax_amount: "Tax amount",
} as const;
type FieldKey = keyof typeof fields;
type Line = Record<FieldKey, string>;
type DraftLine = { key: string; line: Line };
type Errors = Record<string, string>;
const keys = Object.keys(fields) as FieldKey[];
const blank = (): DraftLine => ({ key: crypto.randomUUID(), line: { supplier_gstin: "", invoice_no: "", invoice_date: "", taxable_amount: "", tax_amount: "" } });
const pageSize = 20;
const maxLines = 5000;

function validate(rows: DraftLine[]): { lines: Schemas["Reported"][]; errors: Errors } {
  const errors: Errors = {};
  const lines = rows.map(({ line }, index) => {
    const supplier_gstin = line.supplier_gstin.trim();
    const invoice_no = line.invoice_no.trim();
    if (supplier_gstin.length !== 15) errors[`lines.${index}.supplier_gstin`] = "Enter the 15-character GSTIN.";
    if (!invoice_no || invoice_no.length > 40) errors[`lines.${index}.invoice_no`] = "Enter an invoice number of 1 to 40 characters.";
    for (const key of ["taxable_amount", "tax_amount"] as const) {
      const cents = decimalUnits(line[key], 2);
      if (cents === null || cents < 0n || cents >= 10n ** 18n) {
        errors[`lines.${index}.${key}`] = "Enter a nonnegative amount with up to 16 whole digits and two decimal places.";
      }
    }
    const invoice_date = line.invoice_date;
    if (invoice_date) {
      const parsed = new Date(invoice_date + "T00:00:00Z");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(invoice_date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== invoice_date) {
        errors[`lines.${index}.invoice_date`] = "Use a calendar date in YYYY-MM-DD format.";
      }
    }
    return {
      supplier_gstin, invoice_no, ...(invoice_date ? { invoice_date } : {}),
      taxable_amount: line.taxable_amount.trim(), tax_amount: line.tax_amount.trim(),
    };
  });
  return { lines, errors };
}

function PasteLines({ onAdd, onChange, room }: { onAdd: (lines: DraftLine[]) => void; onChange: (dirty: boolean) => void; room: number }) {
  const [paste, setPaste] = useState("");
  const [error, setError] = useState("");
  function add() {
    const records = paste.split(/\r?\n/).filter((row) => row.trim());
    if (records.length > room) { setError(`You can add up to ${room} more rows.`); return; }
    const cells = records.map((row) => row.split("\t").map((value) => value.trim()));
    const invalid = cells.findIndex((row) => row.length !== keys.length);
    if (invalid !== -1) { setError(`Pasted row ${invalid + 1} must have five tab-separated columns.`); return; }
    const lines = cells.map(([supplier_gstin, invoice_no, invoice_date, taxable_amount, tax_amount]) => ({
      key: crypto.randomUUID(), line: { supplier_gstin, invoice_no, invoice_date, taxable_amount, tax_amount },
    }));
    onAdd(lines);
    setPaste("");
    setError("");
  }
  return <details>
    <summary className="strong">Paste rows from a spreadsheet</summary>
    <label className="field">
      <span className="label">Tab-separated invoice rows</span>
      <textarea className="textarea" rows={4} value={paste} onChange={(e) => { setPaste(e.target.value); onChange(!!e.target.value.trim()); setError(""); }} />
      <span className="hint">Copy five columns without headers in this order: Supplier GSTIN, invoice number, invoice date (YYYY-MM-DD or blank), taxable amount and tax amount.</span>
    </label>
    {error && <p className="error" role="alert">{error}</p>}
    <button type="button" className="btn" disabled={!paste.trim()} onClick={add}>Add pasted rows</button>
  </details>;
}

function ReconcileForm({ plantId, plantCode, close }: { plantId: string; plantCode?: string; close: () => void }) {
  const [defaultMonth] = useState(() => businessMonth().slice(0, 7));
  const [month, setMonth] = useState(defaultMonth);
  const [rows, setRows] = useState<DraftLine[]>(() => [blank()]);
  const [offset, setOffset] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [pasteDirty, setPasteDirty] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const formId = useId();
  const openAfterSave = useOpenAfterSave();
  const qc = useQueryClient();
  const toast = useToast();
  const empty = rows.length === 1 && Object.values(rows[0].line).every((value) => !value);
  const { markClean } = useDraft(form, pasteDirty || month !== defaultMonth || !empty);
  const mutation = useMutation({
    retry: false,
    mutationFn: (body: Schemas["ReconcileIn"]) => call<Schemas["ReturnOut"]>("POST", "/gst/gstr2b/reconcile", { body }),
  });
  const uncertain = mutation.error instanceof ApiError && (mutation.error.status === 0 || mutation.error.status >= 500);
  const visibleErrors = { ...errorMap(mutation.error), ...errors };

  function updateRows(next: DraftLine[]) {
    setRows(next);
    setErrors({});
    mutation.reset();
  }

  function showFirstError(found: Errors) {
    const first = Object.keys(found)[0];
    const row = /^lines\.(\d+)\./.exec(first ?? "");
    if (row) setOffset(Math.floor(Number(row[1]) / pageSize) * pageSize);
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (mutation.isPending || uncertain) return;
    mutation.reset();
    const result = validate(rows);
    if (!/^\d{4}-\d{2}$/.test(month)) result.errors.month = "Choose the reconciliation month.";
    setErrors(result.errors);
    if (Object.keys(result.errors).length) { showFirstError(result.errors); return; }
    try {
      const saved = await mutation.mutateAsync({ unit_id: plantId, month: `${month}-01`, lines: result.lines });
      void qc.invalidateQueries();
      if (!form.current) return;
      markClean();
      close();
      toast("GSTR-2B reconciliation saved");
      if (saved.return_data_id) openAfterSave(`/gst/returns/${saved.return_data_id}`, "stay");
    } catch (error) {
      showFirstError(errorMap(error));
    }
  }

  return <form ref={form} className="stack" onSubmit={submit} noValidate>
    <Notice>Compare the invoices you supply with booked bills for {plantCode ?? "the selected plant"}. The ERP saves the result for this month. Download the source data from the GST portal before entering it here.</Notice>
    <ErrorAlert error={mutation.error} />
    {uncertain && <Notice tone="warn">The server may have saved this reconciliation. Close this form and check GST returns before submitting again.</Notice>}
    <fieldset className="stack" disabled={mutation.isPending || uncertain} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <label className="field">
        <span className="label">Return month</span>
        <input className="input" type="month" value={month} onChange={(e) => { setMonth(e.target.value); setErrors({}); mutation.reset(); }}
          aria-invalid={!!visibleErrors.month} aria-describedby={visibleErrors.month ? `${formId}-month-error` : undefined} />
        {visibleErrors.month && <span className="error" role="alert" id={`${formId}-month-error`}>{visibleErrors.month}</span>}
      </label>
      <PasteLines room={maxLines - (empty ? 0 : rows.length)} onChange={setPasteDirty} onAdd={(pasted) => {
        updateRows(empty ? pasted : [...rows, ...pasted]);
        setPasteDirty(false);
        setOffset(empty ? 0 : Math.floor(rows.length / pageSize) * pageSize);
      }} />
      {rows.length === 0 && <Notice>An empty GSTR-2B submission checks which booked invoices are missing from the supplied statement.</Notice>}
      {visibleErrors.lines && <p className="error" role="alert">{visibleErrors.lines}</p>}
      {rows.slice(offset, offset + pageSize).map(({ key, line }, i) => {
        const index = offset + i;
        return <fieldset className="form" key={key} style={{ minWidth: 0 }}>
          <legend>Invoice {index + 1}</legend>
          {keys.map((field) => {
            const error = visibleErrors[`lines.${index}.${field}`];
            const errorId = `${formId}-${key}-${field}`;
            return <label key={field} className="field">
              <span className="label">{fields[field]}</span>
              <input className="input" value={line[field]} type={field === "invoice_date" ? "date" : "text"}
                inputMode={field.endsWith("amount") ? "decimal" : undefined} aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => updateRows(rows.map((row) => row.key === key ? { ...row, line: { ...line, [field]: e.target.value } } : row))} />
              {error && <span className="error" role="alert" id={errorId}>{error}</span>}
            </label>;
          })}
          {<div><button className="btn btn-sm" type="button" onClick={() => {
            updateRows(rows.filter((row) => row.key !== key));
            if (offset === rows.length - 1) setOffset(Math.max(0, offset - pageSize));
          }}>Remove invoice {index + 1}</button></div>}
        </fieldset>;
      })}
      {rows.length > pageSize && <Pager total={rows.length} limit={pageSize} offset={offset} onChange={setOffset} />}
      <div><button className="btn" disabled={rows.length >= maxLines} type="button" onClick={() => {
        updateRows([...rows, blank()]);
        setOffset(Math.floor(rows.length / pageSize) * pageSize);
      }}>Add invoice row</button></div>
      {pasteDirty && <Notice tone="warn">Add the pasted rows to the form before saving.</Notice>}
    </fieldset>
    <div className="form-actions">
      <button type="submit" className="btn btn-primary" disabled={pasteDirty || mutation.isPending || uncertain}>{mutation.isPending ? "Reconciling…" : "Reconcile and save"}</button>
    </div>
  </form>;
}

function ReconcileDialog({ plantId, plantCode }: { plantId: string; plantCode?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="btn" onClick={() => setOpen(true)}>GSTR-2B check</button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Reconcile GSTR-2B">
      {open && <ReconcileForm plantId={plantId} plantCode={plantCode} close={() => setOpen(false)} />}
    </Dialog>
  </>;
}

export function GstReconcileAction() {
  const { can, plantId, plant, scopeVersion } = useSession();
  return can("gst") && plantId ? <ReconcileDialog key={`${scopeVersion}:${plantId}`} plantId={plantId} plantCode={plant?.code} /> : null;
}

const categories = {
  matched: "Matched",
  differing: "Amount differences",
  missing_in_books: "Missing in books",
  missing_in_2b: "Missing in GSTR-2B",
} as const;
type Category = keyof typeof categories;
type ResultLine = {
  supplier_gstin: string;
  invoice_no: string;
  bill_id?: string;
  reported_taxable?: string;
  reported_tax?: string;
  booked_taxable?: string;
  booked_tax?: string;
};
type Result = Record<Category, ResultLine[]> & { summary: Record<Category, number> & { credit_at_risk: string } };

/** The API leaves ReturnOut.payload open-ended. Narrow only the current 2B shape so saved data remains readable. */
export function isGstReconciliation(payload: Record<string, unknown>): payload is Result {
  return Object.keys(categories).every((key) => Array.isArray(payload[key])) && !!payload.summary && typeof payload.summary === "object";
}

export function GstReconciliation({ result }: { result: Result }) {
  const names = Object.keys(categories) as Category[];
  return <div className="stack">
    <Card title="Reconciliation summary">
      <FinanceFacts values={{
        ...Object.fromEntries(names.map((key) => [categories[key], result.summary[key]])),
        "Input tax credit at risk": money(result.summary.credit_at_risk),
      }} />
      <nav aria-label="Reconciliation results" className="row">
        {names.map((key) => <a key={key} className="btn btn-sm" href={`#gstr2b-${key}`}>{categories[key]}</a>)}
      </nav>
    </Card>
    {names.map((key) => <div id={`gstr2b-${key}`} key={key}><Card title={categories[key]} bodyless>
      <FinanceTable rows={result[key]} empty="No invoices in this category" columns={[
        { label: "Supplier GSTIN", cell: (line) => line.supplier_gstin },
        { label: "Invoice", cell: (line) => <FinanceLink to={line.bill_id ? `/finance/bills/${line.bill_id}` : undefined}>{line.invoice_no}</FinanceLink> },
        ...(key !== "missing_in_2b" ? [amountColumn("Reported taxable amount", "reported_taxable"), amountColumn("Reported tax", "reported_tax")] : []),
        ...(key === "differing" ? [amountColumn("Booked taxable amount", "booked_taxable")] : []),
        ...(key === "differing" || key === "missing_in_2b" ? [amountColumn("Booked tax", "booked_tax")] : []),
      ]} />
    </Card></div>)}
  </div>;
}
