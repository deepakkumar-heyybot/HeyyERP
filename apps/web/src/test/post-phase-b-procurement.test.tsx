import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Link } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { components } from "../api/schema";
import { ProcurementModule } from "../modules/procurement";
import { RouteGuard } from "../pages/Status";
import { ids, json, makeMe, makeSession, mockFetch, on, renderWith } from "./utils";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

type Schema = components["schemas"];
const key = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const resource = "/procurement/indents";
const list = "/procurement/my-indents";
const indentId = key(910);
const detail = `${resource}/${indentId}`;
const indexApi = `/api/v1${resource}`;
const detailApi = `/api/v1${detail}`;
const itemId = key(911);
const approvalId = key(912);
const draft: Schema["IndentOut"] = {
  indent_id: indentId, indent_no: "IND-910", unit_id: ids.plantA, unit_code: "PA",
  department_id: null, requester_id: key(913), requester_name: "Requester",
  indent_type: "BOM", status: "DRAFT", needed_by: null, created_at: "2026-11-01T10:00:00Z",
  approval_id: null, capital_total: null,
  lines: [{ line_no: 1, item_id: itemId, item_code: "RM-1", item_name: "Rubber", uom_code: "KG",
    requested_qty: "1.125", purpose: null, capital_description: null, capital_value: null }],
};
const page = (items: unknown[], total = items.length, offset = 0) => ({ items, total, limit: 50, offset });
const operator = (permissions: string[] = ["indent.raise"]) => makeSession({
  me: makeMe({ role: "PROD", roles: ["PROD"], permissions, modules: [] }),
});

function open(path: string, session = operator()) {
  return renderWith(<RouteGuard><ProcurementModule /></RouteGuard>, { path, route: "/procurement/*", session });
}

describe("Post Phase B My Indents", () => {
  it("forces mine=true with server filters and paging and preserves the return URL", async () => {
    const http = mockFetch(
      on("GET", indexApi, (req) => json(req.query.mine === "true" ? page([draft], 51, 50) : page([]))),
      on("GET", detailApi, () => json(draft)),
    );
    open(`${list}?mine=false&status=DRAFT&indent_type=BOM&offset=50`);
    const row = await screen.findByRole("link", { name: draft.indent_no });
    expect(screen.getByRole("heading", { name: "My Indents" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "RFQs" })).toBeNull();
    expect(http.calls.find((req) => req.path === indexApi)?.query).toEqual({
      mine: "true", unit_id: ids.plantA, status: "DRAFT", indent_type: "BOM", limit: "50", offset: "50",
    });
    expect(row).toHaveAttribute("href", detail);
    fireEvent.click(row);
    expect(await screen.findByRole("link", { name: "My Indents" })).toHaveAttribute("href", `${list}?mine=false&status=DRAFT&indent_type=BOM&offset=50`);
  });

  it("opens the saved draft from the existing permission-only create form", async () => {
    const http = mockFetch(
      on("GET", "/api/v1/org/units", () => json(page([{ unit_id: ids.plantA, code: "PA", name: "Plant A" }]))),
      on("GET", "/api/v1/org/departments", () => json(page([]))),
      on("GET", "/api/v1/product/items", () => json(page([{ item_id: itemId, code: "RM-1", name: "Rubber" }]))),
      on("POST", indexApi, () => json(draft, 201)),
      on("GET", detailApi, () => json(draft)),
    );
    renderWith(<>
      <Link to={`${resource}/new`} state={{ prefill: {
        unit_id: ids.plantA, indent_type: "BOM", lines: [{ item_id: itemId, requested_qty: "1.125" }],
      } }}>Raise indent from reorder</Link>
      <RouteGuard><ProcurementModule /></RouteGuard>
    </>, { path: list, route: "/procurement/*", session: operator() });
    fireEvent.click(screen.getByRole("link", { name: "Raise indent from reorder" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    expect(await screen.findByRole("heading", { name: /IND-910/ })).toBeVisible();
    expect(screen.getByText("Indent IND-910 saved as a draft.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Submit for approval" })).toBeVisible();
    expect(http.writes()).toMatchObject([{ path: indexApi, method: "POST", body: {
      unit_id: ids.plantA, indent_type: "BOM", lines: [{ item_id: itemId, requested_qty: "1.125" }],
    } }]);
  });

  it("submits only the draft, refreshes status, and keeps the approval route inline", async () => {
    let indent = draft;
    const http = mockFetch(
      on("GET", detailApi, () => json(indent)),
      on("POST", `${detailApi}/submit`, () => {
        indent = { ...draft, status: "PENDING_APPROVAL", approval_id: approvalId };
        return json(indent);
      }),
      on("GET", `/api/v1/approvals/${approvalId}`, () => json({ status: "PENDING", steps: [
        { seq: 1, label: "Buyer review", role: "PURCHASE", state: "PENDING" },
      ] })),
    );
    open(detail, operator(["indent.raise", "admin", "po.create"]));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Submit for approval" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Submit for approval" }));
    expect(await screen.findByText(/Waiting for approval/)).toBeVisible();
    expect(await screen.findByText("Buyer review")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel indent" })).toBeNull();
    expect(http.writes()).toMatchObject([{ path: `${detailApi}/submit`, method: "POST" }]);
  });

  it.each([403, 409])("surfaces a %i refused submit without changing the draft", async (status) => {
    const http = mockFetch(
      on("GET", detailApi, () => json(draft)),
      on("POST", `${detailApi}/submit`, () => json({ detail: "The server refused submission." }, status)),
    );
    open(detail);
    fireEvent.click(await screen.findByRole("button", { name: "Submit for approval" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Submit for approval" }));
    expect(await within(dialog).findByText("The server refused submission.")).toBeVisible();
    expect(screen.getByRole("heading", { name: /IND-910.*Draft/i })).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for approval/)).toBeNull();
    expect(http.writes()).toHaveLength(1);
  });

  it.each([403, 404])("hides details and actions when the scoped detail returns %i", async (status) => {
    const http = mockFetch(on("GET", detailApi, () => json({ detail: "Indent is unavailable." }, status)));
    open(detail);
    expect(await screen.findByText("Indent is unavailable.")).toBeVisible();
    expect(screen.queryByRole("heading", { name: /IND-910/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    expect(http.calls.map((call) => call.path)).toEqual([detailApi]);
  });

  it("shows an approved own indent without edit, cancel, or PO actions", async () => {
    mockFetch(on("GET", detailApi, () => json({ ...draft, status: "APPROVED" })));
    open(detail, operator(["indent.raise", "admin", "po.create"]));
    expect(await screen.findByRole("heading", { name: /IND-910.*Approved/i })).toBeVisible();
    for (const name of ["Edit", "Submit for approval", "Cancel indent", "Raise purchase order"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it.each(["", "/indents", "/rfqs", "/purchase-orders", "/late", "/indents/invalid", `/indents/${indentId}/extra`])(
    "keeps the broader Procurement route %s behind its existing module gate", async (path) => {
      const http = mockFetch();
      open(`/procurement${path}`);
      expect(await screen.findByRole("alert")).toHaveTextContent("Your role doesn't include this area");
      expect(http.calls).toEqual([]);
    },
  );

  it.each([list, detail])("keeps %s closed without indent.raise or the Procurement module", async (path) => {
    const http = mockFetch();
    open(path, operator([]));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(http.calls).toEqual([]);
  });
});

const poId = key(921);
const rfqId = key(922);
const vendorId = key(923);
const poPath = `/procurement/purchase-orders/${poId}`;
const poApi = `/api/v1${poPath}`;
const po: Schema["PoOut"] = {
  po_id: poId, po_no: "PO-921", unit_id: ids.plantA, unit_code: "PA", vendor_id: vendorId,
  vendor_code: "VN1", vendor_name: "Vendor One", status: "PENDING_APPROVAL", currency_code: "INR",
  payment_term_id: null, rfq_id: rfqId, rfq_no: "RFQ-922", created_by_name: "Buyer",
  created_at: draft.created_at, approval_id: approvalId, lines: [], indents: [{ indent_id: indentId, indent_no: draft.indent_no }],
  net_total: "9007199254740993.01", gst_total: "0.02", gross_total: "9007199254740993.03",
};

describe("Post Phase B purchase orders", () => {
  it.each([true, false])("exposes only authorized PO list links (Approvals module: %s)", async (approvals) => {
    const { lines, indents, net_total, gst_total, gross_total, ...summary } = po;
    const http = mockFetch(
      on("GET", "/api/v1/procurement/purchase-orders", () => json(page([summary]))),
      on("GET", "/api/v1/parties/vendors", () => json(page([]))),
    );
    open("/procurement/purchase-orders", makeSession({ modules: approvals ? ["procurement", "approvals"] : ["procurement"] }));
    expect(await screen.findByRole("link", { name: "RFQ-922" })).toHaveAttribute("href", `/procurement/rfqs/${rfqId}`);
    const approval = screen.queryByRole("link", { name: "Open approval for PO-921" });
    if (approvals) expect(approval).toHaveAttribute("href", `/approvals/${approvalId}`);
    else {
      expect(approval).toBeNull();
      expect(screen.getByText("Recorded")).toBeVisible();
    }
    expect(http.calls.map((call) => call.path).sort()).toEqual(["/api/v1/parties/vendors", "/api/v1/procurement/purchase-orders"]);
  });

  it("groups exact totals and links existing RFQ and indent references on the PO", async () => {
    const http = mockFetch(
      on("GET", poApi, () => json(po)),
      on("GET", `${poApi}/history`, () => json({ events: [], approval: null })),
    );
    open(poPath, makeSession({ modules: ["procurement"] }));
    expect(await screen.findByRole("heading", { name: "Order totals" })).toBeVisible();
    expect(screen.getByText("9,00,71,99,25,47,40,993.03", { exact: false })).toBeVisible();
    expect(screen.getByRole("link", { name: "RFQ-922" })).toHaveAttribute("href", `/procurement/rfqs/${rfqId}`);
    expect(screen.getByRole("link", { name: draft.indent_no })).toHaveAttribute("href", detail);
    expect(screen.queryByRole("link", { name: "Open approval" })).toBeNull();
    expect(http.calls.every((call) => [poApi, `${poApi}/history`].includes(call.path))).toBe(true);
  });

  it.each([["OPEN", "2.000"], ["CLOSED", "2.000"], ["OPEN", "0.000"]])("keeps the receipt draft after a conflict on a %s order with %s left", async (status, max) => {
    const lineId = key(925);
    const storeId = key(926);
    let refreshed = false;
    const http = mockFetch(
      on("GET", poApi, () => json({ ...po, status: refreshed ? status : "OPEN" })),
      on("GET", `${poApi}/history`, () => json({ events: [], approval: null })),
      on("GET", `${poApi}/receiving`, () => json([{
        po_line_id: lineId, line_no: 1, item_code: "RM-1", ordered_qty: "10.000",
        received_qty: refreshed ? "8.000" : "0.000", pending_qty: refreshed ? "2.000" : "10.000",
        max_receivable_qty: refreshed ? max : "10.000",
      }])),
      on("GET", "/api/v1/org/stores", () => json(page([{ store_id: storeId, code: "RM", name: "Raw Material" }]))),
      on("POST", "/api/v1/inventory/grns", () => {
        refreshed = true;
        return json({ detail: "Receiving quantities changed." }, 409);
      }),
    );
    open(poPath, makeSession({ modules: ["procurement"], permissions: ["grn.post"] }));
    fireEvent.click(await screen.findByRole("button", { name: "Receive goods" }));
    const dialog = within(await screen.findByRole("dialog"));
    await dialog.findByRole("option", { name: /Raw Material/ });
    fireEvent.change(dialog.getByLabelText(/Supplier DC number/), { target: { value: "DC-921" } });
    fireEvent.change(dialog.getByLabelText(/Into store/), { target: { value: storeId } });
    const quantity = dialog.getByRole("textbox", { name: /Receive now/ });
    fireEvent.change(quantity, { target: { value: "4.125" } });
    fireEvent.click(dialog.getByRole("button", { name: "Record receipt" }));
    expect(await dialog.findByText("Receiving quantities changed.")).toBeVisible();
    expect(dialog.getByRole("button", { name: "Record receipt" })).toBeDisabled();
    fireEvent.click(dialog.getByRole("button", { name: "Refresh receiving quantities" }));
    if (status === "OPEN") {
      await waitFor(() => expect(dialog.getByRole("button", { name: "Record receipt" })).toBeEnabled());
    } else {
      expect(await dialog.findByText("This purchase order can no longer receive goods.")).toBeVisible();
      expect(dialog.getByRole("button", { name: "Record receipt" })).toBeDisabled();
    }
    expect(dialog.getByLabelText(/Supplier DC number/)).toHaveValue("DC-921");
    expect(dialog.getByLabelText(/Into store/)).toHaveValue(storeId);
    expect(quantity).toHaveValue("4.125");
    if (status === "OPEN") {
      fireEvent.click(dialog.getByRole("button", { name: "Record receipt" }));
      expect(await dialog.findByText((content) => content.startsWith("At most " + max + " ("))).toBeVisible();
      if (max === "0.000") {
        fireEvent.change(quantity, { target: { value: "" } });
        expect(quantity).toHaveValue("");
        expect(quantity).toBeDisabled();
      }
    }
    expect(http.writes()).toHaveLength(1);
  });
});

it("marks a vendor's missing quote on a line that has another vendor's offer", async () => {
  const otherVendor = key(931);
  const line1 = key(932);
  const line2 = key(933);
  const offer = { vendor_id: vendorId, vendor_code: "VN1", unit_price: "2.0001", quoted_qty: "5.000",
    lead_days: 0, line_total: "10.0005", valid_until: null, expired: false, covers_quantity: true, is_lowest: true };
  const comparison: Schema["Comparison"] = {
    rfq_id: rfqId, rfq_no: "RFQ-922", cheapest_vendor_id: null,
    lines: [
      { rfq_line_id: line1, line_no: 1, item_code: "RM-1", quantity: "5.000", offers: [offer] },
      { rfq_line_id: line2, line_no: 2, item_code: "RM-2", quantity: "5.000",
        offers: [{ ...offer, vendor_id: otherVendor, vendor_code: "VN2" }] },
    ],
    vendors: [
      { vendor_id: vendorId, vendor_code: "VN1", vendor_name: "Vendor One", lines_quoted: 1, covers_all_lines: false,
        has_expired_offer: false, total: "10.0005", max_lead_days: 0 },
      { vendor_id: otherVendor, vendor_code: "VN2", vendor_name: "Vendor Two", lines_quoted: 1, covers_all_lines: false,
        has_expired_offer: false, total: "10.0005", max_lead_days: 0 },
    ],
  };
  mockFetch(
    on("GET", `/api/v1/procurement/rfqs/${rfqId}`, () => json({ ...comparison, status: "SENT", lines: [], invitations: [] })),
    on("GET", `/api/v1/procurement/rfqs/${rfqId}/comparison`, () => json(comparison)),
  );
  open(`/procurement/rfqs/${rfqId}`, makeSession({ modules: ["procurement"] }));
  const line = await screen.findByRole("table", { name: /line 1.*RM-1/i });
  expect(within(line).getByRole("row", { name: /VN2.*No offer/i })).toBeVisible();
  expect(within(line).getByText("2.0001")).toBeVisible();
});
