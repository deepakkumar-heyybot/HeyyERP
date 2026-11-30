export type DashboardTone = "brand" | "good" | "attention" | "critical" | "neutral";

export function numericValue(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

const GOOD_STATUSES = new Set([
  "APPROVED", "AVAILABLE", "ACTIVE", "RECEIVED", "PAID", "POSTED", "READY", "PACKED",
  "OK", "ACCEPTED", "COMPLETE", "COMPLETED", "DONE", "PASS", "PASSED", "DELIVERED",
  "RESOLVED", "SETTLED", "MATCHED", "IN_STOCK",
]);
const ATTENTION_STATUSES = new Set([
  "PENDING", "PENDING_APPROVAL", "QA_HOLD", "AWAITING_QA", "DUE_SOON", "QUEUED",
  "SUBMITTED", "PARTIAL", "PARTIALLY_RECEIVED", "PARTIALLY_PAID", "RECOUNT", "AWAITING_DECISION",
]);
const CRITICAL_STATUSES = new Set([
  "REJECTED", "REJECT", "QUARANTINE", "BLOCKED", "EXPIRED", "FAILED", "FAIL", "OVERDUE",
  "ON_HOLD", "HOLD", "SCRAPPED", "BREAKDOWN", "DOWN", "EXCEPTION", "MISMATCH",
]);
const BRAND_STATUSES = new Set([
  "OPEN", "IN_PROGRESS", "MIXING", "SENT", "DISPATCHED", "RELEASED", "PLANNED", "ORDERED",
  "PARTIALLY_DISPATCHED", "INVOICED", "SHIPPED",
]);

export function statusTone(status: string | null | undefined): DashboardTone {
  const normalized = status?.trim().toUpperCase();
  if (!normalized) return "neutral";
  if (GOOD_STATUSES.has(normalized)) return "good";
  if (ATTENTION_STATUSES.has(normalized)) return "attention";
  if (CRITICAL_STATUSES.has(normalized)) return "critical";
  if (BRAND_STATUSES.has(normalized)) return "brand";
  return "neutral";
}

/** Compare stock with the record's own reorder threshold; no extra severity threshold is invented. */
export function stockTone(available: number | string | null | undefined, reorderPoint: number | string | null | undefined): DashboardTone {
  const current = numericValue(available);
  const threshold = numericValue(reorderPoint);
  if (current === null || threshold === null) return "neutral";
  if (current <= 0) return "critical";
  if (current < threshold) return "attention";
  return "good";
}

export type PageResult<T> = { items: T[]; total: number; limit: number; offset: number };

/** Fetch all pages before presenting a complete dashboard aggregate. */
export async function loadAllPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<PageResult<T>>,
  pageSize = 100,
): Promise<T[]> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new Error("The page size must be a positive integer.");
  const all: T[] = [];
  let offset = 0;
  let total: number | undefined;

  for (let pages = 0; pages < 10_000; pages += 1) {
    const page = await fetchPage(offset, pageSize);
    if (!Array.isArray(page.items) || !Number.isSafeInteger(page.total) || page.total < 0
        || page.offset !== offset || !Number.isSafeInteger(page.limit) || page.limit < 1) {
      throw new Error("A dashboard list returned an invalid page.");
    }
    if (total !== undefined && page.total !== total) throw new Error("The dashboard list changed while it was loading. Try again.");
    total = page.total;
    all.push(...page.items);
    if (all.length >= total) return all.slice(0, total);
    if (page.items.length === 0) throw new Error("The dashboard list is incomplete.");
    offset += page.items.length;
  }
  throw new Error("The dashboard list contains too many pages to load safely.");
}

export function countBy<T>(rows: readonly T[], keyOf: (row: T) => string | null | undefined) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = keyOf(row)?.trim();
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, value]) => ({ label, value, tone: statusTone(label) }));
}

export function sumField<T>(rows: readonly T[], valueOf: (row: T) => number | string | null | undefined): number | null {
  if (!rows.length) return null;
  const values = rows.map((row) => numericValue(valueOf(row)));
  if (values.some((value) => value === null)) return null;
  return (values as number[]).reduce((sum, value) => sum + value, 0);
}
