import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import type { components } from "../api/schema";
import { useDraft } from "../app/drafts";
import { landingPath } from "../app/routeAccess";
import { useCanOpen, useSession } from "../app/session";
import { Card, Dialog, EmptyState, ErrorAlert, Field, Notice, PageHeader, Spinner, useToast } from "../components/ui";
import { AutoTable, Facts } from "../kit/AutoView";
import { call } from "../kit/http";
import { ActionButton, CreatePage, DetailPage, ListPage, useOpenAfterSave, type ActionDef } from "../kit/Resource";
import { RefPicker, SchemaForm, type Overrides } from "../kit/SchemaForm";
import { businessDate, date, dateTime, humanize, money, qty } from "../lib/format";
import { useReturnToList } from "../lib/listOrigin";
import { LinesCard, Panel, Summary, Tabbed, isStatus, lineOptions } from "./common";
import { checkSoDeliveries, checkSoSchedule, fromMilli, milli, scheduleForEdit } from "./schedules";

import { compareDecimals } from "./finance-decimals";
import { amountColumn, FinanceFacts, FinanceLink, FinanceTable } from "./finance-views";

type Row = Record<string, unknown>;
type Schemas = components["schemas"];
const tabs = [
  { to: "/sales/orders", label: "Orders" },
  { to: "/sales/quotes", label: "Quotations" },
  { to: "/sales/prices", label: "Price list" },
  { to: "/sales/dispatches", label: "Dispatches" },
  { to: "/sales/invoices", label: "Invoices" },
  { to: "/sales/challans", label: "Challans" },
  { to: "/sales/schedule-imports", label: "Schedule imports" },
  { to: "/sales/scrap-sales", label: "Scrap sales" },
  { to: "/sales/inter-unit", label: "Inter-unit" },
];
const T = ({ children }: { children: React.ReactNode }) => <Tabbed title="Sales & dispatch" tabs={tabs}>{children}</Tabbed>;

function Warnings({ r }: { r: Row }) {
  const w = r.warnings as string[] | undefined;
  return w?.length ? <Notice tone="warn">{w.map((x, i) => <div key={i}>{x}</div>)}</Notice> : null;
}

/* ---------------- Orders ---------------- */
const Orders = () => (
  <T>
    <ListPage embedded title="Orders" path="/sales/orders" filters={["customer_id", "status", { name: "customer_po_no", label: "Customer PO" }]}
      columns={[{ key: "so_no", label: "Order" }, { key: "customer_name", label: "Customer" }, { key: "customer_po_no", label: "Customer PO" }, { key: "order_date" }, { key: "status" }]}
      rowLink={(r) => `/sales/orders/${r.so_id}`} create={{ to: "/sales/orders/new", label: "New order", permission: "sales.order" }} />
  </T>
);

/* ---------------- Dispatch with a lot preview (FE-P1-005) ---------------- */
type DispatchPlan = { can_dispatch: boolean; lines: { so_line_id: string; item_code: string; requested: string; open_qty: string; shortfall: string; picks: Row[] }[] };

/** Plan and dispatch share one draft; the plan is tied to the exact store and lines it was made for. */
export function dispatchPlanInput(body: Row | null): Row | null {
  if (!body?.so_id || !body.store_id || !Array.isArray(body.lines) || !body.lines.length) return null;
  const lines = (body.lines as Row[]).map((l) => ({ so_line_id: l.so_line_id, quantity: l.quantity }));
  if (lines.some((l) => !l.so_line_id || !l.quantity)) return null;
  return { so_id: body.so_id, store_id: body.store_id, lines };
}

function NewDispatch({ order }: { order: Row }) {
  const { can, scopeVersion } = useSession();
  const openAfterSave = useOpenAfterSave();
  const toast = useToast();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Row | null>(null);
  const [plan, setPlan] = useState<{ key: string; data: DispatchPlan } | null>(null);
  const input = dispatchPlanInput(draft);
  const key = input ? JSON.stringify([scopeVersion, input]) : null;
  const current = plan && plan.key === key ? plan.data : null;
  const preview = useMutation({
    mutationFn: (i: Row) => call<DispatchPlan>("POST", "/sales/dispatches/plan", { body: i }),
    onSuccess: (data, i) => setPlan({ key: JSON.stringify([scopeVersion, i]), data }),
  });
  const post = useMutation({
    mutationFn: (body: Row) => call<Row>("POST", "/sales/dispatches", { body }),
  });
  if (!can("sales.dispatch") || !["OPEN", "PARTIALLY_SHIPPED"].includes(String(order.status))) return null;
  const overrides: Overrides = {
    so_id: { hidden: true, default: order.so_id },
    "lines.so_line_id": { label: "Order line", options: lineOptions(order.lines, "so_line_id", (x) => `${x.line_no}. ${x.item_code} · ordered ${qty(x.ordered_qty as string)}, shipped ${qty(x.shipped_qty as string)}`) },
    store_id: { lookupQuery: { unit_id: order.unit_id, store_type: "FINISHED_GOODS" } },
  };
  const blocked = !input ? "Choose the store and fill each line, then preview the lots."
    : !current ? (plan ? "The lines changed after the preview. Preview again." : "Preview the lots before dispatching.")
    : !current.can_dispatch ? "Finished stock is short, so this cannot be dispatched as it is." : null;
  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => { setPlan(null); preview.reset(); post.reset(); setOpen(true); }}>Dispatch</button>
      <Dialog open={open} title="New dispatch (finished-goods lots, first in first out)" onClose={() => setOpen(false)}>
        {open && (
          <SchemaForm method="POST" path="/sales/dispatches" overrides={overrides} plantField={false} submitLabel="Create dispatch"
            initial={{ so_id: order.so_id, lines: ((order.lines as Row[]) ?? []).map((l) => ({ so_line_id: l.so_line_id })) }}
            busy={post.isPending} error={post.error} blockedReason={blocked} onValuesChange={(_, b) => setDraft(b)}
            onCancel={() => setOpen(false)} onSubmit={async (body) => {
              const result = await post.mutateAsync(body);
              return () => {
                setOpen(false);
                toast("Dispatch created");
                void qc.invalidateQueries();
                openAfterSave(`/sales/dispatches/${result.dispatch_id}`, "stay");
              };
            }}
            extra={
              <div className="stack">
                <div><button type="button" className="btn" disabled={!input || preview.isPending} onClick={() => input && preview.mutate(input)}>{preview.isPending ? "Working out the lots…" : "Preview lots"}</button></div>
                <ErrorAlert error={preview.error} />
                {current && (
                  <div className="stack" aria-live="polite">
                    <Notice tone={current.can_dispatch ? "ok" : "warn"}>{current.can_dispatch ? "Every line is covered." : "Stock is short on at least one line."}</Notice>
                    {current.lines.map((l) => (
                      <Card key={l.so_line_id} title={`${l.item_code} · ${qty(l.requested)} (open ${qty(l.open_qty)})`} bodyless>
                        <AutoTable rows={l.picks} columns={["lot_no", "received_at", "quantity"]} empty="No finished lot available." />
                        {compareDecimals(l.shortfall, 0) === 1 && <div className="card-body strong" style={{ color: "var(--bad)" }}>Short by {qty(l.shortfall)}</div>}
                      </Card>
                    ))}
                  </div>
                )}
              </div>
            } />
        )}
      </Dialog>
    </>
  );
}

/* ---------------- Effective prices on a new order (FE-P1-004) ---------------- */
type Price = { unit_price: string; valid_from: string; valid_to: string | null };
type PriceLookup = { customer_id: string; item_id: string; on: string };

function effectivePriceQuery(query: PriceLookup) {
  return {
    queryKey: ["price-effective", query.customer_id, query.item_id, query.on],
    queryFn: async () => {
      try { return { price: await call<Price>("GET", "/sales/prices/effective", { query }), missing: false }; }
      catch (error) {
        if (error instanceof ApiError && error.status === 404) return { price: null, missing: true };
        throw error;
      }
    },
    retry: false as const,
  };
}

export function priceNote(entered: unknown, found: Price | null | undefined, missing: boolean): { tone: "ok" | "warn" | "info"; text: string } {
  const typed = String(entered ?? "").trim();
  if (missing) return typed ? { tone: "info", text: `No price-list rate on this date; the rate you entered (${money(typed)}) is used.` } : { tone: "warn", text: "No price-list rate on this date. Enter a rate, or the order will be refused." };
  if (!found) return { tone: "info", text: "" };
  const range = `valid ${date(found.valid_from)}${found.valid_to ? ` to ${date(found.valid_to)}` : " onwards"}`;
  if (!typed) return { tone: "ok", text: `Price list ${money(found.unit_price)} (${range}) will be used.` };
  return compareDecimals(typed, found.unit_price) === 0
    ? { tone: "ok", text: `Matches the price list ${money(found.unit_price)} (${range}).` }
    : { tone: "warn", text: `Negotiated rate ${money(typed)} instead of the price list ${money(found.unit_price)} (${range}).` };
}

function EffectivePrices({ customerId, onDate, lines }: { customerId: string; onDate: string; lines: Row[] }) {
  const wanted = lines.map((l, i) => ({ i, item: String(l.item_id ?? ""), rate: l.unit_price })).filter((x) => x.item);
  const results = useQueries({
    queries: wanted.map((w) => ({
      ...effectivePriceQuery({ customer_id: customerId, item_id: w.item, on: onDate }),
      enabled: !!customerId,
    })),
  });
  if (!customerId || !wanted.length) return null;
  return (
    <Card title={`Price list on ${date(onDate)}`}>
      <ul className="stack" style={{ margin: 0, paddingLeft: 18, gap: 4 }} aria-live="polite">
        {wanted.map((w, k) => {
          const r = results[k];
          const note = r.data ? priceNote(w.rate, r.data.price, r.data.missing) : null;
          return (
            <li key={w.i} className="small">
              Line {w.i + 1}: {r.isPending ? "checking…" : r.error ? <span style={{ color: "var(--bad)" }}>could not check the price list ({(r.error as Error).message})</span>
                : <span style={{ color: note?.tone === "warn" ? "var(--warn)" : undefined }}>{note?.text}</span>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const soOverrides: Overrides = {
  "lines.unit_price": { label: "Rate", hint: "Leave empty to use the price list." },
  "lines.schedule": { label: "Delivery schedule", hint: "Optional dates; together not more than the ordered quantity." },
  "lines.schedule.quantity": { label: "Quantity" },
};

function NewSalesOrder() {
  const [v, setV] = useState<Row>({});
  return (
    <CreatePage title="New sales order" subtitle="Rates come from the price list when left blank; the credit check may warn or block. Add delivery dates per line if the customer gave a schedule."
      path="/sales/orders" crumbs={[{ label: "Orders", to: "/sales/orders" }]} then={(r) => `/sales/orders/${r.so_id}`}
      overrides={soOverrides} check={(body) => checkSoDeliveries(body)} onValuesChange={(values) => setV(values)}
      extra={<EffectivePrices customerId={String(v.customer_id ?? "")} onDate={String(v.order_date || businessDate())} lines={(v.lines as Row[]) ?? []} />} />
  );
}

function orderLineContext(line: Row): Row {
  const ordered = milli(line.ordered_qty);
  const shipped = milli(line.shipped_qty);
  return {
    ...line,
    remaining_qty: ordered !== null && shipped !== null ? fromMilli(ordered - shipped) : null,
    unit_price: money(line.unit_price as string),
  };
}

function OrderDetail() {
  const { hasModule, scopeVersion } = useSession();
  return (
    <DetailPage path="/sales/orders/{so_id}" idParam="so_id" crumbs={[{ label: "Orders", to: "/sales/orders" }]}
      title={(r) => String(r.so_no)} subtitle={(r) => `${r.customer_name} · PO ${r.customer_po_no ?? "—"} · ${r.order_date}`}
      actions={[
        { label: "Close", method: "POST", path: "/sales/orders/{so_id}/close", permission: "sales.order", when: isStatus("PARTIALLY_SHIPPED", "SHIPPED"), confirm: "Close this order?" },
        { label: "Cancel", method: "POST", path: "/sales/orders/{so_id}/cancel", permission: "sales.order", tone: "danger", when: isStatus("OPEN"), confirm: "Cancel this order?" },
      ]}
      render={(r, refetch) => (
        <>
          <Warnings r={r} />
          {r.quote_id ? <Card title="Quotation"><FinanceLink to={`/sales/quotes/${r.quote_id}`}>View source quotation</FinanceLink></Card> : null}
          <div className="row" style={{ justifyContent: "flex-end" }}><NewDispatch key={`${r.so_id}:${scopeVersion}`} order={r} /></div>
          <Summary data={r} />
          <LinesCard title="Lines" rows={((r.lines as Row[]) ?? []).map(orderLineContext)} record={{ so_id: r.so_id }} onDone={refetch}
            columns={["line_no", "item_code", "item_name", "customer_part_no", "ordered_qty", "shipped_qty", "remaining_qty", "unit_price", "gst_rate", "net_amount", "gst_amount"]}
            actions={[{ label: "Schedule", method: "PUT", path: "/sales/orders/{so_id}/lines/{so_line_id}/schedule", permission: "sales.order",
              when: () => ["OPEN", "PARTIALLY_SHIPPED"].includes(String(r.status)),
              // The API returns scheduled_qty; the PUT takes quantity (FE-P1-036).
              initial: (l) => ({ schedule: scheduleForEdit(l.schedule) }), title: "Delivery schedule for this line",
              overrides: { "schedule.quantity": { label: "Quantity" } },
              check: (body, l) => {
                const e = checkSoSchedule((body.schedule as Row[]) ?? [], l.ordered_qty, String(r.order_date ?? ""));
                for (const sh of (l.schedule as Row[]) ?? []) {
                  const kept = ((body.schedule as Row[]) ?? []).find((x) => x.due_date === sh.due_date);
                  if (compareDecimals(sh.fulfilled_qty, 0) === 1 && (!kept || compareDecimals(kept.quantity, sh.fulfilled_qty) === -1)) e.schedule = `${qty(sh.fulfilled_qty as string)} already shipped for ${date(String(sh.due_date))}; keep at least that much on that date.`;
                }
                return Object.keys(e).length ? e : null;
              },
              extra: (l) => ((l.schedule as Row[]) ?? []).some((x) => compareDecimals(x.fulfilled_qty, 0) === 1)
                ? <p className="small muted" style={{ margin: 0 }}>Already shipped: {((l.schedule as Row[]) ?? []).filter((x) => compareDecimals(x.fulfilled_qty, 0) === 1).map((x) => `${date(String(x.due_date))}: ${qty(x.fulfilled_qty as string)}`).join(", ")}. Those dates cannot go below what shipped.</p>
                : null }]} />
          <LinesCard title="Delivery schedule" rows={((r.lines as Row[]) ?? []).flatMap((l) => ((l.schedule as Row[]) ?? []).map((sc) => ({ line_no: l.line_no, item_code: l.item_code, ...sc })))} columns={["line_no", "item_code", "due_date", "scheduled_qty", "fulfilled_qty"]} />
          {hasModule("sales") && <Panel title="Dispatches" path="/sales/dispatches" query={{ so_id: r.so_id }} columns={["dispatch_no", "status", "dispatched_at", "vehicle_no"]} rowLink={(x) => `/sales/dispatches/${x.dispatch_id}`} notFound="Nothing dispatched yet." />}
          <Panel title="Customer credit" path="/sales/customers/{customer_id}/credit" params={{ customer_id: String(r.customer_id) }} />
        </>
      )} />
  );
}

/* ---------------- Quotes & prices ---------------- */
const Quotes = () => (
  <T>
    <ListPage embedded title="Quotations" path="/sales/quotes" filters={["customer_id", "status"]}
      columns={[{ key: "quote_no", label: "Quotation" }, { key: "customer_code", label: "Customer" }, { key: "enquiry_ref", label: "Enquiry" }, { key: "valid_until" }, { key: "status" }]}
      rowLink={(r) => `/sales/quotes/${r.quote_id}`} create={{ to: "/sales/quotes/new", label: "New quotation", permission: "sales.quote" }} />
  </T>
);
const QuoteDetail = () => (
  <DetailPage path="/sales/quotes/{quote_id}" idParam="quote_id" crumbs={[{ label: "Quotations", to: "/sales/quotes" }]}
    title={(r) => String(r.quote_no)} subtitle={(r) => String(r.customer_code ?? "")}
    actions={[
      { label: "Mark sent", method: "POST", path: "/sales/quotes/{quote_id}/send", permission: "sales.quote", tone: "primary", when: isStatus("DRAFT") },
      { label: "Customer accepted", method: "POST", path: "/sales/quotes/{quote_id}/accept", permission: "sales.quote", when: isStatus("SENT") },
      { label: "Customer rejected", method: "POST", path: "/sales/quotes/{quote_id}/reject", permission: "sales.quote", tone: "danger", when: isStatus("SENT") },
      { label: "Convert to order", method: "POST", path: "/sales/quotes/{quote_id}/convert", permission: "sales.order", tone: "primary", when: isStatus("ACCEPTED"), then: (res) => res.so_id ? `/sales/orders/${res.so_id}` : undefined },
    ]}
    render={(r) => <><Warnings r={r} /><Summary data={r} omit={["net_total", "gst_total", "gross_total"]} />
      <Card title="Quotation totals"><FinanceFacts values={{ Net: money(r.net_total as string), GST: money(r.gst_total as string), Total: money(r.gross_total as string) }} />
        {r.so_id ? <FinanceLink to={`/sales/orders/${r.so_id}`}>View converted order</FinanceLink> : null}
      </Card>
      <LinesCard title="Lines" rows={(r.lines as Row[]) ?? []} /></>} />
);
function EffectivePriceLookup() {
  const [inputs, setInputs] = useState<PriceLookup>({ customer_id: "", item_id: "", on: businessDate() });
  const [requested, setRequested] = useState<PriceLookup | null>(null);
  const query = useQuery({ ...effectivePriceQuery(requested ?? inputs), enabled: requested !== null });
  const set = (key: keyof PriceLookup, value: string) => {
    setInputs((previous) => ({ ...previous, [key]: value }));
    setRequested(null);
  };
  const ready = !!(inputs.customer_id && inputs.item_id && inputs.on);
  const price = query.data?.price;
  return (
    <Card title="Effective price">
      <form className="filters" aria-label="Effective price lookup" onSubmit={(event) => {
        event.preventDefault();
        if (!ready || query.isFetching && requested) return;
        if (requested) void query.refetch();
        else setRequested(inputs);
      }}>
        <Field label="Customer"><RefPicker name="customer_id" value={inputs.customer_id} onChange={(value) => set("customer_id", value)} ariaLabel="Customer" required /></Field>
        <Field label="Item"><RefPicker name="item_id" value={inputs.item_id} onChange={(value) => set("item_id", value)} ariaLabel="Item" required /></Field>
        <Field label="Effective on"><input className="input" type="date" value={inputs.on} onChange={(event) => set("on", event.target.value)} required /></Field>
        <div className="filter-actions"><button className="btn" disabled={!ready || !!requested && query.isFetching}>Check price</button></div>
      </form>
      {requested && (query.isFetching ? <Spinner label="Checking the effective price" /> : query.error
        ? <ErrorAlert error={query.error} onRetry={() => void query.refetch()} />
        : price ? <FinanceFacts values={{
          "Unit price": money(price.unit_price), "Valid from": date(price.valid_from),
          "Valid to": price.valid_to ? date(price.valid_to) : "Open-ended",
        }} /> : <div role="status" className="small muted">No price for this customer and item on {date(requested.on)}.</div>)}
    </Card>
  );
}

const Prices = () => (
  <T>
    <EffectivePriceLookup />
    <ListPage embedded title="Price history" path="/sales/prices" filters={["customer_id", "item_id"]}
      columns={[{ key: "customer_code", label: "Customer" }, { key: "item_code", label: "Item" }, { key: "unit_price" }, { key: "valid_from" }, { key: "valid_to" }]}
      actions={<ActionButton action={{ label: "New price", method: "POST", path: "/sales/prices", permission: "sales.quote", tone: "primary" }} record={{}} />} />
  </T>
);

/* ---------------- Dispatches ---------------- */
const Dispatches = () => (
  <T>
    <ListPage embedded title="Dispatches" path="/sales/dispatches" filters={["so_id", "status", { name: "invoiced", label: "Invoiced", kind: "bool" }]}
      columns={[{ key: "dispatch_no", label: "Dispatch" }, { key: "so_no", label: "Order" }, { key: "customer_code", label: "Customer" }, { key: "status" }, { key: "vehicle_no", label: "Vehicle" }, { key: "dispatched_at", label: "Dispatched" }]}
      rowLink={(r) => `/sales/dispatches/${r.dispatch_id}`} />
  </T>
);
const DispatchDetail = () => (
  <DetailPage path="/sales/dispatches/{dispatch_id}" idParam="dispatch_id" crumbs={[{ label: "Dispatches", to: "/sales/dispatches" }]}
    title={(r) => String(r.dispatch_no)} subtitle={(r) => `${r.so_no} · ${r.customer_code}`}
    actions={[
      { label: "Confirm dispatch", method: "POST", path: "/sales/dispatches/{dispatch_id}/dispatch", permission: "sales.dispatch", tone: "primary", when: isStatus("DRAFT"), confirm: "Ship it? Stock leaves the store and the order is updated." },
      { label: "Make invoice", method: "POST", path: "/sales/dispatches/{dispatch_id}/invoice", permission: "sales.dispatch", tone: "primary", when: isStatus("DISPATCHED"), confirm: "Raise the tax invoice for this dispatch?", then: (res) => `/sales/invoices/${res.invoice_id}` },
      { label: "Cancel", method: "POST", path: "/sales/dispatches/{dispatch_id}/cancel", permission: "sales.dispatch", tone: "danger", when: isStatus("DRAFT"), confirm: "Cancel this dispatch? Reserved lots are released." },
    ]}
    render={(r) => (
      <>
        <Card title="Dispatch context">
          <FinanceFacts values={{
            Order: <FinanceLink to={r.so_id ? `/sales/orders/${r.so_id}` : undefined}>{String(r.so_no ?? "—")}</FinanceLink>,
            Store: r.store_id ? <FinanceLink to={`/masters/stores/${r.store_id}`}>View issuing store</FinanceLink> : "—",
            Vehicle: String(r.vehicle_no ?? "—"),
          }} />
          {r.status === "DRAFT" && <Notice>Stock is reserved for this draft. Confirm dispatch when it leaves the store.</Notice>}
          {r.status === "DISPATCHED" && <Notice>The goods have left the store. A tax invoice can now be raised by an authorized user.</Notice>}
        </Card>
        <Summary data={r} omit={["so_no", "vehicle_no"]} />
        <LinesCard title="Lines (lots picked)" rows={(r.lines as Row[]) ?? []} columns={["line_no", "item_code", "customer_part_no", "lot_no", "quantity"]} />
        <Card title="Packing list" actions={<FinanceLink to={`/sales/dispatches/${r.dispatch_id}/packing-list`}>Open print view</FinanceLink>}>
          <span className="muted small">A printable page with the lots, labels and quantities recorded for this dispatch.</span>
        </Card>
        <Panel title="Trace back to batches and raw material" path="/sales/dispatches/{dispatch_id}/trace" params={{ dispatch_id: String(r.dispatch_id) }} />
      </>
    )} />
);

/* ---------------- Invoices ---------------- */
const Invoices = () => (
  <T>
    <ListPage embedded title="Invoices" path="/sales/invoices" filters={["customer_id", "status"]}
      columns={[{ key: "invoice_no", label: "Invoice" }, { key: "customer_code", label: "Customer" }, { key: "issue_date", label: "Date" }, { key: "gross_amount", label: "Amount" }, { key: "outstanding" }, { key: "status" }, { key: "payment_status", label: "Payment" }, { key: "handoff_status", label: "GST hand-off" }]}
      rowLink={(r) => `/sales/invoices/${r.invoice_id}`} />
  </T>
);
const InvoiceDetail = () => (
  <DetailPage path="/sales/invoices/{invoice_id}" idParam="invoice_id" crumbs={[{ label: "Invoices", to: "/sales/invoices" }]}
    title={(r) => String(r.invoice_no)} subtitle={(r) => `${r.customer_code} · dispatch ${r.dispatch_no ?? "—"}`}
    actions={[
      { label: "Print (PDF)", method: "GET", path: "/sales/invoices/{invoice_id}/pdf", download: "/sales/invoices/{invoice_id}/pdf" },
      { label: "Record GST reference", method: "POST", path: "/sales/invoices/{invoice_id}/gst-reference", permission: "gst", when: (r) => !r.irn && r.status === "ISSUED", extra: () => <Notice>Enter the references already issued by the GST provider.</Notice> },
    ]}
    render={(r, refetch) => (
      <>
        <Warnings r={r} />
        <InvoiceOverview invoice={r as Schemas["InvoiceOut"]} />
        <EinvoicePanel invoice={r} onChange={refetch} />
      </>
    )} />
);

function InvoiceOverview({ invoice }: { invoice: Schemas["InvoiceOut"] }) {
  return <>
    <Card title="Tax and payment">
      <FinanceFacts values={{
        Dispatch: <FinanceLink to={invoice.dispatch_id ? `/sales/dispatches/${invoice.dispatch_id}` : undefined}>{invoice.dispatch_no ?? "—"}</FinanceLink>,
        Issued: date(invoice.issue_date), Due: date(invoice.due_date),
        "Taxable amount": money(invoice.taxable_amount), GST: money(invoice.tax_amount), Total: money(invoice.gross_amount),
        Paid: money(invoice.paid_amount), Outstanding: money(invoice.outstanding),
        "Payment status": humanize(invoice.payment_status), "GST handoff": humanize(invoice.handoff_status),
        IRN: invoice.irn ?? "—", "IRN acknowledgement": invoice.irn_ack_no ?? "—", "E-way bill": invoice.ewb_no ?? "—",
        ...(invoice.journal_id ? { Journal: <FinanceLink to={`/finance/journals/${invoice.journal_id}`}>Invoice posting</FinanceLink> } : {}),
      }} />
    </Card>
    <Card title="Invoice lines" bodyless>
      <FinanceTable rows={invoice.lines ?? []} empty="No invoice lines" columns={[
        { label: "Item", cell: (r) => <>{r.item_code} · {r.item_name}</> },
        { label: "Customer part", cell: (r) => r.customer_part_no ?? "—" },
        { label: "Quantity", cell: (r) => qty(r.quantity), numeric: true },
        amountColumn("Unit rate", "unit_price"),
        amountColumn("Taxable amount", "taxable_amount"),
        amountColumn("GST", "tax_amount"),
      ]} />
    </Card>
  </>;
}

/* ---------------- E-invoice and e-way bill (FE-P1-007) ---------------- */
type Einvoice = { mode: string; required: boolean; irn_status: string; irn: string | null; irn_ack_no: string | null; irn_ack_date: string | null; irn_cancelled_at: string | null;
  signed_qr?: string | null; ewb_no: string | null; ewb_valid_till: string | null; ewb_vehicle_no: string | null; ewb_needed: boolean; gsp_error: string | null; pending_jobs: string[] };

/** Which GST actions the API would accept now, from the e-invoice record (not the invoice's own fields). */
export function einvoiceActions(inv: Row, e: Einvoice, now = Date.now()) {
  const issued = inv.status === "ISSUED";
  const busy = (op: string) => e.pending_jobs.includes(op);
  const elapsed = e.irn_ack_date ? now - new Date(e.irn_ack_date).getTime() : Number.NaN;
  const within24h = elapsed >= 0 && elapsed <= 24 * 3600_000;
  return {
    generateIrn: e.mode !== "OFF" && e.required && issued && ["NONE", "FAILED"].includes(e.irn_status) && !busy("IRN_GENERATE"),
    cancelIrn: issued && e.irn_status === "GENERATED" && !e.ewb_no && within24h && !busy("IRN_CANCEL"),
    cancelIrnBlockedBy: e.irn_status !== "GENERATED" ? null : e.ewb_no ? "Cancel the e-way bill first." : !within24h ? "An IRN can be cancelled only within 24 hours; raise a credit note instead." : null,
    generateEwb: issued && !e.ewb_no && e.irn_status !== "CANCELLED" && !busy("EWB_GENERATE"),
    changeVehicle: issued && !!e.ewb_no && !busy("EWB_VEHICLE"),
    cancelEwb: issued && !!e.ewb_no && !busy("EWB_CANCEL"),
  };
}

function EinvoicePanel({ invoice, onChange }: { invoice: Row; onChange: () => void }) {
  const { can: hasPermission } = useSession();
  const id = String(invoice.invoice_id);
  const q = useQuery({ queryKey: ["einvoice", id], queryFn: () => call<Einvoice>("GET", "/sales/invoices/{invoice_id}/einvoice", { params: { invoice_id: id } }), retry: false });
  const providerUnavailable = q.error instanceof ApiError && (q.error.status === 403 || q.error.status === 404);
  const paid = compareDecimals(invoice.paid_amount, 0) === 1;
  const gstRecorded = !!(q.data?.ewb_no ?? invoice.ewb_no) || (!!(q.data?.irn ?? invoice.irn) && q.data?.irn_status !== "CANCELLED");
  const gstPending = !!q.data?.pending_jobs?.length;
  const cancel = !q.isPending && invoice.status === "ISSUED" && hasPermission("sales.dispatch") ? (
    paid || gstRecorded || gstPending
      ? <Notice tone="warn">{paid ? "Reverse the applied receipts before cancelling this invoice."
        : gstPending ? "Wait for the pending GST request before cancelling this invoice."
        : "Cancel the recorded GST documents before cancelling this invoice."}</Notice>
      : <ActionButton record={invoice} onDone={onChange} action={{
        label: "Cancel invoice", method: "POST", path: "/sales/invoices/{invoice_id}/cancel", permission: "sales.dispatch", tone: "danger", confirm: "Cancel this invoice?",
      }} />
  ) : null;
  if (providerUnavailable) return cancel ? <Card title="Invoice cancellation">{cancel}</Card> : null;
  const refresh = () => { void q.refetch(); onChange(); };
  const gst: Pick<ActionDef, "anyPermission" | "then"> = { anyPermission: ["gst", "sales.dispatch"], then: () => { refresh(); } };
  const e = q.data;
  const can = e ? einvoiceActions(invoice, e) : null;
  const actions: ActionDef[] = e && can ? [
    ...(can.generateIrn ? [{ ...gst, label: e.irn_status === "FAILED" ? "Try IRN again" : "Generate IRN", method: "POST", path: "/sales/invoices/{invoice_id}/irn", tone: "primary", confirm: "Send this invoice to the GST portal for an IRN?" } as ActionDef] : []),
    ...(can.cancelIrn ? [{ ...gst, label: "Cancel IRN", method: "POST", path: "/sales/invoices/{invoice_id}/irn/cancel", tone: "danger" } as ActionDef] : []),
    ...(can.generateEwb ? [{ ...gst, label: "E-way bill", method: "POST", path: "/sales/invoices/{invoice_id}/ewb" } as ActionDef] : []),
    ...(can.changeVehicle ? [{ ...gst, label: "Change vehicle", method: "POST", path: "/sales/invoices/{invoice_id}/ewb/vehicle" } as ActionDef] : []),
    ...(can.cancelEwb ? [{ ...gst, label: "Cancel e-way bill", method: "POST", path: "/sales/invoices/{invoice_id}/ewb/cancel", tone: "danger" } as ActionDef] : []),
  ] : [];
  return (
    <Card title="E-invoice and e-way bill" actions={<>{actions.map((a) => <ActionButton key={a.label} action={a} record={invoice} />)}</>}>
      {q.isPending ? <Spinner /> : q.error ? <ErrorAlert error={q.error} onRetry={() => void q.refetch()} /> : e && (
        <div className="stack">
          {e.signed_qr && e.irn_status === "GENERATED" && invoice.status === "ISSUED" && (
            <figure style={{ margin: 0 }}>
              <QRCodeSVG value={e.signed_qr} title="Signed GST invoice QR code" marginSize={4} size={144} />
              <figcaption className="small muted">Signed GST invoice QR code</figcaption>
            </figure>
          )}
          {e.mode === "OFF" && <Notice>E-invoicing is switched off for the company. GST references can be recorded by hand.</Notice>}
          {e.mode !== "OFF" && !e.required && <Notice>No e-invoice is needed: the customer has no GSTIN (consumer sale).</Notice>}
          {e.pending_jobs.length > 0 && <Notice tone="info">Waiting for the GST portal: {e.pending_jobs.map((j) => j.replace(/_/g, " ").toLowerCase()).join(", ")}. It is retried automatically. <button type="button" className="btn btn-sm" onClick={() => void q.refetch()}>Refresh</button></Notice>}
          {e.gsp_error && (
            <div className="alert alert-error" role="alert"><div className="alert-body">
              <div className="strong">The GST portal refused the last request</div>
              <div>{e.gsp_error}</div>
              {/address|pincode|city/i.test(e.gsp_error) && <div className="small">Check the addresses: <FinanceLink to={`/masters/plants/${invoice.unit_id}`}>plant</FinanceLink> and <FinanceLink to={`/masters/customers/${invoice.customer_id}`}>customer</FinanceLink>.</div>}
            </div></div>
          )}
          {can?.cancelIrnBlockedBy && <span className="small muted">Cancel IRN: {can.cancelIrnBlockedBy}</span>}
          <Facts data={{ mode: e.mode, irn_status: e.irn_status, irn: e.irn, irn_ack_no: e.irn_ack_no, irn_ack_date: e.irn_ack_date, irn_cancelled_at: e.irn_cancelled_at,
            ewb_no: e.ewb_no, ewb_valid_till: e.ewb_valid_till, ewb_vehicle_no: e.ewb_vehicle_no, ewb_needed: e.ewb_needed }} />
        </div>
      )}
      {cancel && <div style={{ marginTop: 12 }}>{cancel}</div>}
    </Card>
  );
}

/* ---------------- Challans ---------------- */
const RETURNABLE = ["RETURNABLE", "JOB_WORK"];

/** The API's challan rules (FE-P1-037): party and due-back for returnable/job work, party for non-returnable. */
export function checkChallan(body: Row): Record<string, string> | null {
  const e: Record<string, string> = {};
  const t = String(body.challan_type ?? "");
  if (RETURNABLE.includes(t)) {
    if (!body.customer_id) e.customer_id = "A returnable or job-work challan needs the party.";
    if (!body.due_back) e.due_back = "Give the date the goods are due back.";
  } else if (body.due_back) e.due_back = "Only returnable and job-work challans have a due-back date.";
  if (t === "NON_RETURNABLE" && !body.customer_id) e.customer_id = "A non-returnable challan needs the customer.";
  const items = ((body.lines as Row[]) ?? []).map((l) => l.item_id);
  if (new Set(items).size !== items.length) e.lines = "Each item may appear on a challan only once.";
  return Object.keys(e).length ? e : null;
}

export const challanReturnable = (r: Row) =>
  RETURNABLE.includes(String(r.challan_type)) && r.status !== "RETURNED" && r.status !== "CLOSED" && ((r.lines as Row[]) ?? []).some((l) => compareDecimals(l.outstanding_qty, 0) === 1);

function NewChallan() {
  const [type, setType] = useState("");
  const returnable = RETURNABLE.includes(type);
  return (
    <CreatePage title="New challan" path="/sales/challans" crumbs={[{ label: "Challans", to: "/sales/challans" }]} then={(r) => `/sales/challans/${r.challan_id}`}
      successMessage={(r) => r.challan_no ? `Challan ${r.challan_no} issued.` : "Challan issued."}
      onValuesChange={(v) => { if (v.challan_type !== type) setType(String(v.challan_type ?? "")); }}
      overrides={{
        customer_id: { label: type === "FOC" ? "Party (optional)" : "Party", hint: returnable || type === "NON_RETURNABLE" ? "Required for this type." : undefined },
        due_back: { hidden: !returnable && type !== "", hint: returnable ? "Required: when the goods should come back." : undefined },
      }}
      check={(body) => checkChallan(body)} />
  );
}

/* ---------------- Schedule imports (FE-P1-006) ---------------- */
const IMPORT_TYPES: Record<string, { label: string; file: boolean; text: boolean; accept?: string }> = {
  XLSX: { label: "Excel file (.xlsx)", file: true, text: false, accept: ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  CSV: { label: "CSV file, or pasted CSV", file: true, text: true, accept: ".csv,text/csv" },
  EMAIL: { label: "Pasted e-mail text", file: false, text: true },
  MANUAL: { label: "Typed or pasted rows", file: false, text: true },
};
const MAX_IMPORT_BYTES = Math.floor((7_000_000 * 3) / 4);

export type ImportDraft = { customer_id: string; source_type: string; mode: "file" | "text"; text: string; file: { name: string; base64: string; size: number } | null };

/** Exactly one of file or text, and a file for .xlsx, as the API's validator requires. */
export function importBody(d: ImportDraft): { body: Row | null; errors: Record<string, string> } {
  const e: Record<string, string> = {};
  const t = IMPORT_TYPES[d.source_type];
  if (!d.customer_id) e.customer_id = "Choose the customer.";
  if (!t) e.source_type = "Choose where the schedule comes from.";
  const useFile = t ? (t.file && (!t.text || d.mode === "file")) : false;
  if (t && useFile && !d.file) e.file = d.source_type === "XLSX" ? "An .xlsx import needs the file." : "Choose the file.";
  if (t && !useFile && !d.text.trim()) e.text = "Paste the schedule text.";
  if (!useFile && d.text.length > 1_000_000) e.text = "The text is longer than the API accepts (1,000,000 characters).";
  if (Object.keys(e).length) return { body: null, errors: e };
  return { errors: e, body: { customer_id: d.customer_id, source_type: d.source_type, ...(useFile ? { content_base64: d.file!.base64 } : { text: d.text }) } };
}

function NewImport() {
  const navigate = useNavigate();
  const restore = useReturnToList();
  const { me, hasModule, can } = useSession();
  const openAfterSave = useOpenAfterSave();
  const canOpen = useCanOpen();
  const toast = useToast();
  const qc = useQueryClient();
  const [d, setD] = useState<ImportDraft>({ customer_id: "", source_type: "", mode: "file", text: "", file: null });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [reading, setReading] = useState(false);
  const listPath = "/sales/schedule-imports";
  const readVersion = useRef(0);
  const submitting = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const { markClean, confirmDiscard } = useDraft(formRef, !!(d.customer_id || d.source_type || d.text || d.file));
  useEffect(() => () => { readVersion.current += 1; }, []);
  const m = useMutation({
    mutationFn: (body: Row) => call<Schemas["ImportOut"]>("POST", listPath, { body }),
    retry: false,
    onSettled: () => { submitting.current = false; },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["list", listPath] }); },
  });
  const uncertain = m.error instanceof ApiError && (m.error.status === 0 || m.error.status >= 500);
  const t = IMPORT_TYPES[d.source_type];
  const useFile = t ? t.file && (!t.text || d.mode === "file") : false;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (submitting.current || m.isPending || reading || uncertain) return;
    const { body, errors: errs } = importBody(d);
    setErrors(errs);
    if (body) {
      submitting.current = true;
      m.mutate(body, {
        onSuccess: (result) => {
          markClean();
          toast("Preview ready");
          openAfterSave(`${listPath}/${result.import_id}`);
        },
      });
    }
  };
  const cancel = () => {
    if (!confirmDiscard()) return;
    markClean();
    navigate(canOpen(listPath) ? restore(listPath) : landingPath(me.role, hasModule, can), { replace: true });
  };
  const resetFile = () => {
    readVersion.current += 1;
    setReading(false);
    setD((previous) => ({ ...previous, file: null }));
    setErrors((previous) => ({ ...previous, file: "" }));
  };
  const chooseSource = (source_type: string) => {
    resetFile();
    setD((previous) => ({ ...previous, source_type, text: "", mode: IMPORT_TYPES[source_type]?.file ? "file" : "text" }));
    setErrors((previous) => ({ ...previous, source_type: "", text: "" }));
  };
  const chooseMode = (mode: ImportDraft["mode"]) => {
    resetFile();
    setD((previous) => ({ ...previous, mode, text: "" }));
    setErrors((previous) => ({ ...previous, text: "" }));
  };
  const onFile = (file: File | undefined) => {
    resetFile();
    if (!file) return;
    const version = readVersion.current;
    const setFileError = (message: string) => setErrors((previous) => ({ ...previous, file: message }));
    if (!file.name.toLowerCase().endsWith(`.${d.source_type.toLowerCase()}`)) {
      setFileError(`Choose a .${d.source_type.toLowerCase()} file.`);
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setFileError(`The file is ${(file.size / 1048576).toFixed(1)} MB. The maximum is ${(MAX_IMPORT_BYTES / 1048576).toFixed(1)} MB.`);
      return;
    }
    setReading(true);
    const reader = new FileReader();
    const failed = () => {
      if (readVersion.current !== version) return;
      setReading(false);
      setFileError("The file could not be read.");
    };
    reader.onload = () => {
      if (readVersion.current !== version) return;
      if (typeof reader.result !== "string") { failed(); return; }
      const base64 = reader.result.replace(/^data:[^,]*,/, "");
      setD((previous) => ({ ...previous, file: { name: file.name, size: file.size, base64 } }));
      setReading(false);
    };
    reader.onabort = reader.onerror = failed;
    try { reader.readAsDataURL(file); }
    catch { failed(); }
  };
  return (
    <>
      <PageHeader crumbs={[...(canOpen(listPath) ? [{ label: "Schedule imports", to: restore(listPath) }] : []), { label: "Import a customer schedule" }]} title="Import a customer schedule"
        subtitle="You'll see every row matched to an order and part, with errors, before anything changes." />
      <Card>
        <form ref={formRef} className="stack" onSubmit={submit} noValidate>
          <ErrorAlert error={m.error} />
          {uncertain && <Notice tone="warn">The server may have saved the preview.
            {canOpen(listPath)
              ? <> <Link to={listPath} target="_blank" rel="noopener">Check schedule imports</Link> in a new tab before uploading again.</>
              : " Ask a Sales user to check schedule imports before uploading again."}
          </Notice>}
          <div className="form">
            <div className="field"><label className="label" htmlFor="imp-cust">Customer *</label>
              <RefPicker id="imp-cust" name="customer_id" value={d.customer_id} disabled={m.isPending}
                onChange={(value) => {
                  setD((previous) => ({ ...previous, customer_id: value }));
                  setErrors((previous) => ({ ...previous, customer_id: "" }));
                }} invalid={!!errors.customer_id} describedBy={errors.customer_id ? "imp-cust-error" : undefined} />
              {errors.customer_id && <span id="imp-cust-error" className="error" role="alert">{errors.customer_id}</span>}</div>
            <Field label="Source *" error={errors.source_type}>
              <select className="select" value={d.source_type} disabled={m.isPending} aria-invalid={!!errors.source_type || undefined} onChange={(e) => chooseSource(e.target.value)}>
                <option value="">Choose…</option>{Object.entries(IMPORT_TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </select>
            </Field>
          </div>
          {t?.file && t.text && (
            <fieldset className="row" disabled={m.isPending} style={{ gap: 16, border: 0, padding: 0 }}><legend className="small strong">Send</legend>
              <label className="check"><input type="radio" name="mode" checked={d.mode === "file"} onChange={() => chooseMode("file")} />A file</label>
              <label className="check"><input type="radio" name="mode" checked={d.mode === "text"} onChange={() => chooseMode("text")} />Pasted text</label>
            </fieldset>
          )}
          {t && useFile && (
            <div className="stack" style={{ gap: 8, overflowWrap: "anywhere" }}>
              <Field label="File *" error={errors.file || undefined} hint={d.file ? `${d.file.name} · ${(d.file.size / 1024).toFixed(0)} KB` : undefined}>
                <input key={d.source_type} className="input" type="file" accept={t.accept} disabled={m.isPending} aria-invalid={!!errors.file || undefined}
                  onChange={(event) => { onFile(event.target.files?.[0]); event.target.value = ""; }} />
              </Field>
              {(reading || d.file) && <div><button type="button" className="btn btn-sm" disabled={m.isPending} onClick={resetFile}>Clear file</button></div>}
            </div>
          )}
          {t && !useFile && (
            <Field label="Schedule text *" error={errors.text} full>
              <textarea className="textarea mono" rows={10} value={d.text} disabled={m.isPending} aria-invalid={!!errors.text || undefined} onChange={(event) => {
                const text = event.target.value;
                setD((previous) => ({ ...previous, text }));
                setErrors((previous) => ({ ...previous, text: "" }));
              }} />
            </Field>
          )}
          <div className="form-actions">
            <button type="button" className="btn" disabled={m.isPending} onClick={cancel}>Cancel</button>
            <button className="btn btn-primary" disabled={m.isPending || reading || uncertain}>{reading ? "Reading file…" : m.isPending ? "Reading the schedule…" : "Preview"}</button>
          </div>
        </form>
      </Card>
    </>
  );
}

/* ---------------- Packing list print view (FE-P1-005) ---------------- */
function PackingListPrint() {
  const { id } = useParams();
  const pl = useQuery({ queryKey: ["packing-list", id], queryFn: () => call<Row>("GET", "/sales/dispatches/{dispatch_id}/packing-list", { params: { dispatch_id: id } }), enabled: !!id });
  if (pl.isPending) return <Spinner />;
  if (pl.error) return <div className="stack"><FinanceLink to={`/sales/dispatches/${id}`}>Back to the dispatch</FinanceLink><ErrorAlert error={pl.error} onRetry={() => void pl.refetch()} /></div>;
  const d = pl.data;
  const lines = (d.lines as Row[]) ?? [];
  return (
    <div className="print-page stack">
      <div className="row no-print" style={{ justifyContent: "space-between" }}>
        <Link to={`/sales/dispatches/${id}`} className="btn">Back to the dispatch</Link>
        <button type="button" className="btn btn-primary" onClick={() => window.print()}>Print</button>
      </div>
      <h1 style={{ margin: 0, fontSize: 22 }}>Packing list · {String(d.dispatch_no)}</h1>
      <Facts data={{ customer: `${d.customer_code} · ${d.customer_name}`, sales_order: d.so_no, customer_po_no: d.customer_po_no, dispatched_at: d.dispatched_at ? dateTime(String(d.dispatched_at)) : "Not yet dispatched", vehicle_no: d.vehicle_no, transporter: d.transporter, status: d.status, printed_on: d.printed_on }} />
      {lines.length === 0 ? <EmptyState title="No lines" /> : (
        <table className="table">
          <thead><tr><th>#</th><th>Item</th><th>Customer part</th><th>Lot</th><th>Label</th><th>Expiry</th><th className="num">Quantity</th></tr></thead>
          <tbody>{lines.map((l) => (
            <tr key={`${l.line_no}-${l.lot_no}`}><td>{String(l.line_no)}</td><td>{String(l.item_code)} · {String(l.item_name)}</td><td>{String(l.customer_part_no ?? "—")}</td><td className="mono">{String(l.lot_no)}</td><td className="mono">{String(l.label_code ?? "—")}</td><td>{l.expiry_at ? date(String(l.expiry_at).slice(0, 10)) : "—"}</td><td className="num">{qty(l.quantity as string)}</td></tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={6} className="strong">Total</td><td className="num strong">{qty(d.total_quantity as string)}</td></tr></tfoot>
        </table>
      )}
    </div>
  );
}
const Challans = () => (
  <T>
    <ListPage embedded title="Challans" path="/sales/challans" filters={["challan_type", "customer_id", "status", { name: "overdue", kind: "bool", label: "Overdue only" }]}
      columns={[{ key: "challan_no", label: "Challan" }, { key: "challan_type", label: "Type" }, { key: "customer_code", label: "Customer" }, { key: "issued_at", label: "Issued" }, { key: "due_back" }, { key: "status" }, { key: "days_overdue", label: "Days overdue", num: true }]}
      rowLink={(r) => `/sales/challans/${r.challan_id}`} create={{ to: "/sales/challans/new", label: "New challan", permission: "challan" }} />
  </T>
);
const ChallanDetail = () => (
  <DetailPage path="/sales/challans/{challan_id}" idParam="challan_id" crumbs={[{ label: "Challans", to: "/sales/challans" }]}
    title={(r) => String(r.challan_no)} subtitle={(r) => `${r.challan_type} · ${r.customer_code ?? ""}`}
    actions={[{ label: "Record return", method: "POST", path: "/sales/challans/{challan_id}/return", permission: "challan", tone: "primary", when: challanReturnable,
      title: "Goods coming back (remove lines that did not come back, or lower the quantity)",
      overrides: (r) => ({ "lines.challan_line_id": { label: "Line", options: lineOptions(((r.lines as Row[]) ?? []).filter((l) => compareDecimals(l.outstanding_qty, 0) === 1), "challan_line_id", (x) => `${x.item_code} · ${x.lot_no ?? ""} (outstanding ${qty(x.outstanding_qty as string)})`) } }),
      initial: (r) => ({ lines: ((r.lines as Row[]) ?? []).filter((l) => compareDecimals(l.outstanding_qty, 0) === 1).map((l) => ({ challan_line_id: l.challan_line_id, quantity: l.outstanding_qty })) }),
      check: (body, r) => {
        const e: Record<string, string> = {};
        ((body.lines as Row[]) ?? []).forEach((l, i) => {
          const line = ((r.lines as Row[]) ?? []).find((x) => x.challan_line_id === l.challan_line_id);
          if (line && compareDecimals(l.quantity, line.outstanding_qty) === 1) e[`lines.${i}.quantity`] = `Only ${qty(line.outstanding_qty as string)} is outstanding.`;
        });
        const ids = ((body.lines as Row[]) ?? []).map((l) => l.challan_line_id);
        if (new Set(ids).size !== ids.length) e.lines = "Each line may appear only once.";
        return Object.keys(e).length ? e : null;
      } }]}
    render={(r) => <><Summary data={r} /><LinesCard title="Lines" rows={(r.lines as Row[]) ?? []} columns={["item_code", "item_name", "lot_no", "quantity", "returned_qty", "outstanding_qty"]} /></>} />
);

/* ---------------- Schedule imports ---------------- */
const Imports = () => (
  <T>
    <ListPage embedded title="Schedule imports" path="/sales/schedule-imports" filters={["customer_id", "status"]}
      columns={[{ key: "customer_code", label: "Customer" }, { key: "source_type", label: "Source" }, { key: "status" }, { key: "rows_total", label: "Rows", num: true }, { key: "rows_ok", label: "OK", num: true }, { key: "rows_error", label: "Errors", num: true }, { key: "created_at", label: "Uploaded" }]}
      rowLink={(r) => `/sales/schedule-imports/${r.import_id}`} create={{ to: "/sales/schedule-imports/new", label: "Import a schedule", permission: "sales.order" }} />
  </T>
);
const ImportDetail = () => (
  <DetailPage path="/sales/schedule-imports/{import_id}" idParam="import_id" crumbs={[{ label: "Schedule imports", to: "/sales/schedule-imports" }]}
    title={(r) => r.customer_code ? `Import from ${r.customer_code}` : "Schedule import"}
    subtitle={(r) => {
      if (r.status === "APPLIED") return `${r.rows_ok} rows applied · ${r.rows_error} skipped`;
      if (r.status === "DISCARDED") return `${r.rows_total} rows reviewed`;
      return `${r.rows_ok} rows ready · ${r.rows_error} with errors`;
    }}
    actions={[
      { label: "Apply", method: "POST", path: "/sales/schedule-imports/{import_id}/apply", permission: "sales.order", tone: "primary", when: (r) => r.status === "PREVIEW" && Number(r.rows_ok) > 0,
        title: "Apply the schedule to the orders",
        overrides: (r) => ({ skip_errors: { hidden: Number(r.rows_error) === 0, label: "Skip the rows with errors", hint: `${r.rows_error} rows have errors; without this, any error stops the whole import.` } }),
        extra: (r) => <p className="small" style={{ margin: 0 }}>{String(r.rows_ok)} rows will create or update delivery schedules{Number(r.rows_error) ? `; ${r.rows_error} rows have errors` : ""}.</p> },
      { label: "Discard", method: "POST", path: "/sales/schedule-imports/{import_id}/discard", permission: "sales.order", tone: "danger", when: isStatus("PREVIEW"), confirm: "Discard this import?" },
    ]}
    render={(r) => (
      <>
        {r.status === "PREVIEW" && Number(r.rows_ok) === 0
          ? <Notice tone="warn">No rows can be applied. Correct the source and import it again.</Notice>
          : r.status === "PREVIEW" && Number(r.rows_error) > 0 &&
            <Notice tone="warn">{String(r.rows_error)} rows could not be matched or read. Fix them in the source and import again, or apply only the good rows.</Notice>}
        <Summary data={r} omit={["rows"]} />
        <ScheduleImportRows rows={(r.rows as Schemas["PreviewRow"][]) ?? []} />
      </>
    )} />
);

/* ---------------- Scrap & inter-unit ---------------- */
function ScheduleImportRows({ rows }: { rows: Schemas["PreviewRow"][] }) {
  const failed = rows.filter((row) => row.action === "ERROR" || !!row.error);
  const valid = rows.filter((row) => row.action !== "ERROR" && !row.error);
  return <>
    {failed.length > 0 && <Card title={`Rows with errors (${failed.length})`}>
      <ul className="stack" style={{ margin: 0, paddingInlineStart: 20, overflowWrap: "anywhere" }}>
        {failed.map((row) => <li key={row.row_no}>
          <div className="strong">Row {row.row_no} {row.customer_part_no ? `· ${row.customer_part_no}` : ""}</div>
          <div>{row.error}</div>
          <div className="small muted">{[row.customer_po_no, row.so_no, row.item_code, row.due_date && date(row.due_date), row.quantity && qty(row.quantity)].filter(Boolean).join(" · ")}</div>
        </li>)}
      </ul>
    </Card>}
    <LinesCard title="Matched rows" rows={valid} columns={["row_no", "customer_po_no", "customer_part_no", "due_date", "quantity", "so_no", "item_code", "action"]} />
  </>;
}

const Scrap = () => (
  <T>
    <ListPage embedded title="Scrap sales" path="/sales/scrap-sales" filters={["status"]}
      columns={[{ key: "sale_no", label: "Scrap sale" }, { key: "customer_code", label: "Buyer" }, { key: "description" }, { key: "quantity", num: true }, { key: "amount" }, { key: "status" }, { key: "invoice_no", label: "Invoice" }]}
      rowLink={(r) => `/sales/scrap-sales/${r.scrap_sale_id}`} create={{ to: "/sales/scrap-sales/new", label: "New scrap sale", permission: "scrap.sale" }} />
  </T>
);
const ScrapDetail = () => (
  <DetailPage path="/sales/scrap-sales/{scrap_id}" idParam="scrap_id" crumbs={[{ label: "Scrap sales", to: "/sales/scrap-sales" }]} title={(r) => String(r.sale_no ?? "Scrap sale")}
    actions={[
      { label: "Submit for approval", method: "POST", path: "/sales/scrap-sales/{scrap_id}/submit", permission: "scrap.sale", tone: "primary", when: isStatus("DRAFT") },
      { label: "Make invoice", method: "POST", path: "/sales/scrap-sales/{scrap_id}/invoice", permission: "scrap.sale", tone: "primary", when: isStatus("APPROVED") },
      { label: "Cancel", method: "POST", path: "/sales/scrap-sales/{scrap_id}/cancel", permission: "scrap.sale", tone: "danger", when: isStatus("DRAFT"), confirm: "Cancel this scrap sale?" },
    ]}
    render={(r) => <>
      <Summary data={r} omit={["approval_id", "invoice_no", "invoiced_at"]} />
      {(r.approval_id || r.invoice_no) ? <Card title="Approval and invoice">
        <FinanceFacts values={{
          ...(r.approval_id ? { Approval: <FinanceLink to={`/approvals/${r.approval_id}`}>View approval</FinanceLink> } : {}),
          ...(r.invoice_no ? { Invoice: String(r.invoice_no), Issued: r.invoiced_at ? dateTime(String(r.invoiced_at)) : "—" } : {}),
        }} />
      </Card> : null}
    </>} />
);
/** Inter-unit invoices (FE-P1-008): GST users raise, reference and cancel; others read. */
const interUnitGst = "Enter inter-unit IRN and e-way bill references manually after they are issued through the GST portal or your provider.";

function useUnitNames() {
  const { plants } = useSession();
  return useMemo(() => Object.fromEntries(plants.map((p) => [p.unit_id, `${p.code}${p.gstin ? ` (GSTIN ${p.gstin})` : ""}`])), [plants]);
}
function InterUnit() {
  const { can } = useSession();
  const names = useUnitNames();
  const label = (id: unknown) => names[String(id)] ?? "Another plant";
  return (
    <T>
      {!can("gst") && <Notice>You can see inter-unit invoices; raising, recording GST numbers and cancelling need the GST permission.</Notice>}
      <Panel title="Transfers between plants waiting for an invoice" path="/sales/inter-unit-invoices/pending" notFound="Nothing pending."
        render={(d) => (
          <AutoTable rows={((d as Row[]) ?? []).map((x) => ({ ...x, from_plant: label(x.from_unit_id), to_plant: label(x.to_unit_id) }))} columns={["transfer_no", "from_plant", "to_plant", "status", "dispatched_at", "value"]}
            rowLink={(x) => `/inventory/transfers/${x.transfer_id}`}
            rowActions={(x) => <ActionButton record={x} action={{ label: "Raise invoice", method: "POST", path: "/sales/inter-unit-invoices", permission: "gst", tone: "primary", initial: (r) => ({ transfer_id: r.transfer_id }),
              overrides: { transfer_id: { hidden: true, default: x.transfer_id } },
              extra: () => <p className="small" style={{ margin: 0 }}>{String(x.transfer_no)}: {label(x.from_unit_id)} → {label(x.to_unit_id)}, value {money(x.value as string)}. The invoice number and IRN/e-way bill are entered by hand afterwards.</p>,
              then: (res) => `/sales/inter-unit/${res.inter_unit_invoice_id}` }} />} />
        )} />
      <Notice>{interUnitGst} This screen records existing references.</Notice>
      <ListPage embedded title="Inter-unit invoices" path="/sales/inter-unit-invoices" filters={["status"]}
        columns={[{ key: "invoice_no", label: "Invoice" }, { key: "transfer_no", label: "Transfer" }, { key: "from_unit_id", label: "From", render: (r) => label(r.from_unit_id) }, { key: "to_unit_id", label: "To", render: (r) => label(r.to_unit_id) },
          { key: "issue_date", label: "Date" }, { key: "taxable_amount" }, { key: "tax_amount" }, { key: "status" }, { key: "handoff_status", label: "GST hand-off" }]}
        rowLink={(r) => `/sales/inter-unit/${r.inter_unit_invoice_id}`} />
    </T>
  );
}
function InterUnitDetail() {
  const names = useUnitNames();
  return (
    <DetailPage path="/sales/inter-unit-invoices/{invoice_id}" idParam="invoice_id" crumbs={[{ label: "Inter-unit", to: "/sales/inter-unit" }]} title={(r) => String(r.invoice_no)}
      subtitle={(r) => `${names[String(r.from_unit_id)] ?? "From plant"} → ${names[String(r.to_unit_id)] ?? "to plant"} · transfer ${r.transfer_no}`}
      actions={[
        { label: "Record GST reference", method: "POST", path: "/sales/inter-unit-invoices/{invoice_id}/gst-reference", permission: "gst", when: (r) => r.status !== "CANCELLED",
          title: "Record the IRN or e-way bill reference" },
        { label: "Cancel", method: "POST", path: "/sales/inter-unit-invoices/{invoice_id}/cancel", permission: "gst", tone: "danger", when: (r) => r.status !== "CANCELLED", confirm: "Cancel this inter-unit invoice?" },
      ]}
      render={(r) => <>
        {r.status !== "CANCELLED" && <Notice>{interUnitGst} This screen records existing references.</Notice>}
        <Summary data={r} />
      </>} />
  );
}

export function SalesModule() {
  const { scopeVersion } = useSession();
  return (
    <Routes>
      <Route index element={<Orders />} />
      <Route path="orders" element={<Orders />} />
      <Route path="orders/new" element={<NewSalesOrder />} />
      <Route path="orders/:id" element={<OrderDetail />} />
      <Route path="quotes" element={<Quotes />} />
      <Route path="quotes/new" element={<CreatePage title="New quotation" path="/sales/quotes" crumbs={[{ label: "Quotations", to: "/sales/quotes" }]} then={(r) => `/sales/quotes/${r.quote_id}`} />} />
      <Route path="quotes/:id" element={<QuoteDetail />} />
      <Route path="prices" element={<Prices />} />
      <Route path="dispatches" element={<Dispatches />} />
      <Route path="dispatches/:id" element={<DispatchDetail />} />
      <Route path="dispatches/:id/packing-list" element={<PackingListPrint />} />
      <Route path="invoices" element={<Invoices />} />
      <Route path="invoices/:id" element={<InvoiceDetail />} />
      <Route path="challans" element={<Challans />} />
      <Route path="challans/new" element={<NewChallan />} />
      <Route path="challans/:id" element={<ChallanDetail />} />
      <Route path="schedule-imports" element={<Imports />} />
      <Route path="schedule-imports/new" element={<NewImport key={scopeVersion} />} />
      <Route path="schedule-imports/:id" element={<ImportDetail />} />
      <Route path="scrap-sales" element={<Scrap />} />
      <Route path="scrap-sales/new" element={<CreatePage title="New scrap sale" path="/sales/scrap-sales" crumbs={[{ label: "Scrap sales", to: "/sales/scrap-sales" }]} then={(r) => `/sales/scrap-sales/${r.scrap_sale_id}`} />} />
      <Route path="scrap-sales/:id" element={<ScrapDetail />} />
      <Route path="inter-unit" element={<InterUnit />} />
      <Route path="inter-unit/:id" element={<InterUnitDetail />} />
    </Routes>
  );
}
