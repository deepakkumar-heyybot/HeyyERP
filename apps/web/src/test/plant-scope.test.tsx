import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { plantKey, type Me, type Plant } from "../app/session";
import { ToastProvider } from "../components/ui";
import { ids, json, makeMe, mockFetch, newQueryClient, plant } from "./utils";

const plantA = { ...plant(ids.plantA, "PA"), name: "Rubber Moulding" };
const plantB = { ...plant(ids.plantB, "PB"), name: "Metal Inserts" };
const plantC = { ...plant("00000000-0000-4000-8000-00000000000c", "PC"), name: "Finishing" };
const plants = [plantA, plantB, plantC];
const userId = "plant-scope-test-user";
const savedPlant = plantKey(userId);
const independentLabel = "Plant selection does not apply";
const dashboardReads = [
  "/api/v1/approvals/count",
  "/api/v1/approvals",
  "/api/v1/procurement/purchase-orders/late-lines",
  "/api/v1/inventory/expiring",
];

function plantPage(items: Plant[]) {
  return json({ items, total: items.length, limit: 200, offset: 0 });
}

function openApp({ profile = {}, units = () => plantPage(plants), path = "/" }: {
  profile?: Partial<Me>;
  units?: (offset: number) => Response;
  path?: string;
} = {}) {
  const me = makeMe({
    user_id: userId, role: "PLANT_HEAD", roles: ["PLANT_HEAD"],
    display_name: "Fixture Plant Head", modules: ["home"], ...profile,
  });
  const http = mockFetch((req) => {
    if (req.method !== "GET") return;
    switch (req.path) {
      case "/api/v1/me": return json(me);
      case "/api/v1/org/units": return units(Number(req.query.offset ?? 0));
      case "/api/v1/notifications/count": return json({ unread: 0 });
      case "/api/v1/approvals/count": return json({ pending: 0, overdue: 0 });
      case "/api/v1/approvals": return json({ items: [], total: 0, limit: 5, offset: 0 });
      case "/api/v1/quality/queue":
      case "/api/v1/inventory/reorder":
      case "/api/v1/inventory/expiring":
      case "/api/v1/manufacturing/wip":
      case "/api/v1/procurement/purchase-orders/late-lines": return json([]);
      case "/api/v1/hr/me": return json(null);
    }
  });
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider><App /></ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { requestsFor: (path: string) => http.calls.filter((req) => req.path === path) };
}

const topBar = () => within(screen.getByRole("banner"));
const plantSelector = () => screen.findByRole("combobox", { name: "Plant shown" });

afterEach(() => {
  cleanup();
  localStorage.removeItem(savedPlant);
  vi.unstubAllGlobals();
});

describe("Plant scope in the top bar and Home", () => {
  it("shows All plants and offers every active plant for an all-plant account", async () => {
    const app = openApp({ profile: { all_plants: true, unit_ids: [] } });
    const select = await plantSelector();
    expect(select).toHaveDisplayValue("All plants");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "All plants", "PA · Rubber Moulding", "PB · Metal Inserts", "PC · Finishing",
    ]);
    expect(await screen.findByText(/Plant Head · All plants ·/, {}, { timeout: 4000 })).toBeVisible();
    expect(app.requestsFor("/api/v1/org/units")[0]?.query).toEqual({ active: "true", limit: "200" });
  });

  it("shows only assigned plants and updates the Home label when the selection changes", async () => {
    openApp({ profile: { unit_ids: [ids.plantA, ids.plantB] } });
    const select = await plantSelector();
    expect(select).toHaveDisplayValue("All my assigned plants");
    expect(within(select).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "All my assigned plants", "PA · Rubber Moulding", "PB · Metal Inserts",
    ]);
    expect(await screen.findByText(/Plant Head · All my assigned plants ·/, {}, { timeout: 4000 })).toBeVisible();

    fireEvent.change(select, { target: { value: ids.plantB } });
    expect(select).toHaveDisplayValue("PB · Metal Inserts");
    expect(screen.getByText(/Plant Head · PB · Metal Inserts ·/)).toBeVisible();
    expect(localStorage.getItem(savedPlant)).toBe(ids.plantB);
  });

  it("shows the single assigned plant for an Operator without offering a wider selection", async () => {
    openApp({
      profile: { role: "OPERATOR", roles: ["OPERATOR"], modules: ["manufacturing"], unit_ids: [ids.plantA] },
      path: "/my/leave",
    });
    expect(await screen.findByRole("heading", { name: "My leave" })).toBeVisible();
    expect(topBar().getByText("PA · Rubber Moulding")).toBeVisible();
    expect(topBar().queryByRole("combobox", { name: "Plant shown" })).not.toBeInTheDocument();
  });

  it.each([
    { description: "a restricted account with no matching active units", allPlants: false, items: [plantC] },
    { description: "an all-plant account with an empty active list", allPlants: true, items: [] },
  ])("shows No active plants available for $description", async ({ allPlants, items }) => {
    openApp({ profile: { all_plants: allPlants }, units: () => plantPage(items) });
    expect(await screen.findByText(/Plant Head · No active plants available ·/, {}, { timeout: 4000 })).toBeVisible();
    expect(topBar().getByText("No active plants available")).toBeVisible();
    expect(topBar().queryByRole("combobox", { name: "Plant shown" })).not.toBeInTheDocument();
    expect(screen.queryByText(/all your plants|all my plants/i)).not.toBeInTheDocument();
  });

  it("clears a saved plant outside the user's current assignments before fetching scoped data", async () => {
    localStorage.setItem(savedPlant, plantC.unit_id);
    const app = openApp({ profile: { modules: ["home", "inventory"] } });
    const select = await plantSelector();
    expect(select).toHaveDisplayValue("All my assigned plants");
    expect(within(select).queryByRole("option", { name: "PC · Finishing" })).not.toBeInTheDocument();
    expect(localStorage.getItem(savedPlant)).toBeNull();
    await waitFor(() => {
      expect(app.requestsFor("/api/v1/inventory/reorder").map((req) => req.query)).toEqual([{}]);
    });
  });

  it("shows a plant-list error rather than an empty scope and recovers on retry", async () => {
    let available = false;
    const app = openApp({ units: () => available ? plantPage(plants) : json({ detail: "Plant list unavailable" }, 503) });
    const error = await screen.findByRole("alert");
    expect(within(error).getByText("Your plants could not be loaded")).toBeVisible();
    expect(screen.queryByText(/No active plants available/)).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Plant shown" })).not.toBeInTheDocument();

    available = true;
    fireEvent.click(within(error).getByRole("button", { name: "Try again" }));
    expect(await plantSelector()).toHaveDisplayValue("All my assigned plants");
    expect(app.requestsFor("/api/v1/org/units")).toHaveLength(2);
  });

  it("keeps existing unit_id filters and labels dashboard cards outside the plant selection", async () => {
    const app = openApp({ profile: { modules: ["home", "approvals", "quality", "procurement", "inventory", "manufacturing"] } });
    const select = await plantSelector();
    const scopedPaths = ["/api/v1/inventory/reorder", "/api/v1/manufacturing/wip"];
    await waitFor(() => {
      for (const path of scopedPaths) expect(app.requestsFor(path).map((req) => req.query)).toEqual([{}]);
      for (const path of [...dashboardReads, "/api/v1/quality/queue"]) expect(app.requestsFor(path)).toHaveLength(1);
    });
    expect(screen.queryByText(independentLabel)).not.toBeInTheDocument();

    fireEvent.change(select, { target: { value: ids.plantB } });
    expect(screen.getByText(/Plant Head · PB · Metal Inserts ·/)).toBeVisible();
    const notes = screen.getAllByText(independentLabel);
    expect(notes).toHaveLength(5);
    for (const label of ["Waiting for your approval", "Late supplier deliveries"]) {
      const card = screen.getByRole("link", { name: new RegExp(`^${label}`) });
      expect(within(card).getByText(independentLabel)).toBeVisible();
    }
    const qa = screen.getByRole("link", { name: /^QA queue/ });
    expect(within(qa).getByText("Filtered to the selected plant on this dashboard")).toBeVisible();
    await waitFor(() => {
      for (const path of scopedPaths) {
        expect(app.requestsFor(path).map((req) => req.query)).toEqual([{}, { unit_id: ids.plantB }]);
      }
    });
    for (const path of [...dashboardReads, "/api/v1/quality/queue"]) {
      const calls = app.requestsFor(path);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.query).not.toHaveProperty("unit_id");
    }
  });
});

it("validates a saved plant found on the next page of the plant catalog", async () => {
  localStorage.setItem(savedPlant, plantC.unit_id);
  const app = openApp({ profile: { all_plants: true }, units: (offset) => offset === 0
    ? json({ items: [plantA, plantB], total: 3, limit: 2, offset: 0 })
    : json({ items: [plantC], total: 3, limit: 2, offset: 2 }) });
  expect(await plantSelector()).toHaveDisplayValue("PC · Finishing");
  expect(app.requestsFor("/api/v1/org/units").map(({ query }) => query.offset)).toEqual([undefined, "2"]);
});
