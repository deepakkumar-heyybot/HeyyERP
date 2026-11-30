import { describe, expect, it } from "vitest";
import { date, financialYear, money, qty, relativeDays } from "./format";
import { toApiError } from "../api/client";

describe("money", () => {
  it("groups the Indian way without floating point", () => {
    expect(money("482856.00")).toBe("₹4,82,856.00");
    expect(money("12345678901234.5")).toBe("₹1,23,45,67,89,01,234.50");
    expect(money("0.1")).toBe("₹0.10");
    expect(money("-12340")).toBe("−₹12,340.00");
    expect(money(null)).toBe("—");
  });

  it("preserves significant places beyond paise without choosing a rounding rule", () => {
    expect(money("12345678901234.00012500")).toBe("₹1,23,45,67,89,01,234.000125");
    expect(money("-0.001")).toBe("−₹0.001");
    expect(money("1.1000")).toBe("₹1.10");
  });
});

describe("qty", () => {
  it("drops zero decimals of whole numbers and keeps real ones", () => {
    expect(qty("12000.000", "NOS")).toBe("12,000 NOS");
    expect(qty("184.500", "KG")).toBe("184.500 KG");
  });
});

describe("dates", () => {
  it("formats calendar dates without timezone shift", () => {
    expect(date("2026-11-17")).toBe("17 Nov 2026");
  });
  it("counts days", () => {
    expect(relativeDays("2026-11-20", new Date(2026, 10, 17))).toBe("in 3 days");
    expect(relativeDays("2026-11-17", new Date(2026, 10, 17))).toBe("today");
  });
  it("names the financial year from April", () => {
    expect(financialYear(new Date(2026, 2, 31))).toBe("FY 2025-26");
    expect(financialYear(new Date(2026, 3, 1))).toBe("FY 2026-27");
  });
});

describe("API errors", () => {
  const res = (status: number) => new Response(null, { status, headers: { "X-Request-ID": "req-1" } });
  it("shows the backend's own sentence", async () => {
    const e = await toApiError(res(409), { detail: "Not enough stock in RM store" });
    expect(e.message).toBe("Not enough stock in RM store");
    expect(e.requestId).toBe("req-1");
  });
  it("keeps field errors from 422", async () => {
    const e = await toApiError(res(422), { detail: [{ loc: ["body", "gstin"], msg: "Invalid GSTIN" }] });
    expect(e.fieldMessage("gstin")).toBe("Invalid GSTIN");
  });
  it("explains a 404 that may be plant scope", async () => {
    const e = await toApiError(res(404), undefined);
    expect(e.message).toMatch(/plant outside your access/);
  });
});
