/**
 * Reads the backend's OpenAPI spec at runtime so generic forms follow the real request bodies:
 * field names, types, enums, required fields and limits all come from the API itself.
 */
import { businessDate, businessMonth } from "../lib/format";
import { lookupFor } from "./lookups";

type Json = Record<string, unknown>;
type Spec = { paths: Record<string, Record<string, Json>>; components: { schemas: Record<string, Json> } };

let specPromise: Promise<Spec> | null = null;
/** Load the bundled spec once. A failed load is not cached, so "Try again" really retries (FE-P2-011). */
export function loadSpec(): Promise<Spec> {
  specPromise ??= import("../api/openapi.json")
    .then((m) => (m.default ?? m) as unknown as Spec)
    .catch((err: unknown) => {
      specPromise = null;
      throw err instanceof Error ? err : new Error("The form definitions could not be loaded.");
    });
  return specPromise;
}

/** For tests: use a given spec instead of the bundled one. */
export function setSpecForTests(spec: unknown): void {
  specPromise = Promise.resolve(spec as Spec);
}

export type FieldKind =
  | "text" | "textarea" | "decimal" | "integer" | "boolean" | "date" | "datetime" | "time"
  | "enum" | "ref" | "refs" | "lines" | "strings" | "json" | "file";

export type FieldSpec = {
  name: string;
  label: string;
  kind: FieldKind;
  /** A value must be given and it may not be null (shown with an asterisk). */
  required: boolean;
  /** The key is listed as required in the schema (it must be sent, possibly as null). */
  requiredKey?: boolean;
  /** The schema accepts null for this field (so "clear" can be sent as null). */
  nullable?: boolean;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  pattern?: string;
  maxItems?: number;
  enum?: string[];
  ref?: string;
  fields?: FieldSpec[];
  maxLength?: number;
  minItems?: number;
  description?: string;
  default?: unknown;
};

const LONG_TEXT = /(note|notes|description|reason|remarks|comment|comments|body|address|text|root_cause|action|summary|containment|problem|benefit|goals|feedback)$/;

const ACRONYMS: Record<string, string> = {
  id: "", gstin: "GSTIN", pan: "PAN", hsn: "HSN", uom: "UoM", po: "PO", so: "SO", grn: "GRN", rfq: "RFQ", qa: "QA",
  gst: "GST", tds: "TDS", msme: "MSME", ifsc: "IFSC", irn: "IRN", ewb: "E-way bill", fg: "FG", wo: "Work order",
  dc: "DC", kg: "kg", pct: "%", mttr: "MTTR", mtbf: "MTBF", pm: "PM", ncr: "NCR", sla: "SLA", url: "URL", pdf: "PDF", hr: "HR",
};

export function labelFor(name: string): string {
  if (/^(from_|to_)?unit_ids?$/.test(name)) return `${name.startsWith("from") ? "From plant" : name.startsWith("to_") ? "To plant" : "Plant"}${name.endsWith("ids") ? "s" : ""}`;
  if (name.endsWith("_ids")) return labelFor(name.slice(0, -1)) + "s";
  const words = name.replace(/_ids?$/, "").split("_").map((w) => (w in ACRONYMS ? ACRONYMS[w] : w)).filter(Boolean);
  const s = words.join(" ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function resolve(spec: Spec, schema: Json | undefined): Json {
  if (!schema) return {};
  const ref = schema.$ref as string | undefined;
  if (ref) return resolve(spec, spec.components.schemas[ref.split("/").pop()!]);
  return schema;
}

/** Collapse `anyOf: [X, null]` and decimal `anyOf: [number, string]`. */
function unwrapAnyOf(spec: Spec, schema: Json): { schema: Json; nullable: boolean; decimal: boolean } {
  const anyOf = schema.anyOf as Json[] | undefined;
  if (!anyOf) return { schema: resolve(spec, schema), nullable: false, decimal: false };
  const parts = anyOf.map((s) => resolve(spec, s));
  const nonNull = parts.filter((p) => p.type !== "null");
  const nullable = nonNull.length < parts.length;
  const types = new Set(nonNull.map((p) => p.type));
  if (types.has("number") && types.has("string")) return { schema: { type: "number" }, nullable, decimal: true };
  return { schema: nonNull[0] ?? {}, nullable, decimal: false };
}

function toField(spec: Spec, name: string, raw: Json, required: boolean): FieldSpec {
  const { schema, nullable, decimal } = unwrapAnyOf(spec, raw);
  const decimalPart = decimal ? ((raw.anyOf as Json[]).map((x) => resolve(spec, x)).find((x) => x.type === "number") ?? {}) : schema;
  const num = (k: string) => (typeof decimalPart[k] === "number" ? (decimalPart[k] as number) : undefined);
  const base: FieldSpec = {
    name, label: labelFor(name), kind: "text", required: required && !nullable, requiredKey: required, nullable,
    description: (raw.description ?? schema.description) as string | undefined,
    default: raw.default ?? schema.default,
    minimum: num("minimum"), maximum: num("maximum"), exclusiveMinimum: num("exclusiveMinimum"), exclusiveMaximum: num("exclusiveMaximum"),
    minLength: typeof schema.minLength === "number" ? (schema.minLength as number) : undefined,
    pattern: typeof schema.pattern === "string" ? (schema.pattern as string) : undefined,
    maxItems: typeof schema.maxItems === "number" ? (schema.maxItems as number) : undefined,
  };
  const type = schema.type as string | undefined;
  const format = schema.format as string | undefined;
  if (decimal || type === "number") return { ...base, kind: "decimal" };
  if (type === "integer") return { ...base, kind: "integer" };
  if (type === "boolean") return { ...base, kind: "boolean" };
  if (schema.enum) return { ...base, kind: "enum", enum: schema.enum as string[] };
  if (type === "array") {
    const items = unwrapAnyOf(spec, (schema.items ?? {}) as Json).schema;
    if (items.type === "object" || items.properties) {
      return { ...base, kind: "lines", fields: objectFields(spec, items), minItems: schema.minItems as number | undefined };
    }
    const lookup = lookupFor(name);
    if (lookup) return { ...base, kind: "refs", ref: name };
    if (items.enum) return { ...base, kind: "strings", enum: items.enum as string[] };
    return { ...base, kind: "strings" };
  }
  if (type === "object" || schema.additionalProperties) return { ...base, kind: "json" };
  if (/_base64$/.test(name)) return { ...base, kind: "file", label: "File" };
  if (format === "date") return { ...base, kind: "date" };
  if (format === "date-time") return { ...base, kind: "datetime" };
  if (format === "time") return { ...base, kind: "time" };
  if (lookupFor(name)) return { ...base, kind: "ref", ref: name };
  const maxLength = schema.maxLength as number | undefined;
  if ((maxLength && maxLength > 200) || LONG_TEXT.test(name)) return { ...base, kind: "textarea", maxLength };
  return { ...base, kind: "text", maxLength };
}

function objectFields(spec: Spec, schema: Json): FieldSpec[] {
  const s = resolve(spec, schema);
  const req = new Set((s.required as string[] | undefined) ?? []);
  return Object.entries((s.properties ?? {}) as Record<string, Json>).map(([k, v]) => toField(spec, k, v, req.has(k)));
}

/** Thrown when a screen points at an operation the API does not have (never treated as "no body"). */
export class UnknownEndpointError extends Error {
  constructor(method: string, path: string) {
    super(`This action is not available: the API has no ${method.toUpperCase()} ${path}.`);
  }
}

/** The fields of an endpoint's JSON request body, or null when it takes none. */
export async function bodyFields(method: string, path: string): Promise<FieldSpec[] | null> {
  const spec = await loadSpec();
  const op = spec.paths[`/api/v1${path}`]?.[method.toLowerCase()] as Json | undefined;
  if (!op) throw new UnknownEndpointError(method, path);
  const content = (op.requestBody as Json | undefined)?.content as Record<string, Json> | undefined;
  const schema = content?.["application/json"]?.schema as Json | undefined;
  if (!schema) return null;
  return objectFields(spec, schema);
}

/** Query parameters a GET endpoint cannot do without. */
export async function requiredQuery(path: string): Promise<string[]> {
  const spec = await loadSpec();
  const op = spec.paths[`/api/v1${path}`]?.get as { parameters?: { name: string; in: string; required?: boolean }[] } | undefined;
  return (op?.parameters ?? []).filter((p) => p.in === "query" && p.required).map((p) => p.name);
}

/** Sensible values for required inputs the person hasn't set: this month, today, the chosen plant. */
export function withDefaults(required: string[], query: Record<string, unknown>, plantId: string | null) {
  const today = businessDate();
  const defaults: Record<string, string | null> = {
    date_from: businessMonth(), date_to: today, as_of: today, work_date: today,
    month: businessMonth(), unit_id: plantId,
  };
  const out = { ...query };
  for (const r of required) if (out[r] === undefined || out[r] === "" || out[r] === null) out[r] = defaults[r] ?? undefined;
  const missing = required.filter((r) => out[r] === undefined || out[r] === null || out[r] === "");
  return { query: out, missing };
}
