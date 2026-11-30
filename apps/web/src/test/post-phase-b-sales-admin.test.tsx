import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminModule, ReportsModule } from "../modules/admin";
import { SalesModule } from "../modules/sales";
import { ids, json, makeSession, mockFetch, on, renderWith } from "./utils";

const stamp = "2026-11-19T05:00:00Z";
const imports = "/api/v1/sales/schedule-imports";
const jobs = "/api/v1/admin/gsp-jobs";
const admin = makeSession({ permissions: ["admin"], modules: ["admin"] });
const sales = makeSession({ permissions: ["sales.order"], modules: ["sales"] });
const openAdmin = (page: string, session = admin) =>
  renderWith(<AdminModule />, { path: `/admin/${page}`, route: "/admin/*", session });
const openSales = (page: string, session = sales) =>
  renderWith(<SalesModule />, { path: `/sales/${page}`, route: "/sales/*", session });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function controlledFiles() {
  const readers: ControlledReader[] = [];
  class ControlledReader {
    result: string | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL() { readers.push(this); }
    finish(base64: string) {
      this.result = `data:text/csv;base64,${base64}`;
      this.onload?.();
    }
  }
  vi.stubGlobal("FileReader", ControlledReader);
  return readers;
}

const customerOptions = on("GET", "/api/v1/parties/customers", () => json({
  items: [{ customer_id: ids.plantA, code: "C1", name: "First customer" },
    { customer_id: ids.plantB, code: "C2", name: "Second customer" }], total: 2,
}));
const itemOptions = on("GET", "/api/v1/product/items", () => json({
  items: [{ item_id: ids.user, code: "PART-1", name: "Housing", uom_code: "EA" }], total: 1,
}));
const preview = {
  import_id: ids.user, customer_id: ids.plantB, customer_code: "C2", source_type: "CSV", status: "PREVIEW",
  created_at: stamp, applied_at: null, rows_total: 0, rows_ok: 0, rows_error: 0, rows: [],
};

async function pick(label: RegExp, option: RegExp) {
  fireEvent.focus(screen.getByRole("combobox", { name: label }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: option }));
}

function selectCSV() {
  fireEvent.change(screen.getByLabelText(/Source/), { target: { value: "CSV" } });
}
function fileChange(name?: string) {
  fireEvent.change(screen.getByLabelText(/^File/), {
    target: { files: name ? [new File(["row"], name)] : [] },
  });
}

describe("schedule import draft", () => {
  it.each(["source", "mode"])("preserves edited paste text after a late read from the previous %s", async (change) => {
    const readers = controlledFiles();
    mockFetch(customerOptions);
    openSales("schedule-imports/new");
    selectCSV();
    fileChange("previous.csv");
    if (change === "source") fireEvent.change(screen.getByLabelText(/Source/), { target: { value: "EMAIL" } });
    else fireEvent.click(screen.getByRole("radio", { name: "Pasted text" }));
    fireEvent.change(screen.getByLabelText(/Schedule text/), { target: { value: "keep these rows" } });
    expect(screen.queryByRole("button", { name: "Reading file…" })).toBeNull();
    act(() => readers[0].finish("b2xk"));
    expect(screen.getByLabelText(/Schedule text/)).toHaveValue("keep these rows");
  });

  it("keeps the latest file and customer even when an older read finishes last", async () => {
    const readers = controlledFiles();
    const http = mockFetch(customerOptions, on("POST", imports, () => json(preview)),
      on("GET", `${imports}/${ids.user}`, () => json(preview)));
    openSales("schedule-imports/new");
    await pick(/Customer/, /First customer/);
    selectCSV();
    fileChange("older.csv");
    fileChange("current.csv");
    await pick(/Customer/, /Second customer/);
    act(() => readers[1].finish("bmV3"));
    act(() => readers[0].finish("b2xk"));
    expect(screen.getByText(/^current\.csv/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByRole("heading", { name: /Import from C2/ })).toBeVisible();
    expect(http.writes().map((req) => req.body)).toEqual([
      { customer_id: ids.plantB, source_type: "CSV", content_base64: "bmV3" },
    ]);
  });

  it.each(["cleared", "invalid"])("releases the busy state when the pending file is %s", (change) => {
    const readers = controlledFiles();
    mockFetch(customerOptions);
    openSales("schedule-imports/new");
    selectCSV();
    fileChange("pending.csv");
    fileChange(change === "invalid" ? "wrong.xlsx" : undefined);
    expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled();
    act(() => readers[0].onerror?.());
    expect(screen.queryByText("The file could not be read.")).toBeNull();
  });

  it("offers re-import guidance when a saved preview has no applicable rows", async () => {
    mockFetch(on("GET", `${imports}/${ids.user}`, () => json({ ...preview, rows_total: 1, rows_error: 1,
      rows: [{ row_no: 9, customer_part_no: "Unknown part", action: "ERROR", error: "No matching order line" }],
    })));
    openSales(`schedule-imports/${ids.user}`);
    expect(await screen.findByText("No matching order line")).toBeVisible();
    expect(screen.getByText("No rows can be applied. Correct the source and import it again.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(screen.getByRole("button", { name: "Discard" })).toBeVisible();
  });

  it("clears the active read from the form without restoring the discarded file", () => {
    const readers = controlledFiles();
    mockFetch(customerOptions);
    openSales("schedule-imports/new");
    selectCSV();
    fileChange("pending.csv");
    fireEvent.click(screen.getByRole("button", { name: "Clear file" }));
    act(() => readers[0].finish("b2xk"));
    expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled();
    expect(screen.queryByText(/^pending\.csv/)).toBeNull();
  });

  it("keeps the exact text after an uncertain upload and prevents resubmitting it", async () => {
    const http = mockFetch(customerOptions, on("POST", imports, () => json({ detail: "Gateway timed out" }, 504)));
    openSales("schedule-imports/new");
    await pick(/Customer/, /Second customer/);
    fireEvent.change(screen.getByLabelText(/Source/), { target: { value: "MANUAL" } });
    const field = screen.getByLabelText(/Schedule text/);
    const source = "PO-2,PART-5,2026-12-22,9007199254740993.001\n";
    fireEvent.change(field, { target: { value: source } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByText("Gateway timed out")).toBeVisible();
    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
    expect(field).toHaveValue(source);
    expect(screen.getByRole("link", { name: "Check schedule imports" })).toHaveAttribute("href", "/sales/schedule-imports");
    expect(http.writes().map((req) => req.body)).toEqual([{ customer_id: ids.plantB, source_type: "MANUAL", text: source }]);
  });

  it("resumes an applied import as a read-only record with applied row counts", async () => {
    mockFetch(on("GET", `${imports}/${ids.user}`, () => json({
      ...preview, status: "APPLIED", applied_at: stamp, rows_total: 3, rows_ok: 2, rows_error: 1,
    })));
    openSales(`schedule-imports/${ids.user}`);
    expect(await screen.findByText("2 rows applied · 1 skipped")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
  });
});

describe("GST provider retry", () => {
  const failed = {
    job_id: ids.user, invoice_id: ids.plantA, invoice_no: "INV-9", operation: "IRN_GENERATE", status: "FAILED",
    attempt_count: 5, last_error: "Provider refused the request", next_attempt_at: null, created_at: stamp,
  };
  const notices = on("GET", "/api/v1/admin/jobs", () => json({ queue: {}, failures: [], outbox_waiting: 0, outbox_failed: 0 }));

  async function confirmRetry() {
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    const dialog = within(screen.getByRole("dialog", { name: "Retry" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Retry" }));
    return dialog;
  }

  it.each(["DONE", "RETRY", "FAILED"])("reports %s from the retry response after refreshing the job list", async (outcome) => {
    let retried = false;
    const http = mockFetch(notices, on("GET", jobs, () => json(retried
      ? (outcome === "DONE" ? [] : [{ ...failed, status: outcome }]) : [failed])),
    on("POST", `${jobs}/${ids.user}/retry`, () => { retried = true; return json({ outcome }); }));
    openAdmin("jobs");
    await confirmRetry();
    const feedback = await screen.findByText(new RegExp(`Retry outcome for INV-9.*${outcome}`));
    expect(feedback).toBeVisible();
    expect(feedback.closest('[role="status"]')).not.toBeNull();
    if (outcome === "DONE") expect(await screen.findByText("No GST portal jobs")).toBeVisible();
    if (outcome === "RETRY") await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
    expect(http.writes()).toHaveLength(1);
    expect(screen.queryByText("Retry: done")).toBeNull();
  });

  it("describes a response without an outcome as unconfirmed", async () => {
    mockFetch(notices, on("GET", jobs, () => json([failed])),
      on("POST", `${jobs}/${ids.user}/retry`, () => json({})));
    openAdmin("jobs");
    await confirmRetry();
    expect(await screen.findByText(/provider outcome was not confirmed/i)).toBeVisible();
    expect(screen.queryByText("Retry: done")).toBeNull();
  });

  it("sends a single retry when confirmation is activated twice before rendering a busy state", async () => {
    let finish: (response: Response) => void = () => undefined;
    const http = mockFetch(notices, on("GET", jobs, () => json([failed])),
      on("POST", `${jobs}/${ids.user}/retry`, () => new Promise((resolve) => { finish = resolve; })));
    openAdmin("jobs");
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    const confirm = within(screen.getByRole("dialog", { name: "Retry" })).getByRole("button", { name: "Retry" });
    act(() => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await waitFor(() => expect(http.writes()).toHaveLength(1));
    finish(json({ outcome: "RETRY" }));
    expect(await screen.findByText(/Retry outcome for INV-9.*RETRY/)).toBeVisible();
    expect(http.writes()).toHaveLength(1);
  });

  it("refreshes eligibility on a conflict and keeps the server error visible", async () => {
    let conflicted = false;
    mockFetch(notices, on("GET", jobs, () => json(conflicted ? [] : [failed])),
      on("POST", `${jobs}/${ids.user}/retry`, () => {
        conflicted = true;
        return json({ detail: "Only a failed GSP job can be retried" }, 409);
      }));
    openAdmin("jobs");
    await confirmRetry();
    expect(await screen.findByText("Only a failed GSP job can be retried")).toBeVisible();
    expect(await screen.findByText("No GST portal jobs")).toBeVisible();
  });
});

describe("admin record context", () => {
  it.each([
    ["invoice", ids.user, true, true],
    ["invoice", ids.user, false, false],
    ["invoice", "new", true, false],
    ["unrecognized", ids.user, true, false],
  ] as const)("links only registered, accessible audit records (%s %s, sales %s)", async (entity, id, salesAccess, linked) => {
    mockFetch(on("GET", "/api/v1/admin/audit-log", () => json({
      total: 1, items: [{ audit_id: 5, entity_type: entity, entity_id: id, action: "invoice.irn",
        occurred_at: stamp, details: { url: "/admin/users/new", value: "[redacted]" } }],
    })));
    openAdmin("audit-log", makeSession({ permissions: ["admin"], modules: salesAccess ? ["admin", "sales"] : ["admin"] }));
    fireEvent.click(await screen.findByRole("button", { name: "View metadata for audit entry 5" }));
    const dialog = within(screen.getByRole("dialog", { name: "Audit entry 5" }));
    expect(dialog.getByText("[redacted]")).toBeVisible();
    if (linked) expect(dialog.getByRole("link", { name: "Open invoice" })).toHaveAttribute("href", `/sales/invoices/${id}`);
    else expect(dialog.queryByRole("link")).toBeNull();
    expect(dialog.queryByRole("link", { name: "/admin/users/new" })).toBeNull();
  });

  it("passes the exact record ID to the server audit filter", async () => {
    const http = mockFetch(on("GET", "/api/v1/admin/audit-log", () => json({ total: 0, items: [] })));
    openAdmin("audit-log");
    const input = await screen.findByRole("textbox", { name: "Record ID" });
    fireEvent.change(input, { target: { value: ids.user } });
    await waitFor(() => expect(http.calls.some((req) => req.query.entity_id === ids.user)).toBe(true));
  });

  it.each([true, false])("links a report audit entry only when the report is in the authorized catalog (%s)", async (available) => {
    const http = mockFetch(on("GET", "/api/v1/admin/audit-log", () => json({
      total: 1, items: [{ audit_id: 8, entity_type: "report", entity_id: "stock_valuation", action: "report.run",
        occurred_at: stamp, details: {} }],
    })), on("GET", "/api/v1/reports", () => json(available ? [{ key: "stock_valuation" }] : [])));
    openAdmin("audit-log", makeSession({ permissions: ["admin"], modules: ["admin", "reports"] }));
    fireEvent.click(await screen.findByRole("button", { name: "View metadata for audit entry 8" }));
    const dialog = within(screen.getByRole("dialog", { name: "Audit entry 8" }));
    if (available) expect(await dialog.findByRole("link", { name: "Open report" })).toHaveAttribute("href", "/reports/stock_valuation");
    await waitFor(() => expect(http.calls.some((req) => req.path === "/api/v1/reports")).toBe(true));
    if (!available) expect(dialog.queryByRole("link")).toBeNull();
    expect(http.calls.some((req) => req.path === "/api/v1/reports/stock_valuation")).toBe(false);
  });

  it("compares module and permission grants from the full role catalog", async () => {
    const http = mockFetch(on("GET", "/api/v1/admin/roles", () => json([
      { code: "STORES", name: "Stores", modules: ["inventory"], permissions: ["inv.transfer", "challan"] },
      { code: "SALES", name: "Sales", modules: ["sales"], permissions: ["challan", "sales.order"] },
    ])));
    openAdmin("roles");
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search roles" }), { target: { value: "STORES" } });
    fireEvent.change(screen.getByLabelText("First role"), { target: { value: "STORES" } });
    fireEvent.change(screen.getByLabelText("Second role"), { target: { value: "SALES" } });
    const table = within(screen.getByRole("table", { name: "Role comparison" }));
    expect(within(table.getByRole("row", { name: /inv.transfer/ })).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Granted", "—"]);
    expect(within(table.getByRole("row", { name: /challan/ })).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Granted", "Granted"]);
    expect(http.writes()).toEqual([]);
  });
});

describe("report filters", () => {
  const report = { key: "receivables_aging", title: "Receivables ageing", description: "Unpaid customer invoices",
    module: "finance", columns: [], params: [{ name: "min_days_overdue", type: "int", description: "Minimum overdue days" }] };
  const openReport = (route: string) => renderWith(<ReportsModule />, {
    path: route, route: "/reports/*", session: makeSession({ modules: ["reports", "finance"] }),
  });

  it("locally searches the authorized catalog by report description", async () => {
    const http = mockFetch(on("GET", "/api/v1/reports", () => json([report, { ...report, key: "ledger", title: "General ledger", description: "Journal entries" }])));
    openReport("/reports");
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search reports" }), { target: { value: " unpaid " } });
    expect(screen.getByRole("link", { name: /Receivables ageing/ })).toBeVisible();
    expect(screen.queryByRole("link", { name: /General ledger/ })).toBeNull();
    expect(http.calls.map((req) => req.query)).toEqual([{}]);
  });

  it("lets a phone user edit, validate and run filters in a focused sheet", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: true, addEventListener() {}, removeEventListener() {} }));
    const path = "/api/v1/reports/" + report.key;
    const http = mockFetch(on("GET", "/api/v1/reports", () => json([report])),
      on("GET", path, () => json({ rows: [], row_count: 0, params: {}, columns: [] })));
    openReport("/reports/" + report.key);
    await screen.findByText("No rows for these filters");
    const trigger = screen.getByRole("button", { name: "Filters" });
    trigger.focus();
    fireEvent.click(trigger);
    const sheet = within(screen.getByRole("dialog", { name: "Report filters" }));
    const field = sheet.getByLabelText("Minimum overdue days");
    fireEvent.change(field, { target: { value: "2.5" } });
    fireEvent.click(sheet.getByRole("button", { name: "Run" }));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(http.calls.filter((req) => req.path === path)).toHaveLength(1);
    fireEvent.change(field, { target: { value: "5" } });
    fireEvent.click(sheet.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(http.calls.some((req) => req.path === path && req.query.min_days_overdue === "5")).toBe(true));
    expect(screen.queryByRole("dialog", { name: "Report filters" })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("clears a field's stale validation on edit and runs only the supported filter", async () => {
    const path = `/api/v1/reports/${report.key}`;
    const http = mockFetch(on("GET", "/api/v1/reports", () => json([report])),
      on("GET", path, () => json({ rows: [], row_count: 0, params: {}, columns: [] })));
    openReport(`/reports/${report.key}`);
    await screen.findByText("No rows for these filters");
    const field = screen.getByLabelText("Minimum overdue days");
    fireEvent.change(field, { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(http.calls.filter((req) => req.path === path)).toHaveLength(1);
    fireEvent.change(field, { target: { value: "2" } });
    expect(field).not.toHaveAttribute("aria-invalid");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(http.calls.some((req) => req.path === path && req.query.min_days_overdue === "2")).toBe(true));
  });
});

it("looks up the exact effective price for the chosen customer, item and date", async () => {
  const effective = "/api/v1/sales/prices/effective";
  const http = mockFetch(customerOptions, itemOptions,
    on("GET", "/api/v1/sales/prices", () => json({ items: [], total: 0 })),
    on("GET", effective, () => json({ unit_price: "9007199254740993.0001", valid_from: "2026-01-01", valid_to: null })));
  openSales("prices");
  await screen.findByRole("heading", { name: "Effective price" });
  const panel = within(screen.getByRole("form", { name: "Effective price lookup" }));
  const customer = panel.getByRole("combobox", { name: "Customer" });
  fireEvent.focus(customer);
  fireEvent.mouseDown(await screen.findByRole("option", { name: /First customer/ }));
  fireEvent.focus(panel.getByRole("combobox", { name: "Item" }));
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Housing/ }));
  fireEvent.change(panel.getByLabelText("Effective on"), { target: { value: "2026-03-03" } });
  expect(http.calls.some((req) => req.path === effective)).toBe(false);
  fireEvent.click(panel.getByRole("button", { name: "Check price" }));
  expect(await screen.findByText("₹9,00,71,99,25,47,40,993.0001")).toBeVisible();
  expect(http.calls.filter((req) => req.path === effective).map((req) => req.query)).toEqual([
    { customer_id: ids.plantA, item_id: ids.user, on: "2026-03-03" },
  ]);
});

it("links the current scrap approval and shows the exact issued scrap invoice number", async () => {
  mockFetch(on("GET", `/api/v1/sales/scrap-sales/${ids.user}`, () => json({
    scrap_sale_id: ids.user, sale_no: "SCRAP-3", status: "INVOICED", approval_id: ids.plantA, invoice_no: "SCRAP-TAX-04",
  })));
  openSales(`scrap-sales/${ids.user}`, makeSession({ modules: ["sales", "approvals"] }));
  expect(await screen.findByRole("link", { name: "View approval" })).toHaveAttribute("href", `/approvals/${ids.plantA}`);
  expect(screen.getByText("SCRAP-TAX-04")).toBeVisible();
  expect(screen.queryByRole("link", { name: "SCRAP-TAX-04" })).toBeNull();
});

it("explains that inter-unit GST references are recorded manually", async () => {
  mockFetch(on("GET", `/api/v1/sales/inter-unit-invoices/${ids.user}`, () => json({
    inter_unit_invoice_id: ids.user, invoice_no: "IU-8", transfer_id: ids.plantA, transfer_no: "TR-4", status: "ISSUED",
  })));
  openSales(`inter-unit/${ids.user}`, makeSession({ permissions: ["gst"], modules: ["sales"] }));
  expect(await screen.findByText(/Enter inter-unit IRN and e-way bill references manually/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Record GST reference" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Generate IRN" })).toBeNull();
});
