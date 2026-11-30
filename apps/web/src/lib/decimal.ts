function plainDecimal(value: unknown): string {
  const text = String(value ?? "").trim();
  if (typeof value !== "number") return text;
  const scientific = /^(-?)([0-9]+)(?:[.]([0-9]+))?e([+-]?[0-9]+)$/.exec(text);
  if (!scientific) return text;
  const [, sign, whole, fraction = "", exponent] = scientific;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}

const decimal = /^(-?)(\d+)(?:\.(\d+))?$/;

export function decimalUnits(value: unknown, places: number): bigint | null {
  const match = decimal.exec(plainDecimal(value));
  if (!match) return null;
  const fraction = match[3] ?? "";
  if (/[1-9]/.test(fraction.slice(places))) return null;
  const magnitude = BigInt(match[2] + fraction.slice(0, places).padEnd(places, "0"));
  return match[1] ? -magnitude : magnitude;
}

export function compareDecimals(left: unknown, right: unknown): -1 | 0 | 1 | null {
  const scale = Math.max(...[left, right].map((value) => decimal.exec(plainDecimal(value))?.[3]?.length ?? 0));
  const a = decimalUnits(left, scale);
  const b = decimalUnits(right, scale);
  if (a === null || b === null) return null;
  return a === b ? 0 : a > b ? 1 : -1;
}
