import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ToastProvider } from "../components/ui";
import type { Me } from "../app/session";
import { brdSession, roleFixtures } from "./role-fixtures";
import { ids, json, mockFetch, newQueryClient, plant, type Recorded } from "./utils";

const page = (items: unknown[] = []) => ({ items, total: items.length, limit: 50, offset: 0 });
function Location() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

function open(path: string, role: string, overrides: Partial<Me> = {}, response?: (request: Recorded) => Response | undefined) {
  const me = { ...brdSession(role), ...overrides };
  const http = mockFetch((req) => {
    const answer = response?.(req);
    if (answer) return answer;
    if (req.path === "/api/v1/me") return json(me);
    if (req.path === "/api/v1/org/units") return json(page([plant(ids.plantA, "PA"), plant(ids.plantB, "PB")]));
    if (req.path.endsWith("/count")) return json({ pending: 0, unread: 0, overdue: 0 });
    if (req.method !== "GET") return json({ detail: "Unexpected write" }, 500);
    if (req.path === "/api/v1/hr/me") return json({ employee_id: ids.user, full_name: "Fixture User", direct_reports: 0 });
    if (req.path === "/api/v1/quality/queue") return json([{ subject_type: "PROD_LOT", subject_id: ids.user, item_code: "I1", unit_id: ids.plantA }]);
    if (req.path === `/api/v1/approvals/${ids.user}`) return json({
      title: "Leave review", document_type: "leave", document_id: ids.user, status: "APPROVED", steps: [],
    });
    if (req.path === "/api/v1/maintenance/moulds-over-limit") return json([{ mould_id: ids.user, mould_code: "M1" }]);
    if (/\/(queue|late-lines|wip|reorder|expiring|settings|catalog)$/.test(req.path)) return json([]);
    return json(page());
  });
  render(<QueryClientProvider client={newQueryClient()}>
    <MemoryRouter initialEntries={[path]}><ToastProvider><Location /><App /></ToastProvider></MemoryRouter>
  </QueryClientProvider>);
  return { http, me };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("BRD role navigation", () => {
  it.each(roleFixtures)("$role has a permitted sidebar and page-jump target", async ({ role, link, to }) => {
    const { http, me } = open("/my/leave", role);
    const nav = within(await screen.findByRole("navigation", { name: "Main" }));
    expect(nav.getByRole("link", { name: link })).toHaveAttribute("href", to);
    expect(!!nav.queryByRole("link", { name: "Approvals" })).toBe(role !== "OPERATOR");
    const dashboard = nav.queryByRole("link", { name: "Dashboard" });
    expect(!!dashboard).toBe(true);
    if (dashboard) expect(dashboard.querySelector("svg")).toHaveClass("lucide-layout-dashboard");
    expect(!!document.querySelector('datalist#jump-pages option[value="Dashboard"]')).toBe(true);
    const top = within(screen.getByRole("banner"));
    expect(top.getByText(me.display_name!).parentElement).not.toHaveClass("hide-sm");
    if (me.all_plants) expect(top.getByRole("combobox", { name: "Plant shown" })).toHaveDisplayValue("All plants");
    else expect(top.getByText("PA · Plant PA")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Go to a page"), { target: { value: link } });
    fireEvent.submit(screen.getByRole("search"));
    await waitFor(() => expect(screen.getByTestId("path")).toHaveTextContent(to));
    expect(screen.queryByText(/Your role (doesn't include|can't do)/)).not.toBeInTheDocument();
    expect(http.writes()).toEqual([]);
  });

  it.each(roleFixtures.filter(({ denied }) => denied))("$role cannot open $denied", async ({ role, denied }) => {
    const { http } = open(denied, role);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Your role (doesn't include|can't do)/);
    expect(screen.getByRole("link", { name: role === "OPERATOR" ? "Back to Production Routes" : "Back to Dashboard" }))
      .toHaveAttribute("href", role === "OPERATOR" ? "/manufacturing/board" : "/");
    const area = denied.split("/")[1];
    expect(http.calls.filter((r) => r.path.startsWith(`/api/v1/${area}/`) && !r.path.endsWith("/count"))).toEqual([]);
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
  });

  it("keeps Operator out of Approvals even if /me contains that module", async () => {
    const { http } = open("/approvals", "OPERATOR", { modules: [...brdSession("OPERATOR").modules, "approvals"] });
    expect(await screen.findByRole("alert")).toHaveTextContent("Your role doesn't include this area");
    expect(http.calls.some((r) => r.path.includes("/approvals"))).toBe(false);
  });

  it.each(["/Procurement/Indents/New///", "/procurement/indents/ne%77", "/proc%75rement/indents/new"])("blocks the denied URL variant %s", async (path) => {
    const { http } = open(path, "ACCOUNTS");
    expect(await screen.findByRole("alert")).toHaveTextContent("Your role can't do this");
    expect(http.calls.some((r) => /\/procurement\/|\/openapi\.json/.test(r.path))).toBe(false);
  });

  it("blocks malformed paths before showing a module", async () => {
    const { http } = open("/procurement/indents/%", "PURCHASE");
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid page address");
    expect(http.calls.some((r) => r.path.startsWith("/api/v1/procurement/"))).toBe(false);
  });
});

describe("action grants and record state", () => {
  const workOrder = `/manufacturing/work-orders/${ids.user}`;
  const purchaseOrder = `/procurement/purchase-orders/${ids.user}`;
  const journal = `/finance/journals/${ids.user}`;
  const dispatch = `/sales/dispatches/${ids.user}`;
  it.each([
    { role: "PLANT_HEAD", path: workOrder, grant: "mfg.plan", verb: "Release", state: "PLANNED", blocked: "RELEASED" },
    { role: "PROD", path: workOrder, grant: "mfg.plan", verb: "Release", state: "PLANNED", blocked: "RELEASED" },
    { role: "PURCHASE", path: purchaseOrder, grant: "po.create", verb: "Submit for approval", state: "DRAFT", blocked: "OPEN" },
    { role: "STORES", path: purchaseOrder, grant: "grn.post", verb: "Receive goods", state: "OPEN", blocked: "DRAFT" },
    { role: "ACCOUNTS", path: journal, grant: "fin.voucher", verb: "Post", state: "DRAFT", blocked: "POSTED" },
    { role: "SALES", path: dispatch, grant: "sales.dispatch", verb: "Confirm dispatch", state: "DRAFT", blocked: "DISPATCHED" },
  ])("$role can use $verb only with the grant and correct state", async ({ role, path, grant, verb, state, blocked }) => {
    const record = (status: string) => ({ work_order_no: "WO-FIXTURE", po_no: "PO-FIXTURE", journal_no: "JV-FIXTURE",
      dispatch_no: "DSP-FIXTURE", unit_id: ids.plantA, status, lines: [] });
    for (const [withGrant, status] of [[true, state], [false, state], [true, blocked]] as const) {
      const permissions = brdSession(role).permissions.filter((p) => withGrant || p !== grant);
      const { http } = open(path, role, { permissions }, (r) => r.path === `/api/v1${path}` ? json(record(status)) : undefined);
      await screen.findByRole("heading", { name: /-FIXTURE/ });
      expect(!!screen.queryByRole("button", { name: verb })).toBe(withGrant && status === state);
      expect(http.writes()).toEqual([]);
      cleanup();
    }
  });
});

describe("permission-only and cross-module links", () => {
  it("shows a zero-plant explanation without borrowing an active plant from another assignment", async () => {
    open("/", "PROD", {}, (r) => r.path === "/api/v1/org/units"
      ? json(page([{ ...plant(ids.plantA, "PA"), active: false }, plant(ids.plantB, "PB")])) : undefined);
    expect(await screen.findByText("An administrator can check your plant assignments.")).toBeVisible();
    expect(within(screen.getByRole("banner")).getByText("No active plants available")).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "Plant shown" })).not.toBeInTheDocument();
  });
  it.each(["PROD", "MAINT"])("$role can start an indent and submit Kaizen from Home", async (role) => {
    open("/", role);
    const quick = within(await screen.findByRole("navigation", { name: "Quick actions" }));
    expect(quick.getByRole("link", { name: "New indent" })).toHaveAttribute("href", "/procurement/indents/new");
    expect(quick.getByRole("link", { name: "Submit a kaizen idea" })).toHaveAttribute("href", "/kaizen/new");
  });

  it("opens a valid decoded breakdown route for an Operator", async () => {
    const { http } = open("/maint%65nance/breakdowns/N%65w", "OPERATOR");
    expect(await screen.findByRole("heading", { name: "Report a breakdown" })).toBeVisible();
    expect(http.calls.some((r) => r.path.startsWith("/api/v1/maintenance/breakdowns"))).toBe(false);
  });

  it("returns a permission-only Kaizen submitter to Home without requesting the denied record", async () => {
    const { http } = open("/kaizen/new", "SALES", {}, (r) => r.method === "POST" && r.path === "/api/v1/kaizen"
      ? json({ kaizen_id: ids.user, kaizen_no: "KZ-FIXTURE" }, 201) : undefined);
    fireEvent.change(await screen.findByRole("textbox", { name: /^Title/ }), { target: { value: "Fixture idea" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Problem description/i }), { target: { value: "Fixture problem" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Proposed change/i }), { target: { value: "Fixture change" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Kaizen KZ-FIXTURE submitted.")).toBeVisible();
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/"));
    expect(http.writes()).toHaveLength(1);
    expect(http.calls.some((r) => r.method === "GET" && r.path.startsWith("/api/v1/kaizen"))).toBe(false);
  });

  it("opens the Stores challan form without exposing the denied Sales breadcrumb", async () => {
    open("/sales/challans/new", "STORES");
    expect(await screen.findByRole("heading", { name: "New challan" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Challans" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sales & dispatch" })).not.toBeInTheDocument();
  });

  it("returns Stores to Home with the issued challan reference and skips the denied detail fetch", async () => {
    const { http } = open("/sales/challans/new", "STORES", {}, (r) => {
      if (r.path === "/api/v1/org/stores") return json(page([{ store_id: ids.user, code: "STORE", name: "Test store" }]));
      if (r.path === "/api/v1/product/items") return json(page([{ item_id: ids.user, code: "ITEM", name: "Test item", uom_code: "KG" }]));
      if (r.method === "POST" && r.path === "/api/v1/sales/challans") {
        return json({ challan_id: ids.user, challan_no: "CH-FIXTURE" }, 201);
      }
    });
    fireEvent.change(await screen.findByRole("combobox", { name: /^Challan type/i }), { target: { value: "FOC" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Reason/i }), { target: { value: "Fixture shipment" } });
    await screen.findByRole("option", { name: "STORE · Test store" });
    fireEvent.change(screen.getByRole("combobox", { name: /^Store/ }), { target: { value: ids.user } });
    const item = screen.getByRole("combobox", { name: /Item, lines 1/ });
    fireEvent.focus(item);
    fireEvent.mouseDown(await screen.findByRole("option", { name: "ITEM · Test item (KG)" }));
    fireEvent.change(screen.getByRole("textbox", { name: /Quantity, lines 1/ }), { target: { value: "1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Challan CH-FIXTURE issued.")).toBeVisible();
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/"));
    expect(http.writes()).toHaveLength(1);
    expect(http.calls.some((r) => r.method === "GET" && r.path.startsWith("/api/v1/sales/challans"))).toBe(false);
  });

  it("omits the link to a denied approval document", async () => {
    open(`/approvals/${ids.user}`, "PROD");
    expect(await screen.findByRole("heading", { name: /Leave review/ })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open leave" })).not.toBeInTheDocument();
  });

  it("keeps Mould life data and its tab without linking to a denied Manufacturing detail", async () => {
    open("/maintenance/moulds", "MAINT");
    expect(await screen.findByText("M1")).toBeVisible();
    expect(screen.getByRole("link", { name: "Mould life" })).toBeVisible();
    expect(screen.getByRole("row", { name: /M1/ })).not.toHaveClass("clickable");
  });

  it("omits My Appraisals from My Leave when its grant is missing", async () => {
    open("/my/leave", "SALES", { permissions: [] });
    expect(await screen.findByText(/Fixture User ·/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "My appraisals" })).not.toBeInTheDocument();
  });

  it("shows the linked production lot and loads the plan for a permitted inspector", async () => {
    const { http } = open("/quality/queue", "QA");
    expect(await screen.findByRole("link", { name: "Open production lot" })).toHaveAttribute("href", `/manufacturing/lots/${ids.user}`);
    const inspect = await screen.findByRole("button", { name: "Inspect" });
    expect(http.calls.some(({ path }) => path === "/api/v1/product/items")).toBe(false);
    fireEvent.click(inspect);
    await waitFor(() => expect(http.calls.some(({ path }) => path === "/api/v1/product/items")).toBe(true));
    expect(http.writes()).toEqual([]);
  });

  it.each([
    { role: "STORES", inspected: true, accepted: "10", fetchOrder: false },
    { role: "ACCOUNTS", inspected: false, accepted: "0", fetchOrder: false },
    { role: "ACCOUNTS", inspected: true, accepted: "0", fetchOrder: false },
    { role: "ACCOUNTS", inspected: true, accepted: "10", fetchOrder: true },
  ])("$role only loads a purchase order for a permitted, billable receipt ($inspected/$accepted)", async ({ role, inspected, accepted, fetchOrder }) => {
    const po = `/api/v1/procurement/purchase-orders/${ids.user}`;
    const { http } = open(`/inventory/grns/${ids.user}`, role, {}, (r) => {
      if (r.path === `/api/v1/inventory/grns/${ids.user}`) return json({
        grn_id: ids.user, grn_no: "GRN-FIXTURE", po_id: ids.user, unit_id: ids.plantA,
        lines: [{ grn_line_id: ids.user, inspected, accepted_qty: accepted }],
      });
      if (r.path === po) return json({ po_id: ids.user, vendor_id: ids.user, lines: [] });
    });
    expect(await screen.findByRole("heading", { name: "GRN-FIXTURE" })).toBeVisible();
    if (fetchOrder) expect(await screen.findByRole("button", { name: "Enter supplier bill" })).toBeVisible();
    else expect(screen.queryByRole("button", { name: "Enter supplier bill" })).not.toBeInTheDocument();
    expect(http.calls.some((r) => r.path === po)).toBe(fetchOrder);
    expect(http.writes()).toEqual([]);
  });

  it("skips the billing PO lookup if the session cannot read Procurement", async () => {
    const po = `/api/v1/procurement/purchase-orders/${ids.user}`;
    const { http } = open(`/inventory/grns/${ids.user}`, "ACCOUNTS", { modules: ["inventory"] }, (r) =>
      r.path === `/api/v1/inventory/grns/${ids.user}` ? json({
        grn_id: ids.user, grn_no: "GRN-FIXTURE", po_id: ids.user, unit_id: ids.plantA,
        lines: [{ grn_line_id: ids.user, inspected: true, accepted_qty: "10" }],
      }) : undefined);
    expect(await screen.findByRole("heading", { name: "GRN-FIXTURE" })).toBeVisible();
    expect(http.calls.some((r) => r.path === po)).toBe(false);
    expect(screen.queryByRole("button", { name: "Enter supplier bill" })).not.toBeInTheDocument();
  });

  it("loads the Quality Queue without action-specific lookups or denied links for a reader", async () => {
    const { http } = open("/quality/queue", "QA", { permissions: [], modules: ["quality"] });
    expect(await screen.findByText("I1")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Open production lot" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Inspect" })).not.toBeInTheDocument();
    expect(http.calls.some(({ path }) => /\/product\/items|\/quality\/plans/.test(path))).toBe(false);
  });
});
