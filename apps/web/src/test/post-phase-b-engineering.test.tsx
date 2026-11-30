import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineeringModule } from "../modules/engineering";
import { LotCostSection } from "../modules/engineering-costing";
import { ids, json, makeSession, mockFetch, on, renderWith } from "./utils";

const itemId = ids.user;
const itemPath = `/api/v1/product/items/${itemId}`;
const standardPath = `/api/v1/finance/costing/standard/${itemId}`;
const item = { item_id: itemId, code: "FG-100", name: "Mount", item_type: "FG", uom_code: "EA", active: true };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function engineering(path: string, permissions: string[] = []) {
  return renderWith(<EngineeringModule />, {
    path: `/engineering/${path}`, route: "/engineering/*",
    session: makeSession({ modules: ["engineering", "finance"], permissions }),
  });
}

function openItem(permissions = ["fin.voucher"]) {
  const http = mockFetch(
    on("GET", itemPath, () => json(item)),
    on("PUT", standardPath, (request) => json({
      item_id: itemId, code: item.code,
      standard_cost: (request.body as { standard_cost: string | null }).standard_cost === null ? null : "0.000000",
    })),
  );
  engineering(`items/${itemId}`, permissions);
  return http;
}

describe("item standard cost", () => {
  it("blocks an empty Set before sending and accepts an exact zero string", async () => {
    const http = openItem();
    fireEvent.click(await screen.findByRole("button", { name: "Set standard cost" }));
    const dialog = screen.getByRole("dialog", { name: "Set standard cost" });
    const input = await within(dialog).findByRole("textbox", { name: /standard cost/i });
    fireEvent.click(within(dialog).getByRole("button", { name: "Set standard cost" }));
    await waitFor(() => expect(http.writes()).toHaveLength(0));
    expect(await within(dialog).findByText("Enter a standard cost.")).toBeVisible();

    fireEvent.change(input, { target: { value: "  " } });
    fireEvent.submit(input.closest("form")!);
    expect(http.writes()).toHaveLength(0);
    for (const value of ["-0.01", "1000000.000001", "1.0000001"]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(input.closest("form")!);
      expect(within(dialog).getByText(/Enter a cost from/)).toBeVisible();
      expect(http.writes()).toHaveLength(0);
    }
    fireEvent.change(input, { target: { value: "0.000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Set standard cost" }));
    expect(await screen.findByText(/₹0\.000000/)).toBeVisible();
    expect(http.writes()).toEqual([expect.objectContaining({ method: "PUT", path: standardPath, body: { standard_cost: "0.000" } })]);
    expect(http.calls.filter((request) => request.method === "GET" && request.path === standardPath)).toHaveLength(0);
  });

  it("sends null only after Clear is confirmed explicitly", async () => {
    const http = openItem();
    const clear = await screen.findByRole("button", { name: "Clear standard cost" });
    fireEvent.click(clear);
    let dialog = screen.getByRole("dialog", { name: "Clear standard cost" });
    expect(within(dialog).getByText(/FG-100/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(http.writes()).toHaveLength(0);
    fireEvent.click(clear);
    dialog = screen.getByRole("dialog", { name: "Clear standard cost" });
    expect(http.writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm clear" }));
    expect(await screen.findByText("Standard cost cleared.")).toBeVisible();
    expect(http.writes()).toEqual([expect.objectContaining({ method: "PUT", path: standardPath, body: { standard_cost: null } })]);
  });

  it("requires a check before retrying an ambiguous standard-cost clear", async () => {
    const http = mockFetch(on("GET", itemPath, () => json(item)),
      on("PUT", standardPath, () => json({ detail: "Unavailable" }, 503)));
    engineering("items/" + itemId, ["fin.voucher"]);
    const clear = await screen.findByRole("button", { name: "Clear standard cost" });
    fireEvent.click(clear);
    const sheet = within(screen.getByRole("dialog", { name: "Clear standard cost" }));
    fireEvent.click(sheet.getByRole("button", { name: "Confirm clear" }));
    expect(await sheet.findByText(/may have been saved/)).toBeVisible();
    expect(sheet.getByRole("button", { name: "Confirm clear" })).toBeDisabled();
    fireEvent.click(sheet.getByRole("button", { name: "Cancel" }));
    expect(clear).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "I verified the current cost" }));
    expect(clear).toBeEnabled();
    expect(http.writes()).toHaveLength(1);
  });

  it("hides both actions without voucher permission", async () => {
    openItem([]);
    await screen.findByRole("heading", { name: /FG-100/ });
    expect(screen.queryByRole("button", { name: /standard cost/i })).toBeNull();
  });
});

const bomId = "00000000-0000-4000-8000-000000000011";
const bomPath = `/api/v1/product/boms/${bomId}`;
const componentId = "00000000-0000-4000-8000-000000000012";
const component = { item_id: componentId, code: "RM-42", name: "Rubber", item_type: "RM", uom_code: "KG", active: true };
const line = {
  component_item_id: componentId, line_no: 1, component_code: component.code, component_name: component.name,
  uom_code: component.uom_code, quantity_per: "123456789.123456", scrap_factor: "0.005000",
};
const bom = {
  bom_id: bomId, item_id: itemId, item_code: item.code, item_name: item.name, version: 2, status: "DRAFT",
  valid_from: "2026-10-01", valid_to: null, approval_id: null, lines: [line],
};
const linePayload = (quantity: string, scrap: string) => ({
  lines: [{ component_item_id: componentId, quantity_per: quantity, scrap_factor: scrap }],
});

function phone() {
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media, matches: media === "(max-width: 767px)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
}

function openBom({ status = "DRAFT", permissions = ["bom.manage"], failFirst = false } = {}) {
  let record = { ...bom, status };
  let fail = failFirst;
  const http = mockFetch(
    on("GET", bomPath, () => json(record)),
    on("GET", "/api/v1/product/items", () => json({ items: [component], total: 1 })),
    on("PUT", `${bomPath}/lines`, (request) => {
      if (fail) {
        fail = false;
        return json({ detail: [{ loc: ["body", "lines", 0, "scrap_factor"], msg: "Check this scrap factor." }] }, 422);
      }
      record = { ...record, lines: (request.body as ReturnType<typeof linePayload>).lines.map((data) => ({ ...line, ...data })) };
      return json(record);
    }),
  );
  engineering(`boms/${bomId}`, permissions);
  return http;
}

describe("BOM components", () => {
  it("keeps exact decimals through a focused phone edit, a rejected save, and a retry", async () => {
    phone();
    const http = openBom({ failFirst: true });
    expect(await screen.findByRole("list", { name: "BOM components" })).toHaveTextContent("123456789.123456");
    fireEvent.click(screen.getByRole("button", { name: "Edit lines" }));
    const sheet = screen.getByRole("dialog", { name: "Edit BOM components" });
    expect(within(sheet).queryByRole("textbox", { name: "Quantity per" })).toBeNull();
    fireEvent.click(await within(sheet).findByRole("button", { name: "Edit line 1" }));
    const quantity = within(sheet).getByRole("textbox", { name: "Quantity per" });
    const scrap = within(sheet).getByRole("textbox", { name: "Scrap factor" });
    expect(quantity).toHaveValue("123456789.123456");
    expect(scrap).toHaveValue("0.005000");
    fireEvent.change(quantity, { target: { value: "123456789.654321" } });
    fireEvent.change(scrap, { target: { value: "0.000009" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Apply line" }));
    expect(http.writes()).toHaveLength(0);

    fireEvent.click(within(sheet).getByRole("button", { name: "Save lines" }));
    fireEvent.click(await within(sheet).findByRole("button", { name: "Line 1 · Scrap factor" }));
    expect(within(sheet).getByRole("textbox", { name: "Scrap factor" })).toHaveFocus();
    expect(within(sheet).getByRole("textbox", { name: "Scrap factor" })).toHaveValue("0.000009");
    fireEvent.change(within(sheet).getByRole("textbox", { name: "Scrap factor" }), { target: { value: "0.000010" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Apply line" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Save lines" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(http.writes().map((request) => request.body)).toEqual([
      linePayload("123456789.654321", "0.000009"),
      linePayload("123456789.654321", "0.000010"),
    ]);
    expect(screen.getByRole("list", { name: "BOM components" })).toHaveTextContent("0.000010");
  });

  it("can add a component and replace the draft with an empty list", async () => {
    phone();
    const http = openBom();
    fireEvent.click(await screen.findByRole("button", { name: "Edit lines" }));
    const sheet = screen.getByRole("dialog", { name: "Edit BOM components" });
    fireEvent.click(await within(sheet).findByRole("button", { name: "Remove line 1" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Add line" }));
    fireEvent.focus(within(sheet).getByRole("combobox", { name: "Component" }));
    fireEvent.mouseDown(await within(sheet).findByRole("option", { name: /RM-42/ }));
    fireEvent.change(within(sheet).getByRole("textbox", { name: "Quantity per" }), { target: { value: "2.000000" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Apply line" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Save lines" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(http.writes()[0]?.body).toEqual(linePayload("2.000000", "0"));

    fireEvent.click(screen.getByRole("button", { name: "Edit lines" }));
    fireEvent.click(await within(sheet).findByRole("button", { name: "Remove line 1" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Save lines" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(http.writes()[1]?.body).toEqual({ lines: [] });
  });

  it("preserves the desktop line grid and its exact replacement payload", async () => {
    const http = openBom();
    expect(await screen.findByRole("table")).toBeVisible();
    const edit = screen.getByRole("button", { name: "Edit lines" });
    fireEvent.click(edit);
    const dialog = screen.getByRole("dialog", { name: "Edit lines" });
    const quantity = await within(dialog).findByRole("textbox", { name: /Quantity per/ });
    expect(quantity).toHaveValue("123456789.123456");
    fireEvent.change(quantity, { target: { value: "2.000001" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit lines" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(http.writes().map((request) => request.body)).toEqual([linePayload("2.000001", "0.005000")]);
  });

  it.each([
    ["APPROVED", ["bom.manage"]],
    ["DRAFT", []],
  ] as const)("locks the phone editor for %s with permissions %j", async (status, permissions) => {
    phone();
    const http = openBom({ status, permissions: [...permissions] });
    expect(await screen.findByRole("list", { name: "BOM components" })).toHaveTextContent("Rubber");
    expect(screen.queryByRole("button", { name: "Edit lines" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit for approval" })).toBeNull();
    expect(!!screen.queryByRole("button", { name: "Revise" })).toBe(status === "APPROVED");
    expect(http.writes()).toHaveLength(0);
  });
});

describe("lot costing", () => {
  const lotId = ids.plantB;
  const path = `/api/v1/finance/costing/lots/${lotId}`;
  function renderLotCost(finance = true) {
    return renderWith(<LotCostSection lotId={lotId} />, { session: makeSession({ modules: finance ? ["finance"] : [] }) });
  }

  it("shows the server basis and all exact amounts, including negative variance", async () => {
    mockFetch(on("GET", path, () => json({
      prod_lot_id: lotId, lot_no: "LOT-42", quantity: "10.000000",
      material_cost: "123456789012.123456", conversion_cost: "0.00", total_cost: "123456789012.123456",
      cost_basis: "STANDARD", unit_cost: "0.000010", variance: "-1.004000",
    })));
    renderLotCost();
    expect(await screen.findByRole("heading", { name: "Cost of this lot" })).toBeVisible();
    expect(await screen.findByText("Standard")).toBeVisible();
    for (const value of ["10.000000", "₹123456789012.123456", "₹0.00", "₹0.000010", "−₹1.004000"]) {
      expect(screen.getAllByText(value)[0]).toBeVisible();
    }
  });

  it("preserves the Finance module gate before querying", () => {
    const http = mockFetch();
    renderLotCost(false);
    expect(screen.queryByRole("heading", { name: "Cost of this lot" })).toBeNull();
    expect(http.calls).toHaveLength(0);
  });

  it("leaves unposted basis, unit cost, and variance unavailable", async () => {
    mockFetch(on("GET", path, () => json({
      prod_lot_id: lotId, lot_no: "LOT-43", quantity: "5", material_cost: "3.00", conversion_cost: "0.00",
      total_cost: "3.00", cost_basis: null, unit_cost: null, variance: null,
    })));
    renderLotCost();
    for (const label of ["Cost basis", "Unit cost", "Variance"]) {
      expect((await screen.findByText(label)).nextElementSibling).toHaveTextContent("—");
    }
  });
});

it("shows route stages as an ordered phone timeline with the server flags", async () => {
  phone();
  const routeId = ids.plantA;
  mockFetch(on("GET", `/api/v1/product/routes/${routeId}`, () => json({
    route_id: routeId, code: "RT-1", name: "Mount route", version: 3, active: true,
    stages: [
      { sequence_no: 1, stage_code: "CHECK", stage_name: "Inspect mount", is_qa_gate: true, is_end: false },
      { sequence_no: 2, stage_code: "PACK", stage_name: "Pack mount", is_qa_gate: false, is_end: true },
    ],
  })));
  engineering(`routes/${routeId}`);
  const stages = within(await screen.findByRole("list", { name: "Route stages" })).getAllByRole("listitem");
  expect(stages[0]).toHaveTextContent(/Inspect mount.*QA gate/);
  expect(stages[1]).toHaveTextContent(/Pack mount.*End stage/);
  expect(screen.queryByRole("button", { name: "Retire" })).toBeNull();
});

it("reports an inactive route revision from the server flag", async () => {
  const route = { route_id: ids.plantA, code: "RT-1", name: "Mount route", version: 2, active: false, stages: [] };
  mockFetch(
    on("GET", "/api/v1/product/routes", () => json([route])),
    on("GET", `/api/v1/product/routes/${route.route_id}`, () => json(route)),
  );
  engineering("routes?active=false", ["route.manage"]);
  const link = await screen.findByRole("link", { name: "RT-1" });
  expect(within(link.closest("tr")!).getByText("Inactive")).toBeVisible();
  expect(screen.getByLabelText("Revision status")).toHaveDisplayValue("Inactive");
  fireEvent.click(link);
  expect(await screen.findByRole("heading", { name: /RT-1.*Inactive/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retire" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Revise" })).toBeNull();
});

it.each([
  ["items", "Items", item],
  ["boms", "BOMs", bom],
  ["routes", "Routes", { route_id: ids.plantA, code: "RT-1", name: "Mount route", version: 3, active: true }],
])("gives %s list rows phone labels while preserving the desktop table", async (path, title, record) => {
  mockFetch(
    on("GET", `/api/v1/product/${path}`, () => json(path === "routes" ? [record] : { items: [record], total: 1 })),
    on("GET", "/api/v1/ref/item-categories", () => json({ items: [], total: 0 })),
    on("GET", "/api/v1/product/items", () => json({ items: [], total: 0 })),
  );
  engineering(path);
  const table = await screen.findByRole("table", { name: title });
  await within(table).findByRole("row", { name: /FG-100|RT-1/ });
  expect(table).toHaveClass("mobile-records");
});
