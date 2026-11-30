import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Link } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { ApprovalsModule, PublicApprovalPage } from "../modules/approvals";
import { HrModule, KaizenModule, MaintenanceModule, SelfServiceModule } from "../modules/people";
import { NotificationsPage } from "../pages/Notifications";
import { ids, json, makeSession, mockFetch, on, renderWith } from "./utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const root = "/api/v1";
const emptyPage = { items: [], total: 0, offset: 0, limit: 50 };
const stamp = "2026-11-19T05:00:00Z";
const colleague = { user_id: ids.user, display_name: "Active colleague", role: "PURCHASE", status: "ACTIVE" };

it("requests only active colleagues and announces the returned personal delegation scope", async () => {
  const http = mockFetch(
    on("GET", root + "/admin/users", (req) => json({
      items: req.query.user_status === "ACTIVE" ? [colleague] : [colleague, { ...colleague, user_id: ids.plantB, display_name: "Locked colleague", status: "LOCKED" }],
      total: req.query.user_status === "ACTIVE" ? 1 : 2,
    })),
    on("GET", root + "/approvals/delegations", () => json([])),
    on("GET", root + "/settings/delegationMaxDays", () => json({ value: 14 })),
  );
  renderWith(<ApprovalsModule />, {
    path: "/approvals/delegations", route: "/approvals/*",
    session: makeSession({ modules: ["approvals"], permissions: ["admin"] }),
  });
  const picker = within(await screen.findByRole("combobox", { name: "Colleague" }));
  expect(await picker.findByRole("option", { name: /Active colleague/ })).toBeVisible();
  expect(picker.queryByRole("option", { name: /Locked colleague/ })).toBeNull();
  const lookup = http.calls.find((request) => request.path.endsWith("/admin/users"));
  expect(lookup?.query).toMatchObject({ user_status: "ACTIVE" });
  expect(lookup?.query).not.toHaveProperty("status");
  expect(await screen.findByText("0 delegations shown · Given and received")).toHaveAttribute("role", "status");
});

it("announces marking a restricted notification as read and refreshes its list and count", async () => {
  const base = root + "/notifications";
  let read = false;
  const http = mockFetch(
    on("GET", base, () => json(read ? [] : [{
      notification_id: ids.user, subject: "Invoice is ready", read_at: null, created_at: stamp,
      reference_type: "customer_invoice", reference_id: ids.plantB,
    }])),
    on("GET", base + "/count", () => json({ unread: Number(!read) })),
    on("POST", base + "/" + ids.user + "/read", () => { read = true; return json({ read_at: stamp }); }),
  );
  renderWith(<NotificationsPage />, { path: "/notifications", route: "/notifications" });
  fireEvent.click(await screen.findByRole("button", { name: /Invoice is ready/ }));
  expect(await screen.findByText("Notification marked as read. Your role cannot open this record.")).toBeVisible();
  expect(await screen.findByText("0 unread")).toBeVisible();
  expect(screen.getByText("0 unread notifications shown")).toHaveAttribute("role", "status");
  expect(screen.queryByTestId("navigated")).toBeNull();
  expect(http.writes()).toHaveLength(1);
});

function openKaizen(record: Record<string, unknown>, permissions: string[], ownership: Response) {
  const detail = root + "/kaizen/" + ids.user;
  const http = mockFetch(
    on("GET", detail, () => json({
      kaizen_id: ids.user, kaizen_no: "KZ-TEST", title: "Change the setup", category: "COST",
      status: "APPROVED", approval_id: ids.plantB, ...record,
    })),
    on("GET", root + "/kaizen", () => ownership.clone()),
    on("GET", detail + "/savings", () => json([])),
    on("GET", root + "/attachments", () => json([])),
  );
  renderWith(<KaizenModule />, {
    path: "/kaizen/" + ids.user, route: "/kaizen/*",
    session: makeSession({ modules: ["kaizen", "approvals"], permissions }),
  });
  return http;
}

it("offers ownership-independent Kaizen management actions after the ownership read fails", async () => {
  openKaizen({ reward_amount: "18.50" }, ["kaizen.manage", "kaizen.submit"], json({ detail: "Unavailable" }, 503));
  expect(await screen.findByText(/Ownership could not be verified/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Record savings" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Mark implemented" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Reward paid" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

it.each([
  { reward_amount: "0.00" },
  { reward_amount: "18.50", reward_paid_on: "2026-11-19" },
])("hides reward payment when the returned Kaizen has no payable reward (%j)", async (record) => {
  openKaizen({ status: "IMPLEMENTED", ...record }, ["kaizen.manage"], json(emptyPage));
  expect(await screen.findByRole("button", { name: "Record savings" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reward paid" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Mark implemented" })).toBeNull();
});

it("lets a confirmed non-owner evaluate an under-evaluation Kaizen and preserves its saved note in the form", async () => {
  openKaizen({ status: "UNDER_EVALUATION", score: "7.50", verified_saving: "8.00", evaluation_note: "Verified at the line." },
    ["kaizen.manage"], json(emptyPage));
  const evaluation = await screen.findByRole("heading", { name: "Evaluation" });
  expect(evaluation.closest("section, .card")).toHaveTextContent("Verified at the line.");
  expect(screen.getByRole("link", { name: "View approval" })).toHaveAttribute("href", "/approvals/" + ids.plantB);
  fireEvent.click(await screen.findByRole("button", { name: "Evaluate" }));
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByRole("textbox", { name: "Note" })).toHaveValue("Verified at the line.");
  expect(dialog.getByLabelText(/verified saving/i)).toHaveValue("8.00");
});

it("keeps Evaluate hidden when Kaizen ownership is confirmed", async () => {
  const http = openKaizen({ status: "UNDER_EVALUATION", score: "8.00" },
    ["kaizen.manage", "kaizen.submit"], json({ ...emptyPage, items: [{ kaizen_id: ids.user }], total: 1 }));
  expect(await screen.findByText(/\(you\)/)).toBeVisible();
  expect(http.calls.find((request) => request.path === root + "/kaizen")?.query.mine).toBe("true");
  expect(screen.queryByRole("button", { name: "Evaluate" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
});

it("does not probe ownership for a Kaizen reader who cannot use owner or evaluator actions", async () => {
  const http = openKaizen({ evaluation_note: "Reviewed." }, [], json(emptyPage));
  expect(await screen.findByText("Reviewed.")).toBeVisible();
  await screen.findByText("No savings recorded.");
  expect(http.calls.some((request) => request.path === root + "/kaizen")).toBe(false);
  expect(screen.queryByText(/Ownership could not be verified/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Record savings" })).toBeNull();
});

it("keeps the HR holidays and shifts views independently addressable and loads only the selected view", async () => {
  const http = mockFetch(
    on("GET", root + "/hr/holidays", () => json([{ holiday_id: ids.user, holiday_date: "2026-11-19", name: "Mock holiday", active: true }])),
    on("GET", root + "/hr/shifts", () => json([{ shift_id: ids.user, code: "D", name: "Day shift", active: true }])),
  );
  renderWith(<HrModule />, {
    path: "/hr/calendar?year=2026", route: "/hr/*", session: makeSession({ modules: ["hr"] }),
  });
  expect(await screen.findByText("Mock holiday")).toBeVisible();
  expect(http.calls.find((request) => request.path.endsWith("/holidays"))?.query).toMatchObject({ year: "2026" });
  expect(http.calls.some((request) => request.path.endsWith("/shifts"))).toBe(false);
  expect(screen.getByRole("link", { name: "Holidays" })).toHaveAttribute("aria-current", "page");
  fireEvent.click(screen.getByRole("link", { name: "Shifts" }));
  expect(await screen.findByText("Day shift")).toBeVisible();
  expect(screen.getByRole("link", { name: "Shifts" })).toHaveAttribute("aria-current", "page");
  expect(screen.queryByText("Mock holiday")).toBeNull();
  expect(screen.queryByRole("button", { name: "New shift" })).toBeNull();
});

it("links personal appraisals back to personal leave without requiring the HR module", async () => {
  mockFetch(on("GET", root + "/hr/appraisals", () => json(emptyPage)));
  renderWith(<SelfServiceModule />, {
    path: "/my/appraisals", route: "/my/*", session: makeSession({ permissions: ["leave.apply"] }),
  });
  expect(screen.getByRole("link", { name: "My leave" })).toHaveAttribute("href", "/my/leave");
});

it("drills from a reliability machine to its plant-scoped breakdown queue", async () => {
  const http = mockFetch(
    on("GET", root + "/maintenance/reliability", () => json({
      date_from: "2026-11-01", date_to: "2026-11-20", window_hours: "480",
      machines: [{ machine_id: ids.user, machine_code: "M-7", breakdowns: 1, downtime_hours: "1.00" }],
    })),
    on("GET", root + "/maintenance/breakdowns", () => json(emptyPage)),
  );
  renderWith(<MaintenanceModule />, {
    path: "/maintenance/reliability?date_from=2026-11-01&date_to=2026-11-20", route: "/maintenance/*",
    session: makeSession({ modules: ["maintenance"] }),
  });
  const drill = await screen.findByRole("link", { name: "Breakdowns for M-7" });
  fireEvent.click(drill);
  await waitFor(() => expect(http.calls.find((request) => request.path.endsWith("/breakdowns"))?.query).toMatchObject({
    machine_id: ids.user, unit_id: ids.plantA,
  }));
  expect(http.calls.find((request) => request.path.endsWith("/breakdowns"))?.query).not.toHaveProperty("date_from");
});

it("shows the attendance row under review before sending the import", async () => {
  const http = mockFetch(on("GET", root + "/hr/attendance", () => json(emptyPage)));
  renderWith(<HrModule />, {
    path: "/hr/attendance", route: "/hr/*", session: makeSession({ modules: ["hr"], permissions: ["hr.manage"] }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Import attendance" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.change(await dialog.findByRole("textbox", { name: /employee no, records 1/i }), { target: { value: "E-001" } });
  fireEvent.change(dialog.getByLabelText(/check in/i), { target: { value: "2026-11-19T09:00" } });
  fireEvent.change(dialog.getByLabelText(/check out/i), { target: { value: "2026-11-19T08:00" } });
  expect(await dialog.findByText("Row 1 (E-001): check-out is before check-in.")).toBeVisible();
  expect(http.writes()).toEqual([]);
});

it("exposes the contract's Cancelled approval filter and resets unsafe offsets", async () => {
  const http = mockFetch(on("GET", root + "/approvals", () => json(emptyPage)));
  renderWith(<ApprovalsModule />, {
    path: "/approvals?state=CANCELLED&offset=-50", route: "/approvals/*",
    session: makeSession({ modules: ["approvals"] }),
  });
  await waitFor(() => expect(http.calls[0]?.query).toMatchObject({ state: "CANCELLED", offset: "0" }));
  expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("CANCELLED");
  expect(screen.getByRole("button", { name: "Waiting for me" })).toHaveAttribute("aria-pressed", "true");
});

it("does not carry a decision note into another approval", async () => {
  mockFetch(on("GET", /\/approvals\/[^/]+$/, (req) => json({
    approval_id: req.path.split("/").at(-1), document_type: "leave", title: "Leave request",
    status: "PENDING", submitted_at: stamp, current_step: 1, steps: [],
  })));
  renderWith(<><Link to="/approvals/second">Next approval</Link><ApprovalsModule /></>, {
    path: "/approvals/first", route: "/approvals/*",
    session: makeSession({ modules: ["approvals"] }),
  });
  fireEvent.change(await screen.findByRole("textbox", { name: /note/i }), { target: { value: "Note for the first approval" } });
  fireEvent.click(screen.getByRole("link", { name: "Next approval" }));
  expect(await screen.findByRole("textbox", { name: /note/i })).toHaveValue("");
  expect(screen.getByRole("button", { name: "Reject" })).toBeDisabled();
});

it("gives an expired public link a recovery action without sending a decision", async () => {
  const http = mockFetch(on("GET", root + "/public/approval-links/mock-expired", () => json({ detail: "This link has expired" }, 410)));
  renderWith(<PublicApprovalPage />, { path: "/a/mock-expired", route: "/a/:token" });
  expect(await screen.findByText("Approval link expired")).toBeVisible();
  expect(screen.getByText("Ask the requester for a new approval link if a decision is still needed.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  expect(http.writes()).toEqual([]);
});

it("uses the selected plant for over-limit mould life results", async () => {
  const http = mockFetch(on("GET", root + "/maintenance/moulds-over-limit", (req) => json(req.query.unit_id === ids.plantA
    ? [{ mould_id: ids.user, code: "PA-Mould", shots_done: 1200, shots_limit: 1000, life_used_pct: "120", over_limit: true }]
    : [{ mould_id: ids.plantB, code: "Other-Plant Mould", shots_done: 2000, shots_limit: 1000, over_limit: true }])));
  renderWith(<MaintenanceModule />, {
    path: "/maintenance/moulds", route: "/maintenance/*",
    session: makeSession({ modules: ["maintenance"] }),
  });
  expect(await screen.findByText("PA-Mould")).toBeVisible();
  expect(screen.queryByText("Other-Plant Mould")).toBeNull();
  expect(http.calls[0].query.unit_id).toBe(ids.plantA);
});

it("opens the leave calendar as a distinct approved-leave view", async () => {
  const http = mockFetch(
    on("GET", root + "/hr/leaves", () => json(emptyPage)),
    on("GET", root + "/hr/leave-calendar", () => json([{
      employee_id: ids.user, employee_no: "E-001", employee_name: "Mock employee",
      leave_type_code: "AL", start_date: "2026-11-12", end_date: "2026-11-15", requested_days: "4.0",
    }])),
  );
  renderWith(<HrModule />, {
    path: "/hr/leaves?date_from=2026-11-01&date_to=2026-11-30", route: "/hr/*",
    session: makeSession({ modules: ["hr"] }),
  });
  expect(await screen.findByText("Nothing found")).toBeVisible();
  expect(http.calls.some((req) => req.path.endsWith("/leave-calendar"))).toBe(false);
  fireEvent.click(screen.getByRole("link", { name: "Leave calendar" }));
  expect(await screen.findByText("Mock employee")).toBeVisible();
  expect(screen.getByText("Approved leave in your selected plant and date range.")).toBeVisible();
  expect(http.calls.find((req) => req.path.endsWith("/leave-calendar"))?.query).toEqual({
    date_from: "2026-11-01", date_to: "2026-11-30", unit_id: ids.plantA,
  });
});

it("presents PM task history with completion, shot count, and notes", async () => {
  const plan = root + "/maintenance/pm-plans/" + ids.user;
  mockFetch(
    on("GET", plan, () => json({ pm_plan_id: ids.user, title: "Service mould", equipment_code: "M-01", pm_status: "OK", active: true })),
    on("GET", plan + "/history", () => json([{
      pm_task_id: ids.plantB, pm_plan_id: ids.user, due_at: stamp, completed_at: stamp, shots_at_done: 850,
      status: "DONE", notes: "Lubricated the guide pins.",
    }])),
  );
  renderWith(<MaintenanceModule />, {
    path: "/maintenance/pm/" + ids.user, route: "/maintenance/*",
    session: makeSession({ modules: ["maintenance"] }),
  });
  const history = within(await screen.findByRole("list", { name: "PM task history" }));
  expect(history.getByText("Lubricated the guide pins.")).toBeVisible();
  expect(history.getByText("850")).toBeVisible();
  expect(history.queryByText(ids.plantB)).toBeNull();
  expect(screen.queryByRole("button", { name: "Mark done" })).toBeNull();
});

it("links an HR leave request to the approved leave calendar for its own dates", async () => {
  mockFetch(
    on("GET", root + "/hr/me", () => json({ detail: "No employee linked" }, 404)),
    on("GET", root + "/hr/leaves/" + ids.user, () => json({
      leave_request_id: ids.user, employee_id: ids.plantB, employee_name: "Mock employee",
      start_date: "2026-11-12", end_date: "2026-11-15", status: "APPROVED", leave_type_code: "AL",
    })),
  );
  renderWith(<HrModule />, {
    path: "/hr/leaves/" + ids.user, route: "/hr/*",
    session: makeSession({ modules: ["hr"] }),
  });
  expect(await screen.findByRole("link", { name: "View leave calendar" })).toHaveAttribute(
    "href", "/hr/leaves?date_from=2026-11-12&date_to=2026-11-15&view=calendar",
  );
});
