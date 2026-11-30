/**
 * Display formatting. Money and quantities arrive from the API as decimal strings
 * ("482856.00", "12.500"); they are formatted as strings and never pass through floating point.
 */

/** Group an integer string the Indian way: 4,82,856. */
function groupIndian(intPart: string): string {
  if (intPart.length <= 3) return intPart;
  const last3 = intPart.slice(-3);
  const rest = intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${rest},${last3}`;
}

function splitDecimal(value: string): { negative: boolean; int: string; frac: string } | null {
  const m = /^(-?)(\d*)(?:\.(\d*))?$/.exec(value.trim());
  if (!m) return null;
  return { negative: m[1] === "-", int: (m[2] || "0").replace(/^0+(?=\d)/, ""), frac: m[3] ?? "" };
}

/** ₹4,82,856.00 — at least two decimals, preserving significant source digits. Null or empty shows an em dash. */
export function money(value: string | number | null | undefined, { symbol = true } = {}): string {
  if (value === null || value === undefined || value === "") return "—";
  const parts = splitDecimal(String(value));
  if (!parts) return String(value);
  const frac = parts.frac.replace(/0+$/, "").padEnd(2, "0");
  const text = `${symbol ? "₹" : ""}${groupIndian(parts.int)}.${frac}`;
  return parts.negative ? `−${text}` : text;
}

/** 12,000 or 184.500 — trailing zeros of a whole number are dropped, otherwise kept as sent. */
export function qty(value: string | number | null | undefined, uom?: string | null): string {
  if (value === null || value === undefined || value === "") return "—";
  const parts = splitDecimal(String(value));
  if (!parts) return String(value);
  const frac = /^0*$/.test(parts.frac) ? "" : `.${parts.frac}`;
  const text = `${parts.negative ? "−" : ""}${groupIndian(parts.int)}${frac}`;
  return uom ? `${text} ${uom}` : text;
}

/** Percent from a decimal string such as "91.40" → "91.4%". */
export function percent(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toLocaleString("en-IN", { maximumFractionDigits: 1 })}%` : String(value);
}

const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat("en-IN", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
});

/** "2026-11-17" → 17 Nov 2026 (dates are calendar dates: no timezone shift). */
export function date(value: string | null | undefined): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  return DATE.format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

/** ISO timestamp → 17 Nov, 10:42 in the browser's time zone. */
export function dateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : DATE_TIME.format(d);
}

/** "in 3 days", "2 days ago", "today" for a calendar date. */
export function relativeDays(value: string | null | undefined, today = new Date()): string {
  if (!value) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return value;
  const target = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const base = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((target - base) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/** Hours/minutes until (positive) or past (negative) an ISO timestamp: "6h", "1d 4h". */
export function duration(ms: number): string {
  const abs = Math.abs(ms);
  const mins = Math.round(abs / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h${mins % 60 ? ` ${mins % 60}m` : ""}`;
  const days = Math.floor(hours / 24);
  return `${days}d${hours % 24 ? ` ${hours % 24}h` : ""}`;
}

/** SNAKE_CASE status → "Snake case". */
export function humanize(code: string | null | undefined): string {
  if (!code) return "—";
  const s = code.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Indian financial year label for a date: FY 2026-27. */
export function financialYear(d = new Date()): string {
  const start = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `FY ${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export function initials(name: string | null | undefined): string {
  if (!name) return "?";
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

/**
 * The operational calendar date (India), as YYYY-MM-DD (FE-P2-015). Plants work on IST, so a
 * default "today" just after midnight IST must not be yesterday's UTC date.
 */
export function businessDate(d = new Date(), timeZone = "Asia/Kolkata"): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** First day of the business month, YYYY-MM-01. */
export function businessMonth(d = new Date()): string {
  return `${businessDate(d).slice(0, 7)}-01`;
}

/** A server timestamp shown in a datetime-local input (the browser's own time zone). */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A datetime-local value back to an exact instant (ISO with Z). */
export function fromLocalInput(local: string): string {
  const d = new Date(local);
  if (Number.isNaN(d.getTime())) throw new Error(`"${local}" is not a valid date and time`);
  return d.toISOString();
}
