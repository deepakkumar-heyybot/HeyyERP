import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import type { Schemas } from "../api/client";
import type { Me } from "../app/session";
import { ToastProvider } from "../components/ui";
import { ids, json, makeMe, mockFetch, newQueryClient, plant } from "./utils";

const grantPath = "/admin/users/new";
const userPath = `/admin/users/${ids.user}`;
const detailApi = `/api/v1${userPath}`;
const savedUser: Schemas["UserOut"] = {
  user_id: ids.user, email: "store.fixture@example.test", display_name: "Fixture User",
  phone: null, department_id: null, role: "STORES", all_plants: false,
  unit_ids: [ids.plantA], status: "LOCKED",
};
const roles: Schemas["heyyerp_api__admin__users__RoleOut"][] = [
  { role_id: "00000000-0000-4000-8000-0000000001a1", code: "STORES", name: "Stores Coordinator", is_system: true, modules: ["inventory"], permissions: ["grn.post"] },
  { role_id: "00000000-0000-4000-8000-0000000001a2", code: "PURCHASE", name: "Purchasing Manager", is_system: true, modules: ["procurement"], permissions: ["po.create"] },
];

function openAccess(path: string, options: {
  profile?: Partial<Me>;
  loadRoles?: () => Response | Promise<Response>;
  user?: Schemas["UserOut"];
  rejectPatch?: () => boolean;
} = {}) {
  let user = options.user ?? savedUser;
  let access = {
    role: "STORES", editable: true, role_permissions: ["grn.post"], role_modules: ["inventory"], permissions: ["grn.post"], modules: ["inventory"],
    extra_permissions: [] as string[], removed_permissions: [] as string[], extra_modules: [] as string[], removed_modules: [] as string[], mfa_required: false,
  };
  const http = mockFetch((req) => {
    if (req.method === "POST" && req.path === "/api/v1/admin/users") {
      const body = req.body as Schemas["UserIn"];
      user = { ...savedUser, email: body.email, display_name: body.display_name ?? body.email, role: body.role_code,
        unit_ids: body.unit_ids ?? [], all_plants: body.all_plants ?? false, status: "ACTIVE" };
      return json(user, 201);
    }
    if (req.method === "PATCH" && req.path === detailApi) {
      if (options.rejectPatch?.()) return json({ detail: "Access change refused" }, 403);
      const body = req.body as Schemas["UserPatch"];
      user = { ...user, role: body.role_code ?? user.role, unit_ids: body.unit_ids ?? user.unit_ids,
        all_plants: body.all_plants ?? user.all_plants, status: body.status ?? user.status };
      return json(user);
    }
    if (req.method === "POST" && (req.path === `${detailApi}/suspend` || req.path === `${detailApi}/unsuspend`)) {
      if (options.rejectPatch?.()) return json({ detail: "Access change refused" }, 403);
      user = { ...user, status: req.path.endsWith("/suspend") ? "DEACTIVATED" : "ACTIVE" };
      return json(user);
    }
    if (req.method === "PUT" && req.path === `${detailApi}/access`) {
      const body = req.body as { permissions: string[]; modules: string[] };
      access = { ...access, permissions: body.permissions, modules: body.modules,
        extra_permissions: body.permissions.filter((c) => !access.role_permissions.includes(c)),
        removed_permissions: access.role_permissions.filter((c) => !body.permissions.includes(c)) };
      return json(access);
    }
    if (req.method !== "GET") return;
    switch (req.path) {
      case `${detailApi}/access`: return json(access);
      case "/api/v1/me":
        return json(makeMe({ modules: ["admin"], permissions: ["admin"], ...options.profile }));
      case "/api/v1/org/units":
        return json({ items: [plant(ids.plantA, "PA"), plant(ids.plantB, "PB")], total: 2, limit: 200, offset: 0 });
      case "/api/v1/notifications/count": return json({ unread: 0 });
      case "/api/v1/admin/roles": return options.loadRoles ? options.loadRoles() : json(roles);
      case detailApi: return json(user);
      case "/api/v1/admin/audit-log": return json({ items: [], total: 0, limit: 20, offset: 0 });
      case "/api/v1/settings":
        return json([{ key: "requireIndent", kind: "bool", description: "Require an indent", value: true, status: "ACTIVE" }]);
    }
  });
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider><App /></ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { http, user: () => user };
}

async function openEditDialog() {
  fireEvent.click(await screen.findByRole("button", { name: "Change role, plants or status" }));
  return within(await screen.findByRole("dialog", { name: "Change role, plants or status" }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("User access role assignment", () => {
  it("loads the grant dropdown from the API and creates access with the selected role code", async () => {
    const { http } = openAccess(grantPath);
    const role = await screen.findByRole("combobox", { name: /^Role/ });
    expect(within(role).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Choose…", "Stores Coordinator · STORES", "Purchasing Manager · PURCHASE",
    ]);
    fireEvent.change(screen.getByRole("textbox", { name: /Email/ }), { target: { value: "new.fixture@example.test" } });
    fireEvent.change(role, { target: { value: "PURCHASE" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: "PA · Plant PA" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(http.writes()).toHaveLength(1));
    expect(http.writes()[0]).toMatchObject({ method: "POST", path: "/api/v1/admin/users" });
    expect(http.writes()[0].body).toEqual({
      email: "new.fixture@example.test", role_code: "PURCHASE", all_plants: false, unit_ids: [ids.plantA],
    });
  });

  it("prefills the saved role, plants and status and PATCHes only a changed role", async () => {
    const app = openAccess(userPath);
    const dialog = await openEditDialog();
    const role = await dialog.findByRole("combobox", { name: /^Role/ });
    expect(role).toHaveValue("STORES");
    expect(role).toHaveDisplayValue("Stores Coordinator · STORES");
    expect(dialog.getByRole("combobox", { name: "Status" })).toHaveValue("LOCKED");
    expect(await dialog.findByRole("checkbox", { name: "PA · Plant PA" })).toBeChecked();
    expect(dialog.getByRole("checkbox", { name: "PB · Plant PB" })).not.toBeChecked();

    fireEvent.change(role, { target: { value: "PURCHASE" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0]).toMatchObject({ method: "PATCH", path: detailApi });
    expect(app.http.writes()[0].body).toEqual({ role_code: "PURCHASE" });
    expect(app.user()).toMatchObject({ role: "PURCHASE", unit_ids: [ids.plantA], status: "LOCKED" });
  });

  it("saves a plant-only edit without resending role_code or status", async () => {
    const app = openAccess(userPath);
    const dialog = await openEditDialog();
    const role = await dialog.findByRole("combobox", { name: /^Role/ });
    fireEvent.change(role, { target: { value: "PURCHASE" } });
    fireEvent.change(role, { target: { value: "STORES" } });
    fireEvent.click(await dialog.findByRole("checkbox", { name: "PB · Plant PB" }));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0]).toMatchObject({ method: "PATCH", path: detailApi });
    expect(app.http.writes()[0].body).toEqual({ unit_ids: [ids.plantA, ids.plantB] });
    expect(app.user()).toMatchObject({ role: "STORES", status: "LOCKED", unit_ids: [ids.plantA, ids.plantB] });
  });

  it("asks for a valid role instead of clearing the saved assignment", async () => {
    const app = openAccess(userPath);
    const dialog = await openEditDialog();
    fireEvent.change(await dialog.findByRole("combobox", { name: /^Role/ }), { target: { value: "" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("Choose a role from the catalog.")).toBeVisible();
    expect(app.http.writes()).toEqual([]);
  });

  it("retains the current role during a plant edit if the catalog omits that role", async () => {
    const app = openAccess(userPath, { loadRoles: () => json([roles[1]]) });
    const dialog = await openEditDialog();
    expect(await dialog.findByRole("combobox", { name: /^Role/ })).toHaveDisplayValue("STORES (current role)");
    fireEvent.click(await dialog.findByRole("checkbox", { name: "PB · Plant PB" }));
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0].body).toEqual({ unit_ids: [ids.plantA, ids.plantB] });
    expect(app.user().role).toBe("STORES");
  });

  it.each([grantPath, userPath])("shows catalog loading and a recoverable error on %s", async (path) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let recovered = false;
    const { http } = openAccess(path, { loadRoles: async () => {
      await pending;
      return recovered ? json(roles) : json({ detail: "Role catalog unavailable" }, 500);
    } });
    try {
      expect(await screen.findByText("Loading roles…")).toBeVisible();
      expect(screen.queryByRole("combobox", { name: /^Role/ })).not.toBeInTheDocument();
    } finally {
      release();
    }
    const error = await screen.findByRole("alert");
    expect(within(error).getByText("Could not load roles")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    if (path === userPath) expect(screen.getByRole("heading", { name: /Fixture User/ })).toBeVisible();
    recovered = true;
    fireEvent.click(within(error).getByRole("button", { name: "Try again" }));

    const form = path === userPath ? await openEditDialog() : screen;
    expect(await form.findByRole("option", { name: "Stores Coordinator · STORES" })).toBeVisible();
    expect(http.calls.filter((req) => req.path === "/api/v1/admin/roles")).toHaveLength(2);
    expect(http.writes()).toEqual([]);
  });
});

describe("User access editor", () => {
  it("shows the selected role's inherited permissions as read-only", async () => {
    openAccess(userPath);
    const dialog = await openEditDialog();
    const role = await dialog.findByRole("combobox", { name: /^Role/ });
    // The grid lists every permission in the catalog; ticks show what the selected role grants.
    const grant = (code: string) => dialog.getByText(code).closest("li")!;
    expect(within(grant("grn.post")).getByText("Granted")).toBeInTheDocument();
    fireEvent.change(role, { target: { value: "PURCHASE" } });
    expect(within(grant("po.create")).getByText("Granted")).toBeInTheDocument();
    expect(within(grant("grn.post")).getByText("Not granted")).toBeInTheDocument();
    expect(dialog.queryAllByRole("checkbox", { name: /grn\.post|po\.create/ })).toHaveLength(0);
  });

  it("requires at least one plant when Selected plants is chosen", async () => {
    const app = openAccess(userPath, { user: { ...savedUser, unit_ids: [ids.plantA] } });
    const dialog = await openEditDialog();
    const plant = await dialog.findByRole("checkbox", { name: "PA · Plant PA" });
    fireEvent.click(plant);
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("Choose at least one plant, or set Plant access to All plants.")).toBeInTheDocument();
    expect(app.http.writes()).toEqual([]);
  });

  it("shows All plants explicitly, hides the selector and preserves saved assignments", async () => {
    const app = openAccess(userPath);
    const dialog = await openEditDialog();
    const scope = await dialog.findByRole("combobox", { name: "Plant access" });
    expect(scope).toHaveDisplayValue("Selected plants");
    fireEvent.change(scope, { target: { value: "true" } });
    expect(scope).toHaveDisplayValue("All plants");
    expect(dialog.queryByRole("checkbox", { name: "PA · Plant PA" })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0].body).toEqual({ all_plants: true });
    expect(app.user()).toMatchObject({ unit_ids: [ids.plantA], status: "LOCKED", role: "STORES" });
  });

  it("restores the saved choices when switching from All plants to Selected plants", async () => {
    const app = openAccess(userPath, { user: { ...savedUser, all_plants: true } });
    const dialog = await openEditDialog();
    const scope = await dialog.findByRole("combobox", { name: "Plant access" });
    expect(scope).toHaveDisplayValue("All plants");
    fireEvent.change(scope, { target: { value: "false" } });
    expect(await dialog.findByRole("checkbox", { name: "PA · Plant PA" })).toBeChecked();
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0].body).toEqual({ all_plants: false });
  });

  it("omits a reverted empty plant selection when saving a role change", async () => {
    const app = openAccess(userPath, { user: { ...savedUser, unit_ids: [] } });
    const dialog = await openEditDialog();
    const plant = await dialog.findByRole("checkbox", { name: "PA · Plant PA" });
    fireEvent.click(plant);
    fireEvent.click(plant);
    fireEvent.change(dialog.getByRole("combobox", { name: /^Role/ }), { target: { value: "PURCHASE" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0].body).toEqual({ role_code: "PURCHASE" });
  });

  it("lets an administrator remove a previously assigned plant absent from the lookup", async () => {
    const missing = ids.user;
    const app = openAccess(userPath, { user: { ...savedUser, unit_ids: [ids.plantA, missing] } });
    const dialog = await openEditDialog();
    const plant = await dialog.findByRole("checkbox", { name: /Previously assigned plant/ });
    expect(plant).toBeChecked();
    fireEvent.click(plant);
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0].body).toEqual({ unit_ids: [ids.plantA] });
  });

  it("requires separate confirmation for suspending and restores exactly the same access", async () => {
    const app = openAccess(userPath);
    const openConfirm = await screen.findByRole("button", { name: "Suspend access" });
    fireEvent.click(openConfirm);
    const dialog = within(await screen.findByRole("dialog", { name: "Suspend this person?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(app.http.writes()).toEqual([]);
    fireEvent.click(openConfirm);
    fireEvent.click(dialog.getByRole("button", { name: "Suspend access" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0]).toMatchObject({ method: "POST", path: `${detailApi}/suspend` });
    expect(await screen.findByText("Suspended. They are signed out and cannot sign in.")).toBeVisible();
    // The same screen now offers to restore, and the tick boxes cannot be used while suspended.
    const restore = await screen.findByRole("button", { name: "Restore access" });
    expect(screen.getByRole("checkbox", { name: /grn\.post/ })).toBeDisabled();
    fireEvent.click(restore);
    const again = within(await screen.findByRole("dialog", { name: "Restore this person's access?" }));
    fireEvent.click(again.getByRole("button", { name: "Restore access" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(2));
    expect(app.http.writes()[1]).toMatchObject({ method: "POST", path: `${detailApi}/unsuspend` });
    expect(await screen.findByText("Access restored. They have exactly what they had before.")).toBeVisible();
  });

  it("shows a failed suspension and allows another confirmation attempt", async () => {
    let rejected = true;
    const app = openAccess(userPath, { rejectPatch: () => rejected });
    fireEvent.click(await screen.findByRole("button", { name: "Suspend access" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Suspend this person?" }));
    fireEvent.click(dialog.getByRole("button", { name: "Suspend access" }));
    expect(await dialog.findByText("Access change refused")).toBeVisible();
    expect(app.user().status).toBe("LOCKED");
    rejected = false;
    fireEvent.click(dialog.getByRole("button", { name: "Suspend access" }));
    await waitFor(() => expect(app.user().status).toBe("DEACTIVATED"));
  });

  it("shows a person who has not opened the invitation as Invited, and offers to send it again", async () => {
    openAccess(userPath, { user: { ...savedUser, status: "ACTIVE", invited: true } as Schemas["UserOut"] });
    expect(await screen.findByText("Invited, not joined yet")).toBeVisible();
    expect(screen.getByText(/has not yet set a password/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Send invitation again" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reset password" })).not.toBeInTheDocument();
  });

  it("starts from the role's own access, and saves extra and removed ticks as the full lists", async () => {
    const app = openAccess(userPath, { user: { ...savedUser, status: "ACTIVE" } });
    const grn = await screen.findByRole("checkbox", { name: /grn\.post/ });
    expect(grn).toBeChecked(); // the role's default is ticked
    const po = screen.getByRole("checkbox", { name: /po\.create/ });
    expect(po).not.toBeChecked();
    const save = screen.getByRole("button", { name: "Save access" });
    expect(save).toBeDisabled(); // nothing changed yet
    fireEvent.click(po); // an extra, from another role
    fireEvent.click(grn); // take away one of the role's own
    expect(screen.getByText("Extra: added for this person")).toBeVisible();
    expect(screen.getByText("Removed from this person")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Save access" }));
    await waitFor(() => expect(app.http.writes()).toHaveLength(1));
    expect(app.http.writes()[0]).toMatchObject({ method: "PUT", path: `${detailApi}/access`, body: { permissions: ["po.create"], modules: ["inventory"] } });
    expect(await screen.findByText("Access saved. It applies on their next request.")).toBeVisible();
  });
});

describe("Administration route access", () => {
  it.each([
    { role: "MD", path: "/admin/users", modules: ["admin"] },
    { role: "PLANT_HEAD", path: grantPath, modules: ["admin"] },
    { role: "STORES", path: userPath, modules: [] },
  ])("blocks $role from $path before any user-management request", async ({ role, path, modules }) => {
    const { http } = openAccess(path, { profile: { role, roles: [role], modules, permissions: [] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Your role (doesn't include|can't do)/);
    expect(http.calls.some(({ path }) => path.startsWith("/api/v1/admin/"))).toBe(false);
  });

  it.each(["MD", "PLANT_HEAD"])("keeps Company settings read-only for %s", async (role) => {
    const { http } = openAccess("/admin/settings", { profile: { role, roles: [role], permissions: [] } });
    expect(await screen.findByText("Require an indent")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Change" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "History" })).not.toBeInTheDocument();
    expect(http.calls.some(({ path }) => path.startsWith("/api/v1/admin/"))).toBe(false);
  });
});
