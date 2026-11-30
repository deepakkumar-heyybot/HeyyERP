import { useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import type { components } from "../api/schema";
import { useSession } from "../app/session";
import { Card, Dialog, EmptyState, ErrorAlert, Field, Notice, Spinner, useToast } from "../components/ui";
import { call, toQuery } from "../kit/http";
import { ActionButton, CreatePage, NeedInput } from "../kit/Resource";
import { SchemaForm } from "../kit/SchemaForm";
import { useWriteGuard } from "../kit/useWriteGuard";
import { businessDate, date, money } from "../lib/format";
import { compareDecimals, formatPaise, sumPaise } from "./finance-decimals";
import { amountColumn, FinanceFacts, FinanceLink, FinanceTable } from "./finance-views";

type Schemas = components["schemas"];
type Row = Record<string, unknown>;

export function PaymentProposals() {
  const { can, plantId, plant, scopeVersion } = useSession();
  const [search, setSearch] = useSearchParams();
  const [today] = useState(businessDate);
  const asOf = search.get("as_of") || today;
  return <Card title="Payment proposals">
    {plantId ? <>
      <Field label="Bills due by"><input className="input" type="date" value={asOf} onChange={(e) => {
        const value = e.target.value;
        setSearch((current) => {
          const next = new URLSearchParams(current);
          if (value) next.set("as_of", value);
          else next.delete("as_of");
          return next;
        }, { replace: true });
      }} /></Field>
      <ProposalResults key={`${plantId}:${scopeVersion}:${asOf}`} plantId={plantId} plantCode={plant?.code} asOf={asOf} canPay={can("fin.pay")} />
    </> : <NeedInput missing={["unit_id"]} />}
  </Card>;
}

function ProposalResults({ plantId, plantCode, asOf, canPay }: { plantId: string; plantCode?: string; asOf: string; canPay: boolean }) {
  const [selected, setSelected] = useState<string[]>([]);
  const q = useQuery({
    queryKey: ["payment-proposals", plantId, asOf],
    queryFn: () => call<Schemas["Proposal"][]>("GET", "/finance/payment-proposals", { query: { unit_id: plantId, as_of: asOf } }),
    retry: false,
  });
  if (q.isPending) return <Spinner />;
  if (q.error) return <ErrorAlert error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data.length) return <EmptyState title="No unpaid bills due by this date" />;
  const vendors = q.data.filter((p) => selected.includes(p.vendor_id));
  const vendorIds = vendors.map((p) => p.vendor_id);
  const total = sumPaise(vendors.map((p) => p.total));
  const selectionLimit = 500;
  return <div className="stack">
    {canPay && <div className="row">
      {q.data.length <= selectionLimit && <button type="button" className="btn btn-sm" onClick={() => setSelected(q.data.map((p) => p.vendor_id))}>Select all vendors</button>}
      {!!vendorIds.length && <button type="button" className="btn btn-sm" onClick={() => setSelected([])}>Clear selection</button>}
      {!!vendorIds.length && <ActionButton key={vendorIds.join(",")} record={{ unit_code: plantCode }}
        action={{
          label: "Create payment run", method: "POST", path: "/finance/payment-runs", permission: "fin.pay", tone: "primary",
          overrides: { unit_id: { hidden: true, default: plantId }, as_of: { hidden: true, default: asOf }, vendor_ids: { hidden: true, default: vendorIds } },
          extra: () => <div className="stack">
            <FinanceFacts values={{
              "Bills due by": date(asOf), Vendors: vendors.map((p) => p.vendor_code).join(", "),
              Bills: vendors.reduce((count, p) => count + p.bills.length, 0), "Proposed total": total === null ? "—" : formatPaise(total),
            }} />
            <Notice>The ERP checks what is still payable when it creates the run. The result may reflect changes since this preview.</Notice>
            {vendors.some((p) => !p.has_bank_details) && <Notice tone="warn">At least one selected vendor is missing bank details. Review bank readiness before exporting the run.</Notice>}
          </div>,
        }} />}
    </div>}
    {q.data.map((p) => <Card key={p.vendor_id} title={`${p.vendor_code} · ${p.vendor_name}`} actions={canPay && <label className="row">
      <input type="checkbox" aria-label={`Select ${p.vendor_code} · ${p.vendor_name}`} checked={selected.includes(p.vendor_id)}
        disabled={vendorIds.length >= selectionLimit && !selected.includes(p.vendor_id)}
        onChange={(e) => setSelected(e.target.checked ? [...selected, p.vendor_id] : selected.filter((id) => id !== p.vendor_id))} />
      Include in run
    </label>}>
      <FinanceFacts values={{
        MSME: p.msme_flag ? "Yes" : "No",
        "Bank details": p.has_bank_details ? "On file" : "Missing",
        "Proposed total": money(p.total),
      }} />
      <FinanceTable rows={p.bills} empty="No eligible bills" columns={[
        { label: "Supplier invoice", cell: (bill) => <FinanceLink to={`/finance/bills/${bill.bill_id}`}>{bill.supplier_invoice_no}</FinanceLink> },
        { label: "Due", cell: (bill) => date(bill.due_date) },
        { label: "Days overdue", cell: (bill) => bill.overdue_days, numeric: true },
        amountColumn("Outstanding", "outstanding"),
      ]} />
    </Card>)}
  </div>;
}

export function PaymentAllocations({ payment }: { payment: Schemas["PaymentOut"] }) {
  return <Card title="Allocated to supplier bills">
    <FinanceFacts values={{ "Payment amount": money(payment.amount) }} />
    <FinanceTable rows={payment.allocations ?? []} empty="No allocations returned" columns={[
      { label: "Supplier invoice", cell: (row) => <FinanceLink to={`/finance/bills/${row.bill_id}`}>{row.supplier_invoice_no}</FinanceLink> },
      amountColumn("Allocated", "allocated_amount"),
    ]} />
  </Card>;
}

export function ReceiptAllocations({ receipt, onDone }: { receipt: Schemas["ReceiptOut"]; onDone: () => void }) {
  const { scopeVersion } = useSession();
  return <Card title="Applied to invoices" actions={<>
    {receipt.customer_id && <FinanceLink to={`/finance/receivables/${receipt.customer_id}/statement${toQuery({ unit_id: receipt.unit_id })}`}>Customer statement</FinanceLink>}
    <ReceiptApply key={`${receipt.payment_id}:${scopeVersion}`} receipt={receipt} onDone={onDone} />
  </>}>
    <FinanceFacts values={{ "Receipt amount": money(receipt.amount), Applied: money(receipt.applied), "On account": money(receipt.on_account) }} />
    <FinanceTable rows={receipt.allocations ?? []} empty="No invoices have been allocated" columns={[
      { label: "Invoice", cell: (row) => <FinanceLink to={`/sales/invoices/${row.invoice_id}`}>{row.invoice_no}</FinanceLink> },
      amountColumn("Allocated", "allocated_amount"),
    ]} />
  </Card>;
}

function checkReceiptAllocation(body: Row, unitId: string, customerId: string, budget: unknown, budgetLabel: string, eligible: Map<string, Schemas["InvoiceSummary"]>) {
  const rows = (body.allocations as Row[]) ?? [];
  if (!rows.length) return null;
  const sum = sumPaise(rows.map((row) => row.amount));
  if (sum === null || rows.some((row) => compareDecimals(row.amount, 0) !== 1)) return { allocations: "Enter positive amounts with up to two decimal places." };
  if (new Set(rows.map((row) => row.invoice_id)).size !== rows.length) return { allocations: "Each invoice can appear only once." };
  const available = sumPaise([budget]);
  if (available !== null && sum > available) {
    return { allocations: `The applied total (${formatPaise(sum)}) exceeds the ${budgetLabel} (${formatPaise(available)}).` };
  }
  const errors: Record<string, string> = {};
  rows.forEach((row, index) => {
    const invoice = eligible.get(String(row.invoice_id));
    if (!invoice || invoice.unit_id !== unitId || invoice.customer_id !== customerId || invoice.status !== "ISSUED") {
      errors[`allocations.${index}.invoice_id`] = "Choose an issued invoice for this customer and receipt plant.";
    } else if (compareDecimals(row.amount, invoice.outstanding) === 1) {
      errors[`allocations.${index}.amount`] = `Only ${money(invoice.outstanding)} is outstanding on this invoice.`;
    }
  });
  return Object.keys(errors).length ? errors : null;
}

function ReceiptApply({ receipt, onDone }: { receipt: Schemas["ReceiptOut"]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const { can, hasModule, plants } = useSession();
  if (!can("fin.voucher") || receipt.status === "CANCELLED" || compareDecimals(receipt.on_account, 0) !== 1) return null;
  const plant = plants.find((p) => p.unit_id === receipt.unit_id);
  return <>
    <button className="btn btn-primary" type="button" onClick={() => setOpen(true)}>Apply to invoices</button>
    <Dialog open={open} onClose={() => setOpen(false)} title="Apply to invoices">
      {open && <div className="stack">
        <p className="small muted" style={{ margin: 0 }}>On account now: {money(receipt.on_account)} of {money(receipt.amount)}.</p>
        {plant && receipt.customer_id && hasModule("sales")
          ? <ReceiptApplyForm receipt={receipt} plantCode={plant.code} close={() => setOpen(false)} onDone={onDone} />
          : <Notice tone="warn">Invoice selection needs Sales access and a receipt with an accessible plant and customer.</Notice>}
      </div>}
    </Dialog>
  </>;
}

function useReceiptInvoices(unitId: string, customerId: string, enabled = true) {
  const invoices = useInfiniteQuery({
    queryKey: ["receipt-invoices", unitId, customerId],
    enabled,
    initialPageParam: 0,
    retry: false,
    queryFn: async ({ pageParam, signal }) => {
      const page = await call<Schemas["Page_InvoiceSummary_"]>("GET", "/sales/invoices", { signal, query: {
        customer_id: customerId, status: "ISSUED", limit: 50, offset: pageParam,
      } });
      if (!Array.isArray(page?.items) || page.offset !== pageParam || !Number.isInteger(page.total)) {
        throw new Error("The invoice lookup returned an invalid page.");
      }
      return page;
    },
    getNextPageParam: (page) => {
      const next = page.offset + page.items.length;
      return page.items.length && next < page.total ? next : undefined;
    },
  });
  const available = new Map<string, Schemas["InvoiceSummary"]>();
  for (const page of invoices.data?.pages ?? []) {
    for (const invoice of page.items) {
      if (invoice.unit_id === unitId && invoice.customer_id === customerId
        && invoice.status === "ISSUED" && compareDecimals(invoice.outstanding, 0) === 1) available.set(invoice.invoice_id, invoice);
      else available.delete(invoice.invoice_id);
    }
  }
  const options = [...available.values()].map((invoice) => ({
    value: invoice.invoice_id, label: `${invoice.invoice_no} · ${money(invoice.outstanding)} outstanding`,
  }));
  return { invoices, available, options };
}

function ReceiptInvoiceLookup({ invoices, available }: Pick<ReturnType<typeof useReceiptInvoices>, "invoices" | "available">) {
  if (invoices.isPending) return <Spinner label="Loading invoices" />;
  return <>
    <ErrorAlert error={invoices.error} onRetry={invoices.isFetchNextPageError ? undefined : () => void invoices.refetch()} />
    {invoices.hasNextPage && <div>
      <button type="button" className="btn" disabled={invoices.isFetchingNextPage} onClick={() => void invoices.fetchNextPage()}>
        {invoices.isFetchingNextPage ? "Loading invoices…" : "Load more invoices"}
      </button>
    </div>}
    {!available.size && !invoices.hasNextPage && !invoices.error && <EmptyState title="No eligible invoices for this customer and plant" />}
    {!available.size && invoices.hasNextPage && <p className="small muted" role="status">The loaded pages have no eligible invoices. Load more to continue looking.</p>}
  </>;
}

export function NewReceipt() {
  const { hasModule, plants } = useSession();
  const [draft, setDraft] = useState<Row>({});
  const unitId = String(draft.unit_id ?? "");
  const customerId = String(draft.customer_id ?? "");
  const plant = plants.find((option) => option.unit_id === unitId);
  const canLookUp = hasModule("sales") && !!plant && !!customerId;
  const lookup = useReceiptInvoices(unitId, customerId, canLookUp);
  const write = useWriteGuard("finance:new-receipt");
  const blocked = write.attempt === "verify" ? "Check the Receipts list for this entry before attempting to record it again."
    : write.attempt === "sending" ? "A receipt request is in progress." : null;
  const rows = (draft.allocations as Row[] | undefined) ?? [];
  const applied = sumPaise(rows.map((row) => row.amount));
  const amount = sumPaise([draft.amount]);
  const remainder = amount !== null && applied !== null ? amount - applied : null;
  return <CreatePage title="Record a customer receipt" path="/finance/receipts"
    crumbs={[{ label: "Receipts", to: "/finance/receipts" }]} then={(record) => "/finance/receipts/" + record.payment_id}
    subtitle="Apply the receipt to issued invoices now, or leave the amount on account."
    blockedReason={blocked}
    request={(body) => write.save(() => call<Row>("POST", "/finance/receipts", { body }))}
    onValuesChange={setDraft}
    overrides={{
      unit_id: { clearOnChange: ["allocations"] },
      customer_id: { clearOnChange: ["allocations"] },
      allocations: {
        label: "Invoice allocations",
        hint: plant ? "Issued invoices with an outstanding balance at " + plant.code + " · " + plant.name + "." : undefined,
        visibleWhen: () => canLookUp && (lookup.available.size > 0 || rows.length > 0),
      },
      "allocations.invoice_id": { label: "Invoice", options: lookup.options },
    }}
    check={(body) => {
      if (!plants.some((option) => option.unit_id === body.unit_id)) return { unit_id: "Choose an available receipt plant." };
      const receiptAmount = sumPaise([body.amount]);
      if (receiptAmount === null || receiptAmount <= 0n) return { amount: "Enter a positive receipt amount with up to two decimal places." };
      if (rows.length && (!canLookUp || lookup.invoices.isError || lookup.invoices.isFetching)) {
        return { "": "Refresh the eligible invoices before saving or remove the allocations to leave the receipt on account." };
      }
      return checkReceiptAllocation(body, unitId, customerId, body.amount, "receipt amount", lookup.available);
    }}
    extra={<div className="stack">
      {write.attempt === "verify" && <div><button type="button" className="btn" onClick={write.acknowledge}>I checked the Receipts list</button></div>}
      {!hasModule("sales") ? <Notice>Sales access is required to select invoices. You can record this receipt on account.</Notice>
        : canLookUp ? <>
          <ReceiptInvoiceLookup invoices={lookup.invoices} available={lookup.available} />
          {lookup.invoices.isSuccess && <div><button className="btn btn-sm" type="button" disabled={lookup.invoices.isFetching}
            onClick={() => void lookup.invoices.refetch()}>{lookup.invoices.isRefetching ? "Refreshing invoices…" : "Refresh invoices"}</button></div>}
        </>
        : <p className="small muted">Choose a plant and customer to see invoices available for allocation.</p>}
      <FinanceFacts values={{
        "Receipt amount": amount === null ? "—" : formatPaise(amount),
        "Allocated now": applied === null ? "—" : formatPaise(applied),
        "To remain on account": remainder === null ? "—" : remainder < 0n ? "Allocations exceed receipt amount" : formatPaise(remainder),
      }} />
    </div>}
  />;
}

function ReceiptApplyForm({ receipt, plantCode, close, onDone }: {
  receipt: Schemas["ReceiptOut"]; plantCode: string; close: () => void; onDone: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { invoices, available, options } = useReceiptInvoices(receipt.unit_id, receipt.customer_id);
  const write = useWriteGuard("finance:apply-receipt:" + receipt.payment_id);
  const save = useMutation({
    mutationFn: (body: Row) => write.save(() => call<Schemas["ReceiptOut"]>("POST", "/finance/receipts/{payment_id}/apply", {
      params: { payment_id: receipt.payment_id }, body,
    })),
    retry: false,
  });
  const blocked = write.attempt === "verify" ? "Check the saved allocations before applying this receipt again."
    : write.attempt === "sending" ? "A receipt request is in progress."
    : invoices.isError ? "Refresh the eligible invoice list before applying this receipt."
    : !available.size ? "Choose an invoice from the receipt’s plant to continue." : null;
  return <>
    <p className="small muted" style={{ margin: 0 }}>Select issued invoices with an outstanding balance for {receipt.customer_code} at {plantCode}.</p>
    {invoices.isPending ? <Spinner label="Loading invoices" /> : <>
      <ReceiptInvoiceLookup invoices={invoices} available={available} />
      {write.attempt === "verify" && <div><button type="button" className="btn" onClick={() => {
        onDone();
        void invoices.refetch();
        write.acknowledge();
      }}>I checked the saved allocations</button></div>}
      <SchemaForm method="POST" path="/finance/receipts/{payment_id}/apply" plantField={false}
        overrides={{ "allocations.invoice_id": { label: "Invoice", options } }}
        check={(body) => checkReceiptAllocation(body, receipt.unit_id, receipt.customer_id, receipt.on_account, "amount on account", available)} submitLabel="Apply to invoices"
        busy={save.isPending} error={save.error} blockedReason={blocked} onCancel={close}
        onSubmit={async (body) => {
          await save.mutateAsync(body);
          return () => {
            void qc.invalidateQueries();
            toast("Receipt allocation saved");
            close();
            onDone();
          };
        }} />
    </>}
  </>;
}
