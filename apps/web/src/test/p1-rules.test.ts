/** P1 rule functions checked against the backend contract (no rendering, no network). */
import { describe, expect, it } from "vitest";
import { checkPoDeliveries, checkSoSchedule, fromMilli, milli, poLineForEdit, scheduleForEdit } from "../modules/schedules";
import { challanReturnable, checkChallan, dispatchPlanInput, einvoiceActions, importBody, priceNote } from "../modules/sales";
import { indentFromReorder } from "../modules/inventory";
import { receiptBody } from "../modules/procurement";
import { fetchAllPages, lotActions } from "../modules/manufacturing";
import { ncrClosePrerequisites, outOfLimits, releaseStep } from "../modules/quality";
import { billCancellable } from "../modules/finance";
import { kaizenActions } from "../modules/people";
import { checkReportParams, reportQuery } from "../modules/admin";
import { routeAccess } from "../app/routeAccess";
import { safeNext } from "../auth/AuthPages";
import { chooseFileName, extensionFor, fileNameFromDisposition, safeFileName } from "../api/client";
import { isListShape } from "../kit/Resource";
import { json, mockFetch, on } from "./utils";

type Row = Record<string, unknown>;

describe("FE-P1-002 purchase order deliveries", () => {
  it("decimals are compared exactly", () => {
    expect(milli("10")).toBe(10000n);
    expect(milli("0.1")).toBe(100n);
    expect(milli("1.2345")).toBeNull();
    expect(fromMilli(12500n)).toBe("12.5");
  });
  it("either one due date or a schedule that adds up to the ordered quantity", () => {
    const ok = { lines: [{ ordered_qty: "10", schedule: [{ due_date: "2026-12-01", quantity: "4.5" }, { due_date: "2026-12-15", quantity: "5.5" }] }] };
    expect(checkPoDeliveries(ok)).toBeNull();
    expect(checkPoDeliveries({ lines: [{ ordered_qty: "10", due_date: "2026-12-01", schedule: [{ due_date: "2026-12-02", quantity: "10" }] }] }))
      .toEqual({ "lines.0.due_date": "Give either one due date or a delivery schedule, not both." });
    expect(checkPoDeliveries({ lines: [{ ordered_qty: "10" }] })).toHaveProperty("lines.0.due_date");
    expect(checkPoDeliveries({ lines: [{ ordered_qty: "10", schedule: [{ due_date: "2026-12-01", quantity: "9.999" }] }] }))
      .toEqual({ "lines.0.schedule": "The schedule adds up to 9.999; it must equal the ordered 10." });
  });
  it("editing keeps every saved date: scheduled_qty becomes quantity", () => {
    const line = { item_id: "i", ordered_qty: "10", unit_price: "5.00", tax_code_id: "t", schedule: [{ due_date: "2026-12-01", scheduled_qty: "4", received_qty: "0" }, { due_date: "2026-12-15", scheduled_qty: "6", received_qty: "0" }] };
    expect(poLineForEdit(line)).toEqual({ item_id: "i", ordered_qty: "10", unit_price: "5.00", tax_code_id: "t", due_date: "", schedule: [{ due_date: "2026-12-01", quantity: "4" }, { due_date: "2026-12-15", quantity: "6" }] });
    expect(poLineForEdit({ ...line, schedule: [{ due_date: "2026-12-01", scheduled_qty: "10.000" }] })).toMatchObject({ due_date: "2026-12-01", schedule: [] });
  });
});

describe("FE-P1-003 / FE-P1-036 sales order schedules", () => {
  it("maps scheduled_qty to quantity and applies the API's schedule checks", () => {
    expect(scheduleForEdit([{ so_schedule_id: "x", due_date: "2026-12-01", scheduled_qty: "3", fulfilled_qty: "1" }])).toEqual([{ due_date: "2026-12-01", quantity: "3" }]);
    expect(checkSoSchedule([{ due_date: "2026-12-01", quantity: "6" }, { due_date: "2026-12-01", quantity: "1" }], "10", "2026-11-01")).toEqual({ schedule: "Each delivery date may appear only once." });
    expect(checkSoSchedule([{ due_date: "2026-10-01", quantity: "1" }], "10", "2026-11-01")).toHaveProperty("schedule");
    expect(checkSoSchedule([{ due_date: "2026-12-01", quantity: "11" }], "10", "2026-11-01")).toEqual({ schedule: "The schedule adds up to 11, more than the ordered 10." });
    expect(checkSoSchedule([{ due_date: "2026-12-01", quantity: "7" }], "10", "2026-11-01")).toEqual({});
  });
});

describe("FE-P1-004 effective price", () => {
  const price = { unit_price: "120.00", valid_from: "2026-04-01", valid_to: null };
  it("says where the rate comes from", () => {
    expect(priceNote("", price, false)).toMatchObject({ tone: "ok", text: expect.stringContaining("will be used") });
    expect(priceNote("120", price, false)).toMatchObject({ tone: "ok", text: expect.stringContaining("Matches") });
    expect(priceNote("110", price, false)).toMatchObject({ tone: "warn", text: expect.stringContaining("Negotiated rate") });
    expect(priceNote("", null, true)).toMatchObject({ tone: "warn", text: expect.stringContaining("No price-list rate") });
    expect(priceNote("99", null, true)).toMatchObject({ tone: "info" });
  });
});

describe("FE-P1-005 dispatch plan input", () => {
  it("the plan uses the same order, store and lines as the dispatch", () => {
    expect(dispatchPlanInput({ so_id: "s", store_id: "st", lines: [{ so_line_id: "l1", quantity: "5" }], vehicle_no: "MH12AB1234" }))
      .toEqual({ so_id: "s", store_id: "st", lines: [{ so_line_id: "l1", quantity: "5" }] });
    expect(dispatchPlanInput({ so_id: "s", store_id: "st", lines: [{ so_line_id: "l1" }] })).toBeNull();
  });
});

describe("FE-P1-006 schedule import source", () => {
  const base = { customer_id: "c", text: "", file: null, mode: "file" as const };
  it("sends exactly one of file or text, and a file for .xlsx", () => {
    expect(importBody({ ...base, source_type: "XLSX" }).errors).toEqual({ file: "An .xlsx import needs the file." });
    expect(importBody({ ...base, source_type: "XLSX", file: { name: "a.xlsx", base64: "UEsDB", size: 4 } }).body).toEqual({ customer_id: "c", source_type: "XLSX", content_base64: "UEsDB" });
    expect(importBody({ ...base, source_type: "CSV", mode: "text", text: "po,part,date,qty" }).body).toEqual({ customer_id: "c", source_type: "CSV", text: "po,part,date,qty" });
    expect(importBody({ ...base, source_type: "EMAIL", mode: "text", text: "" }).errors).toEqual({ text: "Paste the schedule text." });
    const both = importBody({ ...base, source_type: "CSV", mode: "file", text: "x", file: { name: "a.csv", base64: "YQ==", size: 1 } });
    expect(both.body).toEqual({ customer_id: "c", source_type: "CSV", content_base64: "YQ==" });
    expect(both.body).not.toHaveProperty("text");
  });
});

describe("FE-P1-007 e-invoice actions follow the e-invoice record", () => {
  const e = { mode: "ON", required: true, irn_status: "NONE", irn: null, irn_ack_no: null, irn_ack_date: null, irn_cancelled_at: null, ewb_no: null, ewb_valid_till: null, ewb_vehicle_no: null, ewb_needed: true, gsp_error: null, pending_jobs: [] as string[] };
  const inv = { status: "ISSUED" };
  const now = new Date("2026-11-19T10:00:00Z").getTime();
  it("OFF, consumer sale, pending, generated and failed", () => {
    expect(einvoiceActions(inv, { ...e, mode: "OFF" }, now).generateIrn).toBe(false);
    expect(einvoiceActions(inv, { ...e, required: false }, now).generateIrn).toBe(false);
    expect(einvoiceActions(inv, e, now).generateIrn).toBe(true);
    expect(einvoiceActions(inv, { ...e, irn_status: "QUEUED", pending_jobs: ["IRN_GENERATE"] }, now).generateIrn).toBe(false);
    expect(einvoiceActions(inv, { ...e, irn_status: "FAILED", gsp_error: "Invalid pincode" }, now).generateIrn).toBe(true);
    const gen = { ...e, irn_status: "GENERATED", irn: "abc", irn_ack_date: "2026-11-19T02:00:00Z" };
    expect(einvoiceActions(inv, gen, now)).toMatchObject({ generateIrn: false, cancelIrn: true, generateEwb: true });
    expect(einvoiceActions(inv, { ...gen, ewb_no: "331000" }, now)).toMatchObject({ cancelIrn: false, cancelIrnBlockedBy: "Cancel the e-way bill first.", cancelEwb: true, changeVehicle: true });
    expect(einvoiceActions(inv, { ...gen, irn_ack_date: "2026-11-17T02:00:00Z" }, now).cancelIrnBlockedBy).toMatch(/24 hours/);
    expect(einvoiceActions(inv, { ...e, irn_status: "CANCELLED" }, now)).toMatchObject({ generateIrn: false, generateEwb: false });
    expect(einvoiceActions({ status: "CANCELLED" }, e, now).generateIrn).toBe(false);
  });
});

describe("FE-P1-011 reorder to indent", () => {
  it("prefills plant, item and the suggested quantity", () => {
    expect(indentFromReorder({ unit_id: "u", item_id: "i", suggested_qty: "40.000", available: "2", reorder_point: "10" }))
      .toEqual({ unit_id: "u", lines: [{ item_id: "i", requested_qty: "40.000", purpose: "Below reorder point (2 available, reorder at 10)" }] });
  });
});

describe("FE-P1-012 partial receipt", () => {
  const lines = [
    { po_line_id: "l1", line_no: 1, item_code: "A", ordered_qty: "10", received_qty: "4", pending_qty: "6", max_receivable_qty: "6.6" },
    { po_line_id: "l2", line_no: 2, item_code: "B", ordered_qty: "5", received_qty: "0", pending_qty: "5", max_receivable_qty: "5.5" },
  ];
  const d = (l: Record<string, { qty: string; lot: string }>) => ({ supplier_dc_no: "DC-9", received_at: "", store_id: "s1", lines: l });
  it("sends only the lines with a quantity, within pending plus tolerance", () => {
    const one = receiptBody("po", d({ l1: { qty: "6.6", lot: "SL1" } }), lines);
    expect(one.body).toEqual({ po_id: "po", supplier_dc_no: "DC-9", lines: [{ po_line_id: "l1", store_id: "s1", received_qty: "6.6", supplier_lot_no: "SL1" }] });
    expect(receiptBody("po", d({ l1: { qty: "6.7", lot: "" } }), lines).errors).toEqual({ "line.l1": "At most 6.6 (pending 6 plus tolerance)." });
    expect(receiptBody("po", d({}), lines).errors).toEqual({ lines: "Enter a quantity on at least one line." });
    expect(receiptBody("po", d({ l2: { qty: "0", lot: "" } }), lines).errors).toHaveProperty("line.l2");
  });
});

describe("FE-P1-015 / FE-P1-016 lots", () => {
  it("board and lot page use the API's permission for each stage", () => {
    const at = (o: Row) => lotActions({ status: "IN_PROCESS", is_end: false, unit_id: "u", ...o });
    expect(at({ stage_code: "MOULDING", is_qa_gate: false })[0]).toMatchObject({ label: "Move to next stage", permission: "route.move" });
    expect(at({ stage_code: "FINAL_QA", is_qa_gate: true })[0]).toMatchObject({ label: "QA release → next stage", permission: "qa.approve" });
    const pack = at({ stage_code: "PACKING" });
    expect(pack[1]).toMatchObject({ permission: "route.move" });
    expect(pack[0].when!({ status: "IN_PROCESS", is_end: false })).toBe(false);
    expect(pack[1].when!({ status: "IN_PROCESS" })).toBe(true);
    expect(at({ stage_code: "X" })[0].when!({ status: "HOLD", is_end: false })).toBe(false);
  });
  it("reads every page before filtering by plant", async () => {
    const fx = mockFetch(on("GET", "/api/v1/manufacturing/lots", (req) => {
      const offset = Number(req.query.offset);
      const items = Array.from({ length: offset === 400 ? 50 : 200 }, (_, i) => ({ prod_lot_id: `l${offset + i}` }));
      return json({ items, total: 450, limit: 200, offset });
    }));
    const r = await fetchAllPages("/manufacturing/lots", { status: "IN_PROCESS" });
    expect(r.rows).toHaveLength(450);
    expect(r.truncated).toBe(false);
    expect(fx.calls.map((c) => c.query.offset)).toEqual(["0", "200", "400"]);
    expect(fx.calls.every((c) => c.query.status === "IN_PROCESS" && !("unit_id" in c.query))).toBe(true);
  });
});

describe("FE-P1-017 / FE-P2-006 quality", () => {
  it("says where release happens and flags values outside the plan", () => {
    expect(releaseStep("PROD_LOT", "p1")).toEqual({ text: expect.stringContaining("QA gate"), to: "/manufacturing/lots/p1" });
    expect(releaseStep("GRN_LINE", "g1").to).toBe("/inventory/grns");
    expect(outOfLimits([{ parameter_code: "HARD", name: "Hardness", min_value: "60", max_value: "70", is_key: true }], [{ parameter_code: "HARD", value: "72" }]))
      .toEqual(["Hardness: 72 is outside 60–70 (key parameter)"]);
  });
  it("NCR close needs all 8D steps and a disposition for goods", () => {
    expect(ncrClosePrerequisites({ source_type: "PROD_LOT", disposition: null, steps: [{ step_code: "D1", completed_at: "x" }, { step_code: "D2", completed_at: null }] }))
      .toEqual(["complete steps D2", "record the disposition"]);
    expect(ncrClosePrerequisites({ source_type: "SUPPLIER", disposition: null, steps: [{ step_code: "D1", completed_at: "x" }] })).toEqual([]);
  });
});

describe("FE-P1-024 kaizen actions", () => {
  const find = (acts: ReturnType<typeof kaizenActions>, label: string, r: Row) => acts.filter((a) => a.label === label && (!a.when || a.when(r)));
  it("submitter, evaluator and unrelated reader", () => {
    const approved = { status: "APPROVED" };
    expect(find(kaizenActions(true, false), "Mark implemented", approved)).toHaveLength(1);
    expect(find(kaizenActions(false, true), "Mark implemented", approved)[0]).toMatchObject({ permission: "kaizen.submit" });
    expect(find(kaizenActions(false, false), "Mark implemented", approved)).toHaveLength(0);
    expect(find(kaizenActions(false, false), "Edit", { status: "SUBMITTED" })).toHaveLength(0);
    expect(find(kaizenActions(true, false), "Edit", { status: "SUBMITTED" })).toHaveLength(1);
    expect(find(kaizenActions(true, true), "Evaluate", { status: "SUBMITTED" })).toHaveLength(0);
    expect(find(kaizenActions(true, false), "Cancel", { status: "REJECTED" })).toHaveLength(0);
  });
});

describe("FE-P1-027 route access", () => {
  const as = (perms: string[], mods: string[]) => (path: string) => routeAccess(path, (m) => mods.includes(m), (p) => perms.includes(p)).allowed;
  it("write screens need their API permission; reads need the module", () => {
    const reader = as([], ["procurement", "admin"]);
    expect(reader("/procurement/indents")).toBe(true);
    expect(reader("/procurement/indents/new")).toBe(false);
    expect(reader("/admin/users/new")).toBe(false);
    expect(reader("/admin/users")).toBe(false);
    expect(reader("/admin/settings")).toBe(true);
    expect(reader("/masters/customers")).toBe(true);
    expect(reader("/masters/customers/new")).toBe(false);
    const operator = as(["mnt.breakdown", "route.move"], ["manufacturing"]);
    expect(operator("/maintenance/breakdowns/new")).toBe(true);
    expect(operator("/maintenance/breakdowns")).toBe(false);
    expect(operator("/manufacturing/lots/new")).toBe(true);
    expect(as(["fin.pay"], ["finance"])("/finance/receipts/new")).toBe(false);
    expect(as(["fin.voucher"], ["finance"])("/finance/receipts/new")).toBe(true);
  });

  it("applies the same access rules and exceptions to routes with capitalized segments", () => {
    const reader = as([], ["admin", "procurement"]);
    expect(reader("/ADMIN/Settings")).toBe(true);
    expect(reader("/ADMIN/Users")).toBe(false);
    expect(reader("/Procurement/Indents/New")).toBe(false);
    expect(reader("/Masters/Customers")).toBe(true);
    expect(reader("/Masters/Customers/New")).toBe(false);

    const operator = as(["mnt.breakdown"], ["manufacturing"]);
    expect(operator("/Maintenance/Breakdowns/New")).toBe(true);
    expect(operator("/Maintenance/Breakdowns")).toBe(false);
    expect(as([], ["maintenance"])("/Maintenance/Breakdowns/New")).toBe(false);
  });
});

describe("FE-P1-028 return path", () => {
  it("stays inside the app and never loops through auth pages", () => {
    expect(safeNext("/procurement/indents?status=DRAFT")).toBe("/procurement/indents?status=DRAFT");
    expect(safeNext("//evil.example")).toBeNull();
    expect(safeNext("https://evil.example")).toBeNull();
    expect(safeNext("/\\evil")).toBeNull();
    expect(safeNext("/sign-in?next=/x")).toBeNull();
    expect(safeNext("/setup-2fa")).toBeNull();
    expect(safeNext("/accept-invitation/abc")).toBe("/accept-invitation/abc");
  });
});

describe("FE-P1-019 / FE-P1-030 file names", () => {
  it("server name when readable, else a fallback with the right extension", () => {
    const res = (h: Record<string, string>) => new Response("x", { headers: h });
    expect(chooseFileName(res({ "Content-Disposition": 'attachment; filename="sales_20261119.xlsx"' }), "fallback")).toBe("sales_20261119.xlsx");
    expect(chooseFileName(res({ "Content-Type": "text/csv" }), "payment-run-r1.csv")).toBe("payment-run-r1.csv");
    expect(chooseFileName(res({}), "sales_20261119", "xlsx")).toBe("sales_20261119.xlsx");
    expect(chooseFileName(res({ "Content-Type": "application/pdf" }), "invoice")).toBe("invoice.pdf");
    expect(extensionFor(null, "excel")).toBe("xlsx");
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf")).toBe("résumé.pdf");
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName('a<b>:"c|?*.csv')).toBe("a_b_c_.csv");
  });
});

describe("FE-P1-032 report filters", () => {
  it("preview and export share one query; filters are checked", () => {
    expect(reportQuery(null, "u1")).toEqual({ unit_id: "u1" });
    expect(reportQuery({ date_from: "2026-11-01" }, "u1")).toEqual({ date_from: "2026-11-01" });
    expect(checkReportParams([{ name: "date_from", type: "date" }, { name: "unit_id", type: "uuid" }], { date_from: "01/11/2026", unit_id: "x" }))
      .toEqual({ date_from: "Use a date (YYYY-MM-DD).", unit_id: "Choose from the list." });
  });
});

describe("FE-P1-033 list shapes", () => {
  it("a page object or an array is a list; anything else is not", () => {
    expect(isListShape([])).toBe(true);
    expect(isListShape({ items: [], total: 0 })).toBe(true);
    expect(isListShape({ rows: [] })).toBe(false);
    expect(isListShape("oops")).toBe(false);
  });
});

describe("FE-P1-037 challans", () => {
  it("party and due-back rules, and who can record a return", () => {
    expect(checkChallan({ challan_type: "RETURNABLE", lines: [] })).toEqual({ customer_id: expect.any(String), due_back: expect.any(String) });
    expect(checkChallan({ challan_type: "FOC", due_back: "2026-12-01", lines: [] })).toEqual({ due_back: "Only returnable and job-work challans have a due-back date." });
    expect(checkChallan({ challan_type: "NON_RETURNABLE", lines: [] })).toEqual({ customer_id: "A non-returnable challan needs the customer." });
    expect(checkChallan({ challan_type: "FOC", lines: [{ item_id: "a" }, { item_id: "a" }] })).toEqual({ lines: "Each item may appear on a challan only once." });
    const lines = [{ outstanding_qty: "2" }];
    expect(challanReturnable({ challan_type: "FOC", status: "ISSUED", lines })).toBe(false);
    expect(challanReturnable({ challan_type: "JOB_WORK", status: "PARTIALLY_RETURNED", lines })).toBe(true);
    expect(challanReturnable({ challan_type: "RETURNABLE", status: "RETURNED", lines })).toBe(false);
    expect(challanReturnable({ challan_type: "RETURNABLE", status: "ISSUED", lines: [{ outstanding_qty: "0" }] })).toBe(false);
  });
});

describe("FE-P1-038 bill cancellation", () => {
  it("only the states the API cancels, and BOOKED only when unpaid", () => {
    expect(billCancellable({ status: "PENDING_APPROVAL" })).toBe(false);
    expect(billCancellable({ status: "BOOKED", paid_amount: "100.00" })).toBe(false);
    expect(billCancellable({ status: "BOOKED", paid_amount: "0.00" })).toBe(true);
    expect(billCancellable({ status: "EXCEPTION" })).toBe(true);
    expect(billCancellable({ status: "PAID" })).toBe(false);
  });
});
