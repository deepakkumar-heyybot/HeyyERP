import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Schemas } from "../api/client";
import { ApprovalsModule, PublicApprovalPage } from "../modules/approvals";
import { HrModule, KaizenModule, MaintenanceModule, SelfServiceModule } from "../modules/people";
import { NotificationsPage } from "../pages/Notifications";
import { ids, json, makeSession, mockFetch, on, renderWith } from "./utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const D = "/api/v1/approvals/delegations";
const POLICY = "/api/v1/settings/delegationMaxDays";
const TOKEN = "/api/v1/public/approval-links/mock-link";
const erpUser = "00000000-0000-4000-8000-000000000012";
const colleague = "00000000-0000-4000-8000-000000000013";
const another = "00000000-0000-4000-8000-000000000014";
const stamp = "2026-11-19T05:00:00Z";
const exact = "9007199254740993.1250";

function delegation(id: string, values: Partial<Schemas["DelegationOut"]> = {}): Schemas["DelegationOut"] {
  return {
    delegation_id: id, from_user_id: erpUser, from_name: "Alex", to_user_id: colleague, to_name: "Bhavna",
    role: "PURCHASE", valid_from: "2001-01-01T00:00:00Z", valid_to: "2099-01-01T00:00:00Z",
    active: true, in_force: true, ...values,
  };
}

function openDelegations(permissions: string[]) {
  return renderWith(<ApprovalsModule />, {
    path: "/approvals/delegations", route: "/approvals/*",
    session: makeSession({ modules: ["approvals"], permissions }),
  });
}

describe("B5 delegation", () => {
  it("uses the linked ERP identity to split Given/Received and confirms the giver's revoke", async () => {
    let active = true;
    const http = mockFetch(
      on("GET", "/api/v1/hr/me", () => json({ employee_id: ids.user, user_id: erpUser })),
      on("GET", POLICY, () => json({ value: 12 })),
      on("GET", D, () => json([
        delegation("given", { active, in_force: active }),
        delegation("received", { from_user_id: another, from_name: "Chitra", to_user_id: erpUser, to_name: "Alex" }),
        delegation("expired", { to_name: "Dev", valid_to: "2002-01-01T00:00:00Z", in_force: false }),
      ])),
      on("POST", `${D}/given/revoke`, () => { active = false; return json(delegation("given", { active, in_force: false })); }),
    );
    openDelegations(["leave.apply", "admin"]);
    expect(await screen.findByText("Maximum delegation length is 12 days.")).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Received" }));
    expect(screen.getByText("Chitra")).toBeVisible();
    expect(screen.queryByText("Bhavna")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Revoke/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Everyone" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Given" }));
    expect(screen.getByText("Expired")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Revoke delegation to Bhavna" }));
    expect(http.writes()).toEqual([]);
    const dialog = screen.getByRole("dialog", { name: "Revoke delegation?" });
    expect(dialog).toHaveTextContent("Bhavna");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(http.writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Revoke delegation to Bhavna" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Revoke delegation" }));
    expect(await screen.findByText("Revoked")).toBeVisible();
    expect(http.writes().map((req) => req.path)).toEqual([`${D}/given/revoke`]);
  });

  it("uses the view-all grant independently from override and skips the HR lookup without its grant", async () => {
    const http = mockFetch(
      on("GET", POLICY, () => json({ value: 30 })),
      on("GET", D, (req) => json(req.query.all_ === "true" ? [delegation("other")] : [])),
    );
    openDelegations(["approval.view_all"]);
    fireEvent.click(await screen.findByRole("button", { name: "Everyone" }));
    expect(await screen.findByText("Bhavna")).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Revoke/ })).toBeNull();
    expect(http.calls.some((req) => req.path === "/api/v1/hr/me")).toBe(false);
  });

  it("labels a filtered empty view when the server's delegation list reaches its cap", async () => {
    mockFetch(
      on("GET", "/api/v1/hr/me", () => json({ employee_id: ids.user, user_id: erpUser })),
      on("GET", POLICY, () => json({ value: 30 })),
      on("GET", D, () => json(Array.from({ length: 200 }, (_, i) =>
        delegation(`received-${i}`, { from_user_id: another, to_user_id: erpUser }),
      ))),
    );
    openDelegations(["leave.apply"]);
    expect(await screen.findByText("No given delegations in the returned list")).toBeVisible();
    expect(screen.getByText(/Older delegations may exist/)).toBeVisible();
  });

  it("checks the configured duration and preserves the form on a server overlap conflict", async () => {
    const http = mockFetch(
      on("GET", POLICY, () => json({ value: 3 })),
      on("GET", D, () => json([])),
      on("GET", "/api/v1/admin/users", () => json({ items: [{ user_id: colleague, display_name: "Bhavna", role: "PURCHASE" }], total: 1 })),
      on("POST", D, () => json({ detail: "You already delegate to this person for part of that period" }, 409)),
    );
    openDelegations(["admin"]);
    await screen.findByText("Maximum delegation length is 3 days.");
    const picker = await screen.findByRole("combobox", { name: "Colleague" });
    await within(picker).findByRole("option", { name: /Bhavna/ });
    fireEvent.change(picker, { target: { value: colleague } });
    const from = screen.getByLabelText("From");
    const to = screen.getByLabelText("To");
    fireEvent.change(from, { target: { value: "2026-12-10T09:00" } });
    fireEvent.change(to, { target: { value: "2026-12-15T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save delegation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("at most 3 days");
    expect(http.writes()).toEqual([]);
    fireEvent.change(to, { target: { value: "2026-12-12T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save delegation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("already delegate to this person");
    expect(to).toHaveValue("2026-12-12T09:00");
    expect(http.writes()[0].body).toEqual({
      to_user_id: colleague, valid_from: new Date("2026-12-10T09:00").toISOString(),
      valid_to: new Date("2026-12-12T09:00").toISOString(),
    });
  });
});

describe("B5 public approval links", () => {
  const open = () => renderWith(<PublicApprovalPage />, { path: "/a/mock-link", route: "/a/:token" });
  it.each([
    [404, "This link is not valid", "Approval link is invalid"],
    [410, "This link has expired", "Approval link expired"],
    [410, "This link has already been used", "Approval link already used"],
    [410, "This step has already been decided", "Approval step already decided"],
  ])("explains the terminal GET outcome %s %s", async (status, detail, heading) => {
    mockFetch(on("GET", TOKEN, () => json({ detail }, status)));
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent(heading);
    expect(screen.getByRole("alert")).toHaveTextContent(detail);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in to heyyERP" })).toBeVisible();
  });

  it("retries a transient read and ends the form when the POST says the link was used", async () => {
    let reads = 0;
    const http = mockFetch(
      on("GET", TOKEN, () => ++reads === 1 ? json({ detail: "Temporary failure" }, 503) : json({
        title: "Fixture purchase order", document_type: "po", step_label: "Purchase", requested_by: "Alex", expires_at: stamp,
      })),
      on("POST", `${TOKEN}/decide`, () => json({ detail: "This link has already been used" }, 410)),
    );
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Fixture purchase order")).toBeVisible();
    expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Review the amount" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Approval link already used");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(http.writes()[0].body).toEqual({ decision: "REJECT", note: "Review the amount" });
  });
});

it("uses the authoritative notification count, refreshes list and count, and marks the All tab current", async () => {
  const N = "/api/v1/notifications";
  let unread = 2;
  let countReads = 0;
  const n = { notification_id: ids.user, subject: "Review plan", body: "PM is due.", read_at: null, created_at: stamp };
  const http = mockFetch(
    on("GET", `${N}/count`, () => ++countReads === 1 ? json({ detail: "Count is unavailable" }, 503) : json({ unread })),
    on("GET", N, (req) => json(unread || !req.query.unread ? [{ ...n, read_at: unread ? null : stamp }] : [])),
    on("POST", `${N}/${ids.user}/read`, () => { unread -= 1; return json({ ...n, read_at: stamp }); }),
    on("POST", `${N}/read-all`, () => { unread = 0; return json({ unread }); }),
  );
  renderWith(<NotificationsPage />, { path: "/notifications?show=all" });
  expect(await screen.findByRole("link", { name: "All" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Unread" })).not.toHaveAttribute("aria-current");
  expect(await screen.findByText("Count is unavailable")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("2 unread")).toBeVisible();
  fireEvent.click(screen.getByText("Review plan"));
  expect(await screen.findByText("1 unread")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Mark all as read" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
  expect(await screen.findByText("0 unread")).toBeVisible();
  expect(await screen.findByText("All notifications are marked as read.")).toBeVisible();
  await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(countReads).toBeGreaterThanOrEqual(5));
  expect(http.writes().map((req) => req.path)).toEqual([`${N}/${ids.user}/read`, `${N}/read-all`]);
});

it("shows PM due work with shot headroom and a guarded equipment link", async () => {
  const id = "00000000-0000-4000-8000-000000000021";
  const http = mockFetch(
    on("GET", "/api/v1/manufacturing/machines", () => json({ detail: "Access denied" }, 403)),
    on("GET", "/api/v1/manufacturing/moulds", () => json({ detail: "Access denied" }, 403)),
    on("GET", "/api/v1/maintenance/pm-plans", () => json({
      items: [{ pm_plan_id: id, equipment_code: "PRESS-01", title: "Check belt", interval_days: 7, interval_shots: 5000,
        next_due_at: stamp, shots_left: 18, machine_id: colleague, pm_status: "DUE_SOON", active: true }],
      total: 1, offset: 0, limit: 50,
    })),
  );
  renderWith(<MaintenanceModule />, {
    path: "/maintenance/pm", route: "/maintenance/*", session: makeSession({ modules: ["maintenance"] }),
  });
  expect(await screen.findByRole("link", { name: /Check belt/ })).toHaveAttribute("href", `/maintenance/pm/${id}`);
  expect(screen.getByText("18 shots left")).toBeVisible();
  expect(within(screen.getByRole("article")).getByText("Due soon")).toBeVisible();
  expect(screen.queryByRole("link", { name: "PRESS-01" })).toBeNull();
  expect(http.calls.find((req) => req.path.endsWith("/pm-plans"))?.query.unit_id).toBe(ids.plantA);
});

it("displays an explicit missing employee state without making self-service follow-up reads", async () => {
  const http = mockFetch(on("GET", "/api/v1/hr/me", () => json({ detail: "Employee not found" }, 404)));
  renderWith(<SelfServiceModule />, {
    path: "/my/leave", route: "/my/*", session: makeSession({ permissions: ["leave.apply"] }),
  });
  expect(await screen.findByText(/HR links your sign-in/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Apply for leave" })).toBeNull();
  expect(http.calls.map((req) => req.path)).toEqual(["/api/v1/hr/me"]);
});

it("keeps a linked employee's leave details in self-service without an HR directory link", async () => {
  const http = mockFetch(
    on("GET", "/api/v1/hr/me", () => json({ employee_id: ids.user, employee_no: "E-101", full_name: "Alex", employment_status: "ACTIVE" })),
    on("GET", "/api/v1/hr/leave-balances", () => json([])),
    on("GET", "/api/v1/hr/leaves", () => json({ items: [], total: 0, limit: 50, offset: 0 })),
  );
  renderWith(<SelfServiceModule />, {
    path: "/my/leave", route: "/my/*", session: makeSession({ permissions: ["leave.apply"] }),
  });
  expect(await screen.findByRole("heading", { name: "Alex · E-101" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "E-101" })).toBeNull();
  await waitFor(() => expect(http.calls.find((req) => req.path === "/api/v1/hr/leaves")?.query.employee_id).toBe(ids.user));
});

it("shows exact Kaizen annual totals and contributor values from the existing report", async () => {
  mockFetch(
    on("GET", "/api/v1/kaizen", () => json({ items: [], total: 0, offset: 0, limit: 50 })),
    on("GET", "/api/v1/kaizen/summary/year", () => json({
      year: 2026, by_status: { IMPLEMENTED: 2 }, estimated_saving: "1.0000", verified_saving: exact,
      realised_saving: "0.0200", top_contributors: [{ submitter_name: "Alex", kaizens: 2, approved: 2, verified_saving: exact }],
    })),
  );
  renderWith(<KaizenModule />, { path: "/kaizen", route: "/kaizen/*", session: makeSession({ modules: ["kaizen"] }) });
  expect(await screen.findByRole("heading", { name: "Kaizen summary for 2026" })).toBeVisible();
  expect(screen.getAllByText(`₹${exact}`)).toHaveLength(2);
  expect(screen.getByText("₹0.0200")).toBeVisible();
  expect(screen.getByRole("table", { name: "Top contributors" })).toHaveTextContent("Alex");
});

it("explains unverified Kaizen ownership and hides ownership-dependent actions", async () => {
  mockFetch(
    on("GET", `/api/v1/kaizen/${ids.user}`, () => json({ kaizen_id: ids.user, title: "Improve setup", category: "COST", status: "SUBMITTED", estimated_saving: exact })),
    on("GET", "/api/v1/kaizen", () => json({ detail: "Access denied" }, 403)),
    on("GET", `/api/v1/kaizen/${ids.user}/savings`, () => json([])),
    on("GET", /\/attachments$/, () => json([])),
  );
  renderWith(<KaizenModule />, {
    path: `/kaizen/${ids.user}`, route: "/kaizen/*",
    session: makeSession({ modules: ["kaizen"], permissions: ["kaizen.submit", "kaizen.manage"] }),
  });
  expect(await screen.findByText(/Ownership could not be verified/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Evaluate" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

it("keeps attendance import outside the read-only HR role", async () => {
  mockFetch(on("GET", "/api/v1/hr/attendance", () => json({ items: [], total: 0, offset: 0, limit: 50 })));
  renderWith(<HrModule />, { path: "/hr/attendance", route: "/hr/*", session: makeSession({ modules: ["hr"] }) });
  expect(await screen.findByText("Nothing found")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Import attendance" })).toBeNull();
});

it("reviews the attendance import outcome with the server's counts and row messages", async () => {
  const http = mockFetch(
    on("GET", "/api/v1/hr/attendance", () => json({ items: [], total: 0, offset: 0, limit: 50 })),
    on("GET", "/api/v1/hr/attendance/summary", () => json([])),
    on("POST", "/api/v1/hr/attendance/import", () => json({
      imported: 1, updated: 2, unknown_employees: ["E-002"], rejected: ["E-003 2026-11-19T05:00:00+00:00"],
    })),
  );
  renderWith(<HrModule />, { path: "/hr/attendance", route: "/hr/*", session: makeSession({ modules: ["hr"], permissions: ["hr.manage"] }) });
  fireEvent.click(screen.getByRole("button", { name: "Import attendance" }));
  const dialog = screen.getByRole("dialog");
  const employee = await within(dialog).findByRole("textbox", { name: /employee no, records 1/i });
  fireEvent.change(employee, { target: { value: "E-001" } });
  fireEvent.change(within(dialog).getByLabelText(/check in/i), { target: { value: "2026-11-19T09:00" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Import attendance" }));
  const results = await screen.findByRole("heading", { name: "Attendance import results" });
  expect(results).toBeVisible();
  expect(screen.getByText("1 imported, 2 updated")).toBeVisible();
  expect(screen.getByText("E-002")).toBeVisible();
  expect(screen.getByText("E-003 2026-11-19T05:00:00+00:00")).toBeVisible();
  expect(http.writes()).toHaveLength(1);
});

it("shows reliability window and exact server metrics without manufacturing access", async () => {
  const http = mockFetch(on("GET", "/api/v1/maintenance/reliability", () => json({
    unit_id: ids.plantA, date_from: "2026-11-01", date_to: "2026-11-19", window_hours: 456,
    machines: [{ machine_id: ids.user, machine_code: "PRESS-02", breakdowns: 4, downtime_hours: 6.125, mttr_hours: 1.53125, mtbf_hours: null }],
  })));
  renderWith(<MaintenanceModule />, { path: "/maintenance/reliability?date_from=2026-11-01&date_to=2026-11-19", route: "/maintenance/*",
    session: makeSession({ modules: ["maintenance"] }) });
  const metrics = await screen.findByRole("table", { name: "Machine reliability" });
  expect(within(metrics).getByText("1.53125")).toBeVisible();
  expect(within(metrics).queryByRole("link", { name: "PRESS-02" })).toBeNull();
  expect(screen.getByText("456 hours")).toBeVisible();
  expect(http.calls[0].query).toEqual({ unit_id: ids.plantA, date_from: "2026-11-01", date_to: "2026-11-19" });
});
