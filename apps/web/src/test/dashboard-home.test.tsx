import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HomePage } from "../pages/Home";
import { brdSession } from "./role-fixtures";
import { json, makeSession, mockFetch, renderWith, type Recorded } from "./utils";

const overviewByRole: Record<string, string> = {
  PLANT_HEAD: "Plant overview",
  OPERATOR: "Production route overview",
  PROD: "Production overview",
  QA: "Quality overview",
  STORES: "Stores overview",
  PURCHASE: "Procurement overview",
  SALES: "Sales & dispatch overview",
  ACCOUNTS: "Finance overview",
  HR: "People overview",
  MAINT: "Maintenance overview",
};

function dashboardFor(role: string, respond: (req: Recorded) => Response | undefined = () => undefined) {
  const http = mockFetch((req) => {
    if (req.method !== "GET") return;
    const custom = respond(req);
    if (custom) return custom;
    if (req.path === "/api/v1/approvals/count") return json({ pending: 0, overdue: 0, unread: 0 });
    if (req.path === "/api/v1/approvals") return json({ items: [], total: 0, limit: 50, offset: 0 });
    if (req.path === "/api/v1/maintenance/reliability") return json({ unit_id: req.query.unit_id, machines: [] });
    if (req.path === "/api/v1/hr/attendance/summary") return json([]);
    if (req.path.endsWith("/count")) return json({ pending: 0, overdue: 0, unread: 0 });
    if (["/api/v1/manufacturing/wip", "/api/v1/quality/queue", "/api/v1/inventory/reorder",
      "/api/v1/inventory/expiring", "/api/v1/procurement/purchase-orders/late-lines"].includes(req.path)) return json([]);
    if (req.path.includes("/api/v1/")) return json({ items: [], total: 0, limit: 200, offset: 0 });
  });
  renderWith(<HomePage />, { session: makeSession({ me: brdSession(role) }) });
  return http;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("role dashboards", () => {
  it.each(Object.keys(overviewByRole))("renders shared sections and a role overview for %s", async (role) => {
    dashboardFor(role);
    await screen.findByRole("heading", { name: "Performance & Progress" });
    expect(screen.getByRole("heading", { name: "My Work Today" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Quick actions" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Department overview" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Alerts & exceptions" })).toBeVisible();
    expect(screen.getByText(overviewByRole[role])).toBeVisible();
  });

  it("does not request modules absent from the Operator session", async () => {
    const http = dashboardFor("OPERATOR");
    await screen.findByRole("heading", { name: "Performance & Progress" });
    await waitFor(() => expect(http.calls.some((call) => call.path === "/api/v1/manufacturing/wip")).toBe(true));
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/approvals"))).toBe(false);
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/quality/"))).toBe(false);
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/procurement/"))).toBe(false);
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/inventory/"))).toBe(false);
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/sales/"))).toBe(false);
  });

  it("keeps the Operator's work label honest when APIs do not identify personal assignments", async () => {
    dashboardFor("OPERATOR");
    await screen.findByRole("heading", { name: "My Work Today" });
    expect(screen.getByText(/personal work.*not available|no personal assignment/i)).toBeVisible();
    expect(screen.queryByText(/assigned to you/i)).not.toBeInTheDocument();
  });

  it("keeps an empty supplier-bill result neutral instead of calling it settled", async () => {
    dashboardFor("ACCOUNTS");
    const metric = screen.getByText("Outstanding bills").closest(".dashboard-metric");
    await waitFor(() => expect(metric?.querySelector(".dashboard-status")).toHaveTextContent("No bills returned"));
    expect(metric?.querySelector(".dashboard-status")).toHaveClass("dashboard-tone-neutral");
  });

  it("keeps an outstanding-bill total neutral when the API omits an amount", async () => {
    dashboardFor("ACCOUNTS", (req) => req.path === "/api/v1/finance/bills"
      ? json({ items: [{ bill_id: "bill-1", outstanding: null }], total: 1, limit: 100, offset: 0 })
      : undefined);
    const metric = screen.getByText("Outstanding bills").closest(".dashboard-metric");
    await waitFor(() => expect(metric?.querySelector(".dashboard-status")).toHaveTextContent("Amount unavailable"));
    expect(metric?.querySelector(".dashboard-status")).toHaveClass("dashboard-tone-neutral");
  });

  it("marks zero open NCRs clear when the returned records are closed", async () => {
    dashboardFor("QA", (req) => req.path === "/api/v1/quality/ncrs"
      ? json({ items: [{ ncr_id: "ncr-1", status: "CLOSED", unit_id: "00000000-0000-4000-8000-00000000000a" }], total: 1, limit: 100, offset: 0 })
      : undefined);
    const metric = screen.getByText("Open NCRs", { selector: ".dashboard-metric-label" }).closest(".dashboard-metric");
    await waitFor(() => expect(metric?.querySelector(".dashboard-status")).toHaveTextContent("Clear"));
    expect(metric?.querySelector(".dashboard-status")).toHaveClass("dashboard-tone-good");
  });

  it("does not call an empty preventive-maintenance plan list on schedule", async () => {
    dashboardFor("MAINT");
    const alert = screen.getByText("Preventive maintenance").closest("a");
    await waitFor(() => expect(alert?.querySelector(".dashboard-status")).toHaveTextContent("No plans returned"));
    expect(alert?.querySelector(".dashboard-status")).toHaveClass("dashboard-tone-neutral");
  });

  it("uses schedule status only when returned preventive-maintenance plans are all OK", async () => {
    dashboardFor("MAINT", (req) => req.path === "/api/v1/maintenance/pm-plans"
      ? json({ items: [{ pm_plan_id: "pm-1", pm_status: "OK" }], total: 1, limit: 100, offset: 0 })
      : undefined);
    const alert = screen.getByText("Preventive maintenance").closest("a");
    await waitFor(() => expect(alert?.querySelector(".dashboard-status")).toHaveTextContent("On schedule"));
    expect(alert?.querySelector(".dashboard-status")).toHaveClass("dashboard-tone-good");
  });

  it("keeps an unrecognized preventive-maintenance status neutral", async () => {
    dashboardFor("MAINT", (req) => req.path === "/api/v1/maintenance/pm-plans"
      ? json({ items: [{ pm_plan_id: "pm-1", pm_status: "UNKNOWN" }], total: 1, limit: 100, offset: 0 })
      : undefined);
    const alert = screen.getByText("Preventive maintenance").closest("a");
    await waitFor(() => expect(alert?.querySelector(".dashboard-status")).toHaveTextContent("Status unavailable"));
    expect(alert?.querySelector(".dashboard-status")).toHaveClass("dashboard-tone-neutral");
  });
});
