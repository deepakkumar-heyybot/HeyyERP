import { useState } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FinanceModule } from "../modules/finance";
import { ids, json, makeSession, mockFetch, on, plant, renderWith } from "./utils";

const customer = "00000000-0000-4000-8000-000000000181";
const otherCustomer = "00000000-0000-4000-8000-000000000182";
const receipt = "00000000-0000-4000-8000-000000000191";
const invoice = "00000000-0000-4000-8000-000000000192";
const wrongInvoice = "00000000-0000-4000-8000-000000000193";
const base = "/api/v1/finance/receipts";
const statement = "/api/v1/finance/customers/" + customer + "/statement";
const salesInvoices = "/api/v1/sales/invoices";

afterEach(() => vi.unstubAllGlobals());

const sample = {
  payment_id: receipt, receipt_no: "REC-1", unit_id: ids.plantA, customer_id: customer, customer_code: "C-1",
  receipt_date: "2026-11-19", amount: "9999999999.99", status: "RECEIVED", applied: "0.00", on_account: "9999999999.99", allocations: [],
};
const invoicePage = [{
  invoice_id: invoice, invoice_no: "INV-ELIGIBLE", unit_id: ids.plantA, customer_id: customer,
  status: "ISSUED", outstanding: "9999999999.99",
}, {
  invoice_id: wrongInvoice, invoice_no: "INV-WRONG-PLANT", unit_id: ids.plantB, customer_id: customer,
  status: "ISSUED", outstanding: "20.00",
}];
const customerPage = [{ customer_id: customer, code: "C-1", name: "First customer" },
  { customer_id: otherCustomer, code: "C-2", name: "Second customer" }];
const page = <T,>(items: T[], offset = 0) => ({ items, total: items.length, limit: 50, offset });
const open = (path: string, config: Parameters<typeof makeSession>[0] = {}) =>
  renderWith(<FinanceModule />, { path, route: "/finance/*",
    session: makeSession({ modules: ["finance", "sales"], permissions: ["fin.voucher"], ...config }) });

it.each([ids.plantB, null])("uses the receipt's plant for the statement when the top bar is %s", async (plantId) => {
  const net = mockFetch(
    on("GET", base + "/" + receipt, () => json(sample)),
    on("GET", statement, () => json({ customer_id: customer, customer_code: "C-1", unit_id: ids.plantA, balance: "1.23", lines: [] })),
  );
  open("/finance/receipts/" + receipt, { plantId });
  fireEvent.click(await screen.findByRole("link", { name: "Customer statement" }));
  expect(await screen.findByText("₹1.23")).toBeVisible();
  expect(screen.getByText(/PA · Plant PA/)).toBeVisible();
  expect(net.calls.filter((req) => req.path === statement).map((req) => req.query.unit_id)).toEqual([ids.plantA]);
});

it("blocks an explicit unavailable statement plant without falling back to the current plant", async () => {
  const net = mockFetch(on("GET", statement, () => json({ lines: [], balance: "1.23" })));
  open("/finance/receivables/" + customer + "/statement?unit_id=" + ids.plantB, { plants: [plant(ids.plantA, "PA")] });
  expect(await screen.findByText(/statement is unavailable for that plant/i)).toBeVisible();
  expect(net.calls.filter((req) => req.path === statement)).toEqual([]);
});

async function chooseCustomer(name = "First customer") {
  const control = await screen.findByRole("combobox", { name: "Customer" });
  fireEvent.focus(control);
  fireEvent.mouseDown(await screen.findByRole("option", { name: new RegExp(name) }));
}

it("submits a receipt and exact eligible allocation in one request, keeping the draft on conflict", async () => {
  let attempts = 0;
  const net = mockFetch(
    on("GET", "/api/v1/parties/customers", () => json(page(customerPage))),
    on("GET", "/api/v1/org/units", () => json(page([plant(ids.plantA, "PA"), plant(ids.plantB, "PB")]))),
    on("GET", salesInvoices, () => json(page(invoicePage))),
    on("POST", base, () => ++attempts === 1 ? json({ detail: "Invoice balance changed" }, 409) : json(sample, 201)),
    on("GET", base + "/" + receipt, () => json(sample)),
  );
  open("/finance/receipts/new");
  await chooseCustomer();
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "9999999999.99" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Reference" }), { target: { value: "UTR-FIXTURE" } });
  const allocations = within(await screen.findByRole("group", { name: "Invoice allocations" }));
  fireEvent.click(allocations.getByRole("button", { name: "Add line" }));
  const picker = await allocations.findByRole("combobox", { name: /Invoice, / });
  expect(within(picker).queryByRole("option", { name: /INV-WRONG-PLANT/ })).toBeNull();
  fireEvent.change(picker, { target: { value: invoice } });
  fireEvent.change(allocations.getByRole("textbox", { name: /Amount, / }), { target: { value: "9999999999.98" } });
  expect(screen.getByText("₹0.01")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Invoice balance changed")).toBeVisible();
  expect(picker).toHaveValue(invoice);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await screen.findByRole("heading", { name: /REC-1/ });
  expect(net.writes()).toHaveLength(2);
  for (const req of net.writes()) {
    expect(req).toMatchObject({ method: "POST", path: base, body: {
      unit_id: ids.plantA, customer_id: customer, amount: "9999999999.99", reference: "UTR-FIXTURE",
      allocations: [{ invoice_id: invoice, amount: "9999999999.98" }],
    } });
  }
  expect(net.calls.find((req) => req.path === salesInvoices)?.query).toEqual({ customer_id: customer, status: "ISSUED", limit: "50", offset: "0" });
});

it("drops prior allocation rows when the customer changes and keeps the entered receipt amount", async () => {
  const net = mockFetch(
    on("GET", "/api/v1/parties/customers", () => json(page(customerPage))),
    on("GET", "/api/v1/org/units", () => json(page([plant(ids.plantA, "PA"), plant(ids.plantB, "PB")]))),
    on("GET", salesInvoices, () => json(page(invoicePage))),
  );
  open("/finance/receipts/new");
  await chooseCustomer();
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "10.25" } });
  const allocations = within(await screen.findByRole("group", { name: "Invoice allocations" }));
  fireEvent.click(allocations.getByRole("button", { name: "Add line" }));
  await allocations.findByRole("combobox", { name: /Invoice, / });
  await chooseCustomer("Second customer");
  await waitFor(() => expect(net.calls.some((req) => req.path === salesInvoices && req.query.customer_id === otherCustomer)).toBe(true));
  expect(screen.queryByRole("combobox", { name: /Invoice, / })).toBeNull();
  expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("10.25");
});

it("keeps on-account entry available without issuing invoice requests for a Finance-only session", async () => {
  const net = mockFetch(
    on("GET", "/api/v1/parties/customers", () => json(page(customerPage))),
    on("GET", "/api/v1/org/units", () => json(page([plant(ids.plantA, "PA"), plant(ids.plantB, "PB")]))),
    on("POST", base, () => json(sample, 201)),
    on("GET", base + "/" + receipt, () => json(sample)),
  );
  open("/finance/receipts/new", { modules: ["finance"] });
  await chooseCustomer();
  expect(screen.getByText(/Finance-only|Sales access is required/i)).toBeVisible();
  expect(screen.queryByRole("group", { name: "Invoice allocations" })).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "100.10" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Reference" }), { target: { value: "UTR-FIXTURE" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(net.writes()).toHaveLength(1));
  expect(net.calls.filter((req) => req.path === salesInvoices)).toEqual([]);
  expect((net.writes()[0].body as { allocations?: unknown[] }).allocations ?? []).toEqual([]);
});

it("blocks over-allocation and stops resubmission after an ambiguous receipt create", async () => {
  const net = mockFetch(
    on("GET", "/api/v1/parties/customers", () => json(page(customerPage))),
    on("GET", "/api/v1/org/units", () => json(page([plant(ids.plantA, "PA")]))),
    on("GET", salesInvoices, () => json(page(invoicePage))),
    on("POST", base, () => json({ detail: "Server unavailable" }, 503)),
  );
  open("/finance/receipts/new");
  await chooseCustomer();
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "10.25" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Reference" }), { target: { value: "UTR-FIXTURE" } });
  const allocations = within(await screen.findByRole("group", { name: "Invoice allocations" }));
  fireEvent.click(allocations.getByRole("button", { name: "Add line" }));
  fireEvent.change(allocations.getByRole("combobox", { name: /Invoice, / }), { target: { value: invoice } });
  const amount = allocations.getByRole("textbox", { name: /Amount, / });
  fireEvent.change(amount, { target: { value: "10.26" } });
  const save = screen.getByRole("button", { name: "Save" });
  fireEvent.click(save);
  expect(await screen.findByText(/exceeds the receipt amount/)).toBeVisible();
  expect(net.writes()).toHaveLength(0);
  fireEvent.change(amount, { target: { value: "10.25" } });
  fireEvent.click(save);
  expect(await screen.findByText(/Check the Receipts list/)).toBeVisible();
  expect(save).toBeDisabled();
  expect(amount).toHaveValue("10.25");
  expect(net.writes()).toHaveLength(1);
});

it("keeps the retry blocked when the New Receipt form is closed and reopened", async () => {
  const net = mockFetch(
    on("GET", "/api/v1/parties/customers", () => json(page(customerPage))),
    on("GET", "/api/v1/org/units", () => json(page([plant(ids.plantA, "PA")]))),
    on("POST", base, () => json({ detail: "Server unavailable" }, 503)),
  );
  function Harness() {
    const [mounted, setMounted] = useState(true);
    return <><button type="button" onClick={() => setMounted(!mounted)}>Toggle receipt form</button>
      {mounted && <FinanceModule />}</>;
  }
  renderWith(<Harness />, { path: "/finance/receipts/new", route: "/finance/*",
    session: makeSession({ modules: ["finance"], permissions: ["fin.voucher"] }) });
  await chooseCustomer();
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "10.25" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Reference" }), { target: { value: "UTR-FIXTURE" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText(/Check the Receipts list/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Toggle receipt form" }));
  fireEvent.click(screen.getByRole("button", { name: "Toggle receipt form" }));
  expect(await screen.findByRole("button", { name: "Save" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "I checked the Receipts list" }));
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  expect(net.writes()).toHaveLength(1);
});

it("shows and focuses the actual edited allocation row after preceding blanks are omitted", async () => {
  const net = mockFetch(
    on("GET", "/api/v1/parties/customers", () => json(page(customerPage))),
    on("GET", "/api/v1/org/units", () => json(page([plant(ids.plantA, "PA")]))),
    on("GET", salesInvoices, () => json(page([{ ...invoicePage[0], outstanding: "5.00" }]))),
  );
  open("/finance/receipts/new");
  await chooseCustomer();
  fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "10.25" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Reference" }), { target: { value: "UTR-FIXTURE" } });
  const allocations = within(await screen.findByRole("group", { name: "Invoice allocations" }));
  fireEvent.click(allocations.getByRole("button", { name: "Add line" }));
  fireEvent.click(allocations.getByRole("button", { name: "Add line" }));
  fireEvent.change(allocations.getByRole("combobox", { name: /Invoice, .* 2/ }), { target: { value: invoice } });
  const quantity = allocations.getByRole("textbox", { name: /Amount, .* 2/ });
  fireEvent.change(quantity, { target: { value: "5.01" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(within(quantity.closest("td")!).getByText(/Only .* outstanding/)).toBeVisible();
  await waitFor(() => expect(quantity).toHaveFocus());
  expect(net.writes()).toEqual([]);
});
