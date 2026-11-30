import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { DraftProvider } from "../app/drafts";
import { SessionContext } from "../app/session";
import { ToastProvider } from "../components/ui";
import { afterEach, expect, it, vi } from "vitest";
import { FinanceModule, GstModule } from "../modules/finance";
import { SalesModule, priceNote } from "../modules/sales";
import { ids, json, makeSession, mockFetch, newQueryClient, on, renderWith } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const id = "00000000-0000-4000-8000-000000000101";
const otherId = "00000000-0000-4000-8000-000000000102";
const period = { date_from: "2026-10-01", date_to: "2026-10-31" };
const finance = (path: string, permissions: string[] = []) =>
  renderWith(<FinanceModule />, { path, route: "/finance/*", session: makeSession({ modules: ["finance"], permissions }) });

it.each([
  ["DRAFT", ["fin.voucher"], ["Edit", "Post"]],
  ["POSTED", ["fin.voucher"], ["Reverse"]],
  ["DRAFT", [], []],
] as const)("offers authorized journal actions in %s without draft deletion", async (status, permissions, expected) => {
  const fx = mockFetch(on("GET", `/api/v1/finance/journals/${id}`, () => json({
    journal_id: id, journal_no: "JV-101", journal_date: "2026-10-02", unit_id: ids.plantA, source_type: "MANUAL",
    source_id: id, status, narration: null, total_debit: "1.01", total_credit: "1.01",
    posted_at: null, posted_by_name: null, reverses_journal_id: null, lines: [],
  })));
  finance(`/finance/journals/${id}`, [...permissions]);
  await screen.findByRole("heading", { name: /JV-101/ });
  expect(["Edit", "Post", "Reverse"].filter((name) => screen.queryByRole("button", { name }))).toEqual(expected);
  expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  expect(fx.writes()).toEqual([]);
});

it("drills from a trial balance into the same period and uses server ledger balances", async () => {
  const exact = "9007199254740993.01";
  const fx = mockFetch(
    on("GET", "/api/v1/finance/trial-balance", () => json({
      ...period, unit_id: ids.plantA, total_debit: exact, total_credit: exact, balanced: true,
      rows: [{ account_id: id, code: "1100", name: "Receivables", account_type: "ASSET", opening: "0.01", debit: exact, credit: "0.00", closing: "9007199254740993.02" }],
    })),
    on("GET", "/api/v1/finance/consolidation", () => json({
      ...period, unit_ids: [ids.plantA], rows: [], receivable_payable_difference: "0.00", sales_purchases_difference: "0.00", balanced: true,
    })),
    on("GET", `/api/v1/finance/accounts/${id}`, () => json({ account_id: id, unit_id: ids.plantA, code: "1100", name: "Receivables", account_type: "ASSET", active: true })),
    on("GET", `/api/v1/finance/accounts/${id}/ledger`, () => json({
      ...period, account_id: id, code: "1100", name: "Receivables", opening: "0.01", closing: "9007199254740993.02",
      lines: [{ journal_id: otherId, journal_no: "JV-102", journal_date: "2026-10-03", narration: null, description: "Invoice", debit: exact, credit: "0.00", balance: "9007199254740993.02" }],
    })),
  );
  finance("/finance/statements?date_from=2026-10-01&date_to=2026-10-31");
  const account = await screen.findByRole("link", { name: "1100 · Receivables" });
  expect(account).toHaveAttribute("href", `/finance/accounts/${id}?date_from=2026-10-01&date_to=2026-10-31`);
  await userEvent.click(account);
  expect(await screen.findByRole("link", { name: "JV-102" })).toHaveAttribute("href", `/finance/journals/${otherId}`);
  expect(screen.getAllByText("₹9,00,71,99,25,47,40,993.02")).toHaveLength(2);
  expect(fx.calls.find((r) => r.path.endsWith("/ledger"))?.query).toEqual(period);
});

it("requests only the selected plant for a customer statement and keeps the returned running balance", async () => {
  const fx = mockFetch(on("GET", `/api/v1/finance/customers/${id}/statement`, () => json({
    customer_id: id, customer_code: "C-101", unit_id: ids.plantA, balance: "-0.01",
    lines: [{ date: "2026-10-02", kind: "RECEIPT", reference: "REC-01", debit: "0.00", credit: "0.01", balance: "-0.01" }],
  })));
  finance(`/finance/receivables/${id}/statement?date_from=2026-10-01`);
  expect(await screen.findByText("REC-01")).toBeInTheDocument();
  expect(screen.getAllByText("−₹0.01")).toHaveLength(2);
  expect(fx.calls[0].query).toEqual({ unit_id: ids.plantA });
  expect(screen.queryByRole("link", { name: "REC-01" })).toBeNull();
});

it("shows the supplier bill comparison with exact reported rate variance", async () => {
  mockFetch(on("GET", `/api/v1/finance/bills/${id}`, () => json({
    bill_id: id, unit_id: ids.plantA, vendor_id: otherId, vendor_code: "V-101", msme_flag: true, supplier_invoice_no: "SUP-01",
    invoice_date: "2026-10-02", due_date: null, taxable_amount: "2.01", tax_amount: "0.00", gross_amount: "2.01",
    paid_amount: "0.00", outstanding: "2.01", status: "EXCEPTION", exception_note: "Rate above PO tolerance", journal_id: null,
    approval_id: null, lines: [{
      bill_line_id: id, line_no: 1, description: "Component", po_line_id: id, grn_line_id: otherId,
      quantity: "1.000", unit_rate: "2.0101", taxable_amount: "2.01", tax_amount: "0.00", match_status: "RATE",
      qty_variance: "0.000", rate_variance: "0.0101",
    }],
  })));
  finance(`/finance/bills/${id}`);
  expect(await screen.findByRole("heading", { name: "PO, receipt and supplier invoice" })).toBeInTheDocument();
  expect(screen.getByText("₹0.0101")).toBeInTheDocument();
  expect(screen.getByText("₹2.0101")).toBeInTheDocument();
  expect(screen.getByText("Rate above PO tolerance")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /send exception/i })).toBeNull();
});

it("reconciles the supplied lines as decimal strings and displays saved ITC and categories", async () => {
  const saved = {
    return_data_id: id, unit_id: ids.plantA, month: "2026-10-01", return_type: "GSTR2B", status: "PREPARED",
    generated_at: "2026-11-02T05:00:00Z", filed_reference: null,
    payload: {
      matched: [], differing: [], missing_in_books: [],
      missing_in_2b: [{ supplier_gstin: "27AAAAA0000A1Z5", invoice_no: "BOOK-01", bill_id: otherId, booked_tax: "0.01" }],
      summary: { matched: 0, differing: 0, missing_in_books: 0, missing_in_2b: 1, credit_at_risk: "0.01" },
    },
  };
  const fx = mockFetch(
    on("GET", "/api/v1/gst/returns", () => json([])),
    on("POST", "/api/v1/gst/gstr2b/reconcile", () => json(saved)),
    on("GET", `/api/v1/gst/returns/${id}`, () => json(saved)),
  );
  renderWith(<GstModule />, { path: "/gst", route: "/gst/*", session: makeSession({ modules: ["gst"], permissions: ["gst"] }) });
  await userEvent.click(await screen.findByRole("button", { name: "GSTR-2B check" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Return month"), { target: { value: "2026-10" } });
  await userEvent.type(dialog.getByLabelText("Supplier GSTIN"), "27AAAAA0000A1Z5");
  await userEvent.type(dialog.getByLabelText("Supplier invoice number"), "SUP-01");
  await userEvent.type(dialog.getByLabelText("Taxable amount"), "9007199254740993.01");
  await userEvent.type(dialog.getByLabelText("Tax amount"), "0.02");
  await userEvent.click(dialog.getByRole("button", { name: "Reconcile and save" }));
  expect(await screen.findByText("BOOK-01")).toBeInTheDocument();
  expect(screen.getByText("Input tax credit at risk")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "BOOK-01" })).toBeNull();
  expect(fx.writes()[0].body).toEqual({
    unit_id: ids.plantA, month: "2026-10-01",
    lines: [{ supplier_gstin: "27AAAAA0000A1Z5", invoice_no: "SUP-01", taxable_amount: "9007199254740993.01", tax_amount: "0.02" }],
  });
});

it("keeps sales rate comparisons exact even above quantity precision", () => {
  expect(priceNote("100.0001", { unit_price: "100.0002", valid_from: "2026-10-01", valid_to: null }, false))
    .toMatchObject({ tone: "warn", text: expect.stringContaining("₹100.0002") });
});

it("downloads the authentic PDF bytes through the existing invoice action", async () => {
  const pdf = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10, 255]);
  const fx = mockFetch(
    on("GET", `/api/v1/sales/invoices/${id}`, () => json({
      invoice_id: id, invoice_no: "INV-01", unit_id: ids.plantA, customer_id: otherId, customer_code: "C-101",
      status: "ISSUED", lines: [],
    })),
    on("GET", `/api/v1/sales/invoices/${id}/einvoice`, () => json({ detail: "Unavailable" }, 404)),
    on("GET", `/api/v1/sales/invoices/${id}/pdf`, () => new Response(pdf, { headers: {
      "Content-Type": "application/pdf", "Content-Disposition": 'attachment; filename="INV-01.pdf"',
    } })),
  );
  const create = vi.fn(() => "blob:invoice-test");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  renderWith(<SalesModule />, { path: `/sales/invoices/${id}`, route: "/sales/*", session: makeSession({ modules: ["sales"] }) });
  await userEvent.click(await screen.findByRole("button", { name: "Print (PDF)" }));
  await waitFor(() => expect(click).toHaveBeenCalled());
  const blob = (create.mock.calls as unknown as [Blob][])[0][0];
  expect(blob.type).toBe("application/pdf");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(pdf);
  expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("INV-01.pdf");
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:invoice-test"), { timeout: 2500 });
  expect(fx.writes()).toEqual([]);
});

it("binds the payment proposal cutoff and selected vendor to the current plant", async () => {
  const fx = mockFetch(
    on("GET", "/api/v1/finance/payment-proposals", () => json([{
      vendor_id: otherId, vendor_code: "V-102", vendor_name: "Vendor Works", msme_flag: true, total: "20.01", has_bank_details: false,
      bills: [{ bill_id: id, supplier_invoice_no: "SUP-02", due_date: "2026-10-01", overdue_days: 30, outstanding: "20.01" }],
    }])),
    on("GET", "/api/v1/finance/payments", () => json({ items: [], limit: 20, offset: 0, total: 0 })),
    on("POST", "/api/v1/finance/payment-runs", () => json({ detail: "No bills are due and unpaid" }, 409)),
  );
  finance("/finance/payments?as_of=2026-10-31", ["fin.pay"]);
  expect(await screen.findByRole("link", { name: "SUP-02" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("checkbox", { name: /Select V-102/ }));
  await userEvent.click(screen.getByRole("button", { name: "Create payment run" }));
  const dialog = within(await screen.findByRole("dialog"));
  await userEvent.click(await dialog.findByRole("button", { name: "Create payment run" }));
  expect(await dialog.findByText("No bills are due and unpaid")).toBeInTheDocument();
  expect(fx.calls.find((r) => r.path.endsWith("/payment-proposals"))?.query).toEqual({ unit_id: ids.plantA, as_of: "2026-10-31" });
  expect(fx.writes()).toHaveLength(1);
  expect(fx.writes()[0].body).toEqual({ unit_id: ids.plantA, as_of: "2026-10-31", vendor_ids: [otherId] });
});

it("keeps exact receipt allocations visible and respects the Sales module grant", async () => {
  mockFetch(on("GET", `/api/v1/finance/receipts/${id}`, () => json({
    payment_id: id, receipt_no: "REC-101", unit_id: ids.plantA, customer_id: otherId, customer_code: "C-102", amount: "9007199254740993.02",
    applied: "9007199254740993.01", on_account: "0.01", receipt_date: "2026-10-02", reference: null, status: "RECEIVED",
    allocations: [{ invoice_id: id, invoice_no: "INV-101", allocated_amount: "9007199254740993.01" }], journal_id: null,
  })));
  finance(`/finance/receipts/${id}`, ["fin.voucher"]);
  expect(await screen.findByRole("heading", { name: "Applied to invoices" })).toBeInTheDocument();
  expect(screen.getByText("INV-101")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "INV-101" })).toBeNull();
  expect(screen.getByRole("link", { name: "Customer statement" })).toHaveAttribute("href", `/finance/receivables/${otherId}/statement?unit_id=${ids.plantA}`);
  expect(screen.getAllByText("₹9,00,71,99,25,47,40,993.01")).toHaveLength(2);
});

it("shows dispatch and payment context when reviewing an issued invoice", async () => {
  mockFetch(
    on("GET", `/api/v1/sales/invoices/${id}`, () => json({
      invoice_id: id, invoice_no: "INV-101", unit_id: ids.plantA, customer_id: otherId, customer_code: "C-102", dispatch_id: otherId, dispatch_no: "DSP-102",
      issue_date: "2026-10-03", due_date: "2026-10-31", status: "ISSUED", taxable_amount: "9007199254740993.01", tax_amount: "0.02",
      gross_amount: "9007199254740993.03", irn: null, irn_ack_no: null, ewb_no: null, handoff_status: "PENDING",
      paid_amount: "0.01", outstanding: "9007199254740993.02", payment_status: "PART_PAID", journal_id: null, lines: [], warnings: [],
    })),
    on("GET", `/api/v1/sales/invoices/${id}/einvoice`, () => json({ detail: "Unavailable" }, 404)),
  );
  renderWith(<SalesModule />, { path: `/sales/invoices/${id}`, route: "/sales/*", session: makeSession({ modules: ["sales"] }) });
  expect(await screen.findByRole("heading", { name: "Tax and payment" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "DSP-102" })).toHaveAttribute("href", `/sales/dispatches/${otherId}`);
  expect(screen.getByText("₹9,00,71,99,25,47,40,993.02")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Cancel invoice" })).toBeNull();
});

it("keeps a closed-period refusal on the draft posting confirmation", async () => {
  const fx = mockFetch(
    on("GET", `/api/v1/finance/journals/${id}`, () => json({
      journal_id: id, journal_no: "JV-101", journal_date: "2026-10-02", unit_id: ids.plantA, source_type: "MANUAL",
      source_id: id, status: "DRAFT", narration: null, total_debit: "1.01", total_credit: "1.01",
      posted_at: null, posted_by_name: null, reverses_journal_id: null, lines: [],
    })),
    on("POST", `/api/v1/finance/journals/${id}/post`, () => json({ detail: "Accounting period is closed" }, 409)),
  );
  finance(`/finance/journals/${id}`, ["fin.voucher"]);
  await userEvent.click(await screen.findByRole("button", { name: "Post" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getAllByText("₹1.01")).toHaveLength(2);
  await userEvent.click(await dialog.findByRole("button", { name: "Post" }));
  expect(await dialog.findByText("Accounting period is closed")).toBeInTheDocument();
  expect(fx.writes()).toHaveLength(1);
  await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("heading", { name: /JV-101.*Draft/i })).toBeInTheDocument();
});

it("maps a rejected GSTR-2B pasted row to its input and preserves the exact draft", async () => {
  const fx = mockFetch(
    on("GET", "/api/v1/gst/returns", () => json([])),
    on("POST", "/api/v1/gst/gstr2b/reconcile", () => json({
      detail: [{ loc: ["body", "lines", 1, "tax_amount"], msg: "Check the reported tax value", type: "value_error" }],
    }, 422)),
  );
  renderWith(<GstModule />, { path: "/gst", route: "/gst/*", session: makeSession({ modules: ["gst"], permissions: ["gst"] }) });
  await userEvent.click(await screen.findByRole("button", { name: "GSTR-2B check" }));
  const dialog = within(await screen.findByRole("dialog"));
  await userEvent.click(dialog.getByText("Paste rows from a spreadsheet"));
  fireEvent.change(dialog.getByLabelText("Tab-separated invoice rows", { exact: false }), { target: {
    value: "27AAAAA0000A1Z5\tS-001\t2026-10-02\t100.01\t18.00\n27AAAAA0000A1Z5\tS-002\t\t200.01\t36.00",
  } });
  await userEvent.click(dialog.getByRole("button", { name: "Add pasted rows" }));
  await userEvent.click(dialog.getByRole("button", { name: "Reconcile and save" }));
  const row = within(await dialog.findByRole("group", { name: "Invoice 2" }));
  const tax = row.getByLabelText(/^Tax amount/);
  await waitFor(() => expect(tax).toHaveAttribute("aria-invalid", "true"));
  expect(tax).toHaveValue("36.00");
  expect(tax).toHaveAccessibleDescription("Check the reported tax value");
  expect(fx.writes()[0].body).toMatchObject({ lines: [
    { invoice_no: "S-001", invoice_date: "2026-10-02", taxable_amount: "100.01", tax_amount: "18.00" },
    { invoice_no: "S-002", taxable_amount: "200.01", tax_amount: "36.00" },
  ] });
});

it("keeps the GSTR-2B action off a GST read-only session", async () => {
  const fx = mockFetch(on("GET", "/api/v1/gst/returns", () => json([])));
  renderWith(<GstModule />, { path: "/gst", route: "/gst/*", session: makeSession({ modules: ["gst"] }) });
  await waitFor(() => expect(fx.calls.some((r) => r.path === "/api/v1/gst/returns")).toBe(true));
  expect(screen.queryByRole("button", { name: "GSTR-2B check" })).toBeNull();
  expect(fx.writes()).toEqual([]);
});

it("shows month-specific TDS amounts separately from the register and enables supported depreciation books", async () => {
  const fx = mockFetch(
    on("GET", "/api/v1/finance/tds", () => json([])),
    on("GET", "/api/v1/finance/tds/summary", () => json([{
      section_code: "194C", entries: 1, taxable_base: "20.01", deducted_amount: "0.02", deposited_amount: "0.01",
    }])),
    on("GET", "/api/v1/finance/assets", () => json({ items: [], limit: 20, offset: 0, total: 0 })),
    on("GET", "/api/v1/finance/depreciation-runs", () => json([])),
  );
  const tds = finance("/finance/tds?month=2026-10-01");
  expect(await screen.findByRole("heading", { name: "TDS summary by section" })).toBeInTheDocument();
  expect(await screen.findByRole("columnheader", { name: "Deposited" })).toBeInTheDocument();
  expect(fx.calls.find((r) => r.path.endsWith("/tds/summary"))?.query).toEqual({ unit_id: ids.plantA, month: "2026-10-01" });
  tds.unmount();

  finance("/finance/assets");
  await userEvent.selectOptions(await screen.findByLabelText("Depreciation books"), "INCOME_TAX");
  await waitFor(() => expect(fx.calls.some((r) => r.path.endsWith("/depreciation-runs") && r.query.books === "INCOME_TAX")).toBe(true));
});

it("pages issued invoices and applies a receipt only to eligible invoices from its plant", async () => {
  const invoice = (invoice_id: string, invoice_no: string, unit_id: string) => ({
    invoice_id, invoice_no, unit_id, customer_id: otherId, customer_code: "C-102", dispatch_id: otherId, dispatch_no: "DSP-102",
    issue_date: "2026-10-03", due_date: "2026-10-31", status: "ISSUED", taxable_amount: "4.00", tax_amount: "0.20",
    gross_amount: "4.20", irn: null, ewb_no: null, handoff_status: "PENDING", paid_amount: "0.00",
    outstanding: "4.20", payment_status: "UNPAID", journal_id: null,
  });
  const receipt = {
    payment_id: id, receipt_no: "REC-101", unit_id: ids.plantA, customer_id: otherId, customer_code: "C-102", amount: "4.20",
    applied: "0.00", on_account: "4.20", receipt_date: "2026-10-04", reference: null, status: "RECEIVED",
    allocations: [], journal_id: null,
  };
  const otherInvoices = Array.from({ length: 50 }, (_, index) => invoice(`00000000-0000-4000-9000-${String(index + 1).padStart(12, "0")}`, `Other plant invoice ${index + 1}`, ids.plantB));
  const fx = mockFetch(
    on("GET", `/api/v1/finance/receipts/${id}`, () => json(receipt)),
    on("GET", "/api/v1/sales/invoices", (request) => json({
      items: request.query.offset === "50" ? [invoice(id, "LOCAL-01", ids.plantA)] : otherInvoices,
      limit: 50, offset: Number(request.query.offset ?? 0), total: 51,
    })),
    on("POST", `/api/v1/finance/receipts/${id}/apply`, () => json({ detail: "Invoice balance changed" }, 409)),
  );
  renderWith(<FinanceModule />, { path: `/finance/receipts/${id}`, route: "/finance/*",
    session: makeSession({ modules: ["finance", "sales"], permissions: ["fin.voucher"], plantId: ids.plantB }) });
  await userEvent.click(await screen.findByRole("button", { name: "Apply to invoices" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByRole("option", { name: /Other plant invoice/ })).toBeNull();
  await userEvent.click(await dialog.findByRole("button", { name: "Load more invoices" }));
  await dialog.findByRole("option", { name: /LOCAL-01/ });
  expect(dialog.queryByRole("option", { name: /Other plant invoice/ })).toBeNull();
  const select = await dialog.findByRole("combobox", { name: /Invoice/ });
  await userEvent.selectOptions(select, id);
  await userEvent.type(dialog.getByRole("textbox", { name: /Amount/ }), "4.20");
  await userEvent.click(dialog.getByRole("button", { name: "Apply to invoices" }));
  expect(await dialog.findByText("Invoice balance changed")).toBeInTheDocument();
  expect(fx.calls.filter((r) => r.path === "/api/v1/sales/invoices").map((r) => r.query)).toEqual([
    { customer_id: otherId, status: "ISSUED", limit: "50", offset: "0" },
    { customer_id: otherId, status: "ISSUED", limit: "50", offset: "50" },
  ]);
  expect(fx.writes()).toHaveLength(1);
  expect(fx.writes()[0].body).toEqual({ allocations: [{ invoice_id: id, amount: "4.20" }] });
});

it.each([true, false])("leaves a direct schedule import form with Sales module access %s", async (canReadImports) => {
  const fx = mockFetch(on("GET", "/api/v1/sales/schedule-imports", () => json({ items: [], limit: 50, offset: 0, total: 0 })));
  renderWith(<SalesModule />, { path: "/sales/schedule-imports/new", route: "/sales/*", session: makeSession({
    permissions: ["sales.order"], modules: canReadImports ? ["sales"] : [],
  }) });
  await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  if (canReadImports) expect(await screen.findByRole("link", { name: "Schedule imports", current: "page" })).toBeInTheDocument();
  else {
    expect(await screen.findByTestId("navigated")).toBeInTheDocument();
    expect(fx.calls.some((r) => r.path === "/api/v1/sales/schedule-imports")).toBe(false);
  }
});

it("confirms discarding a schedule import draft and restores the same-plant import filter", async () => {
  const fx = mockFetch(on("GET", "/api/v1/sales/schedule-imports", () => json({ items: [], limit: 50, offset: 0, total: 0 })));
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const session = makeSession({ permissions: ["sales.order"], modules: ["sales"] });
  // React Router passes this signal to Node's Request in the test environment.
  const utilModule = "node:util";
  const { transferableAbortController } = await import(/* @vite-ignore */ utilModule) as { transferableAbortController: () => AbortController };
  vi.stubGlobal("AbortController", transferableAbortController().constructor);
  const router = createMemoryRouter([{
    path: "/sales/*", element: <SessionContext.Provider value={session}><DraftProvider><ToastProvider><SalesModule /></ToastProvider></DraftProvider></SessionContext.Provider>,
  }], { initialEntries: ["/sales/schedule-imports?status=PREVIEW"] });
  render(<QueryClientProvider client={newQueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  await userEvent.click(await screen.findByRole("link", { name: "Import a schedule" }));
  await userEvent.selectOptions(screen.getByLabelText(/Source/), "CSV");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("heading", { name: "Import a customer schedule" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("link", { name: "Schedule imports", current: "page" })).toBeInTheDocument();
  expect(router.state.location.search).toBe("?status=PREVIEW");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(fx.writes()).toEqual([]);
});

it("keeps failed schedule import rows readable and shows exact quantities on valid preview rows", async () => {
  const fx = mockFetch(on("GET", `/api/v1/sales/schedule-imports/${id}`, () => json({
    import_id: id, customer_id: otherId, customer_code: "C-102", source_type: "CSV", status: "PREVIEW",
    created_at: "2026-10-04T08:00:00Z", applied_at: null, rows_total: 2, rows_ok: 1, rows_error: 1,
    rows: [
      { row_no: 4, customer_po_no: "CUSTOMER-01", customer_part_no: "PART-03", due_date: "2026-10-31", quantity: "9007199254740993.001",
        so_no: "SO-101", so_line_id: otherId, item_code: "ITEM-03", action: "UPDATE", error: null },
      { row_no: 5, customer_po_no: "CUSTOMER-01", customer_part_no: "UNKNOWN", due_date: "2026-10-31", quantity: "1.001", action: "ERROR", error: "No matching order line" },
    ],
  })));
  renderWith(<SalesModule />, { path: `/sales/schedule-imports/${id}`, route: "/sales/*", session: makeSession({
    modules: ["sales"], permissions: ["sales.order"],
  }) });
  expect(await screen.findByRole("heading", { name: "Rows with errors (1)" })).toBeInTheDocument();
  expect(screen.getByText("No matching order line")).toBeInTheDocument();
  expect(screen.getByText("9,00,71,99,25,47,40,993.001")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
  expect(fx.writes()).toEqual([]);
});

it("shows exact ageing totals and sends the shared as-of date to the two supported queries", async () => {
  const totals = { not_due: "9007199254740993.01", d1_30: "0.00", d31_60: "0.00", d61_90: "0.00", over_90: "0.00",
    total: "9007199254740993.01", on_account: "0.01", net: "9007199254740993.00" };
  const fx = mockFetch(
    on("GET", "/api/v1/masters/customers", () => json({ items: [], limit: 50, offset: 0, total: 0 })),
    on("GET", "/api/v1/finance/receivables/ageing", () => json({
      unit_id: ids.plantA, as_of: "2026-10-31", totals, rows: [{ customer_id: id, customer_code: "C-101", customer_name: "Fixture Works", ...totals }],
    })),
    on("GET", "/api/v1/finance/receivables/collections", () => json([])),
  );
  finance("/finance/receivables?as_of=2026-10-31");
  expect(await screen.findByRole("link", { name: "C-101 · Fixture Works" })).toHaveAttribute("href", `/finance/receivables/${id}/statement?as_of=2026-10-31&unit_id=${ids.plantA}`);
  expect(screen.getAllByText("₹9,00,71,99,25,47,40,993.00")).toHaveLength(2);
  expect(fx.calls.filter((r) => r.path.startsWith("/api/v1/finance/receivables/")).map((r) => r.query)).toEqual([
    { unit_id: ids.plantA, as_of: "2026-10-31" }, { unit_id: ids.plantA, as_of: "2026-10-31" },
  ]);
});

it("requires fin.pay to request the existing bank file, preserving its CSV response", async () => {
  const csv = "vendor,amount\r\nFixture Vendor,20.01\r\n";
  const fx = mockFetch(
    on("GET", "/api/v1/masters/customers", () => json({ items: [], limit: 50, offset: 0, total: 0 })),
    on("GET", `/api/v1/finance/payments/${id}`, () => json({
      payment_id: id, payment_no: "PAY-101", unit_id: ids.plantA, vendor_id: otherId, vendor_code: "V-102",
      amount: "20.01", status: "PROPOSED", payment_date: null, run_id: otherId, bank_reference: null,
      paid_at: null, allocations: [{ bill_id: id, supplier_invoice_no: "SUP-01", allocated_amount: "20.01" }], journal_id: null,
    })),
    on("GET", `/api/v1/finance/payment-runs/${otherId}/bank-file`, () => new Response(csv, { headers: { "Content-Type": "text/csv" } })),
  );
  const readOnly = finance(`/finance/payments/${id}`);
  await screen.findByRole("link", { name: "SUP-01" });
  expect(screen.queryByRole("button", { name: "Bank file" })).toBeNull();
  expect(fx.calls.some((r) => r.path.endsWith("/bank-file"))).toBe(false);
  readOnly.unmount();

  const create = vi.fn(() => "blob:bank-test");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL { static createObjectURL = create; static revokeObjectURL = revoke; });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  finance(`/finance/payments/${id}`, ["fin.pay"]);
  await userEvent.click(await screen.findByRole("button", { name: "Bank file" }));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  const blob = (create.mock.calls as unknown as [Blob][])[0][0];
  expect(await blob.text()).toBe(csv);
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:bank-test"), { timeout: 2500 });
  expect(fx.calls.filter((r) => r.path.endsWith("/bank-file"))).toHaveLength(1);
});
