/**
 * Frontend update: work queues, the order-to-cash flow strip, read-only role grants,
 * plant-scope validation and the advisory approval-step hint. All responses are mocks.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomePage } from "../pages/Home";
import { OrderToCashFlow, WorkQueuesCard } from "../components/dashboard/WorkQueues";
import { FLOW_STAGES, WORK_QUEUES, ignoresPlant, listCountQuery } from "../lib/workQueues";
import { RoleAccessMatrix, RoleGrantsGrid, catalogGrants, checkPlantScope } from "../modules/admin-access";
import { stepRoleHint } from "../modules/approvals";
import { brdSession, roleFixtures } from "./role-fixtures";
import { ids, json, makeMe, makeSession, mockFetch, renderWith, type Recorded } from "./utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const page = (total: number) => json({ items: [], total, limit: 1, offset: 0 });

function home(role: string, respond: (req: Recorded) => Response | undefined = () => undefined, plantId?: string | null) {
  const http = mockFetch((req) => {
    if (req.method !== "GET") return;
    const custom = respond(req);
    if (custom) return custom;
    if (req.path === "/api/v1/approvals/count") return json({ pending: 0, overdue: 0, unread: 0 });
    if (req.path === "/api/v1/maintenance/reliability") return json({ unit_id: req.query.unit_id, machines: [] });
    if (["/api/v1/manufacturing/wip", "/api/v1/quality/queue", "/api/v1/inventory/reorder", "/api/v1/hr/attendance/summary",
      "/api/v1/inventory/expiring", "/api/v1/procurement/purchase-orders/late-lines"].includes(req.path)) return json([]);
    if (req.path.includes("/api/v1/")) return json({ items: [], total: 0, limit: 200, offset: 0 });
  });
  const session = makeSession({ me: brdSession(role), ...(plantId !== undefined ? { plantId } : {}) });
  renderWith(<HomePage />, { session });
  return http;
}

/** Count requests carry limit=1 and a status/overdue/unapplied filter. */
const countCalls = (calls: Recorded[]) => calls.filter((call) => call.query.limit === "1");

describe("work queue definitions", () => {
  it("every queue and stage declares a module, a destination and at least one list count", () => {
    for (const queue of WORK_QUEUES) {
      expect(queue.module).toBeTruthy();
      expect(queue.permission).toBeTruthy();
      expect(queue.counts.length).toBeGreaterThan(0);
      expect(queue.to.startsWith("/")).toBe(true);
    }
    for (const stage of FLOW_STAGES) expect(stage.counts?.length || stage.dataset).toBeTruthy();
    expect(FLOW_STAGES.map((stage) => stage.id)).not.toContain("fg");
  });

  it("sends unit_id only to lists that accept it, always with limit=1", () => {
    const po = WORK_QUEUES.find((queue) => queue.id === "pos-open-for-receipt")!.counts[0];
    const ncr = WORK_QUEUES.find((queue) => queue.id === "ncrs-open")!.counts[0];
    expect(listCountQuery(po, ids.plantA)).toEqual({ status: "OPEN", unit_id: ids.plantA, limit: 1, offset: 0 });
    expect(listCountQuery(ncr, ids.plantA)).toEqual({ status: "OPEN", limit: 1, offset: 0 });
    expect(ignoresPlant([ncr], ids.plantA)).toBe(true);
    expect(ignoresPlant([po], ids.plantA)).toBe(false);
    expect(ignoresPlant([ncr], null)).toBe(false);
  });
});

describe("work queues on the dashboard", () => {
  it.each(roleFixtures.map((fixture) => fixture.role))("requests only queues %s may read and act on", async (role) => {
    const http = home(role);
    await screen.findByRole("heading", { name: "Work waiting in your areas" });
    const me = brdSession(role);
    const allowed = WORK_QUEUES.filter((queue) => (me.modules as string[]).includes(queue.module) && (me.permissions as string[]).includes(queue.permission));
    const allowedPaths = new Set([...allowed.flatMap((queue) => queue.counts.map((count) => count.path)),
      ...FLOW_STAGES.filter((stage) => (me.modules as string[]).includes(stage.module)).flatMap((stage) => (stage.counts ?? []).map((count) => count.path))]);
    await waitFor(() => expect(countCalls(http.calls).length).toBeGreaterThanOrEqual(allowed.length ? 1 : 0));
    for (const call of countCalls(http.calls)) expect(allowedPaths.has(call.path.replace("/api/v1", ""))).toBe(true);
    if (!allowed.length) expect(screen.getByText("No work queues for your permissions")).toBeVisible();
  });

  it("Operator sees only route-board lots, labelled as plant scope rather than personal work", async () => {
    const http = home("OPERATOR", (req) => req.path === "/api/v1/manufacturing/lots" && req.query.status === "IN_PROCESS" ? page(7) : undefined);
    const card = within((await screen.findByRole("heading", { name: "Work waiting in your areas" })).closest("section")!);
    expect(await card.findByRole("link", { name: /7 production lots in process/ })).toHaveAttribute("href", "/manufacturing/board");
    expect(card.getByText(/not personal assignments/)).toBeVisible();
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/procurement") || call.path.startsWith("/api/v1/approvals"))).toBe(false);
  });

  it("adds the totals of every status behind one queue and links to the filtered list", async () => {
    home("STORES", (req) => {
      if (req.path !== "/api/v1/procurement/purchase-orders") return;
      if (req.query.status === "OPEN") return page(3);
      if (req.query.status === "PARTIALLY_RECEIVED") return page(2);
    });
    const link = await screen.findByRole("link", { name: /5 purchase orders open for goods receipt/ });
    expect(link).toHaveAttribute("href", "/procurement/purchase-orders?status=OPEN");
  });

  it("forwards the selected plant only to lists that accept unit_id and says when a list covers all plants", async () => {
    const http = home("SALES", undefined, ids.plantA);
    await screen.findByRole("heading", { name: "Work waiting in your areas" });
    await waitFor(() => expect(countCalls(http.calls).some((call) => call.path === "/api/v1/sales/dispatches")).toBe(true));
    for (const call of countCalls(http.calls).filter((call) => call.path === "/api/v1/sales/dispatches")) expect(call.query.unit_id).toBeUndefined();
    expect((await screen.findAllByText(/this list cannot be filtered by plant/)).length).toBeGreaterThan(0);

    cleanup();
    const finance = home("ACCOUNTS", undefined, ids.plantA);
    await screen.findByRole("heading", { name: "Work waiting in your areas" });
    await waitFor(() => expect(countCalls(finance.calls).some((call) => call.path === "/api/v1/finance/bills")).toBe(true));
    for (const call of countCalls(finance.calls).filter((call) => call.path === "/api/v1/finance/bills")) expect(call.query.unit_id).toBe(ids.plantA);
  });

  it("shows a failed queue as unavailable with a retry, never as clear", async () => {
    let fail = true;
    const http = home("MAINT", (req) => req.path === "/api/v1/maintenance/breakdowns" && req.query.limit === "1" && fail ? json({ detail: "boom" }, 500) : undefined);
    const retry = await screen.findByRole("button", { name: /Retry open breakdowns/ });
    expect(screen.getAllByText("Unavailable").length).toBeGreaterThan(0);
    fail = false;
    retry.click();
    await waitFor(() => expect(screen.queryByRole("button", { name: /Retry open breakdowns/ })).toBeNull());
    expect(http.writes()).toEqual([]);
  });

  it("never sends a write request", async () => {
    const http = home("ADMIN");
    await screen.findByRole("heading", { name: "Work waiting in your areas" });
    await waitFor(() => expect(countCalls(http.calls).length).toBeGreaterThan(5));
    expect(http.writes()).toEqual([]);
  });
});

describe("order-to-cash flow strip", () => {
  it("shows the matching stage icon in each of the nine flow indicators", async () => {
    home("PLANT_HEAD");
    const flow = within((await screen.findByRole("heading", { name: "Plant flow · order to cash" })).closest("section")!);
    const expectedIcons = [
      "clipboard-list", "shopping-cart", "package-check", "warehouse", "factory",
      "shield-check", "truck", "file-text", "receipt",
    ];
    const stages = flow.getAllByRole("listitem");

    expect(stages).toHaveLength(expectedIcons.length);
    stages.forEach((stage, index) => {
      const indicator = stage.querySelector(".dashboard-flow-index");
      expect(indicator).toBeInTheDocument();
      expect(indicator?.textContent).toBe("");
      expect(indicator?.querySelector("svg")).toHaveClass(`lucide-${expectedIcons[index]}`);
    });
  });

  it("draws the supported stages for a Plant Head and leaves finished-goods value out", async () => {
    home("PLANT_HEAD", (req) => req.path === "/api/v1/procurement/indents" && req.query.status === "PENDING_APPROVAL" ? page(4) : undefined);
    const flow = within((await screen.findByRole("heading", { name: "Plant flow · order to cash" })).closest("section")!);
    const stages = flow.getAllByRole("listitem");
    expect(stages.map((stage) => stage.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("Indent")]));
    expect(await flow.findByRole("link", { name: "Indent: 4 awaiting approval" })).toHaveAttribute("href", "/procurement/indents?status=PENDING_APPROVAL");
    expect(flow.getByText(/Finished-goods value is not shown/)).toBeVisible();
  });

  it("is not drawn when fewer than three stages are available", async () => {
    const session = makeSession({ me: makeMe({ role: "HR", roles: ["HR"], modules: ["hr", "kaizen"], permissions: ["hr.manage"] }) });
    mockFetch(() => json({ items: [], total: 0, limit: 1, offset: 0 }));
    renderWith(<><OrderToCashFlow datasets={{}} /><WorkQueuesCard /></>, { session });
    await screen.findByRole("heading", { name: "Work waiting in your areas" });
    expect(screen.queryByRole("heading", { name: "Plant flow · order to cash" })).toBeNull();
  });
});

describe("Users & access helpers", () => {
  const roles = [
    { role_id: "r1", code: "STORES", name: "Stores", is_system: true, modules: ["inventory", "procurement"], permissions: ["grn.post", "inv.issue"] },
    { role_id: "r2", code: "PURCHASE", name: "Purchase", is_system: true, modules: ["procurement"], permissions: ["po.create"] },
  ];

  it("builds the catalog from every role and ticks only the role's own grants", () => {
    expect(catalogGrants(roles)).toEqual({ modules: ["inventory", "procurement"], permissions: ["grn.post", "inv.issue", "po.create"] });
    renderWith(<RoleGrantsGrid role={roles[1]} roles={roles} />);
    const item = (code: string) => screen.getByText(code).closest("li")!;
    expect(within(item("po.create")).getByText("Granted")).toBeInTheDocument();
    expect(within(item("grn.post")).getByText("Not granted")).toBeInTheDocument();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("renders the role-by-module matrix", () => {
    renderWith(<RoleAccessMatrix roles={roles} />);
    const table = screen.getByRole("table", { name: "Modules granted by each role" });
    const purchaseRow = within(table).getByRole("row", { name: /Purchase/ });
    expect(within(purchaseRow).getAllByText("Granted")).toHaveLength(1);
  });

  it("requires at least one plant for Selected plants, only when plant access is being changed", () => {
    expect(checkPlantScope({ role_code: "STORES" }, { all_plants: false, unit_ids: [] })).toBeNull();
    expect(checkPlantScope({ all_plants: false, unit_ids: [] })).toEqual({ unit_ids: expect.stringContaining("at least one plant") });
    expect(checkPlantScope({ unit_ids: [] }, { all_plants: false, unit_ids: [ids.plantA] })).not.toBeNull();
    expect(checkPlantScope({ all_plants: true })).toBeNull();
    expect(checkPlantScope({ all_plants: false }, { all_plants: true, unit_ids: [ids.plantA] })).toBeNull();
  });
});

describe("approval step hint", () => {
  it("explains a possible refusal without hiding anything", () => {
    expect(stepRoleHint("PLANT_HEAD", ["PLANT_HEAD"], false)).toBeNull();
    expect(stepRoleHint("PLANT_HEAD", ["ADMIN"], true)).toBeNull();
    expect(stepRoleHint(null, ["STORES"], false)).toBeNull();
    expect(stepRoleHint("PLANT_HEAD", ["STORES"], false)).toMatch(/assigned or delegated to you/);
  });
});
