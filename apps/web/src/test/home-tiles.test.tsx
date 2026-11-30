import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Schemas } from "../api/client";
import { HomePage } from "../pages/Home";
import { ids, json, makeMe, makeSession, mockFetch, renderWith } from "./utils";

const qaRow: Schemas["QueueRow"] = {
  subject_type: "GRN_LINE", subject_id: "00000000-0000-4000-8000-0000000000a1",
  reference: "GRN-TEST", item_code: "TEST-RM", quantity: "2", stage: null,
  waiting_since: "2026-11-24T10:00:00Z", unit_id: ids.plantA, inspected: false,
};

const lateRow: Schemas["LateLine"] = {
  po_id: "00000000-0000-4000-8000-0000000000a2", po_no: "PO-TEST",
  vendor_code: "TEST-VENDOR", vendor_name: "Fixture Vendor", item_code: "TEST-RM",
  due_date: "2026-11-21", days_late: 3, pending_qty: "8",
};

const reorderRow: Schemas["ReorderRow"] = {
  unit_id: ids.plantA, unit_code: "PA", item_id: "00000000-0000-4000-8000-0000000000a3",
  item_code: "TEST-RM", item_name: "Fixture Material", available: "2",
  reorder_point: "8", suggested_qty: "6",
};

const tiles = [
  { label: "Waiting for your approval", module: "approvals", path: "/api/v1/approvals/count",
    empty: { pending: 0, overdue: 0 }, filled: { pending: 1, overdue: 1 },
    emptyNote: "None overdue", filledNote: "1 past their SLA" },
  { label: "QA queue", module: "quality", path: "/api/v1/quality/queue",
    empty: [], filled: [qaRow], emptyNote: "Nothing waiting", filledNote: "1 GRN lots" },
  { label: "Late supplier deliveries", module: "procurement", path: "/api/v1/procurement/purchase-orders/late-lines",
    empty: [], filled: [lateRow], emptyNote: "All on time", filledNote: "across 1 purchase order" },
  { label: "Items below reorder point", module: "inventory", path: "/api/v1/inventory/reorder",
    empty: [], filled: [reorderRow], emptyNote: "Stock is above every reorder point" },
];

type TileFixture = typeof tiles[number];

function openHome(load: (tile: TileFixture) => Response | Promise<Response>, modules = tiles.map(({ module }) => module)) {
  const http = mockFetch((req) => {
    if (req.method !== "GET") return;
    const tile = tiles.find(({ path }) => path === req.path);
    if (tile) return load(tile);
    if (req.path === "/api/v1/approvals") return json({ items: [], total: 0, limit: 5, offset: 0 });
    if (req.path === "/api/v1/inventory/expiring") return json([]);
  });
  const me = makeMe({ role: "PLANT_HEAD", roles: ["PLANT_HEAD"], modules });
  const app = renderWith(<HomePage />, { session: makeSession({ me }) });
  return { ...app, requestCount: (path: string) => http.calls.filter((req) => req.path === path).length };
}

const tile = (label: string) => within(screen.getByRole("link", { name: new RegExp(`^${label}`) }));
const retry = (label: string) => screen.getByRole("button", { name: `Retry ${label}` });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Home summary tiles", () => {
  it("shows loading without a zero or empty explanation while each response is pending", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const app = openHome(async (fixture) => { await pending; return json(fixture.empty); });
    try {
      await waitFor(() => { for (const { path } of tiles) expect(app.requestCount(path)).toBe(1); });
      for (const { label, emptyNote } of tiles) {
        expect(tile(label).getByRole("status", { name: "Loading" })).toBeVisible();
        expect(tile(label).queryByText("0", { exact: true })).not.toBeInTheDocument();
        expect(tile(label).queryByText(emptyNote)).not.toBeInTheDocument();
      }
    } finally {
      release();
    }
    await waitFor(() => { for (const { label } of tiles) expect(tile(label).getByText("0", { exact: true })).toBeVisible(); });
  });

  it.each([403, 500, "network"])("shows a retry instead of reassuring data for %s errors", async (failure) => {
    openHome(() => {
      if (typeof failure === "string") throw new TypeError("Failed to fetch");
      return json({ detail: "Fixture request failed" }, failure);
    });
    await waitFor(() => {
      for (const { label, emptyNote } of tiles) {
        expect(tile(label).getByText("Could not load")).toBeVisible();
        expect(tile(label).queryByText("0", { exact: true })).not.toBeInTheDocument();
        expect(tile(label).queryByText(emptyNote)).not.toBeInTheDocument();
        expect(retry(label)).toBeEnabled();
      }
    });
  });

  it("shows confirmed zeros and the relevant empty messages on successful empty responses", async () => {
    openHome((fixture) => json(fixture.empty));
    await waitFor(() => {
      for (const { label, emptyNote } of tiles) {
        expect(tile(label).getByText("0", { exact: true })).toBeVisible();
        expect(tile(label).getByText(emptyNote)).toBeVisible();
        expect(tile(label).queryByText("Could not load")).not.toBeInTheDocument();
      }
    });
  });

  it("shows current counts and details on successful populated responses", async () => {
    openHome((fixture) => json(fixture.filled));
    await waitFor(() => {
      for (const { label, emptyNote, filledNote } of tiles) {
        expect(tile(label).getByText("1", { exact: true })).toBeVisible();
        expect(tile(label).queryByText(emptyNote)).not.toBeInTheDocument();
        if (filledNote) expect(tile(label).getByText(filledNote)).toBeVisible();
      }
    });
  });

  it.each(tiles)("retries $label with a fresh request and updates only that tile", async (failedTile) => {
    let healthy = false;
    const app = openHome((fixture) => fixture.path === failedTile.path
      ? healthy ? json(fixture.filled) : json({ detail: "Unavailable" }, 500)
      : json(fixture.empty));
    const button = await screen.findByRole("button", { name: `Retry ${failedTile.label}` });
    healthy = true;
    fireEvent.click(button);

    expect(await tile(failedTile.label).findByText("1", { exact: true })).toBeVisible();
    expect(tile(failedTile.label).queryByText("Could not load")).not.toBeInTheDocument();
    for (const fixture of tiles) {
      expect(app.requestCount(fixture.path)).toBe(fixture.path === failedTile.path ? 2 : 1);
    }
  });

  it("labels a failed refresh explicitly instead of showing cached counts as current", async () => {
    let healthy = true;
    const app = openHome((fixture) => healthy ? json(fixture.filled) : json({ detail: "Refresh failed" }, 500));
    await waitFor(() => { for (const { label } of tiles) expect(tile(label).getByText("1", { exact: true })).toBeVisible(); });

    healthy = false;
    await act(async () => { await app.client.refetchQueries(); });
    await waitFor(() => {
      for (const { label, filledNote } of tiles) {
        expect(tile(label).getByText("Could not load")).toBeVisible();
        expect(tile(label).getByText("Latest refresh failed.")).toBeVisible();
        expect(tile(label).queryByText("1", { exact: true })).not.toBeInTheDocument();
        if (filledNote) expect(tile(label).queryByText(filledNote)).not.toBeInTheDocument();
        expect(retry(label)).toBeEnabled();
      }
    });
  });

  it.each(tiles)("keeps $label hidden and makes no request without its module", async (denied) => {
    const allowed = tiles.filter(({ module }) => module !== denied.module);
    const app = openHome((fixture) => json(fixture.empty), allowed.map(({ module }) => module));
    await waitFor(() => { for (const { label } of allowed) expect(tile(label).getByText("0", { exact: true })).toBeVisible(); });
    expect(screen.queryByRole("link", { name: new RegExp(`^${denied.label}`) })).not.toBeInTheDocument();
    expect(app.requestCount(denied.path)).toBe(0);
  });
});
