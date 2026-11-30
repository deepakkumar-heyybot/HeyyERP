/** P1 screens rendered against mocked API responses shaped like the OpenAPI contract (synthetic ids). */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MastersModule } from "../modules/masters";
import { SalesModule } from "../modules/sales";
import { InventoryModule } from "../modules/inventory";
import { ProcurementModule } from "../modules/procurement";
import { FinanceModule, GstModule } from "../modules/finance";
import { MaintenanceModule } from "../modules/people";
import { ReportsModule } from "../modules/admin";
import { RouteGuard } from "../pages/Status";
import { RefPicker } from "../kit/SchemaForm";
import { ListPage } from "../kit/Resource";
import { download, notifyUnauthorized, onUnauthorized } from "../api/client";
import { ids, json, makeMe, makeSession, mockFetch, on, renderWith } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function openDialog(): Promise<HTMLElement> {
  await waitFor(() => expect(document.querySelector("dialog[open]")).not.toBeNull());
  return document.querySelector("dialog[open]") as HTMLElement;
}
const page = (items: unknown[], total = items.length) => json({ items, total, limit: 50, offset: 0 });
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("FE-P1-001 payment term edit", () => {
  it("opens with the saved values and PATCHes the chosen term by its id", async () => {
    const TERM = U(101);
    const fx = mockFetch(
      on("GET", "/api/v1/ref/payment-terms", () => page([{ payment_term_id: TERM, code: "N30", name: "Net 30", due_days: 30 }])),
      on("PATCH", `/api/v1/ref/payment-terms/${TERM}`, (req) => json({ payment_term_id: TERM, code: "N30", name: "Net 30", due_days: (req.body as { due_days: number }).due_days })),
    );
    renderWith(<MastersModule />, { path: "/reference", route: "/*", session: makeSession({ permissions: ["refdata.manage"] }) });
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await openDialog();
    const days = await within(dialog).findByLabelText(/Due days/);
    expect(days).toHaveValue(30);
    await userEvent.clear(days);
    await userEvent.type(days, "45");
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit", hidden: true }));
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    expect(fx.writes()[0]).toMatchObject({ method: "PATCH", path: `/api/v1/ref/payment-terms/${TERM}`, body: { due_days: 45 } });
    // The list is read again after the change.
    await waitFor(() => expect(fx.calls.filter((c) => c.path === "/api/v1/ref/payment-terms").length).toBeGreaterThan(1));
  });
});

describe("FE-P1-008 inter-unit invoices", () => {
  const pending = [{ transfer_id: U(201), transfer_no: "TR-1", status: "RECEIVED", from_unit_id: ids.plantA, to_unit_id: ids.plantB, dispatched_at: null, value: "1000.00" }];
  const mocks = () => mockFetch(
    on("GET", "/api/v1/sales/inter-unit-invoices/pending", () => json(pending)),
    on("GET", "/api/v1/sales/inter-unit-invoices", () => page([])),
  );
  it("Sales sees the queue read-only; GST can raise", async () => {
    mocks();
    const r = renderWith(<SalesModule />, { path: "/inter-unit", route: "/*", session: makeSession({ modules: ["sales"], permissions: ["sales.order"] }) });
    expect(await screen.findByText("TR-1")).toBeInTheDocument();
    expect(screen.getByText(/need the GST permission/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Raise invoice" })).toBeNull();
    r.unmount();
    mocks();
    renderWith(<SalesModule />, { path: "/inter-unit", route: "/*", session: makeSession({ modules: ["sales"], permissions: ["gst"] }) });
    expect(await screen.findByRole("button", { name: "Raise invoice" })).toBeInTheDocument();
    expect(screen.getAllByText("PA").length + screen.getAllByText("PB").length).toBeGreaterThan(0);
  });
});

describe("FE-P1-010 lot quarantine", () => {
  const lot = { lot_id: U(301), lot_no: "LOT-1", item_code: "RB", item_name: "Rubber", store_code: "RM", lot_status: "AVAILABLE", unit_id: ids.plantA };
  const mocks = () => mockFetch(
    on("GET", `/api/v1/inventory/lots/${U(301)}`, () => json(lot)),
    on("GET", /trace$/, () => json({})),
  );
  it("only QA is offered quarantine", async () => {
    mocks();
    const r = renderWith(<InventoryModule />, { path: `/lots/${U(301)}`, route: "/*", session: makeSession({ modules: ["inventory"], permissions: ["inv.issue"] }) });
    (await screen.findAllByText("LOT-1"))[0];
    expect(screen.queryByRole("button", { name: "Quarantine" })).toBeNull();
    r.unmount();
    mocks();
    renderWith(<InventoryModule />, { path: `/lots/${U(301)}`, route: "/*", session: makeSession({ modules: ["inventory"], permissions: ["qa.approve"] }) });
    expect(await screen.findByRole("button", { name: "Quarantine" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Release from quarantine" })).toBeNull();
  });
});

describe("FE-P1-013 indent actions", () => {
  const ID = U(401);
  const indent = { indent_id: ID, indent_no: "IND-1", indent_type: "BOM", unit_code: "PA", requester_name: "Ravi", status: "DRAFT", lines: [], approval_id: null };
  const mocks = (mine: boolean) => mockFetch(
    on("GET", `/api/v1/procurement/indents/${ID}`, () => json(indent)),
    on("GET", "/api/v1/procurement/indents", (req) => page(req.query.mine === "true" && mine ? [indent] : [])),
  );
  it("the requester can submit; another requester and a reader cannot", async () => {
    mocks(true);
    let r = renderWith(<ProcurementModule />, { path: `/indents/${ID}`, route: "/*", session: makeSession({ modules: ["procurement"], permissions: ["indent.raise"] }) });
    expect(await screen.findByRole("button", { name: "Submit for approval" })).toBeInTheDocument();
    r.unmount();
    mocks(false);
    r = renderWith(<ProcurementModule />, { path: `/indents/${ID}`, route: "/*", session: makeSession({ modules: ["procurement"], permissions: ["indent.raise"] }) });
    (await screen.findAllByText("IND-1"))[0];
    await new Promise((res) => setTimeout(res, 50));
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    r.unmount();
    mocks(true);
    renderWith(<ProcurementModule />, { path: `/indents/${ID}`, route: "/*", session: makeSession({ modules: ["procurement"], permissions: [] }) });
    (await screen.findAllByText("IND-1"))[0];
    await new Promise((res) => setTimeout(res, 50));
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
  });
});

describe("FE-P1-018 / FE-P1-034 / FE-P1-035 finance", () => {
  it("Finance closes but only an admin reopens", async () => {
    mockFetch(on("GET", "/api/v1/finance/periods", () => json([])));
    const r = renderWith(<FinanceModule />, { path: "/periods", route: "/*", session: makeSession({ modules: ["finance"], permissions: ["fin.voucher"] }) });
    expect(await screen.findByRole("button", { name: "Close a month" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reopen a month" })).toBeNull();
    r.unmount();
    mockFetch(on("GET", "/api/v1/finance/periods", () => json([])));
    renderWith(<FinanceModule />, { path: "/periods", route: "/*", session: makeSession({ modules: ["finance"], permissions: ["admin"] }) });
    expect(await screen.findByRole("button", { name: "Reopen a month" })).toBeInTheDocument();
  });

  it("shows the plant's account roles before changing one, and PUTs that plant's role", async () => {
    const ACC = U(501);
    const fx = mockFetch(
      on("GET", "/api/v1/finance/accounts", () => page([{ account_id: ACC, code: "5100", name: "Purchases", account_type: "EXPENSE", active: true }])),
      on("GET", "/api/v1/finance/account-roles", (req) => json(req.query.unit_id === ids.plantA ? [{ unit_id: ids.plantA, role: "PURCHASES", account_id: ACC, account_code: "5100", account_name: "Purchases" }] : [])),
      on("PUT", "/api/v1/finance/account-roles", (req) => json({ ...(req.body as object), account_code: "5100", account_name: "Purchases" })),
    );
    renderWith(<FinanceModule />, { path: "/accounts", route: "/*", session: makeSession({ modules: ["finance"], permissions: ["fin.voucher"] }) });
    expect(await screen.findByText("PURCHASES")).toBeInTheDocument();
    expect(fx.calls.find((c) => c.path === "/api/v1/finance/account-roles")!.query).toEqual({ unit_id: ids.plantA });
    await userEvent.click(screen.getByRole("button", { name: "Change" }));
    const dialog = await openDialog();
    await within(dialog).findByText(/now 5100/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Change", hidden: true }));
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    expect(fx.writes()[0].body).toEqual({ unit_id: ids.plantA, role: "PURCHASES", account_id: ACC });
  });

  it("prepares the TDS return with unit_id and month as query and no body; a filed month's refusal is shown", async () => {
    const fx = mockFetch(
      on("GET", "/api/v1/finance/tds", () => page([])),
      on("GET", "/api/v1/finance/tds/summary", () => json([])),
      on("POST", "/api/v1/finance/tds/summary/prepare", () => json({ detail: "The TDS return for this month is filed" }, 409)),
    );
    renderWith(<FinanceModule />, { path: "/tds", route: "/*", session: makeSession({ modules: ["finance"], permissions: ["fin.bill"] }) });
    await userEvent.click(await screen.findByRole("button", { name: "Prepare return" }));
    const dialog = await openDialog();
    await userEvent.click(await within(dialog).findByRole("button", { name: "Prepare return", hidden: true }));
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    const w = fx.writes()[0];
    expect(w.query).toMatchObject({ unit_id: ids.plantA, month: expect.stringMatching(/^\d{4}-\d{2}-01$/) });
    expect(w.body).toBeUndefined();
    expect(await within(dialog).findByText("The TDS return for this month is filed")).toBeInTheDocument();
  });
});

describe("FE-P1-020 receipts", () => {
  const R = U(601);
  const receipt = { payment_id: R, receipt_no: "RC-1", customer_id: U(602), customer_code: "C1", amount: "1000.00", on_account: "400.00", status: "POSTED" };
  it("fin.voucher sees apply/reverse; fin.pay alone does not", async () => {
    mockFetch(on("GET", `/api/v1/finance/receipts/${R}`, () => json(receipt)));
    const r = renderWith(<FinanceModule />, { path: `/receipts/${R}`, route: "/*", session: makeSession({ modules: ["finance"], permissions: ["fin.pay"] }) });
    (await screen.findAllByText("RC-1"))[0];
    expect(screen.queryByRole("button", { name: "Apply to invoices" })).toBeNull();
    r.unmount();
    mockFetch(on("GET", `/api/v1/finance/receipts/${R}`, () => json(receipt)), on("GET", "/api/v1/sales/invoices", (req) => page(req.query.customer_id === U(602) ? [] : [{ invoice_id: "wrong" }])));
    renderWith(<FinanceModule />, { path: `/receipts/${R}`, route: "/*", session: makeSession({ modules: ["finance"], permissions: ["fin.voucher"] }) });
    await userEvent.click(await screen.findByRole("button", { name: "Apply to invoices" }));
    expect(await screen.findByText(/On account now/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reverse" })).toBeInTheDocument();
  });
});

describe("FE-P1-021 saved GSTR-2B result", () => {
  it("renders the groups inside payload from the saved record", async () => {
    const RID = U(701);
    mockFetch(on("GET", `/api/v1/gst/returns/${RID}`, () => json({
      return_data_id: RID, unit_id: ids.plantA, month: "2026-10-01", return_type: "GSTR2B", status: "PREPARED", generated_at: "2026-11-02T05:00:00Z", filed_reference: null,
      payload: { summary: { matched: 1, mismatched: 1 }, matched: [{ gstin: "27AAAAA0000A1Z5", invoice_no: "S-1" }], mismatched: [{ gstin: "27BBBBB0000B1Z5", invoice_no: "S-2", difference: "10.00" }], missing_in_books: [] },
    })));
    renderWith(<GstModule />, { path: `/returns/${RID}`, route: "/*", session: makeSession({ modules: ["gst"], permissions: ["gst"] }) });
    expect((await screen.findAllByText("GSTR2B · 2026-10")).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Mismatched/).length).toBeGreaterThan(0);
    expect(screen.getByText("S-2")).toBeInTheDocument();
    expect(sessionStorage.getItem("gstr2b")).toBeNull();
  });
});

describe("FE-P1-023 / FE-P1-025 breakdown report and attachments", () => {
  it.each(["/maintenance/breakdowns/new", "/Maintenance/Breakdowns/New"])(
    "an Operator without the maintenance module can report and attach evidence from %s", async (path) => {
      const breakdownId = U(801);
      const machineId = U(802);
      const fx = mockFetch(
        on("GET", "/api/v1/manufacturing/machines", () => page([{ machine_id: machineId, code: "PR-1", name: "Press" }])),
        on("POST", "/api/v1/maintenance/breakdowns", () => json({ breakdown_id: breakdownId, breakdown_no: "BD-1", machine_code: "PR-1", unit_id: ids.plantA, status: "OPEN", spares: [] }, 201)),
        on("GET", "/api/v1/attachments", () => json([])),
      );
      const me = makeMe({ role: "OPERATOR", roles: ["OPERATOR"], modules: ["manufacturing"], permissions: ["mnt.breakdown", "kaizen.submit"] });
      renderWith(<RouteGuard><MaintenanceModule /></RouteGuard>, { path, route: "/maintenance/*", session: makeSession({ me }) });
      await screen.findByRole("option", { name: "PR-1 · Press" });
      await userEvent.selectOptions(screen.getByLabelText(/^Machine/), machineId);
      const desc = screen.queryByLabelText(/^Description/);
      if (desc) await userEvent.type(desc, "Hydraulic leak");
      await userEvent.click(screen.getByRole("button", { name: "Report" }));
      expect(await screen.findByText(/BD-1 on PR-1 is reported/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Attach a file" })).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Open the breakdown" })).toBeNull();
      expect(fx.writes()[0].body).toMatchObject({ machine_id: machineId });
    },
  );

  it("an attachment refuses a file type the API does not accept, before reading it", async () => {
    mockFetch(on("GET", "/api/v1/attachments", () => json([])));
    renderWith(<MaintenanceModuleAttach />, { session: makeSession({ permissions: ["mnt", "kaizen.submit"] }) });
    await userEvent.click(await screen.findByRole("button", { name: "Attach a file" }));
    const dialog = await openDialog();
    const input = await within(dialog).findByLabelText(/^File/);
    expect(input).toHaveAttribute("accept", "image/png,image/jpeg,image/webp,application/pdf");
    await userEvent.upload(input, new File(["x"], "notes.txt", { type: "text/plain" }), { applyAccept: false });
    expect(await within(dialog).findByText(/This file type \(text\/plain\) is not accepted/)).toBeInTheDocument();
  });
});
import { Attachments } from "../modules/common";
function MaintenanceModuleAttach() { return <Attachments entityType="breakdown" entityId={U(899)} canAdd managerPermission="mnt" />; }

describe("FE-P1-027 route guard", () => {
  it("a read-only member pasting a create URL sees the refusal before any form or request", async () => {
    const fx = mockFetch();
    renderWith(<RouteGuard><div>FORM</div></RouteGuard>, { path: "/procurement/indents/new", session: makeSession({ modules: ["procurement"], permissions: [] }) });
    expect(screen.getByText("Your role can't do this")).toBeInTheDocument();
    expect(screen.queryByText("FORM")).toBeNull();
    expect(fx.calls).toHaveLength(0);
  });
});

describe("FE-P1-029 / FE-P2-007 pickers", () => {
  it("a refused list says so instead of offering a raw id box", async () => {
    mockFetch(on("GET", "/api/v1/admin/users", () => json({ detail: "Requires permission admin" }, 403)));
    renderWith(<RefPicker name="to_user_id" value="" onChange={() => undefined} ariaLabel="Colleague" />);
    expect(await screen.findByText(/don't have access to the list of people/)).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/id/i)).toBeNull();
  });

  it("an unavailable list offers a retry; an empty one says it is empty", async () => {
    let n = 0;
    mockFetch(on("GET", "/api/v1/org/stores", () => (++n === 1 ? json({ detail: "boom" }, 500) : page([]))));
    renderWith(<RefPicker name="store_id" value="" onChange={() => undefined} ariaLabel="Store" scopeUnit={ids.plantA} />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/no stores in this plant/)).toBeInTheDocument();
  });

  it("plant-scoped choices are asked for that plant; search pages are bounded; keyboard selects", async () => {
    const fx = mockFetch(
      on("GET", "/api/v1/product/items", (req) => page(Array.from({ length: 3 }, (_, i) => ({ item_id: U(900 + i), code: `I-${i}${req.query.q ?? ""}`, name: "Item", uom_code: "KG" })), 240)),
    );
    const onChange = vi.fn();
    renderWith(<RefPicker name="item_id" value="" onChange={onChange} ariaLabel="Item" />);
    const box = screen.getByRole("combobox", { name: "Item" });
    await userEvent.click(box);
    await screen.findByText(/Showing the first 3 of 240/);
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith(U(901));
    expect(fx.calls[0].query).toMatchObject({ limit: "50", active: "true" });
  });

  it("stores are asked for the form's plant only (dependent context)", async () => {
    const fx = mockFetch(on("GET", "/api/v1/org/stores", () => page([{ store_id: "s", code: "RM", name: "Raw" }])));
    renderWith(<RefPicker name="store_id" value="" onChange={() => undefined} ariaLabel="Store" scopeUnit={ids.plantB} />);
    await screen.findByRole("option", { name: "RM · Raw" });
    expect(fx.calls[0].query).toMatchObject({ unit_id: ids.plantB, active: "true" });
  });
});

describe("FE-P1-030 protected downloads", () => {
  it("a 401 tells the app the session ended; other refusals become readable errors", async () => {
    const seen = vi.fn();
    const off = onUnauthorized(seen);
    mockFetch(on("GET", "/api/v1/reports/x", () => json({ detail: "Not signed in" }, 401)));
    await expect(download("/reports/x?format=csv", "x", "csv")).rejects.toMatchObject({ status: 401 });
    expect(seen).toHaveBeenCalled();
    mockFetch(on("GET", "/api/v1/reports/x", () => json({ detail: "More than 5000 rows; narrow the filters" }, 422)));
    await expect(download("/reports/x?format=xlsx", "x", "xlsx")).rejects.toMatchObject({ status: 422, message: "More than 5000 rows; narrow the filters" });
    mockFetch(on("GET", "/api/v1/reports/x", () => new Response("Bad gateway", { status: 502 })));
    await expect(download("/reports/x", "x")).rejects.toMatchObject({ status: 502 });
    off();
    void notifyUnauthorized;
  });
});

describe("FE-P1-032 report export uses the preview's query", () => {
  it("CSV and Excel downloads send the same filters as the preview, with .xlsx for Excel", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
    const fx = mockFetch(
      on("GET", "/api/v1/reports", () => json([{ key: "stock", title: "Stock", description: "d", module: "inventory", params: [{ name: "unit_id", type: "uuid", description: "Plant" }], columns: [{ key: "item_code", label: "Item", type: "text" }] }])),
      on("GET", "/api/v1/reports/stock", (req) => req.query.format
        ? new Response("a,b", { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } })
        : json({ key: "stock", rows: [{ item_code: "RB" }], row_count: 1, truncated: false, generated_at: "2026-11-19T05:00:00Z", columns: [], params: {} })),
      on("GET", "/api/v1/org/units", () => page([])),
    );
    const clicks: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicks.push(this.download); });
    renderWith(<ReportsModule />, { path: "/stock", route: "/*", session: makeSession({ modules: ["reports"] }) });
    await screen.findByText("RB");
    await userEvent.click(screen.getByRole("button", { name: "Excel" }));
    await waitFor(() => expect(clicks).toHaveLength(1));
    const preview = fx.calls.find((c) => c.path === "/api/v1/reports/stock" && !c.query.format)!;
    const exported = fx.calls.find((c) => c.path === "/api/v1/reports/stock" && c.query.format)!;
    expect(preview.query).toEqual({ unit_id: ids.plantA });
    expect(exported.query).toEqual({ unit_id: ids.plantA, format: "xlsx" });
    expect(clicks[0]).toMatch(/^stock_\d{8}\.xlsx$/);
  });
});

describe("FE-P1-033 lists", () => {
  it("an unexpected answer is an error, not an empty list", async () => {
    mockFetch(on("GET", "/api/v1/sales/orders", () => json({ rows: [] })));
    renderWith(<ListPage title="Orders" path="/sales/orders" columns={[{ key: "so_no" }]} />);
    expect(await screen.findByText(/form this screen does not understand/)).toBeInTheDocument();
  });
  it("a 51-row page shows a pager", async () => {
    mockFetch(on("GET", "/api/v1/sales/orders", () => json({ items: Array.from({ length: 50 }, (_, i) => ({ so_no: `SO-${i}` })), total: 51, limit: 50, offset: 0 })));
    renderWith(<ListPage title="Orders" path="/sales/orders" columns={[{ key: "so_no" }]} />);
    expect(await screen.findByText("1–50 of 51")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next" })).not.toBeDisabled();
  });
});

describe("FE-P1-002 / FE-P1-036 nested delivery schedules in the form", () => {
  it("a new PO line with two delivery dates sends schedule [{due_date, quantity}] and no due_date", async () => {
    const VENDOR = U(1001); const ITEM = U(1002); const TAX = U(1003);
    const fx = mockFetch(
      on("GET", "/api/v1/org/units", () => page([{ unit_id: ids.plantA, code: "PA", name: "A" }])),
      on("GET", "/api/v1/parties/vendors", () => page([{ vendor_id: VENDOR, code: "V1", name: "Vendor", status: "APPROVED" }])),
      on("GET", "/api/v1/product/items", () => page([{ item_id: ITEM, code: "RB", name: "Rubber", uom_code: "KG" }])),
      on("GET", "/api/v1/ref/tax-codes", () => page([{ tax_code_id: TAX, code: "G18", gst_rate: "18" }])),
      on("GET", /\/api\/v1\/(ref\/payment-terms|procurement\/rfqs|procurement\/indents)/, () => page([])),
      on("POST", "/api/v1/procurement/purchase-orders", () => json({ po_id: U(1004) }, 201)),
    );
    renderWith(<ProcurementModule />, { path: "/purchase-orders/new", route: "/*", session: makeSession({ modules: ["procurement"], permissions: ["po.create"] }) });
    const vendor = await screen.findByRole("combobox", { name: /^Vendor/ }).catch(() => null);
    if (vendor) { await userEvent.click(vendor); await userEvent.click(await screen.findByRole("option", { name: /V1/ })); }
    else { await screen.findByRole("option", { name: /V1 · Vendor/ }); await userEvent.selectOptions(screen.getByLabelText(/^Vendor/), VENDOR); }
    await userEvent.click(screen.getByRole("combobox", { name: /Item, lines 1/ }));
    await userEvent.click(await screen.findByRole("option", { name: /RB/ }));
    await userEvent.type(screen.getByLabelText(/Ordered qty, lines 1/), "10");
    await userEvent.type(screen.getByLabelText(/Unit price, lines 1/), "55.50");
    await screen.findByRole("option", { name: /G18/ });
    await userEvent.selectOptions(screen.getByLabelText(/Tax code, lines 1/), TAX);
    // A wrong total is caught before sending.
    await userEvent.click(screen.getByRole("button", { name: /Schedule \(0\)/ }));
    await userEvent.click(screen.getByRole("button", { name: "Add row" }));
    await userEvent.click(screen.getByRole("button", { name: "Add row" }));
    const dates = screen.getAllByLabelText(/Due date, schedule/);
    const qtys = screen.getAllByLabelText(/Quantity, schedule/);
    await userEvent.type(dates[0], "2026-12-01"); await userEvent.type(qtys[0], "4");
    await userEvent.type(dates[1], "2026-12-15"); await userEvent.type(qtys[1], "5");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/adds up to 9; it must equal the ordered 10/)).toBeInTheDocument();
    expect(fx.writes()).toHaveLength(0);
    await userEvent.clear(qtys[1]); await userEvent.type(qtys[1], "6");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    const line = (fx.writes()[0].body as { lines: Record<string, unknown>[] }).lines[0];
    expect(line).toEqual({ item_id: ITEM, ordered_qty: "10", unit_price: "55.50", tax_code_id: TAX, schedule: [{ due_date: "2026-12-01", quantity: "4" }, { due_date: "2026-12-15", quantity: "6" }] });
    expect(line).not.toHaveProperty("due_date");
  });

  it("an existing order line's schedule opens with real quantities and PUTs quantity, not scheduled_qty", async () => {
    const SO = U(1101); const LINE = U(1102);
    const order = { so_id: SO, so_no: "SO-1", customer_id: U(1103), customer_name: "OEM", customer_po_no: "P1", order_date: "2026-11-01", status: "OPEN", unit_id: ids.plantA,
      lines: [{ so_line_id: LINE, line_no: 1, item_code: "FG", item_name: "Bush", ordered_qty: "10", shipped_qty: "0", unit_price: "5", schedule: [
        { so_schedule_id: U(1104), due_date: "2026-12-01", scheduled_qty: "4", fulfilled_qty: "0" }, { so_schedule_id: U(1105), due_date: "2026-12-15", scheduled_qty: "6", fulfilled_qty: "0" }] }] };
    const fx = mockFetch(
      on("GET", `/api/v1/sales/orders/${SO}`, () => json(order)),
      on("GET", /\/api\/v1\/sales\//, () => page([])),
      on("PUT", `/api/v1/sales/orders/${SO}/lines/${LINE}/schedule`, () => json(order)),
    );
    renderWith(<SalesModule />, { path: `/orders/${SO}`, route: "/*", session: makeSession({ modules: ["sales"], permissions: ["sales.order"] }) });
    await userEvent.click(await screen.findByRole("button", { name: "Schedule" }));
    const dialog = await openDialog();
    const qtys = await within(dialog).findAllByLabelText(/Quantity, schedule/);
    expect(qtys.map((q) => (q as HTMLInputElement).value)).toEqual(["4", "6"]);
    await userEvent.clear(qtys[0]); await userEvent.type(qtys[0], "3");
    await userEvent.click(within(dialog).getByRole("button", { name: "Schedule", hidden: true }));
    await waitFor(() => expect(fx.writes()).toHaveLength(1));
    expect(fx.writes()[0].body).toEqual({ schedule: [{ due_date: "2026-12-01", quantity: "3" }, { due_date: "2026-12-15", quantity: "6" }] });
  });
});

describe("FE-P1-004 effective price on a new order", () => {
  it("asks the price list for the chosen customer, item and date and says when there is none", async () => {
    const C = U(1201); const I1 = U(1202);
    const fx = mockFetch(
      on("GET", "/api/v1/org/units", () => page([{ unit_id: ids.plantA, code: "PA", name: "A" }])),
      on("GET", "/api/v1/parties/customers", () => page([{ customer_id: C, code: "OEM", name: "OEM Ltd" }])),
      on("GET", "/api/v1/product/items", () => page([{ item_id: I1, code: "FG-1", name: "Bush", uom_code: "NOS" }])),
      on("GET", "/api/v1/ref/tax-codes", () => page([])),
      on("GET", "/api/v1/sales/prices/effective", () => json({ detail: "Price on 2026-11-19 not found" }, 404)),
    );
    renderWith(<SalesModule />, { path: "/orders/new", route: "/*", session: makeSession({ modules: ["sales"], permissions: ["sales.order"] }) });
    await userEvent.click(await screen.findByRole("combobox", { name: /^Customer/ }).catch(() => screen.getByLabelText(/^Customer/)));
    await userEvent.click(await screen.findByRole("option", { name: /OEM/ }));
    await userEvent.click(screen.getByRole("combobox", { name: /Item, lines 1/ }));
    await userEvent.click(await screen.findByRole("option", { name: /FG-1/ }));
    expect(await screen.findByText(/No price-list rate on this date/)).toBeInTheDocument();
    const q = fx.calls.find((c) => c.path === "/api/v1/sales/prices/effective")!.query;
    expect(q).toMatchObject({ customer_id: C, item_id: I1, on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  });
});

import { NotificationsPage } from "../pages/Notifications";
import { AdminModule } from "../modules/admin";

describe("FE-P2-003 notifications", () => {
  const n = (id: string, ref: Record<string, string | null>) => ({ notification_id: id, subject: `N ${id}`, body: "", created_at: "2026-11-19T05:00:00Z", read_at: null, ...ref });
  it("asks within the API's limit, reports a failed mark, and does not open a record the role cannot", async () => {
    const fx = mockFetch(
      on("GET", "/api/v1/notifications", () => json([n("a", { reference_type: "customer_invoice", reference_id: U(1301) }), n("b", { reference_type: "unknown_thing", reference_id: U(1302) })])),
      on("POST", /\/read$/, () => json({ detail: "boom" }, 500)),
    );
    renderWith(<NotificationsPage />, { path: "/notifications", session: makeSession({ modules: ["procurement"] }) });
    await userEvent.click(await screen.findByText("N a"));
    expect(await screen.findByText(/could not be marked as read.*Your role cannot open this record/)).toBeInTheDocument();
    expect(fx.calls[0].query).toMatchObject({ unread: "true", limit: "50" });
    expect(screen.queryByTestId("navigated")).toBeNull();
  });
});

describe("FE-P2-016 GST provider job retry", () => {
  it("Retry is offered only on FAILED jobs", async () => {
    mockFetch(
      on("GET", "/api/v1/admin/jobs", () => json({ outbox_waiting: 0, outbox_failed: 0, failures: [] })),
      on("GET", "/api/v1/admin/gsp-jobs", () => json([
        { job_id: U(1401), operation: "IRN_GENERATE", invoice_id: U(1402), invoice_no: "INV-1", status: "RETRY", attempt_count: 1, last_error: "timeout", next_attempt_at: null, created_at: "2026-11-19T05:00:00Z" },
        { job_id: U(1403), operation: "EWB_GENERATE", invoice_id: U(1404), invoice_no: "INV-2", status: "FAILED", attempt_count: 5, last_error: "Invalid pincode", next_attempt_at: null, created_at: "2026-11-19T05:00:00Z" },
      ])),
    );
    renderWith(<AdminModule />, { path: "/jobs", route: "/*", session: makeSession({ modules: ["admin"], permissions: ["admin"] }) });
    expect(await screen.findByText("INV-2")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  });
});
