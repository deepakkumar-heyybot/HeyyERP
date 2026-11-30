import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionContext } from "../app/session";
import { AdminModule, ReportsModule } from "../modules/admin";
import { brdSession } from "./role-fixtures";
import { ids, json, makeMe, makeSession, mockFetch, on, renderWith } from "./utils";

const stamp = "2026-11-19T05:00:00Z";
const admin = makeSession({ modules: ["admin"], permissions: ["admin"] });
const openAdmin = (path: string) => renderWith(<AdminModule />, { path, route: "/*", session: admin });
const openReports = (path = "/stock_valuation") => renderWith(<ReportsModule />, { path, route: "/*", session: makeSession({ modules: ["inventory", "reports"] }) });

const roles = [["STORES", "Stores"], ["ACCOUNTS", "Accounts"]].map(([code, name]) => {
  const { modules, permissions } = brdSession(code);
  return { code, name, modules, permissions };
});
const setting = {
  key: "kaizenRewardMax", rule: "DEFAULT", description: "Most a single kaizen reward can be", kind: "decimal", options: [], nullable: true,
  value: "9007199254740993.123456", default: null, is_default: false, status: "APPLIED", changed_at: stamp, changed_by: "QA Person",
};
const audit = {
  audit_id: 42, occurred_at: stamp, action: "report.run", entity_type: "report", entity_id: "stock_valuation", actor: "QA Person",
  actor_role_code: "ADMIN", details: { rows: 0, format: "xlsx", params: { item_type: "[redacted]" } },
};
const notification = {
  notification_id: ids.user, channel: "EMAIL", template_code: "APPROVAL_REMINDER", recipient: "QA Person",
  status: "FAILED", attempt_count: 5, last_error: "Mail provider timed out", created_at: stamp,
};
const gsp = {
  job_id: ids.user, operation: "IRN_GENERATE", invoice_id: ids.plantA, invoice_no: "INV-1", status: "RETRY",
  attempt_count: 1, last_error: "Provider unavailable", next_attempt_at: stamp, created_at: stamp,
};
const report = {
  key: "stock_valuation", title: "Stock valuation", description: "Quantity and value of stock by item and store", module: "inventory",
  params: [
    { name: "unit_id", type: "uuid", description: "Plant" },
    { name: "store_id", type: "uuid", description: "Only this store" },
    { name: "item_type", type: "text", description: "RM, WIP, FG, SPARE, ..." },
  ],
  columns: [
    { key: "item_code", label: "Item code", type: "text" },
    { key: "item_name", label: "Item", type: "text" },
    { key: "item_type", label: "Type", type: "text" },
    { key: "store", label: "Store", type: "text" },
    { key: "plant", label: "Plant", type: "text" },
    { key: "quantity", label: "Quantity", type: "number" },
    { key: "value", label: "Value", type: "money" },
  ],
};
const result = {
  key: report.key, title: report.title, generated_at: stamp, params: {}, columns: report.columns,
  rows: [{ item_code: "RM-001", item_name: "Natural rubber", item_type: "RM", store: "RAW", plant: "PA", value: "9007199254740993.123456", quantity: "0.125" }], row_count: 1, truncated: true,
};
const reportPath = "/api/v1/reports/stock_valuation";
const itemType = "RM, WIP, FG, SPARE, ...";
const catalog = on("GET", "/api/v1/reports", () => json([report]));
const stores = on("GET", "/api/v1/org/stores", () => json({ items: [], total: 0, limit: 50, offset: 0 }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PB-023 administration", () => {
  it("shows the current approval-rule version and displays the server steps in sequence", async () => {
    const http = mockFetch(on("GET", "/api/v1/admin/approval-rules/" + ids.user, () => json({
      rule_id: ids.user, name: "Kaizen review", document_type: "kaizen", priority: 10, version: 2, sla_hours: 48,
      amount_min: null, amount_max: "50000.125", skip_requester_role: true, active: true,
      steps: [{ seq: 2, kind: "ROLE", role_code: "PLANT_HEAD", user_id: null },
        { seq: 1, kind: "ROLE", role_code: "PROD", user_id: null }],
    })));
    openAdmin("/approval-rules/" + ids.user);
    const ordered = within(await screen.findByRole("list", { name: "Approval steps" })).getAllByRole("listitem");
    expect(ordered.map((step) => step.textContent)).toEqual([expect.stringContaining("PROD"), expect.stringContaining("PLANT_HEAD")]);
    expect(screen.getByText("₹50,000.125")).toBeVisible();
    expect(http.writes()).toEqual([]);
  });
  it("searches the returned role catalog and keeps all grants on matching roles", async () => {
    const http = mockFetch(on("GET", "/api/v1/admin/roles", () => json(roles)));
    openAdmin("/roles");
    const search = await screen.findByRole("searchbox", { name: "Search roles" });
    fireEvent.change(search, { target: { value: "  GRN.POST  " } });
    expect(screen.getByRole("heading", { name: "Stores" })).toBeVisible();
    expect(screen.getByText(/indent\.raise.*grn\.post.*inv\.count/)).toBeVisible();
    expect(screen.getByText(/procurement, inventory, routes/)).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Accounts" })).toBeNull();
    fireEvent.change(search, { target: { value: "unknown role" } });
    expect(screen.getByText("No roles match this search")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("heading", { name: "Accounts" })).toBeVisible();
    expect(http.calls.map(({ path, query }) => ({ path, query }))).toEqual([{ path: "/api/v1/admin/roles", query: {} }]);
    expect(http.writes()).toEqual([]);
  });

  it("opens returned audit details without a second audit read and keeps serialized values exact", async () => {
    const change = {
      ...audit, audit_id: 43, action: "business_rule.update", entity_type: "business_rule", entity_id: setting.key,
      details: { rule: setting.rule, from: null, to: setting.value },
    };
    const http = mockFetch(on("GET", "/api/v1/admin/audit-log", () => json({ items: [change, audit], total: 2, limit: 50, offset: 0 })));
    openAdmin("/audit-log");
    expect(await screen.findByText("report.run")).toBeVisible();
    expect(screen.queryByText(/9007199254740993/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View metadata for audit entry 42" }));
    const detail = within(screen.getByRole("dialog", { name: "Audit entry 42" }));
    expect(detail.getByText("stock_valuation")).toBeVisible();
    expect(detail.getByText("xlsx")).toBeVisible();
    expect(detail.getByText("0", { exact: true })).toBeVisible();
    expect(detail.getByText(/"item_type": "\[redacted\]"/)).toBeVisible();
    fireEvent.click(detail.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "View metadata for audit entry 43" }));
    const changeDetail = within(screen.getByRole("dialog", { name: "Audit entry 43" }));
    expect(changeDetail.getByText(setting.value)).toBeVisible();
    expect(changeDetail.getByText("null", { exact: true })).toBeVisible();
    expect(http.calls.filter((c) => c.path.includes("/admin/audit-log"))).toHaveLength(1);
  });

  it.each(["MD", "PLANT_HEAD"])("keeps %s settings read-only and makes no admin reads", async (role) => {
    const http = mockFetch(on("GET", "/api/v1/settings", () => json([setting])));
    renderWith(<AdminModule />, { path: "/settings", route: "/*", session: makeSession({ me: makeMe({ role, roles: [role] }) }) });
    expect(await screen.findByText(setting.value)).toBeVisible();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(http.calls.map((c) => c.path)).toEqual(["/api/v1/settings"]);
  });

  it("shows setting history on demand with current and superseded values", async () => {
    const historyPath = "/api/v1/admin/settings/kaizenRewardMax/history";
    const http = mockFetch(
      on("GET", "/api/v1/settings", () => json([setting])),
      on("GET", historyPath, () => json([
        { value: setting.value, effective_from: stamp, effective_to: null, changed_by: "QA Person" },
        { value: null, effective_from: "2026-10-01T08:00:00Z", effective_to: stamp, changed_by: null },
      ])),
    );
    const view = openAdmin("/settings");
    expect(await screen.findByText(setting.value)).toBeVisible();
    expect(http.calls.some((c) => c.path === historyPath)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const history = within(await screen.findByRole("dialog", { name: "History of kaizenRewardMax" }));
    expect(await history.findByText("Current")).toBeVisible();
    expect(history.getByText("Superseded")).toBeVisible();
    expect(history.getByText(setting.value)).toBeVisible();
    expect(history.getByText("Not decided")).toBeVisible();
    view.rerender(<SessionContext.Provider value={makeSession()}><AdminModule /></SessionContext.Provider>);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(http.writes()).toEqual([]);
  });

  it("refreshes both job lists and searches only the returned rows", async () => {
    let notificationsRead = 0;
    let gspRead = 0;
    const http = mockFetch(
      on("GET", "/api/v1/admin/jobs", () => json({ queue: {}, outbox_waiting: ++notificationsRead, outbox_failed: 0, failures: [notification] })),
      on("GET", "/api/v1/admin/gsp-jobs", () => json([{ ...gsp, invoice_no: `INV-${++gspRead}` }])),
    );
    openAdmin("/jobs");
    expect(await screen.findByText("INV-1")).toBeVisible();
    const search = screen.getByRole("searchbox", { name: "Search notification issues" });
    fireEvent.change(search, { target: { value: "unmatched" } });
    expect(screen.getByText("No notification issues match this search")).toBeVisible();
    expect(screen.queryByText(notification.last_error)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Refresh jobs" }));
    expect(await screen.findByText("INV-2")).toBeVisible();
    expect(await screen.findByText("Outbox waiting: 2")).toBeVisible();
    expect(search).toHaveValue("unmatched");
    expect(http.calls.filter((c) => c.path.startsWith("/api/v1/admin/")).map((c) => c.query)).toEqual([{}, {}, {}, {}]);
    expect(http.writes()).toEqual([]);
  });

  it("keeps the notification queue available when the GST job read fails", async () => {
    let gspReads = 0;
    let finishRefresh!: (response: Response) => void;
    mockFetch(
      on("GET", "/api/v1/admin/jobs", () => json({ queue: { "EMAIL FAILED": 1 }, outbox_waiting: 0, outbox_failed: 0, failures: [notification] })),
      on("GET", "/api/v1/admin/gsp-jobs", () => ++gspReads === 1
        ? json({ detail: "GST job read unavailable" }, 503)
        : new Promise((resolve) => { finishRefresh = resolve; })),
    );
    openAdmin("/jobs");
    expect(await screen.findByText("GST job read unavailable")).toBeVisible();
    expect(screen.getByText(notification.last_error)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(finishRefresh).toBeTypeOf("function"));
    expect(screen.getByRole("button", { name: "Refresh jobs" })).toBeDisabled();
    finishRefresh(json([]));
    expect(await screen.findByText("No GST portal jobs")).toBeVisible();
    expect(screen.getByRole("button", { name: "Refresh jobs" })).toBeEnabled();
  });

  it("confirms retry only for eligible outbound notifications and failed GSP jobs", async () => {
    const path = `/api/v1/admin/notifications/${ids.user}/retry`;
    let queued = false;
    const http = mockFetch(
      on("GET", "/api/v1/admin/jobs", () => json({ queue: {}, outbox_waiting: 0, outbox_failed: 0, failures: [
        { ...notification, status: queued ? "QUEUED" : "FAILED" },
        { ...notification, notification_id: ids.plantA, template_code: "SKIPPED_OUTBOUND", channel: "WHATSAPP", status: "SKIPPED" },
        { ...notification, notification_id: ids.plantB, template_code: "ALREADY_QUEUED", status: "QUEUED" },
        { ...notification, notification_id: "00000000-0000-4000-8000-00000000000c", template_code: "IN_APP_ONLY", channel: "IN_APP" },
      ] })),
      on("GET", "/api/v1/admin/gsp-jobs", () => json([gsp, { ...gsp, job_id: ids.plantB, invoice_no: "INV-FAILED", status: "FAILED" }])),
      on("POST", path, () => { queued = true; return json({ notification_id: ids.user, status: "QUEUED" }); }),
    );
    openAdmin("/jobs");
    const row = (label: string) => within(screen.getByText(label).closest("tr")!);
    await screen.findByText("INV-FAILED");
    expect(row("SKIPPED_OUTBOUND").getByRole("button", { name: "Retry" })).toBeVisible();
    for (const label of ["ALREADY_QUEUED", "IN_APP_ONLY", "INV-1"]) {
      expect(row(label).queryByRole("button", { name: "Retry" })).toBeNull();
    }
    expect(row("INV-FAILED").getByRole("button", { name: "Retry" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "INV-FAILED" })).toBeNull();
    fireEvent.click(row(notification.template_code).getByRole("button", { name: "Retry" }));
    const dialog = within(screen.getByRole("dialog", { name: "Retry" }));
    expect(await dialog.findByText(/put .*back in the notification queue/i)).toBeVisible();
    expect(http.writes()).toEqual([]);
    fireEvent.click(await dialog.findByRole("button", { name: "Retry" }));
    await waitFor(() => expect(row(notification.template_code).queryByRole("button", { name: "Retry" })).toBeNull());
    expect(http.writes().map((c) => c.path)).toEqual([path]);
  });
});

describe("PB-023 reports", () => {
  it("previews and downloads the same applied filters with explicit format limits and recoverable failures", async () => {
    let completeDownload!: (value: Response) => void;
    const http = mockFetch(catalog, stores, on("GET", reportPath, (request) => request.query.format
      ? new Promise((resolve) => { completeDownload = resolve; })
      : json(result)));
    openReports();
    const itemTypeInput = await screen.findByRole("textbox", { name: itemType });
    await screen.findByText("₹9,00,71,99,25,47,40,993.123456");
    expect(screen.getByText("0.125")).toBeVisible();
    expect(screen.getByText(/Preview limited to the first 1 row/)).toBeVisible();
    expect(screen.getByText(/5,000 rows for PDF.*50,000 rows for CSV and Excel/)).toBeVisible();
    fireEvent.change(itemTypeInput, { target: { value: "  RM  " } });
    expect(screen.getByText(/Run to apply/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(http.calls.some((c) => c.path === reportPath && c.query.item_type === "RM")).toBe(true));
    const pdf = screen.getByRole("button", { name: "PDF" });
    await waitFor(() => expect(pdf).toBeEnabled());
    fireEvent.click(pdf);
    await waitFor(() => expect(completeDownload).toBeTypeOf("function"));
    expect(screen.getByText(/Preparing PDF/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Excel" })).toBeDisabled();
    expect(http.calls.find((c) => c.query.format === "pdf")?.query).toEqual({ unit_id: ids.plantA, item_type: "RM", format: "pdf" });
    completeDownload(json({ detail: "More than 5000 rows; narrow the filters" }, 422));
    const error = within(await screen.findByRole("alert"));
    expect(error.getByText("More than 5000 rows; narrow the filters")).toBeVisible();
    expect(error.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(pdf).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(itemTypeInput).toHaveValue(""));
    expect(screen.queryByText("More than 5000 rows; narrow the filters")).toBeNull();
  });

  it("blocks exports before a successful preview and never requests a report outside the catalog", async () => {
    let finishPreview!: (response: Response) => void;
    const http = mockFetch(catalog, stores, on("GET", reportPath, () => new Promise((resolve) => { finishPreview = resolve; })));
    const view = openReports();
    const csv = await screen.findByRole("button", { name: "CSV" });
    expect(csv).toBeDisabled();
    await waitFor(() => expect(finishPreview).toBeTypeOf("function"));
    finishPreview(json({ detail: "Preview unavailable" }, 503));
    expect(await screen.findByText("Preview unavailable")).toBeVisible();
    expect(csv).toBeDisabled();
    view.unmount();
    openReports("/not-in-catalog");
    expect(await screen.findByText("No such report for your role.")).toBeVisible();
    expect(http.calls.some((c) => c.path.endsWith("/not-in-catalog") || c.query.format)).toBe(false);
  });

  it("drops applied filters and draft state when the plant changes", async () => {
    const http = mockFetch(catalog, stores, on("GET", reportPath, () => json(result)));
    const tree = (plantId: string, scopeVersion: number) => (
      <SessionContext.Provider value={makeSession({ plantId, scopeVersion, modules: ["inventory", "reports"] })}><ReportsModule /></SessionContext.Provider>
    );
    const scoped = renderWith(tree(ids.plantA, 0), { path: "/stock_valuation", route: "/*" });
    const input = await screen.findByRole("textbox", { name: itemType });
    await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
    fireEvent.change(input, { target: { value: "RM" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(http.calls.some((c) => c.query.item_type === "RM")).toBe(true));
    scoped.rerender(tree(ids.plantB, 1));
    await waitFor(() => expect(http.calls.some((c) => c.path === reportPath && c.query.unit_id === ids.plantB)).toBe(true));
    expect(http.calls.filter((c) => c.path === reportPath && c.query.unit_id === ids.plantB).map((c) => c.query)).toEqual([{ unit_id: ids.plantB }]);
    expect(screen.getByRole("textbox", { name: itemType })).toHaveValue("");
  });

  it("uses the report's chosen plant for its store lookup and clears a store from the prior plant", async () => {
    const http = mockFetch(
      catalog,
      on("GET", reportPath, () => json(result)),
      on("GET", "/api/v1/org/stores", ({ query }) => {
        const code = query.unit_id === ids.plantB ? "PB STORE" : "PA STORE";
        const id = query.unit_id === ids.plantB ? ids.plantB : ids.plantA;
        return json({ items: [{ store_id: id, unit_id: id, code, name: "Fixture store", active: true }], total: 1, limit: 50, offset: 0 });
      }),
    );
    openReports();
    const store = await screen.findByRole("combobox", { name: "Only this store" });
    await screen.findByRole("option", { name: "PA STORE · Fixture store" });
    fireEvent.change(store, { target: { value: ids.plantA } });
    fireEvent.change(screen.getByRole("combobox", { name: "Plant" }), { target: { value: ids.plantB } });
    expect(await screen.findByRole("option", { name: "PB STORE · Fixture store" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Only this store" })).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(http.calls.some((c) => c.path.endsWith("/stock_valuation") && c.query.unit_id === ids.plantB)).toBe(true));
    expect(http.calls.filter((c) => c.path === reportPath).map((c) => c.query)).toEqual([{ unit_id: ids.plantA }, { unit_id: ids.plantB }]);
  });
});
