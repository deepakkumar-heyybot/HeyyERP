/**
 * Smoke checks for the 181 original app route patterns, including aliases. The new routes
 * and the auth/public screens have focused fixtures in qa-routes.test.tsx.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ToastProvider } from "../components/ui";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ROUTE_RULES } from "../app/routeAccess";
import spec from "../api/openapi.json";
import { ids, json, mockFetch, newQueryClient } from "./utils";

type Op = { responses?: Record<string, { content?: Record<string, { schema?: { type?: string; $ref?: string } }> }> };
const templates = Object.entries((spec as unknown as { paths: Record<string, Record<string, Op>> }).paths)
  .map(([p, ops]) => ({ re: new RegExp(`^${p.replace(/\{[^}]+\}/g, "[^/]+")}$`), get: ops.get }));
/** An empty answer in the shape the contract declares: [] for list endpoints, a page otherwise. */
function emptyFor(path: string): unknown {
  const op = templates.find((t) => t.re.test(path))?.get;
  const schema = op?.responses?.["200"]?.content?.["application/json"]?.schema;
  if (schema?.type === "array") return [];
  if (schema?.$ref && !/Page_/.test(schema.$ref)) return {};
  return { items: [], total: 0, limit: 50, offset: 0 };
}

const ROUTES = ["/", "/admin", "/admin/approval-rules", "/admin/approval-rules/:id", "/admin/approval-rules/new", "/admin/audit-log", "/admin/jobs", "/admin/roles", "/admin/settings", "/admin/users", "/admin/users/:id", "/admin/users/new", "/approvals", "/approvals/:id", "/approvals/delegations", "/engineering/boms", "/engineering/boms/:id", "/engineering/boms/new", "/engineering/items", "/engineering/items/:id", "/engineering/items/new", "/engineering/routes", "/engineering/routes/:id", "/engineering/routes/new", "/finance", "/finance/accounts", "/finance/accounts/:id", "/finance/assets", "/finance/assets/:id", "/finance/assets/new", "/finance/bills", "/finance/bills/:id", "/finance/bills/new", "/finance/depreciation-runs/:id", "/finance/journals", "/finance/journals/:id", "/finance/journals/new", "/finance/payments", "/finance/payments/:id", "/finance/periods", "/finance/receipts", "/finance/receipts/:id", "/finance/receipts/new", "/finance/receivables", "/finance/statements", "/finance/tds", "/gst", "/gst/returns/:id", "/hr", "/hr/appraisals", "/hr/appraisals/:id", "/hr/attendance", "/hr/calendar", "/hr/employees", "/hr/employees/:id", "/hr/employees/new", "/hr/leave-types", "/hr/leaves", "/hr/leaves/:id", "/hr/me", "/inventory", "/inventory/counts", "/inventory/counts/:id", "/inventory/counts/new", "/inventory/grns", "/inventory/grns/:id", "/inventory/issues", "/inventory/issues/:id", "/inventory/issues/new", "/inventory/lots/:id", "/inventory/reports", "/inventory/reservations", "/inventory/stock", "/inventory/transfers", "/inventory/transfers/:id", "/inventory/transfers/new", "/kaizen", "/kaizen/:id", "/kaizen/new", "/maintenance", "/maintenance/breakdowns", "/maintenance/breakdowns/:id", "/maintenance/breakdowns/new", "/maintenance/moulds", "/maintenance/pm", "/maintenance/pm/:id", "/maintenance/pm/new", "/maintenance/reliability", "/manufacturing", "/manufacturing/batches", "/manufacturing/batches/:id", "/manufacturing/batches/new", "/manufacturing/board", "/manufacturing/compounds", "/manufacturing/compounds/:id", "/manufacturing/compounds/new", "/manufacturing/lots/:id", "/manufacturing/lots/new", "/manufacturing/machines", "/manufacturing/machines/:id", "/manufacturing/machines/new", "/manufacturing/moulds/:id", "/manufacturing/reports", "/manufacturing/shift-entries", "/manufacturing/shift-entries/new", "/manufacturing/work-orders", "/manufacturing/work-orders/:id", "/manufacturing/work-orders/new", "/masters/customers", "/masters/customers/:id", "/masters/customers/new", "/masters/departments", "/masters/departments/:id", "/masters/departments/new", "/masters/plants", "/masters/plants/:id", "/masters/plants/new", "/masters/reference", "/masters/reference/categories", "/masters/reference/tax-codes", "/masters/reference/uom", "/masters/stores", "/masters/stores/:id", "/masters/stores/new", "/masters/vendors", "/masters/vendors/:id", "/masters/vendors/new", "/my/leave", "/my/leaves/:id", "/notifications", "/procurement", "/procurement/indents", "/procurement/indents/:id", "/procurement/indents/new", "/procurement/late", "/procurement/purchase-orders", "/procurement/purchase-orders/:id", "/procurement/purchase-orders/new", "/procurement/rfqs", "/procurement/rfqs/:id", "/procurement/rfqs/new", "/quality", "/quality/holds", "/quality/holds/:id", "/quality/inspections", "/quality/inspections/:id", "/quality/instruments", "/quality/instruments/:id", "/quality/instruments/new", "/quality/ncrs", "/quality/ncrs/:id", "/quality/ncrs/new", "/quality/plans", "/quality/plans/:id", "/quality/plans/new", "/quality/queue", "/reports", "/reports/:key", "/sales", "/sales/challans", "/sales/challans/:id", "/sales/challans/new", "/sales/dispatches", "/sales/dispatches/:id", "/sales/inter-unit", "/sales/inter-unit/:id", "/sales/invoices", "/sales/invoices/:id", "/sales/orders", "/sales/orders/:id", "/sales/orders/new", "/sales/prices", "/sales/quotes", "/sales/quotes/:id", "/sales/quotes/new", "/sales/schedule-imports", "/sales/schedule-imports/:id", "/sales/schedule-imports/new", "/sales/scrap-sales", "/sales/scrap-sales/:id", "/sales/scrap-sales/new"];
const ID = "00000000-0000-4000-8000-0000000000aa";
const ALL_MODULES = ["home", "approvals", "procurement", "inventory", "manufacturing", "quality", "sales", "finance", "gst", "maintenance", "hr", "kaizen", "reports", "admin", "routes", "ai"];

// A literal "*" does not grant write permissions in SessionProvider.
const ROUTE_PERMISSIONS = [...new Set(ROUTE_RULES.flatMap((rule) => [
  ...(rule.permission ? [rule.permission] : []),
  ...(rule.anyPermission ?? []),
]))];

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function api() {
  return mockFetch((req) => {
    if (req.path === "/api/v1/me") return json({ user_id: "auth-1", email: "a@x.test", display_name: "Admin", role: "ADMIN", roles: ["ADMIN"], permissions: ROUTE_PERMISSIONS, modules: ALL_MODULES, all_plants: true, unit_ids: [], mfa_required: false, two_factor_enabled: true, access_granted: true });
    if (req.path === "/api/v1/org/units") return json({ items: [{ unit_id: ids.plantA, code: "PA", name: "Plant A", active: true }], total: 1, limit: 200, offset: 0 });
    if (req.path.endsWith("/count")) return json({ pending: 0, overdue: 0, unread: 0 });
    if (req.method !== "GET") return json({ detail: "not in smoke test" }, 400);
    if (req.path.includes(ID)) return json({ detail: "Not found" }, 404);
    const period = { date_from: "2026-04-01", date_to: "2026-11-26", rows: [], balanced: true };
    if (req.path === "/api/v1/admin/jobs") return json({ outbox_waiting: 0, outbox_failed: 0, queue: {}, failures: [] });
    if (req.path === "/api/v1/finance/receivables/ageing") return json({ unit_id: ids.plantA, as_of: period.date_to, rows: [], totals: {} });
    if (req.path === "/api/v1/finance/trial-balance") return json({ ...period, unit_id: ids.plantA, total_debit: "0.00", total_credit: "0.00" });
    if (req.path === "/api/v1/finance/consolidation") return json({ ...period, unit_ids: [ids.plantA], receivable_payable_difference: "0.00", sales_purchases_difference: "0.00" });
    return json(emptyFor(req.path));
  });
}

describe("original app routes render their page content", () => {
  it.each(ROUTES)("%s", async (route) => {
    api();
    const path = route.replace(/:id|:key/g, ID);
    const client = newQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <ToastProvider><ErrorBoundary><App /></ErrorBoundary></ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const main = await screen.findByRole("main");
    await within(main).findByRole("heading", { level: 1 }, { timeout: 4000 });
    expect(screen.queryByText(/Something went wrong on this screen|could not be loaded/)).toBeNull();
    expect(screen.queryByText("Page not found")).toBeNull();
    expect(screen.queryByText(/Your role can't do this|Your role doesn't include this area/)).toBeNull();
  });
});
