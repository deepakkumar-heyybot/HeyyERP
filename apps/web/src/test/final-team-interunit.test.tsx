/**
 * Final pass: team invitation, admin password reset, organisation overview, inter-unit hub,
 * the inter-unit route rule and the admin activity card. Every response is a mock; nothing contacts a server.
 */
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InvitePerson, OrganizationPage, ResetPasswordButton, inviteBody, parseOrganization, validateInvite } from "../modules/admin-team";
import { InterUnitHub } from "../modules/inter-unit";
import { HomePage } from "../pages/Home";
import { routeAccess } from "../app/routeAccess";
import { visibleNav } from "../app/nav";
import { brdSession, roleFixtures } from "./role-fixtures";
import { ids, json, makeMe, makeSession, mockFetch, renderWith, type Recorded } from "./utils";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const roles = [
  { role_id: "r1", code: "STORES", name: "Stores In-charge", is_system: true, modules: ["inventory"], permissions: ["grn.post"] },
  { role_id: "r2", code: "PURCHASE", name: "Purchase Manager", is_system: true, modules: ["procurement"], permissions: ["po.create"] },
];
const adminSession = () => makeSession({ me: makeMe({ role: "ADMIN", roles: ["ADMIN"], modules: ["admin", "home"], permissions: ["admin"] }) });

describe("invite a person", () => {
  it("validates email, role and plants before any request", () => {
    const empty = validateInvite({ email: "", display_name: "", role_code: "", all_plants: false, unit_ids: [] }, roles);
    expect(Object.keys(empty).sort()).toEqual(["email", "role_code", "unit_ids"]);
    expect(validateInvite({ email: "not-an-email", display_name: "", role_code: "STORES", all_plants: true, unit_ids: [] }, roles)).toEqual({ email: "Enter a valid email address." });
    expect(validateInvite({ email: "a@b.test", display_name: "", role_code: "GHOST", all_plants: true, unit_ids: [] }, roles)).toHaveProperty("role_code");
  });

  it("builds a UserIn body and drops plants for All plants", () => {
    expect(inviteBody({ email: " a@b.test ", display_name: "", role_code: "STORES", all_plants: true, unit_ids: [ids.plantA] }))
      .toEqual({ email: "a@b.test", role_code: "STORES", all_plants: true, unit_ids: [] });
    expect(inviteBody({ email: "a@b.test", display_name: " Asha ", role_code: "STORES", all_plants: false, unit_ids: [ids.plantA] }))
      .toEqual({ email: "a@b.test", role_code: "STORES", display_name: "Asha", all_plants: false, unit_ids: [ids.plantA] });
  });

  it("sends one POST to /admin/users/invite and opens the new user", async () => {
    const http = mockFetch((req) => {
      if (req.path === "/api/v1/admin/roles") return json(roles);
      if (req.method === "POST" && req.path === "/api/v1/admin/users/invite") return json({ user_id: ids.user, email: "new@vrub.test", display_name: "", role: "STORES", status: "ACTIVE", all_plants: false, unit_ids: [ids.plantA] }, 201);
    });
    renderWith(<InvitePerson />, { session: adminSession(), route: "/admin/users/invite", path: "/admin/users/invite" });
    fireEvent.click(await screen.findByRole("button", { name: "Send invitation" }));
    expect(await screen.findByText("Enter the person's work email.")).toBeVisible();
    expect(http.writes()).toEqual([]);

    fireEvent.change(screen.getByRole("textbox", { name: /^Work email/ }), { target: { value: "new@vrub.test" } });
    fireEvent.change(screen.getByRole("combobox", { name: /^Role/ }), { target: { value: "STORES" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "PA · Plant PA" }));
    expect(screen.getByText(/Access this role grants/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    await screen.findByTestId("navigated");
    expect(http.writes()).toHaveLength(1);
    expect(http.writes()[0]).toMatchObject({ method: "POST", path: "/api/v1/admin/users/invite", credentials: "include" });
    expect(http.writes()[0].body).toEqual({ email: "new@vrub.test", role_code: "STORES", all_plants: false, unit_ids: [ids.plantA] });
  });

  it("says plainly when the deployed API has no invitation service", async () => {
    mockFetch((req) => {
      if (req.path === "/api/v1/admin/roles") return json(roles);
      if (req.method === "POST") return json({ detail: "Not Found" }, 404);
    });
    renderWith(<InvitePerson />, { session: adminSession() });
    fireEvent.change(await screen.findByRole("textbox", { name: "Work email" }), { target: { value: "new@vrub.test" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), { target: { value: "STORES" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Plant access" }), { target: { value: "true" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(await screen.findByText(/does not offer the invitation service/)).toBeVisible();
  });

  it("warns that a lost answer may have created the invitation", async () => {
    mockFetch((req) => (req.path === "/api/v1/admin/roles" ? json(roles) : undefined));
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/admin/roles")) return json(roles);
      throw new TypeError("network");
    }));
    renderWith(<InvitePerson />, { session: adminSession() });
    fireEvent.change(await screen.findByRole("textbox", { name: "Work email" }), { target: { value: "new@vrub.test" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), { target: { value: "STORES" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Plant access" }), { target: { value: "true" } });
    fireEvent.click(screen.getByRole("button", { name: "Send invitation" }));
    expect(await screen.findByText(/may or may not exist/)).toBeVisible();
  });
});

describe("admin password reset", () => {
  it("asks for confirmation and sends a body-less POST", async () => {
    const http = mockFetch((req) => (req.method === "POST" ? json({}) : undefined));
    renderWith(<ResetPasswordButton user={{ user_id: ids.user, email: "x@vrub.test", status: "ACTIVE" }} />, { session: adminSession() });
    fireEvent.click(screen.getByRole("button", { name: "Reset password" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Reset this person's password?" }));
    expect(http.writes()).toEqual([]);
    fireEvent.click(dialog.getByRole("button", { name: "Reset password" }));
    await waitFor(() => expect(http.writes()).toHaveLength(1));
    expect(http.writes()[0]).toMatchObject({ method: "POST", path: `/api/v1/admin/users/${ids.user}/reset-password`, body: undefined });
  });

  it("is hidden without the admin permission and for deactivated users", () => {
    const noAdmin = makeSession({ me: makeMe({ permissions: [] }) });
    const { container } = renderWith(<ResetPasswordButton user={{ user_id: ids.user, status: "ACTIVE" }} />, { session: noAdmin });
    expect(container.querySelector("button")).toBeNull();
    cleanup();
    const second = renderWith(<ResetPasswordButton user={{ user_id: ids.user, status: "DEACTIVATED" }} />, { session: adminSession() });
    expect(second.container.querySelector("button")).toBeNull();
  });
});

describe("organisation overview", () => {
  const org = {
    id: "org1", name: "V-Rub Suspensions", slug: "vrub",
    members: [
      { id: "m1", role: "owner", user: { name: "Has Access", email: "has@vrub.test" } },
      { id: "m2", role: "member", user: { name: "No Access", email: "waiting@vrub.test" } },
    ],
    invitations: [{ id: "i1", email: "invited@vrub.test", role: "member", status: "pending", expiresAt: "2026-12-07T10:00:00Z" }, { id: "i2", email: "old@vrub.test", role: "member", status: "accepted" }],
  };

  it("accepts Date objects from the sign-in client", () => {
    expect(parseOrganization({ invitations: [{ id: "i", expiresAt: new Date("2026-12-07T10:00:00Z") }] })?.invitations[0].expiresAt).toBe("2026-12-07T10:00:00.000Z");
  });

  it("parses only the fields present", () => {
    expect(parseOrganization(null)).toBeNull();
    expect(parseOrganization({ name: "X", members: [{ id: "a" }] })).toEqual({ name: "X", slug: "", members: [{ id: "a", role: "", createdAt: undefined, email: "", name: "" }], invitations: [] });
  });

  it("shows the organisation, marks members without ERP access and lists only pending invitations", async () => {
    const http = mockFetch((req: Recorded) => {
      if (req.path === "/api/auth/organization/get-full-organization") return json(org);
      if (req.path === "/api/v1/admin/users") return json({ items: [{ user_id: ids.user, email: "has@vrub.test", display_name: "Has Access", role: "STORES", status: "ACTIVE", all_plants: true, unit_ids: [] }], total: 1, limit: 200, offset: 0 });
    });
    renderWith(<OrganizationPage tabs={(children) => <>{children}</>} />, { session: adminSession() });
    expect(await screen.findByText("V-Rub Suspensions")).toBeVisible();
    const members = within(await screen.findByRole("table", { name: "Organisation members" }));
    await waitFor(() => expect(within(members.getByRole("row", { name: /has@vrub\.test/ })).getByText("Has access")).toBeVisible());
    expect(within(members.getByRole("row", { name: /waiting@vrub\.test/ })).getByText("Waiting for access")).toBeVisible();
    expect(screen.getByText("invited@vrub.test")).toBeVisible();
    expect(screen.queryByText("old@vrub.test")).toBeNull();
    expect(http.writes()).toEqual([]);
  });

  it("keeps ERP data usable when the sign-in service does not answer", async () => {
    mockFetch((req) => {
      if (req.path.startsWith("/api/auth/")) return json({ message: "unavailable" }, 500);
      if (req.path === "/api/v1/admin/users") return json({ items: [], total: 0, limit: 200, offset: 0 });
    });
    renderWith(<OrganizationPage tabs={(children) => <>{children}</>} />, { session: adminSession() });
    expect(await screen.findByText(/did not return organisation details/)).toBeVisible();
    expect(await screen.findByText("People with ERP access")).toBeVisible();
  });
});

describe("inter-unit hub", () => {
  const transfers = [
    { transfer_id: "t1", transfer_no: "TR-1", status: "DISPATCHED", from_store_id: "s1", from_store_code: "S1", from_unit_id: ids.plantA, to_store_id: "s2", to_store_code: "S2", to_unit_id: ids.plantB, dispatched_at: "2026-11-20T10:00:00Z", received_at: null },
    { transfer_id: "t2", transfer_no: "TR-2", status: "RECEIVED", from_store_id: "s1", from_store_code: "S1", from_unit_id: ids.plantA, to_store_id: "s3", to_store_code: "S3", to_unit_id: ids.plantA, dispatched_at: null, received_at: null },
  ];

  it("lists only transfers whose plants differ, plus pending and recent inter-unit invoices", async () => {
    mockFetch((req) => {
      if (req.path === "/api/v1/inventory/transfers") return json({ items: transfers, total: 2, limit: 200, offset: 0 });
      if (req.path === "/api/v1/sales/inter-unit-invoices/pending") return json([{ transfer_id: "t1", transfer_no: "TR-1", status: "DISPATCHED", from_unit_id: ids.plantA, to_unit_id: ids.plantB, dispatched_at: null, value: "1000.00" }]);
      if (req.path === "/api/v1/sales/inter-unit-invoices") return json({ items: [], total: 0, limit: 10, offset: 0 });
    });
    renderWith(<InterUnitHub />, { session: makeSession({ me: brdSession("PLANT_HEAD") }) });
    const table = within(await screen.findByRole("region", { name: "Transfers between plants" }));
    expect(table.getByText("TR-1")).toBeVisible();
    expect(table.queryByText("TR-2")).toBeNull();
    expect(await screen.findByText("No inter-unit invoices yet")).toBeVisible();
    expect(screen.getByText(/IRN and e-way bill generation for inter-unit invoices is not available/)).toBeVisible();
  });

  it("does not request sales data for a role without the sales module", async () => {
    const http = mockFetch((req) => (req.path === "/api/v1/inventory/transfers" ? json({ items: [], total: 0, limit: 200, offset: 0 }) : undefined));
    renderWith(<InterUnitHub />, { session: makeSession({ me: brdSession("STORES") }) });
    expect(await screen.findByText("No transfers between plants")).toBeVisible();
    expect(http.calls.some((call) => call.path.startsWith("/api/v1/sales"))).toBe(false);
  });

  it("route and navigation need inventory or sales", () => {
    const access = (modules: string[]) => routeAccess("/inter-unit", (m) => modules.includes(m), () => false).allowed;
    expect(access(["inventory"])).toBe(true);
    expect(access(["sales"])).toBe(true);
    expect(access(["hr"])).toBe(false);
    for (const fixture of roleFixtures) {
      const me = brdSession(fixture.role);
      const shown = visibleNav(me.role, (m) => (me.modules as string[]).includes(m), (p) => (me.permissions as string[]).includes(p))
        .flatMap((section) => section.items).some((item) => item.to === "/inter-unit");
      expect(shown).toBe(["inventory", "sales"].some((m) => (me.modules as string[]).includes(m)));
    }
  });
});

describe("dashboard recent activity", () => {
  const respond = (req: Recorded) => {
    if (req.path === "/api/v1/admin/audit-log") return json({ items: [{ audit_id: "a1", occurred_at: "2026-11-30T05:00:00Z", action: "user.update", entity_type: "user", entity_id: "u", actor: "Admin Person", actor_role_code: "ADMIN", details: {} }], total: 1, limit: 8, offset: 0 });
    if (req.path === "/api/v1/approvals/count") return json({ pending: 0, overdue: 0, unread: 0 });
    if (["/api/v1/manufacturing/wip", "/api/v1/quality/queue", "/api/v1/inventory/reorder", "/api/v1/inventory/expiring", "/api/v1/procurement/purchase-orders/late-lines"].includes(req.path)) return json([]);
    if (req.path.startsWith("/api/v1/")) return json({ items: [], total: 0, limit: 50, offset: 0 });
  };

  it("shows real audit entries to administrators", async () => {
    mockFetch(respond);
    renderWith(<HomePage />, { session: makeSession({ me: brdSession("ADMIN") }) });
    expect(await screen.findByText("user.update")).toBeVisible();
  });

  it("never requests the audit log without the admin permission", async () => {
    const http = mockFetch(respond);
    renderWith(<HomePage />, { session: makeSession({ me: brdSession("MD") }) });
    await screen.findByRole("heading", { name: "Work waiting in your areas" });
    expect(http.calls.some((call) => call.path === "/api/v1/admin/audit-log")).toBe(false);
    expect(screen.queryByRole("heading", { name: "Recent activity" })).toBeNull();
  });
});
