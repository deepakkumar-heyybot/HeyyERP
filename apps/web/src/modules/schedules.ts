/**
 * Delivery schedules on purchase and sales order lines (FE-P1-002, FE-P1-003, FE-P1-036).
 * Quantities are compared as exact decimals (three places), never as floating point numbers.
 */
type Row = Record<string, unknown>;

/** A decimal string as an integer number of thousandths; null if it is not a plain decimal. */
export function milli(value: unknown): bigint | null {
  const s = String(value ?? "").trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(3, "0");
  if (frac.length > 3 && /[1-9]/.test(frac.slice(3))) return null; // more precision than the API keeps
  const n = BigInt(m[2]) * 1000n + BigInt(frac.slice(0, 3) || "0");
  return m[1] ? -n : n;
}

export function fromMilli(n: bigint): string {
  const neg = n < 0n;
  const a = neg ? -n : n;
  const whole = a / 1000n;
  const frac = (a % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

export function sumQty(rows: Row[], key = "quantity"): bigint | null {
  let total = 0n;
  for (const r of rows) {
    const q = milli(r[key]);
    if (q === null) return null;
    total += q;
  }
  return total;
}

/**
 * Purchase order lines: either one due date or a schedule (up to 24 dates) that adds up exactly to
 * the ordered quantity, as the API's model validator requires. Keys match the form ("lines.0.schedule").
 */
export function checkPoDeliveries(body: Row): Record<string, string> | null {
  const errors: Record<string, string> = {};
  ((body.lines as Row[]) ?? []).forEach((l, i) => {
    const schedule = (l.schedule as Row[]) ?? [];
    const due = !!l.due_date;
    if (due && schedule.length) errors[`lines.${i}.due_date`] = "Give either one due date or a delivery schedule, not both.";
    else if (!due && !schedule.length) errors[`lines.${i}.due_date`] = "Give a due date, or open the schedule and add delivery dates.";
    if (schedule.length > 24) errors[`lines.${i}.schedule`] = "At most 24 delivery dates per line.";
    if (schedule.length) {
      const dates = schedule.map((s) => String(s.due_date));
      if (new Set(dates).size !== dates.length) errors[`lines.${i}.schedule`] = "Each delivery date may appear only once.";
      const total = sumQty(schedule);
      const ordered = milli(l.ordered_qty);
      if (total !== null && ordered !== null && total !== ordered) {
        errors[`lines.${i}.schedule`] = `The schedule adds up to ${fromMilli(total)}; it must equal the ordered ${fromMilli(ordered)}.`;
      }
    }
  });
  return Object.keys(errors).length ? errors : null;
}

/**
 * Sales order lines: an optional schedule (up to 60 dates), each date once, not before the order
 * date, and not more in total than ordered (the API's check_schedule).
 */
export function checkSoSchedule(schedule: Row[], ordered: unknown, orderDate: string | null | undefined, key = "schedule"): Record<string, string> {
  const errors: Record<string, string> = {};
  const dates = schedule.map((s) => String(s.due_date));
  if (new Set(dates).size !== dates.length) errors[key] = "Each delivery date may appear only once.";
  else if (orderDate && dates.some((d) => d < orderDate)) errors[key] = `A delivery date cannot be before the order date (${orderDate}).`;
  const total = sumQty(schedule);
  const max = milli(ordered);
  if (!errors[key] && total !== null && max !== null && total > max) errors[key] = `The schedule adds up to ${fromMilli(total)}, more than the ordered ${fromMilli(max)}.`;
  return errors;
}

export function checkSoDeliveries(body: Row): Record<string, string> | null {
  const errors: Record<string, string> = {};
  const orderDate = (body.order_date as string | undefined) ?? null;
  ((body.lines as Row[]) ?? []).forEach((l, i) => Object.assign(errors, checkSoSchedule((l.schedule as Row[]) ?? [], l.ordered_qty, orderDate, `lines.${i}.schedule`)));
  return Object.keys(errors).length ? errors : null;
}

/** API output (`scheduled_qty`) to the request shape (`quantity`). */
export function scheduleForEdit(schedule: unknown): Row[] {
  return ((schedule as Row[]) ?? []).map((s) => ({ due_date: s.due_date, quantity: s.scheduled_qty ?? s.quantity }));
}

/** A saved PO line for the edit form: one full-quantity date becomes `due_date`, otherwise the schedule. */
export function poLineForEdit(l: Row): Row {
  const schedule = scheduleForEdit(l.schedule);
  const single = schedule.length === 1 && milli(schedule[0].quantity) === milli(l.ordered_qty);
  return {
    item_id: l.item_id, ordered_qty: l.ordered_qty, unit_price: l.unit_price, tax_code_id: l.tax_code_id,
    due_date: single ? schedule[0].due_date : "",
    schedule: single ? [] : schedule,
  };
}
