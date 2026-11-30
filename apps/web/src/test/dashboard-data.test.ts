import { describe, expect, it, vi } from "vitest";
import { loadAllPages, numericValue, stockTone, statusTone } from "../lib/dashboardData";

describe("dashboard data formatting", () => {
  it("keeps absent and invalid numeric values unknown instead of turning them into zero", () => {
    expect(numericValue(undefined)).toBeNull();
    expect(numericValue(null)).toBeNull();
    expect(numericValue("not-a-number")).toBeNull();
    expect(numericValue("0")).toBe(0);
  });

  it("maps API status values to the shared semantic palette", () => {
    expect(statusTone("APPROVED")).toBe("good");
    expect(statusTone("PENDING")).toBe("attention");
    expect(statusTone("OVERDUE")).toBe("critical");
    expect(statusTone("IN_PROGRESS")).toBe("brand");
    expect(statusTone(undefined)).toBe("neutral");
    expect(statusTone("UNRECOGNIZED_STATUS")).toBe("neutral");
  });

  it("uses only the API reorder threshold to classify stock", () => {
    expect(stockTone("0", "10")).toBe("critical");
    expect(stockTone("4", "10")).toBe("attention");
    expect(stockTone("10", "10")).toBe("good");
    expect(stockTone("4", undefined)).toBe("neutral");
  });

  it("loads every page using its returned offset and total", async () => {
    const offsets: number[] = [];
    const loadPage = vi.fn(async (offset: number, limit: number) => {
      offsets.push(offset);
      const items = offset === 0 ? ["a", "b"] : offset === 2 ? ["c", "d"] : ["e"];
      return { items, offset, limit, total: 5 };
    });

    await expect(loadAllPages(loadPage, 2)).resolves.toEqual(["a", "b", "c", "d", "e"]);
    expect(offsets).toEqual([0, 2, 4]);
  });

  it("rejects an incomplete page instead of drawing a partial aggregate as complete", async () => {
    const loadPage = vi.fn(async (offset: number, limit: number) => ({
      items: offset === 0 ? ["a"] : [], offset, limit, total: 2,
    }));
    await expect(loadAllPages(loadPage, 1)).rejects.toThrow(/incomplete/i);
  });
});
