import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { DraftProvider } from "../app/drafts";
import { SessionContext } from "../app/session";
import { ToastProvider } from "../components/ui";
import { InventoryModule } from "../modules/inventory";
import { ManufacturingModule } from "../modules/manufacturing";
import { ids, json, makeSession, mockFetch, newQueryClient, on, renderWith } from "./utils";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const countPath = "/api/v1/inventory/counts/count-1";
const count: { count_id: string; count_no: string; status: string; store_code: string; lines: {
  count_line_id: string; item_code: string; lot_no: string; system_qty: string; counted_qty: string | null; variance: string | null;
}[] } = {
  count_id: "count-1", count_no: "COUNT-1", status: "DRAFT", store_code: "RM",
  lines: [
    { count_line_id: "line-1", item_code: "ITEM-1", lot_no: "LOT-1", system_qty: "3.125", counted_qty: null, variance: null },
    { count_line_id: "line-2", item_code: "ITEM-2", lot_no: "LOT-2", system_qty: "4.125", counted_qty: "4.125", variance: "0.000" },
    { count_line_id: "line-3", item_code: "ITEM-3", lot_no: "LOT-3", system_qty: "6.250", counted_qty: null, variance: null },
  ],
};

function openCount() {
  const client = newQueryClient();
  const router = createMemoryRouter([{
    path: "/inventory/*",
    element: <DraftProvider><InventoryModule /></DraftProvider>,
  }], { initialEntries: ["/inventory/counts/count-1"] });
  render(<QueryClientProvider client={client}>
    <SessionContext.Provider value={makeSession({ modules: ["inventory"], permissions: ["inv.count"] })}>
      <ToastProvider><RouterProvider router={router} /></ToastProvider>
    </SessionContext.Provider>
  </QueryClientProvider>);
  return router;
}

it("saves only edited count rows across search, preserves a rejected draft, and submits only fully saved counts", async () => {
  let loaded = count;
  let attempts = 0;
  const http = mockFetch(
    on("GET", countPath, () => json(loaded)),
    on("PUT", countPath + "/lines", (req) => {
      if (attempts++ === 0) return json({ detail: "Try saving these quantities again" }, 503);
      const body = req.body as { lines: { count_line_id: string; counted_qty: string }[] };
      loaded = { ...loaded, lines: loaded.lines.map((line) => ({
        ...line, counted_qty: body.lines.find((edit) => edit.count_line_id === line.count_line_id)?.counted_qty ?? line.counted_qty,
      })) };
      return json(loaded);
    }),
    on("POST", countPath + "/submit", () => json({ ...loaded, status: "PENDING_APPROVAL" })),
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const router = openCount();
  const first = await screen.findByRole("textbox", { name: "Counted quantity for ITEM-1, LOT-1" });
  const submit = screen.getByRole("button", { name: "Submit" });
  expect(first).toHaveValue("");
  expect(submit).toBeDisabled();
  fireEvent.change(first, { target: { value: "1000000000.001" } });
  expect(screen.getByRole("button", { name: "Save counts" })).toBeDisabled();
  fireEvent.change(first, { target: { value: "1.0001" } });
  expect(screen.getByRole("button", { name: "Save counts" })).toBeDisabled();
  fireEvent.change(first, { target: { value: "0" } });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByRole("searchbox", { name: "Find item or lot" }), { target: { value: "lot-2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save counts" }));
  expect(await screen.findByText("Try saving these quantities again")).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Counts" }));
  await waitFor(() => expect(confirm).toHaveBeenCalledWith("Discard your unsaved changes?"));
  expect(router.state.location.pathname).toBe("/inventory/counts/count-1");
  fireEvent.change(screen.getByRole("searchbox", { name: "Find item or lot" }), { target: { value: "" } });
  expect(screen.getByRole("textbox", { name: "Counted quantity for ITEM-1, LOT-1" })).toHaveValue("0");
  fireEvent.click(screen.getByRole("button", { name: "Save counts" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Save counts" })).toBeDisabled());
  expect(http.writes().map(({ body }) => body)).toEqual(Array(2).fill({ lines: [{ count_line_id: "line-1", counted_qty: "0" }] }));
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox", { name: "Counted quantity for ITEM-3, LOT-3" }), { target: { value: "0.125" } });
  fireEvent.click(screen.getByRole("button", { name: "Save counts" }));
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Submit" }));
  expect(await screen.findByRole("heading", { name: /COUNT-1.*Pending approval/ })).toBeVisible();
  expect(http.writes().slice(2).map(({ path, body }) => ({ path, body }))).toEqual([
    { path: countPath + "/lines", body: { lines: [{ count_line_id: "line-3", counted_qty: "0.125" }] } },
    { path: countPath + "/submit", body: undefined },
  ]);
});

const shiftRoot = "/api/v1/manufacturing";
const shiftDate = "2026-11-17";
const machine = { machine_id: "machine-1", unit_id: ids.plantA, code: "PRESS-1", name: "Press", active: true };
const mould = { mould_id: "mould-1", unit_id: ids.plantA, code: "MOULD-1", active: true };
const page = (items: unknown[]) => json({ items, total: items.length, offset: 0, limit: 50 });

it("prefills a missing shift and records a plant-scoped entry against any supported work-order state", async () => {
  let attempts = 0;
  const http = mockFetch(
    on("GET", shiftRoot + "/shift-entries", () => page([])),
    on("GET", shiftRoot + "/shift-entries/missing", () => json([
      { unit_id: ids.plantA, machine_id: machine.machine_id, machine_code: machine.code, work_date: shiftDate, shift_code: "B" },
      { unit_id: ids.plantB, machine_id: "foreign", machine_code: "FOREIGN", work_date: shiftDate, shift_code: "B" },
    ])),
    on("GET", shiftRoot + "/machines", () => page([machine, { ...machine, machine_id: "foreign", code: "FOREIGN", unit_id: ids.plantB }])),
    on("GET", shiftRoot + "/machines/machine-1", () => json(machine)),
    on("GET", shiftRoot + "/moulds", () => page([mould])),
    on("GET", shiftRoot + "/work-orders", (req) => page([
      { work_order_id: "order-" + req.query.status, unit_id: ids.plantA, work_order_no: "WO-" + req.query.status, item_code: "ITEM-1", status: req.query.status },
    ])),
    on("POST", shiftRoot + "/shift-entries", () => attempts++ === 0
      ? json({ detail: "This machine already has an entry for that shift and work order" }, 409)
      : json({ shift_entry_id: "entry-1" }, 201)),
  );
  renderWith(<ManufacturingModule />, {
    path: `/manufacturing/shift-entries?work_date=${shiftDate}&shift_code=B`, route: "/manufacturing/*",
    session: makeSession({ modules: ["manufacturing"], permissions: ["mfg.entry"] }),
  });
  fireEvent.click(await screen.findByRole("link", { name: "Record shift for PRESS-1" }));
  expect(screen.getByLabelText("Work date")).toHaveValue(shiftDate);
  expect(screen.getByLabelText("Shift", { selector: "select" })).toHaveValue("B");
  await waitFor(() => expect(screen.getByLabelText("Machine", { selector: "select" })).toHaveValue(machine.machine_id));
  expect(screen.queryByRole("option", { name: /FOREIGN/ })).toBeNull();
  const status = screen.getByLabelText("Work order status", { selector: "select" });
  for (const value of ["RELEASED", "IN_PROGRESS", "COMPLETED"]) {
    fireEvent.change(status, { target: { value } });
    expect(await screen.findByRole("option", { name: new RegExp("WO-" + value) })).toBeInTheDocument();
  }
  fireEvent.change(screen.getByLabelText("Work order", { selector: "select" }), { target: { value: "order-COMPLETED" } });
  fireEvent.change(screen.getByLabelText(/^Good quantity/, { selector: "input" }), { target: { value: "0.000" } });
  fireEvent.click(screen.getByRole("button", { name: "Add downtime" }));
  fireEvent.change(screen.getByLabelText("Downtime reason 1"), { target: { value: "Maintenance" } });
  fireEvent.change(screen.getByLabelText("Minutes 1"), { target: { value: "480" } });
  fireEvent.click(screen.getByRole("button", { name: "Add downtime" }));
  fireEvent.change(screen.getByLabelText("Downtime reason 2"), { target: { value: "Set-up" } });
  fireEvent.change(screen.getByLabelText("Minutes 2"), { target: { value: "1" } });
  fireEvent.click(screen.getByRole("button", { name: "Record shift" }));
  expect(screen.getByText(/Downtime cannot exceed 480 minutes/)).toBeVisible();
  expect(http.writes()).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Remove downtime 2" }));
  fireEvent.click(screen.getByRole("button", { name: "Add mould and shots" }));
  await screen.findByRole("option", { name: "MOULD-1" });
  fireEvent.change(screen.getByLabelText("Mould", { selector: "select" }), { target: { value: mould.mould_id } });
  fireEvent.click(screen.getByRole("button", { name: "Record shift" }));
  expect(screen.getByText(/Enter mould and shots together/)).toBeVisible();
  expect(http.writes()).toEqual([]);
  fireEvent.change(screen.getByLabelText("Shots", { selector: "input" }), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("button", { name: "Record shift" }));
  expect(await screen.findByText(/already has an entry/)).toBeVisible();
  expect(screen.getByLabelText("Minutes 1")).toHaveValue("480");
  fireEvent.click(screen.getByRole("button", { name: "Record shift" }));
  expect(await screen.findByRole("link", { name: "Record shift for PRESS-1" })).toBeVisible();
  expect(http.writes().map(({ body }) => body)).toEqual(Array(2).fill({
    work_date: shiftDate, shift_code: "B", work_order_id: "order-COMPLETED", machine_id: "machine-1",
    good_qty: "0.000", rejects: [], downtime: [{ reason: "Maintenance", minutes: 480 }], mould_id: "mould-1", shots: 7,
  }));
  expect(http.calls.filter((r) => ["/machines", "/moulds", "/work-orders"].some((p) => r.path === shiftRoot + p))
    .every((r) => r.query.unit_id === ids.plantA)).toBe(true);
  expect(http.calls.find((r) => r.path.endsWith("/missing"))?.query).toEqual({ work_date: shiftDate, shift_code: "B" });
  await waitFor(() => expect(http.calls.find((r) => r.method === "GET" && r.path.endsWith("/shift-entries"))?.query)
    .toEqual({ offset: "0", limit: "50" }));
});

it("identifies capped statuses and avoids a definitive empty result when the plant has no lots in the returned pages", async () => {
  const http = mockFetch(on("GET", shiftRoot + "/lots", ({ query }) => {
    const items = query.status === "HOLD" ? Array.from({ length: 200 }, () => ({ unit_id: ids.plantB })) : [];
    return json({ items, total: items.length ? 2001 : 0, limit: 200, offset: Number(query.offset) });
  }));
  renderWith(<ManufacturingModule />, { path: "/manufacturing/board", route: "/manufacturing/*",
    session: makeSession({ modules: ["manufacturing", "routes"] }) });
  expect(await screen.findByText(/2,000 lots per status.*Hold/i)).toBeVisible();
  expect(screen.getByText("No lots from this plant in the loaded results")).toBeVisible();
  expect(http.calls.filter((r) => r.query.status === "HOLD")).toHaveLength(10);
  expect(http.calls.every((r) => r.path === shiftRoot + "/lots" && !("unit_id" in r.query))).toBe(true);
});

it("reads only the selected route, retaining the board's visible lots and QA gates when its sequence cannot load", async () => {
  const http = mockFetch(
    on("GET", shiftRoot + "/lots", ({ query }) => page(query.status === "IN_PROCESS" ? [
      { prod_lot_id: "lot-a", unit_id: ids.plantA, route_code: "R-A", stage_code: "QA", stage_name: "Final QA", is_qa_gate: true,
        stage_is_end: false, status: "IN_PROCESS", lot_no: "LOT-A", item_code: "ITEM-A", quantity: "1.500" },
      { prod_lot_id: "lot-b", unit_id: ids.plantB, route_code: "R-B", stage_code: "PACKING", stage_name: "Packing",
        status: "IN_PROCESS", lot_no: "LOT-B", item_code: "ITEM-B", quantity: "1.500" },
    ] : [])),
    on("GET", "/api/v1/product/routes/by-code/R-A", () => json({ detail: "Route unavailable" }, 503)),
  );
  renderWith(<ManufacturingModule />, { path: "/manufacturing/board", route: "/manufacturing/*",
    session: makeSession({ modules: ["manufacturing"], permissions: ["route.move"] }) });
  expect(await screen.findByText(/Route sequence unavailable/)).toBeVisible();
  expect(screen.getByRole("link", { name: "LOT-A" })).toBeVisible();
  expect(screen.getByText("QA gate")).toBeVisible();
  expect(screen.queryByRole("link", { name: "LOT-B" })).toBeNull();
  expect(screen.queryByRole("button", { name: /QA release/ })).toBeNull();
  expect(http.calls.filter((r) => r.path.startsWith("/api/v1/product/routes")).map((r) => r.path))
    .toEqual(["/api/v1/product/routes/by-code/R-A"]);
});

it("offers receivable PO handoffs to permitted receiving staff without loading a PO detail eagerly", async () => {
  const http = mockFetch(on("GET", "/api/v1/inventory/grns", () => page([])));
  renderWith(<InventoryModule />, { path: "/inventory/grns?po_id=po-1", route: "/inventory/*",
    session: makeSession({ modules: ["inventory", "procurement"], permissions: ["grn.post"] }) });
  expect(await screen.findByRole("link", { name: "Open purchase orders" })).toHaveAttribute("href", "/procurement/purchase-orders?status=OPEN");
  expect(screen.getByRole("link", { name: "Partially received purchase orders" })).toHaveAttribute("href", "/procurement/purchase-orders?status=PARTIALLY_RECEIVED");
  expect(screen.getByRole("link", { name: "Open selected purchase order" })).toHaveAttribute("href", "/procurement/purchase-orders/po-1");
  expect(http.calls.some((r) => r.path.startsWith("/api/v1/procurement/purchase-orders/"))).toBe(false);
});

it("uses the selected plant for ready compound stock and labels its scope", async () => {
  const path = shiftRoot + "/compounds/compound-1";
  const http = mockFetch(
    on("GET", path, () => json({ compound_id: "compound-1", code: "CMP-1", name: "Compound", recipe: [], active: true })),
    on("GET", path + "/available", () => json({ ready_kg: "4.125", batches: [] })),
  );
  renderWith(<ManufacturingModule />, { path: "/manufacturing/compounds/compound-1", route: "/manufacturing/*",
    session: makeSession({ modules: ["manufacturing"] }) });
  expect(await screen.findByText("4.125 kg")).toBeVisible();
  expect(screen.getByText(/Ready stock for PA/)).toBeVisible();
  expect(http.calls.find((r) => r.path.endsWith("/available"))?.query).toEqual({ unit_id: ids.plantA });
});

it("distinguishes waiting, accepted, partial and rejected GRN lines using recorded quantities", async () => {
  const detail = { grn_id: "grn-1", grn_no: "GRN-1", po_no: "PO-1", vendor_code: "V-1", lines: [
    { grn_line_id: "waiting", item_code: "ITEM-1", lot_no: "L-1", received_qty: "2.125", accepted_qty: "0.000", rejected_qty: "0.000", inspected: false },
    { grn_line_id: "accepted", item_code: "ITEM-2", lot_no: "L-2", received_qty: "2.125", accepted_qty: "2.125", rejected_qty: "0.000", inspected: true },
    { grn_line_id: "partial", item_code: "ITEM-3", lot_no: "L-3", received_qty: "2.125", accepted_qty: "2.005", rejected_qty: "0.120", inspected: true },
    { grn_line_id: "rejected", item_code: "ITEM-4", lot_no: "L-4", received_qty: "2.125", accepted_qty: "0.000", rejected_qty: "2.125", inspected: true },
  ] };
  mockFetch(on("GET", "/api/v1/inventory/grns/grn-1", () => json(detail)));
  renderWith(<InventoryModule />, {
    path: "/inventory/grns/grn-1", route: "/inventory/*",
    session: makeSession({ modules: ["inventory"] }),
  });
  const table = await screen.findByRole("table", { name: "Incoming quality" });
  for (const text of ["Awaiting QA", "Accepted", "Partially accepted", "Rejected", "2.005", "0.120"]) {
    expect(within(table).getByText(text)).toBeVisible();
  }
  expect(within(table).queryByRole("button", { name: "QA release" })).toBeNull();
});

it("offers an inter-unit invoice drill only for cross-plant transfers that have left the source", async () => {
  const transfer = {
    transfer_id: "transfer-1", transfer_no: "TR-1", status: "DISPATCHED", from_store_code: "RM", to_store_code: "FG",
    from_unit_id: ids.plantA, to_unit_id: ids.plantB, dispatched_at: "2026-11-17T00:00:00Z", lines: [],
  };
  const http = mockFetch(
    on("GET", "/api/v1/inventory/transfers/transfer-1", () => json(transfer)),
    on("GET", "/api/v1/inventory/transfers/transfer-2", () => json({ ...transfer, transfer_id: "transfer-2", status: "DRAFT" })),
  );
  const session = makeSession({ modules: ["inventory", "sales"] });
  const view = renderWith(<InventoryModule />, { path: "/inventory/transfers/transfer-1", route: "/inventory/*", session });
  expect(await screen.findByRole("link", { name: "Inter-unit invoices" })).toHaveAttribute("href", "/sales/inter-unit");
  view.unmount();
  renderWith(<InventoryModule />, { path: "/inventory/transfers/transfer-2", route: "/inventory/*", session });
  await screen.findByRole("heading", { name: /TR-1.*Draft/ });
  expect(screen.queryByRole("link", { name: "Inter-unit invoices" })).toBeNull();
  expect(http.writes()).toEqual([]);
});

it("links the selected BOM and route from a work order and explains material variance", async () => {
  const path = shiftRoot + "/work-orders/order-1";
  mockFetch(
    on("GET", path, () => json({ work_order_id: "order-1", work_order_no: "WO-1", bom_id: "bom-1", bom_version: 2, route_id: "route-1", route_code: "PRESS",
      item_code: "ITEM-1", item_name: "Part", status: "IN_PROGRESS", materials: [] })),
    on("GET", shiftRoot + "/lots", () => page([])),
    on("GET", path + "/material-variance", () => json([{ component_code: "ITEM-1", required: "1.125", consumed: "1.375", returned: "0.125", variance: "0.125" }])),
  );
  renderWith(<ManufacturingModule />, {
    path: "/manufacturing/work-orders/order-1", route: "/manufacturing/*", session: makeSession({ modules: ["manufacturing"] }),
  });
  expect(await screen.findByRole("link", { name: "BOM v2" })).toHaveAttribute("href", "/engineering/boms/bom-1");
  expect(screen.getByRole("link", { name: "Route PRESS" })).toHaveAttribute("href", "/engineering/routes/route-1");
  expect(await screen.findByText("Net used minus required for the quantity started.")).toBeVisible();
});

it.each([true, false])("shows the typed production lot cost only with Finance access (%s)", async (allowed) => {
  const lotId = "lot-cost-1";
  const path = shiftRoot + "/lots/" + lotId;
  const costPath = "/api/v1/finance/costing/lots/" + lotId;
  const http = mockFetch(
    on("GET", path, () => json({ prod_lot_id: lotId, lot_no: "LOT-COST-1", stage_code: "PACKING",
      stage_name: "Packing", item_code: "ITEM-1", work_order_no: "WO-1", status: "PACKED" })),
    on("GET", path + "/trace", () => json({})),
    on("GET", costPath, () => json({ prod_lot_id: lotId, lot_no: "LOT-COST-1", quantity: "2.000000",
      material_cost: "0.001000", conversion_cost: "0.001460", total_cost: "0.002460",
      cost_basis: "STANDARD", unit_cost: "0.001230", variance: "-0.000120" })),
  );
  renderWith(<ManufacturingModule />, {
    path: "/manufacturing/lots/" + lotId, route: "/manufacturing/*",
    session: makeSession({ modules: allowed ? ["manufacturing", "finance"] : ["manufacturing"] }),
  });
  await screen.findByRole("heading", { name: /LOT-COST-1.*Packed/ });
  if (allowed) {
    expect(await screen.findByText("₹0.001230")).toBeVisible();
    expect(screen.getByText("−₹0.000120")).toBeVisible();
    expect(screen.getByText("Standard")).toBeVisible();
    expect(http.calls.filter((call) => call.path === costPath)).toHaveLength(1);
  } else {
    expect(screen.queryByRole("heading", { name: "Cost of this lot" })).toBeNull();
    expect(http.calls.some((call) => call.path === costPath)).toBe(false);
  }
});
