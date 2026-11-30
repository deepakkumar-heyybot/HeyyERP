import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { SessionContext } from "../app/session";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { qualityQueueOptions } from "../lib/queries";
import { EngineeringModule } from "../modules/engineering";
import { InventoryModule } from "../modules/inventory";
import { ManufacturingModule } from "../modules/manufacturing";
import { MastersModule } from "../modules/masters";
import { ProcurementModule } from "../modules/procurement";
import { QualityModule } from "../modules/quality";
import { ids, json, makeSession, mockFetch, newQueryClient, on, renderWith } from "./utils";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const key = (suffix: string) => `00000000-0000-4000-8000-${suffix.padStart(12, "0")}`;
const rfqId = key("100");
const vendorId = key("101");
const lotId = key("102");
const workOrderId = key("103");
const itemId = key("104");
const now = "2026-11-17T10:00:00Z";

type Schema = components["schemas"];

describe("Phase B operations", () => {
  it("compares exact RFQ quote terms and distinguishes missing, expired and short offers", async () => {
    const comparison: Schema["Comparison"] = {
      rfq_id: rfqId, rfq_no: "RFQ-27", cheapest_vendor_id: null,
      lines: [
        { rfq_line_id: key("110"), line_no: 1, item_code: "RM-7", quantity: "12.345", offers: [
          { vendor_id: vendorId, vendor_code: "VD1", unit_price: "1.2345", quoted_qty: "9.876", lead_days: 0,
            line_total: "15.2399025", valid_until: "2025-11-17", expired: true, covers_quantity: false, is_lowest: false },
        ] },
        { rfq_line_id: key("111"), line_no: 2, item_code: "RM-8", quantity: "7.125", offers: [] },
      ],
      vendors: [{ vendor_id: vendorId, vendor_code: "VD1", vendor_name: "Vega Metals", lines_quoted: 1,
        covers_all_lines: false, has_expired_offer: true, total: "15.2399025", max_lead_days: 0 }],
    };
    mockFetch(
      on("GET", `/api/v1/procurement/rfqs/${rfqId}`, () => json({
        rfq_id: rfqId, rfq_no: "RFQ-27", unit_id: ids.plantA, unit_code: "PA", status: "SENT",
        lines: [], invitations: [{ vendor_id: vendorId, vendor_code: "VD1", vendor_name: "Vega Metals", quotes_received: 1 }],
      })),
      on("GET", `/api/v1/procurement/rfqs/${rfqId}/comparison`, () => json(comparison)),
    );
    renderWith(<ProcurementModule />, { path: `/procurement/rfqs/${rfqId}`, route: "/procurement/*", session: makeSession({ modules: ["procurement"] }) });
    const line = await screen.findByRole("table", { name: /line 1.*RM-7/i });
    expect(within(line).getByText("1.2345", { exact: false })).toBeVisible();
    expect(within(line).getByText("15.2399025", { exact: false })).toBeVisible();
    expect(within(line).getByText("Expired")).toBeVisible();
    expect(within(line).getByText("Short quantity")).toBeVisible();
    expect(screen.getByText("No offers for this line.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Award" })).toBeNull();
  });

  it("uses server pagination and only supported Lots filters", async () => {
    const lot: Schema["LotSummary"] = {
      prod_lot_id: lotId, lot_no: "LOT-51", unit_id: ids.plantA, work_order_id: workOrderId, work_order_no: "WO-18",
      item_id: itemId, item_code: "ITEM-9", route_code: "R1", stage_code: "MOULD", stage_name: "Moulding",
      is_qa_gate: false, is_end: false, quantity: "9007199254740993.125", status: "IN_PROCESS", created_at: now,
    };
    const http = mockFetch(on("GET", "/api/v1/manufacturing/lots", (r) => json({
      items: [lot], total: 51, offset: Number(r.query.offset), limit: Number(r.query.limit),
    })));
    renderWith(<ManufacturingModule />, {
      path: `/manufacturing/lots?work_order_id=${workOrderId}&stage=MOULD&status=IN_PROCESS&offset=50`,
      route: "/manufacturing/*", session: makeSession({ modules: ["manufacturing"] }),
    });
    expect(await screen.findByRole("link", { name: "LOT-51" })).toHaveAttribute("href", `/manufacturing/lots/${lotId}`);
    expect(screen.getByText(/\.125$/)).toBeVisible();
    expect(http.calls.find((r) => r.path === "/api/v1/manufacturing/lots")?.query)
      .toEqual({ work_order_id: workOrderId, stage: "MOULD", status: "IN_PROCESS", offset: "50", limit: "50" });
    expect(screen.queryByRole("link", { name: "Start a lot" })).toBeNull();
  });

  it("loads moulds only on the Moulds tab, within the selected plant", async () => {
    const http = mockFetch(
      on("GET", "/api/v1/manufacturing/machines", () => json({ items: [], total: 0, offset: 0, limit: 50 })),
      on("GET", "/api/v1/manufacturing/moulds", () => json({ items: [
        { mould_id: lotId, unit_id: ids.plantA, part_item_id: itemId, part_code: "P-7", code: "MLD-9", shots_limit: 3000, active: true },
      ], total: 1, offset: 0, limit: 50 })),
    );
    renderWith(<ManufacturingModule />, {
      path: "/manufacturing/machines", route: "/manufacturing/*", session: makeSession({ modules: ["manufacturing"] }),
    });
    await screen.findByText("Nothing found");
    expect(http.calls.some((r) => r.path === "/api/v1/manufacturing/moulds")).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Moulds" }));
    expect(await screen.findByRole("link", { name: "MLD-9" })).toHaveAttribute("href", `/manufacturing/moulds/${lotId}`);
    expect(http.calls.find((r) => r.path === "/api/v1/manufacturing/moulds")?.query)
      .toEqual({ unit_id: ids.plantA, limit: "50", offset: "0" });
    expect(screen.queryByRole("button", { name: "New mould" })).toBeNull();
  });

  it("mounts only the selected Inventory report and gates reconciliation before any request", async () => {
    const http = mockFetch(
      on("GET", "/api/v1/inventory/valuation", () => json([{ unit_id: ids.plantA, unit_code: "PA", item_id: itemId,
        item_code: "ITEM-9", quantity: "12.345", value: "543.21", average_cost: "44.0024" }])),
      on("GET", "/api/v1/inventory/reorder", () => json([{ unit_id: ids.plantA, unit_code: "PA", item_id: itemId,
        item_code: "RM-9", item_name: "Rubber", available: "1.125", reorder_point: "5.000", suggested_qty: "3.875" }])),
    );
    renderWith(<InventoryModule />, {
      path: "/inventory/reports?report=reconciliation", route: "/inventory/*", session: makeSession({ modules: ["inventory"] }),
    });
    expect(await screen.findByText("44.0024", { exact: false })).toBeVisible();
    expect(http.calls.map((r) => [r.path, r.query])).toEqual([["/api/v1/inventory/valuation", { unit_id: ids.plantA }]]);
    expect(screen.queryByRole("link", { name: "Reconciliation" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Reorder" }));
    expect(await screen.findByText("RM-9")).toBeVisible();
    expect(http.calls.at(-1)).toMatchObject({ path: "/api/v1/inventory/reorder", query: { unit_id: ids.plantA } });
    expect(screen.queryByRole("button", { name: /raise indent/i })).toBeNull();
  });

  it("filters QA subjects at the server and fetches the plan only after Inspect opens", async () => {
    const row: Schema["QueueRow"] = { subject_type: "PROD_LOT", subject_id: lotId, reference: "LOT-QA-7",
      item_code: "RM-9", quantity: "7.125", stage: "CHECK", waiting_since: now, unit_id: ids.plantA, inspected: false };
    const http = mockFetch(
      on("GET", "/api/v1/quality/queue", () => json([row])),
      on("GET", "/api/v1/product/items", () => json({ items: [{ item_id: itemId, code: "RM-9" }], total: 1, limit: 50, offset: 0 })),
      on("GET", "/api/v1/quality/plans", () => json({ detail: "Plan service is unavailable" }, 503)),
    );
    renderWith(<QualityModule />, { path: "/quality/queue", route: "/quality/*",
      session: makeSession({ modules: ["quality"], permissions: ["qa.approve"] }) });
    expect(await screen.findByText("LOT-QA-7")).toBeVisible();
    expect(http.calls.map((r) => r.path)).toEqual(["/api/v1/quality/queue"]);
    fireEvent.change(screen.getByLabelText("Subject type"), { target: { value: "PROD_LOT" } });
    await waitFor(() => expect(http.calls.some((r) => r.path === "/api/v1/quality/queue" && r.query.subject_type === "PROD_LOT")).toBe(true));
    fireEvent.click(await screen.findByRole("button", { name: "Inspect" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Plan service is unavailable")).toBeVisible();
    expect(within(dialog).queryByText(/no active/i)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Record inspection" })).toBeNull();
    expect(http.writes()).toEqual([]);
  });

  it("looks up the active route by its exact code independently of the route list", async () => {
    const http = mockFetch(
      on("GET", "/api/v1/product/routes", () => json({ items: [], total: 0, limit: 50, offset: 0 })),
      on("GET", "/api/v1/product/routes/by-code/Press-07", () => json({
        route_id: key("105"), code: "PRESS-07", name: "Press route", version: 4, active: true, stages: [],
      })),
    );
    renderWith(<EngineeringModule />, { path: "/engineering/routes", route: "/engineering/*" });
    expect(await screen.findByText("Nothing found")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Route code"), { target: { value: " Press-07 " } });
    fireEvent.click(screen.getByRole("button", { name: "Find active route" }));
    expect(await screen.findByRole("link", { name: /PRESS-07.*Press route/ })).toHaveAttribute("href", `/engineering/routes/${key("105")}`);
    expect(http.calls.filter((r) => r.path === "/api/v1/product/routes/by-code/Press-07")).toHaveLength(1);
  });

  it("defers the vendor bank read and displays only contracted masked fields", async () => {
    const http = mockFetch(
      on("GET", `/api/v1/parties/vendors/${vendorId}`, () => json({ vendor_id: vendorId, code: "VD1", name: "Vega Metals", status: "APPROVED" })),
      on("GET", `/api/v1/finance/vendors/${vendorId}/bank-account`, () => json({
        vendor_id: vendorId, account_holder: "Vega Metals", account_no_masked: "********9231", ifsc: "BANK0000001", bank_name: "Test Bank",
        account_no: "111111119231",
      })),
    );
    renderWith(<MastersModule />, { path: `/masters/vendors/${vendorId}`, route: "/masters/*",
      session: makeSession({ permissions: ["fin.pay"] }) });
    await screen.findByRole("heading", { name: /Vega Metals/ });
    expect(http.calls.some((r) => r.path.endsWith("/bank-account"))).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Bank account" }));
    expect(await screen.findByText("********9231")).toBeVisible();
    expect(screen.queryByText("111111119231")).toBeNull();
  });

  it("keeps vendor bank data unavailable without the payment grant", async () => {
    const http = mockFetch(on("GET", `/api/v1/parties/vendors/${vendorId}`, () => json({
      vendor_id: vendorId, code: "VD1", name: "Vega Metals", status: "APPROVED",
    })));
    renderWith(<MastersModule />, { path: `/masters/vendors/${vendorId}`, route: "/masters/*",
      session: makeSession({ modules: ["finance"] }) });
    await screen.findByRole("heading", { name: /Vega Metals/ });
    expect(screen.queryByRole("button", { name: "Bank account" })).toBeNull();
    expect(http.calls.map((r) => r.path)).toEqual([`/api/v1/parties/vendors/${vendorId}`]);
  });

  it("frames deactivation as a single-field PATCH and leaves a conflict visible", async () => {
    const path = `/api/v1/org/stores/${lotId}`;
    const http = mockFetch(
      on("GET", path, () => json({ store_id: lotId, unit_id: ids.plantA, code: "RM", name: "Rubber store", active: true, store_type: "RM" })),
      on("PATCH", path, () => json({ detail: "This store still holds stock" }, 409)),
      on("GET", "/api/v1/inventory/stock", () => json({ items: [], total: 0, limit: 50, offset: 0 })),
    );
    renderWith(<MastersModule />, { path: `/masters/stores/${lotId}`, route: "/masters/*", session: makeSession({ permissions: ["org.manage"] }) });
    fireEvent.click(await screen.findByRole("button", { name: "Deactivate store" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Deactivate" }));
    expect(await within(dialog).findByText("This store still holds stock")).toBeVisible();
    expect(http.writes()).toHaveLength(1);
    expect(http.writes()[0].body).toEqual({ active: false });
  });

  it("labels stock trace movements with the permitted source document and exact quantity", async () => {
    const detail = { lot_id: lotId, lot_no: "LOT-51", item_code: "ITEM-9", store_code: "RM",
      status: "AVAILABLE", received_at: now, expiry_at: null, on_hand: "2.125" };
    mockFetch(
      on("GET", `/api/v1/inventory/lots/${lotId}`, () => json({ ...detail, lot_status: detail.status, unit_id: ids.plantA })),
      on("GET", `/api/v1/inventory/lots/${lotId}/trace`, () => json({
        ...detail, origin: null, links: [], moves: [
          { movement_type: "RECEIPT", quantity: "12.345", reference_type: "GRN", reference_id: key("120"), document_no: "GRN-7", occurred_at: now },
          { movement_type: "ISSUE", quantity: "-10.220", reference_type: "ISSUE", reference_id: key("121"), document_no: "ISS-1", occurred_at: now },
        ],
      })),
    );
    renderWith(<InventoryModule />, { path: `/inventory/lots/${lotId}`, route: "/inventory/*", session: makeSession({ modules: ["inventory"] }) });
    expect(await screen.findByRole("link", { name: "GRN-7" })).toHaveAttribute("href", `/inventory/grns/${key("120")}`);
    expect(screen.getByRole("link", { name: "ISS-1" })).toHaveAttribute("href", `/inventory/issues/${key("121")}`);
    expect(screen.getByText("-10.220")).toBeVisible();
  });

  it("reads manufacturing reconciliation only for a permitted viewer and links source lots", async () => {
    const http = mockFetch(on("GET", "/api/v1/manufacturing/reconciliation", () => json({
      ok: false, lots_checked: 8, problems: [{ prod_lot_id: lotId, lot_no: "LOT-51", started: "12.000", accounted: "11.999" }],
    })));
    renderWith(<ManufacturingModule />, {
      path: "/manufacturing/reports?report=reconciliation", route: "/manufacturing/*",
      session: makeSession({ modules: ["manufacturing"], permissions: ["qa.approve"] }),
    });
    const link = await screen.findByRole("link", { name: "LOT-51" });
    expect(link).toHaveAttribute("href", `/manufacturing/lots/${lotId}`);
    expect(http.calls.map((r) => [r.path, r.query])).toEqual([["/api/v1/manufacturing/reconciliation", { unit_id: ids.plantA }]]);
  });

  it("links a PO's existing approval without issuing an eager approval request", async () => {
    const poId = key("120");
    const approvalId = key("125");
    const http = mockFetch(
      on("GET", `/api/v1/procurement/purchase-orders/${poId}`, () => json({
        po_id: poId, po_no: "PO-95", unit_id: ids.plantA, unit_code: "PA", vendor_id: vendorId, vendor_name: "Vega Metals",
        status: "PENDING_APPROVAL", approval_id: approvalId, lines: [], indents: [],
      })),
      on("GET", `/api/v1/procurement/purchase-orders/${poId}/history`, () => json({ events: [], approval: null })),
    );
    renderWith(<ProcurementModule />, { path: `/procurement/purchase-orders/${poId}`, route: "/procurement/*",
      session: makeSession({ modules: ["procurement", "approvals"] }) });
    expect(await screen.findByRole("link", { name: "Open approval" })).toHaveAttribute("href", `/approvals/${approvalId}`);
    expect(http.calls.some((r) => r.path.startsWith("/api/v1/approvals"))).toBe(false);
  });

  it("shows the recorded packing object and omits the Pack action for a packed lot", async () => {
    const lot: Schema["LotOut"] = {
      prod_lot_id: lotId, lot_no: "LOT-51", unit_id: ids.plantA, work_order_id: workOrderId, work_order_no: "WO-18",
      item_id: itemId, item_code: "ITEM-9", route_code: "R1", stage_code: "PACKING", stage_name: "Packing", is_qa_gate: false,
      is_end: true, quantity: "0.000", status: "PACKED", created_at: now, moves: [], sources: [],
      packing: { label_code: "LABEL-21", packed_qty: "12.345", packed_at: now, fg_store_id: key("126"), fg_lot_no: "FG-21" },
    };
    mockFetch(
      on("GET", `/api/v1/manufacturing/lots/${lotId}`, () => json(lot)),
      on("GET", `/api/v1/manufacturing/lots/${lotId}/trace`, () => json({})),
    );
    renderWith(<ManufacturingModule />, { path: `/manufacturing/lots/${lotId}`, route: "/manufacturing/*",
      session: makeSession({ modules: ["manufacturing"], permissions: ["route.move"] }) });
    expect(await screen.findByText("LABEL-21")).toBeVisible();
    expect(screen.getByText("12.345")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Pack into FG store" })).toBeNull();
  });

  it("finds a row by lot code within the count sheet without requesting a filtered page", async () => {
    const countId = key("130");
    const path = `/api/v1/inventory/counts/${countId}`;
    const http = mockFetch(on("GET", path, () => json({
      count_id: countId, count_no: "COUNT-4", store_code: "RM", status: "DRAFT", lines: [
        { count_line_id: key("131"), item_code: "RM-1", lot_no: "LOT-71", system_qty: "2.125", counted_qty: "2.120", variance: "-0.005" },
        { count_line_id: key("132"), item_code: "RM-2", lot_no: "LOT-72", system_qty: "1.465", counted_qty: null, variance: null },
      ],
    })));
    renderWith(<InventoryModule />, { path: `/inventory/counts/${countId}`, route: "/inventory/*",
      session: makeSession({ modules: ["inventory"] }) });
    await screen.findByText("LOT-71");
    fireEvent.change(screen.getByLabelText("Find item or lot"), { target: { value: "lot-72" } });
    expect(screen.queryByText("LOT-71")).toBeNull();
    expect(screen.getByText("LOT-72")).toBeVisible();
    expect(http.calls.map((r) => [r.path, r.query])).toEqual([[path, {}]]);
  });

  it("reuses a fresh Home QA queue read and distinguishes a confirmed empty plan list", async () => {
    const row: Schema["QueueRow"] = { subject_type: "PROD_LOT", subject_id: lotId, reference: "LOT-QA-7",
      item_code: "RM-9", quantity: "7.125", stage: "CHECK", waiting_since: now, unit_id: ids.plantA, inspected: false };
    const http = mockFetch(
      on("GET", "/api/v1/quality/queue", () => json([row])),
      on("GET", "/api/v1/product/items", () => json({ items: [{ item_id: itemId, code: "RM-9" }], total: 1, limit: 50, offset: 0 })),
      on("GET", "/api/v1/quality/plans", () => json({ items: [], total: 0, limit: 1, offset: 0 })),
    );
    const client = newQueryClient();
    await client.prefetchQuery(qualityQueueOptions);
    renderWith(<QualityModule />, { path: "/quality/queue", route: "/quality/*", client,
      session: makeSession({ modules: ["quality"], permissions: ["qa.approve"] }) });
    fireEvent.click(await screen.findByRole("button", { name: "Inspect" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("No active plan for this inspection kind.")).toBeVisible();
    expect(within(dialog).getByRole("button", { name: "Record inspection" })).toBeEnabled();
    expect(http.calls.filter((r) => r.path === "/api/v1/quality/queue")).toHaveLength(1);
  });

  it("returns to Issues when cancelling from a direct New Issue link", async () => {
    const http = mockFetch(on("GET", "/api/v1/inventory/issues", () => json({
      items: [], total: 0, limit: 50, offset: 0,
    })));
    renderWith(<InventoryModule />, { path: "/inventory/issues/new", route: "/inventory/*",
      session: makeSession({ modules: ["inventory"], permissions: ["inv.issue"] }) });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("table", { name: "Issues" })).toBeVisible();
    expect(http.writes()).toEqual([]);
  });
});

it("keeps the NCR description while requiring a new goods source after switching plants", async () => {
  const stock = "/api/v1/inventory/stock";
  const http = mockFetch(on("GET", stock, (req) => json({ items: [{ lot_id: lotId,
    lot_no: req.query.unit_id === ids.plantA ? "OLD-LOT" : "CURRENT-LOT", item_code: "RM", store_code: "ST" }], total: 1 })));
  function Harness() {
    const [session, setSession] = useState(makeSession({ permissions: ["ncr"], modules: ["quality", "inventory"] }));
    return <SessionContext.Provider value={session}>
      <button onClick={() => setSession({ ...session, plantId: ids.plantB, plant: session.plants[1], scopeVersion: 1 })}>Change plant</button>
      <QualityModule />
    </SessionContext.Provider>;
  }
  renderWith(<Harness />, { path: "/quality/ncrs/new", route: "/quality/*" });
  fireEvent.change(screen.getByLabelText(/About/), { target: { value: "STOCK_LOT" } });
  const record = await screen.findByLabelText(/Record/);
  await within(record).findByRole("option", { name: /OLD-LOT/ });
  fireEvent.change(record, { target: { value: lotId } });
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "Sample NCR" } });
  fireEvent.change(screen.getByLabelText(/Description/), { target: { value: "Preserved draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Change plant" }));
  const nextRecord = await screen.findByLabelText(/Record/);
  await within(nextRecord).findByRole("option", { name: /CURRENT-LOT/ });
  expect(nextRecord).toHaveValue("");
  expect(screen.getByLabelText(/Description/)).toHaveValue("Preserved draft");
  fireEvent.click(screen.getByRole("button", { name: "Raise NCR" }));
  expect(await screen.findByText("Choose the record.")).toBeVisible();
  expect(http.writes()).toEqual([]);
  expect(http.calls.filter((req) => req.path === stock).map((req) => req.query.unit_id)).toEqual([ids.plantA, ids.plantB]);
});
