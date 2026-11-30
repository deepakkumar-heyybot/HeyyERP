import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import type { Schemas } from "../api/client";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { ToastProvider } from "../components/ui";
import { ids, json, makeMe, mockFetch, newQueryClient } from "./utils";

// The invitation page checks for a session on mount. Keep that check offline.
vi.mock("../auth/auth-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../auth/auth-client")>(),
  authClient: {
    useSession: () => ({ data: null, error: null, isPending: false, isRefetching: false, refetch: vi.fn() }),
  },
}));

const appraisalId = "00000000-0000-4000-8000-0000000000a1";
const employeeId = "00000000-0000-4000-8000-0000000000e1";
const dispatchId = "00000000-0000-4000-8000-0000000000d1";
const employee = "QA Employee";
const appraisal = {
  appraisal_id: appraisalId, employee_id: employeeId, employee_no: "E-QA",
  employee_name: employee, fiscal_year: 2026, status: "SELF_REVIEW",
  self_score: null, self_comment: null, manager_score: null, manager_comment: null,
  hr_score: null, hr_comment: null, final_score: null, approval_id: null,
} satisfies Schemas["AppraisalOut"];
const packingList = {
  dispatch_no: "DSP-QA-1", status: "DISPATCHED", so_no: "SO-QA-1",
  customer_po_no: null, customer_code: "C-QA", customer_name: "QA Customer",
  dispatched_at: "2026-11-20T09:00:00Z", vehicle_no: null, transporter: null,
  printed_on: "2026-11-20", total_quantity: "15",
  lines: [{ line_no: 1, item_code: "FG-QA", item_name: "QA finished good", customer_part_no: null,
    lot_no: "LOT-QA-1", label_code: "LABEL-QA-1", expiry_at: null, quantity: "15" }],
} satisfies Schemas["PackingList"];

function openRoute(path: string) {
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider><ErrorBoundary><App /></ErrorBoundary></ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function signedIn(permissions: string[], modules: string[]) {
  return mockFetch((req) => {
    if (req.method !== "GET") return undefined;
    switch (req.path) {
      case "/api/v1/me":
        return json(makeMe({ role: "OPERATOR", roles: ["OPERATOR"], permissions, modules, unit_ids: [ids.plantA] }));
      case "/api/v1/org/units":
        return json({ items: [{ unit_id: ids.plantA, code: "PA", name: "Plant A", active: true }], total: 1, limit: 200, offset: 0 });
      case "/api/v1/notifications/count":
        return json({ unread: 0 });
      case "/api/v1/hr/appraisals":
        return json({ items: [appraisal], total: 1, limit: 50, offset: 0 });
      case `/api/v1/hr/appraisals/${appraisalId}`:
        return json(appraisal);
      case "/api/v1/hr/me":
        return json({ employee_id: employeeId });
      case `/api/v1/hr/employees/${employeeId}/team`:
        return json([]);
      case `/api/v1/sales/dispatches/${dispatchId}/packing-list`:
        return json(packingList);
    }
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the three added page routes", () => {
  it("lists self-service appraisals and links to the correct detail without the HR module", async () => {
    const http = signedIn(["leave.apply"], []);
    openRoute("/my/appraisals");
    expect(await screen.findByRole("heading", { name: "My appraisals" }, { timeout: 4000 })).toBeVisible();
    expect(await screen.findByRole("link", { name: employee })).toHaveAttribute("href", `/my/appraisals/${appraisalId}`);
    expect(http.calls).toContainEqual(expect.objectContaining({ method: "GET", path: "/api/v1/hr/appraisals", credentials: "include" }));
    expect(http.writes()).toEqual([]);
  });

  it("opens the appraisal detail and offers only the employee's self-review", async () => {
    const http = signedIn(["leave.apply"], []);
    openRoute(`/my/appraisals/${appraisalId}`);
    expect(await screen.findByRole("heading", { name: /QA Employee.*2026/ })).toBeVisible();
    expect(await screen.findByRole("button", { name: "Self review" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Manager review|HR score/ })).toBeNull();
    expect(http.calls).toContainEqual(expect.objectContaining({ method: "GET", path: `/api/v1/hr/appraisals/${appraisalId}` }));
    expect(http.writes()).toEqual([]);
  });

  it("fetches the packing list, shows its lot and label, and invokes the print dialog", async () => {
    const http = signedIn([], ["sales"]);
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    openRoute(`/sales/dispatches/${dispatchId}/packing-list`);
    expect(await screen.findByRole("heading", { name: /Packing list.*DSP-QA-1/ })).toBeVisible();
    expect(screen.getByRole("cell", { name: "LOT-QA-1" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "LABEL-QA-1" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Print" }));
    expect(print).toHaveBeenCalledOnce();
    expect(http.calls).toContainEqual(expect.objectContaining({ method: "GET", path: `/api/v1/sales/dispatches/${dispatchId}/packing-list` }));
    expect(http.writes()).toEqual([]);
  });
});

describe("auth and public page routes", () => {
  it.each([
    ["/sign-in", "Sign in"],
    ["/sign-up", "Create your account"],
    ["/forgot-password", "Reset your password"],
    ["/reset-password?token=qa-reset-token", "Choose a new password"],
    ["/verified", "Email confirmed"],
    ["/two-factor", "Two-step check"],
    ["/setup-2fa", "Set up two-step sign-in"],
    ["/accept-invitation/qa-invite", "Join V-Rub on heyyERP"],
    ["/no-access", "Waiting for access"],
    ["/approve/qa-link", "heyyERP approval"],
  ])("%s renders its page", async (path, heading) => {
    const http = mockFetch((req) => {
      if (req.path === "/api/v1/me") return json({ detail: "No ERP profile for this account" }, 403);
      if (req.path === "/api/v1/public/approval-links/qa-link") return json({
        document_type: "indent", step_label: "QA review", requested_by: "QA Buyer",
        title: "QA indent", amount: null, expires_at: "2026-12-31T00:00:00Z",
      });
    });
    openRoute(path);
    expect(await screen.findByRole("heading", { name: heading })).toBeVisible();
    if (path.startsWith("/accept-invitation/")) {
      expect(await screen.findByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in?invitationId=qa-invite");
    }
    if (path === "/no-access") {
      await waitFor(() => expect(screen.getByText(/No ERP profile for this account/)).toBeVisible());
    }
    if (path.startsWith("/approve/")) {
      expect(await screen.findByText("QA indent")).toBeVisible();
      expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    }
    expect(http.writes()).toEqual([]);
  });
});
