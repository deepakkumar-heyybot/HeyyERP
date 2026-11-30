import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { DraftProvider } from "../app/drafts";
import { SessionContext } from "../app/session";
import { SchemaForm } from "../kit/SchemaForm";
import { AppShell } from "../app/AppShell";
import { AccessGate } from "../app/AccessGate";
import { CreatePage, ListPage, DetailPage } from "../kit/Resource";
import { ids, json, makeMe, makeSession, mockFetch, newQueryClient, plant, renderWith } from "./utils";
import { createMemoryRouter, Link, Route, RouterProvider, Routes } from "react-router-dom";

// The data router creates a Node Request during navigation. Its signal must come from the same runtime.
const utilModule = "node:util";
const { transferableAbortController } = await import(/* @vite-ignore */ utilModule) as {
  transferableAbortController: () => AbortController;
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Phase B navigation and list context", () => {
  it("shows the Dashboard label and layout icon in compact navigation", () => {
    mockFetch(() => json({ unread: 0, pending: 0 }));
    const me = makeMe({ role: "PLANT_HEAD", roles: ["PLANT_HEAD"], modules: ["home"], all_plants: true });
    renderWith(<AppShell />, { session: makeSession({ me }) });
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const nav = within(screen.getByRole("dialog", { name: "Main navigation" })).getByRole("navigation", { name: "Main" });
    const dashboard = within(nav).getByRole("link", { name: "Dashboard" });
    expect(dashboard).toHaveAttribute("href", "/");
    expect(dashboard.querySelector("svg")).toHaveClass("lucide-layout-dashboard");
    expect(document.querySelector('datalist#jump-pages option[value="Dashboard"]')).not.toBeNull();
  });

  it("returns keyboard focus to the menu trigger when the compact navigation closes", () => {
    mockFetch(() => json({ unread: 0, pending: 0 }));
    renderWith(<AppShell />);
    const trigger = screen.getByRole("button", { name: "Open menu" });
    trigger.focus();
    fireEvent.click(trigger);
    const nav = screen.getByRole("dialog", { name: "Main navigation" });
    const close = within(nav).getByRole("button", { name: "Close menu" });
    expect(close).toHaveFocus();
    fireEvent(nav, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "Main navigation" })).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("returns to the filtered original page from a document breadcrumb", async () => {
    const path = "/procurement/purchase-orders";
    mockFetch((request) => {
      if (request.path === "/api/v1" + path) return json({ items: [{ po_no: "PO-B1", po_id: ids.plantA }], total: 51 });
      if (request.path === "/api/v1" + path + "/" + ids.plantA) return json({ po_no: "PO-B1" });
    });
    renderWith(
      <Routes>
        <Route path={path} element={<ListPage title="Purchase orders" path={path} filters={["status"]}
          columns={[{ key: "po_no" }]} rowLink={(record) => path + "/" + record.po_id} />} />
        <Route path={path + "/:id"} element={<DetailPage path={path + "/{po_id}"} idParam="po_id"
          crumbs={[{ label: "Purchase orders", to: path }]} title={(record) => String(record.po_no)} />} />
      </Routes>,
      { path: path + "?status=APPROVED&offset=50", session: makeSession({ modules: ["procurement"] }) },
    );
    fireEvent.click(await screen.findByRole("link", { name: "PO-B1" }));
    const crumb = within(await screen.findByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Purchase orders" });
    expect(crumb).toHaveAttribute("href", path + "?status=APPROVED&offset=50");
  });

  it("clears query filters and resets pagination in one navigation", async () => {
    const path = "/procurement/purchase-orders";
    const http = mockFetch(() => json({ items: [], total: 0 }));
    renderWith(<ListPage title="Purchase orders" path={path} filters={["status"]} columns={[{ key: "po_no" }]} />,
      { path: path + "?status=APPROVED&offset=50", session: makeSession({ modules: ["procurement"] }) });
    await screen.findByText("Nothing found");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByLabelText("Status")).toHaveValue("");
    expect(http.calls[0].query.offset).toBe("50");
    await waitFor(() => expect(http.calls.at(-1)?.query).toMatchObject({ offset: "0" }));
    expect(http.calls.at(-1)?.query).not.toHaveProperty("status");
  });
});

describe("Phase B draft protection", () => {
  function openDraft(save: () => Promise<void>, withShell = false) {
    vi.stubGlobal("AbortController", transferableAbortController().constructor);
    const router = createMemoryRouter([{
      path: "*",
      element: <DraftProvider><Routes>
        <Route element={withShell ? <AppShell /> : undefined}>
          <Route path="/edit" element={<>
          <Link to="/list">Leave form</Link>
          <SchemaForm method="POST" path="/hr/leave-types" onSubmit={save}
            initial={{ name: "Special leave", code: "SPECIAL", annual_default_days: "1.25" }} />
        </>} />
          <Route path="/list" element={<h1>List</h1>} />
        </Route>
      </Routes></DraftProvider>,
    }], { initialEntries: ["/list", "/edit"], initialIndex: 1 });
    const session = makeSession();
    render(<QueryClientProvider client={newQueryClient()}>
      <SessionContext.Provider value={session}>
        <RouterProvider router={router} />
      </SessionContext.Provider>
    </QueryClientProvider>);
    return { router, session };
  }

  it("protects a dirty draft from route and tab exit, then permits discard", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockFetch();
    const { router } = openDraft(vi.fn());
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "My unsaved draft" } });
    const unload = new Event("beforeunload", { cancelable: true });
    expect(window.dispatchEvent(unload)).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Leave form" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(name).toHaveValue("My unsaved draft");

    confirm.mockReturnValue(true);
    await act(() => router.navigate(-1));
    expect(await screen.findByRole("heading", { name: "List" })).toBeVisible();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("changes the selected plant only after the user confirms discarding a draft", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockFetch(() => json({ unread: 0 }));
    const { session } = openDraft(vi.fn(), true);
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Still unsaved" } });
    const selector = screen.getByRole("combobox", { name: "Plant shown" });
    fireEvent.change(selector, { target: { value: ids.plantB } });
    expect(session.setPlantId).not.toHaveBeenCalled();
    expect(name).toHaveValue("Still unsaved");
    confirm.mockReturnValue(true);
    fireEvent.change(selector, { target: { value: ids.plantB } });
    expect(session.setPlantId).toHaveBeenCalledExactlyOnceWith(ids.plantB);
  });

  it("keeps a rejected save dirty and clears the guard after a successful retry", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mockFetch();
    const save = vi.fn().mockRejectedValueOnce(new Error("Save refused")).mockResolvedValueOnce(undefined);
    openDraft(save);
    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "My unsaved draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Save refused")).toBeVisible();
    expect(name).toHaveValue("My unsaved draft");
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true));
    fireEvent.click(screen.getByRole("link", { name: "Leave form" }));
    expect(await screen.findByRole("heading", { name: "List" })).toBeVisible();
    expect(confirm).not.toHaveBeenCalled();
    expect(save.mock.calls[1][0]).toMatchObject({ name: "My unsaved draft", annual_default_days: "1.25" });
  });
});

it("does not carry values from an all-plants draft into a newly selected plant", async () => {
  mockFetch(() => json({ items: [], total: 0 }));
  const session = makeSession({ plantId: null });
  const form = <SchemaForm method="POST" path="/org/departments" initial={{ code: "OLD" }} onSubmit={vi.fn()} />;
  const tree = (current: typeof session) => <SessionContext.Provider value={current}>{form}</SessionContext.Provider>;
  const view = renderWith(tree(session));
  const name = await screen.findByRole("textbox", { name: "Name" });
  fireEvent.change(name, { target: { value: "Old plant draft" } });
  view.rerender(tree(makeSession({ plantId: ids.plantB, scopeVersion: 1 })));
  await waitFor(() => expect(name).toHaveValue(""));
  expect(screen.getByRole("textbox", { name: "Code" })).toHaveValue("");
});

it("preserves the originating list from Create through Save to the new record", async () => {
  const listPath = "/masters/departments";
  const path = "/org/departments";
  const http = mockFetch((request) => {
    if (request.method === "POST" && request.path === "/api/v1" + path) return json({ department_id: ids.user });
    if (request.path === "/api/v1" + path + "/" + ids.user) return json({ name: "Test department" });
    return json({ items: [], total: 0 });
  });
  renderWith(
    <Routes>
      <Route path={listPath} element={<ListPage title="Departments" path={path} filters={["q"]} columns={[{ key: "name" }]}
        create={{ to: listPath + "/new", label: "New department" }} />} />
      <Route path={listPath + "/new"} element={<CreatePage path={path} title="New department"
        crumbs={[{ label: "Departments", to: listPath }]} initial={{ code: "TD", name: "Test department" }}
        then={(r) => listPath + "/" + r.department_id} />} />
      <Route path={listPath + "/:id"} element={<DetailPage path={path + "/{department_id}"} idParam="department_id"
        title={(r) => String(r.name)} crumbs={[{ label: "Departments", to: listPath }]} />} />
    </Routes>,
    { path: listPath + "?q=Press&offset=50", session: makeSession({ permissions: ["org.manage"] }) },
  );
  fireEvent.click(screen.getByRole("link", { name: "New department" }));
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  const crumb = within(await screen.findByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Departments" });
  await screen.findByRole("heading", { name: "Test department" });
  expect(screen.getByRole("link", { name: "Departments" })).toHaveAttribute("href", listPath + "?q=Press&offset=50");
  expect(crumb).toHaveAttribute("href", listPath + "?q=Press&offset=50");
  expect(http.writes()).toHaveLength(1);
});

it.each([
  ["/api/v1/me", ["me"], /Could not refresh your access/],
  ["/api/v1/org/units", ["plants", "active", makeMe().user_id], /Could not refresh your plants/],
] as const)("retains the open form after a background error from %s", async (path, key, message) => {
  let fail = false;
  mockFetch((req) => {
    if (fail && req.path === path) return json({ detail: "Temporarily unavailable" }, 503);
    if (req.path === "/api/v1/me") return json(makeMe());
    if (req.path === "/api/v1/org/units") return json({ items: [plant(ids.plantA, "PA")], total: 1 });
  });
  const client = newQueryClient();
  renderWith(<Routes>
    <Route element={<AccessGate />}>
      <Route index element={<SchemaForm method="POST" path="/hr/leave-types" onSubmit={vi.fn()} />} />
    </Route>
  </Routes>, { client });
  const field = await screen.findByRole("textbox", { name: "Name" });
  fireEvent.change(field, { target: { value: "Draft stays here" } });
  fail = true;
  await act(() => client.refetchQueries({ queryKey: key, exact: true }));
  expect(await screen.findByText(message)).toBeVisible();
  expect(field).toHaveValue("Draft stays here");
  expect(field).toBeVisible();
});

it.each(["new user", "narrower plant access"])("drops protected cached data before mounting with %s", async (change) => {
  const first = makeMe({ all_plants: false, unit_ids: [ids.plantA, ids.plantB] });
  const updated = makeMe({ ...first, user_id: change === "new user" ? "other-user" : first.user_id,
    unit_ids: change === "new user" ? first.unit_ids : [ids.plantB] });
  let viewer = first;
  let deliver: ((value: Response) => void) | undefined;
  const path = "/api/v1/org/stores";
  const http = mockFetch((req) => {
    if (req.path === "/api/v1/me") return json(viewer);
    if (req.path === "/api/v1/org/units") return json({ items: [plant(ids.plantA, "PA"), plant(ids.plantB, "PB")], total: 2 });
    if (req.path === path) return viewer === first ? json({ items: [{ code: "Previous scope store" }], total: 1 })
      : new Promise<Response>((resolve) => { deliver = resolve; });
  });
  const client = newQueryClient();
  renderWith(<Routes><Route element={<AccessGate />}><Route index element={<ListPage title="Stores" path="/org/stores"
    plantParam={false} columns={[{ key: "code" }]} />} /></Route></Routes>, { client });
  expect(await screen.findByText("Previous scope store")).toBeVisible();
  viewer = updated;
  await act(() => client.refetchQueries({ queryKey: ["me"], exact: true }));
  await waitFor(() => expect(deliver).toBeDefined());
  expect(screen.queryByText("Previous scope store")).toBeNull();
  await act(async () => { deliver?.(json({ items: [{ code: "Current scope store" }], total: 1 })); });
  expect(await screen.findByText("Current scope store")).toBeVisible();
  expect(http.calls.filter((req) => req.path === path)).toHaveLength(2);
});
