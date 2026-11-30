import { money } from "../lib/format";
import { decimalUnits } from "../lib/decimal";
export { compareDecimals, decimalUnits } from "../lib/decimal";

export function formatPaise(value: bigint): string {
  const magnitude = (value < 0n ? -value : value).toString().padStart(3, "0");
  return money(`${value < 0n ? "-" : ""}${magnitude.slice(0, -2)}.${magnitude.slice(-2)}`);
}

export function sumPaise(values: unknown[]): bigint | null {
  let total = 0n;
  for (const value of values) {
    const units = decimalUnits(value, 2);
    if (units === null) return null;
    total += units;
  }
  return total;
}
