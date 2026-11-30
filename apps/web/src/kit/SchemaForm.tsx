import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { ApiError } from "../api/client";
import { useDraft } from "../app/drafts";
import { useSession } from "../app/session";
import { ErrorAlert, Notice, Spinner } from "../components/ui";
import { compareDecimals } from "../lib/decimal";
import { fromLocalInput, toLocalInput } from "../lib/format";
import { call, rowsOf } from "./http";
import { lookupFor } from "./lookups";
import { bodyFields, labelFor, loadSpec, type FieldSpec } from "./spec";

export type Option = { value: string; label: string };
export type FieldOverride = {
  hidden?: boolean;
  default?: unknown;
  label?: string;
  hint?: string;
  options?: Option[];
  /** Keep this field's draft while it is hidden and leave it out of submitted values. */
  visibleWhen?: (values: Values) => boolean;
  clearOnChange?: readonly string[];
  afterControl?: (value: unknown) => ReactNode;
  /** Extra query for the lookup list (e.g. only APPROVED vendors). */
  lookupQuery?: Record<string, unknown>;
  /** Shown but not editable (e.g. quantities already fulfilled). */
  readOnly?: boolean;
  /** File inputs: accepted MIME types and the largest size in bytes. */
  accept?: string[];
  maxBytes?: number;
};
export type Overrides = Record<string, FieldOverride>;
export type Values = Record<string, unknown>;
export type Errors = Record<string, string>;

/* ------------------------------------------------------------------ */
/* Reference pickers (FE-P1-029, FE-P2-007)                             */
/* ------------------------------------------------------------------ */

const PAGE = 50;
const LIST_LIMIT = 200;

/** Whether a list endpoint declares a query parameter (so it is only sent where supported). */
async function supportsQuery(path: string, name: string): Promise<boolean> {
  const spec = await loadSpec();
  const op = spec.paths[`/api/v1${path}`]?.get as { parameters?: { name: string; in: string }[] } | undefined;
  return !!op?.parameters?.some((p) => p.in === "query" && p.name === name);
}

export type LookupState = "pending" | "denied" | "unavailable" | "empty" | "ready";

export function useLookupOptions(name: string, search: string, extra?: Record<string, unknown>, scopeUnit?: string | null) {
  const lookup = lookupFor(name);
  const query: Record<string, unknown> = {
    limit: lookup?.search ? PAGE : LIST_LIMIT,
    ...lookup?.query,
    ...extra,
    ...(lookup?.search && search ? { q: search } : {}),
  };
  const scoped = !!lookup?.scoped && !!scopeUnit && extra?.unit_id === undefined;
  const result = useQuery({
    // The key names the endpoint, its filters and the plant, so two pickers never share stale rows.
    queryKey: ["lookup", lookup?.path, query, scoped ? scopeUnit : null],
    queryFn: async () => {
      const q = { ...query };
      if (scoped && (await supportsQuery(lookup!.path, "unit_id"))) q.unit_id = scopeUnit;
      const data = await call("GET", lookup!.path, { query: q });
      const { rows, total } = rowsOf<Record<string, unknown>>(data);
      if (!Array.isArray(data) && !(data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items))) {
        throw new ApiError(0, "The list came back in an unexpected shape. Try again or tell your administrator.", null);
      }
      return {
        options: rows.map((r) => ({ value: String(r[lookup!.value]), label: lookup!.label(r), row: r })),
        total: total ?? rows.length,
        truncated: total !== null && total > rows.length,
      };
    },
    enabled: !!lookup,
    staleTime: 60_000,
    retry: false,
  });
  const state: LookupState = result.isPending ? "pending"
    : result.error instanceof ApiError && result.error.status === 403 ? "denied"
    : result.error ? "unavailable"
    : result.data && result.data.options.length === 0 ? "empty" : "ready";
  return { ...result, state, options: result.data?.options ?? [] };
}

type PickerProps = {
  name: string; value: string; onChange: (v: string) => void; required?: boolean; id?: string;
  lookupQuery?: Record<string, unknown>; invalid?: boolean; ariaLabel?: string; describedBy?: string;
  /** Plant the choices must belong to (for plant-scoped lists). */
  scopeUnit?: string | null;
  disabled?: boolean;
};

function LookupProblem({ state, noun, onRetry, error }: { state: LookupState; noun: string; onRetry: () => void; error: unknown }) {
  if (state === "denied") return <span className="small" role="status" style={{ color: "var(--warn)" }}>You don't have access to the list of {noun}. Ask someone who does to fill this in.</span>;
  if (state === "unavailable") {
    return (
      <span className="small row" role="alert" style={{ gap: 8, color: "var(--bad)" }}>
        Could not load {noun}{error instanceof ApiError && error.message ? `: ${error.message}` : "."}
        <button type="button" className="btn btn-sm" onClick={onRetry}>Try again</button>
      </span>
    );
  }
  return null;
}

export function RefPicker({ name, value, onChange, required, id, lookupQuery, invalid, ariaLabel, describedBy, scopeUnit, disabled }: PickerProps) {
  const lookup = lookupFor(name)!;
  const noun = lookup.noun ?? `${name.replace(/_ids?$/, "").replace(/_/g, " ")} choices`;
  const autoId = useId();
  const inputId = id ?? autoId;
  const listId = `${inputId}-list`;
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [debounced, setDebounced] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebounced(text), 250); return () => clearTimeout(t); }, [text]);
  const opts = useLookupOptions(name, lookup.search ? debounced : "", lookupQuery, scopeUnit);
  const selected = opts.options.find((o) => o.value === value);
  const [lastSelection, setLastSelection] = useState<Option>();
  useEffect(() => { if (selected) setLastSelection(selected); }, [selected]);
  const selectedLabel = selected?.label ?? (lastSelection?.value === value ? lastSelection.label : undefined);
  const wrap = useRef<HTMLDivElement>(null);

  if (opts.state === "denied" && lookup.idFallback) {
    return (
      <>
        <input id={inputId} className="input mono" value={value} required={required} disabled={disabled} placeholder="Enter the id"
          aria-label={ariaLabel} aria-describedby={describedBy} onChange={(e) => onChange(e.target.value.trim())} />
        <span className="hint">You can't browse {noun}; enter the id you were given.</span>
      </>
    );
  }
  if (opts.state === "denied" || opts.state === "unavailable") {
    return (
      <>
        <select id={inputId} className="select" disabled value="" aria-label={ariaLabel} aria-describedby={describedBy} aria-invalid={invalid || undefined}>
          <option value="">{value ? selectedLabel || "Chosen earlier" : "Not available"}</option>
        </select>
        <LookupProblem state={opts.state} noun={noun} error={opts.error} onRetry={() => void opts.refetch()} />
      </>
    );
  }

  const small = !lookup.search && !opts.data?.truncated && opts.options.length <= 60;
  if (small) {
    return (
      <>
        <select id={inputId} className="select" value={value} required={required} disabled={disabled || opts.state === "pending"} aria-invalid={invalid || undefined}
          aria-label={ariaLabel} aria-describedby={describedBy} aria-busy={opts.state === "pending" || undefined} onChange={(e) => onChange(e.target.value)}>
          <option value="">{opts.state === "pending" ? "Loading…" : opts.state === "empty" ? `No ${noun} to choose from` : "Choose…"}</option>
          {value && !selected && opts.state !== "pending" && <option value={value}>{selectedLabel || "Chosen earlier (not in this list)"}</option>}
          {opts.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {opts.state === "empty" && <span className="hint">There are no {noun} {scopeUnit && lookup.scoped ? "in this plant " : ""}to choose from.</span>}
      </>
    );
  }

  const matches = opts.options.filter((o) => !text || lookup.search || o.label.toLowerCase().includes(text.toLowerCase())).slice(0, PAGE);
  const filtered = value && !required ? [...matches, { value: "", label: "Clear selection" }] : matches;
  const optionId = (i: number) => `${inputId}-opt-${i}`;
  const choose = (o: Option) => { onChange(o.value); setLastSelection(o.value ? o : undefined); setOpen(false); setText(""); };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") { e.preventDefault(); if (!open) setOpen(true); setActive((a) => open ? Math.max(0, Math.min(a + 1, filtered.length - 1)) : 0); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "End" && open && !text) { e.preventDefault(); setActive(Math.max(0, filtered.length - 1)); }
    else if (e.key === "Enter" && open) { e.preventDefault(); const o = filtered[active]; if (o) choose(o); }
    else if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); setText(""); }
  };
  return (
    <div ref={wrap} style={{ position: "relative" }} onBlur={(e) => { if (!wrap.current?.contains(e.relatedTarget as Node)) { setOpen(false); setText(""); } }}>
      <input
        id={inputId} className="input" role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" autoComplete="off"
        aria-activedescendant={open && filtered[active] ? optionId(active) : undefined}
        aria-invalid={invalid || undefined} aria-label={ariaLabel} aria-describedby={describedBy} disabled={disabled}
        placeholder={value ? selectedLabel || "Selected" : "Type to search…"} value={open ? text : value ? selectedLabel || "Selected" : ""}
        required={required && !value} onFocus={() => { setOpen(true); setText(""); setActive(0); }} onKeyDown={onKey}
        onChange={(e) => { setText(e.target.value); setOpen(true); setActive(0); }}
      />
      {open && (
        <div id={listId} role="listbox" aria-label={ariaLabel ?? noun} className="card" style={{ position: "absolute", zIndex: 30, left: 0, right: 0, top: 42, maxHeight: 260, overflowY: "auto", boxShadow: "0 8px 24px rgb(20 23 31 / .12)" }}>
          {opts.state === "pending" || opts.isFetching && matches.length === 0 ? <div className="card-body"><Spinner /></div>
            : matches.length === 0 ? <div className="card-body muted" role="status">{text ? "No matches" : `No ${noun} to choose from`}</div> : null}
          {filtered.map((o, i) => (
              <div key={o.value} id={optionId(i)} role="option" aria-selected={o.value === value} className="list-row"
                style={{ cursor: "pointer", padding: "9px 12px", background: i === active ? "var(--accent-soft)" : o.value === value ? "var(--bg-subtle, #f3f4f6)" : "transparent" }}
                onMouseDown={(e) => { e.preventDefault(); choose(o); }} onMouseEnter={() => setActive(i)}>
                {o.label}
              </div>
            ))}
          {opts.data?.truncated && <div className="small muted" style={{ padding: "6px 12px" }}>Showing the first {opts.options.length} of {opts.data.total}. Type to narrow the list.</div>}
        </div>
      )}
    </div>
  );
}

function MultiRefPicker({ name, value, onChange, lookupQuery, scopeUnit, describedBy, label }: {
  name: string; value: string[]; onChange: (v: string[]) => void; lookupQuery?: Record<string, unknown>; scopeUnit?: string | null; describedBy?: string; label: string;
}) {
  const lookup = lookupFor(name)!;
  const noun = lookup.noun ?? "choices";
  const opts = useLookupOptions(name, "", lookupQuery, scopeUnit);
  if (opts.state === "pending") return <Spinner />;
  if (opts.state === "denied" || opts.state === "unavailable") return <LookupProblem state={opts.state} noun={noun} error={opts.error} onRetry={() => void opts.refetch()} />;
  const unlisted = name === "unit_ids" ? value.filter((id) => !opts.options.some((option) => option.value === id)) : [];
  const options = [...opts.options, ...unlisted.map((id) => ({ value: id, label: `Previously assigned plant (${id})` }))];
  if (!options.length) return <span className="muted small">Nothing to choose from.</span>;
  return (
    <div role="group" aria-label={label} aria-describedby={describedBy} className="stack" style={{ gap: 4, maxHeight: 200, overflowY: "auto", border: "1px solid var(--line-strong)", borderRadius: 8, padding: "6px 10px" }}>
      {options.map((o) => (
        <label key={o.value} className="check" style={{ minHeight: 32 }}>
          <input type="checkbox" checked={value.includes(o.value)}
            onChange={(e) => onChange(e.target.checked ? [...value, o.value] : value.filter((v) => v !== o.value))} />
          {o.label}
        </label>
      ))}
      {opts.data?.truncated && <span className="small muted">Only the first {opts.options.length} of {opts.data.total} are listed.</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Initial values                                                       */
/* ------------------------------------------------------------------ */

/** Sibling fields filled from a chosen file (FE-P1-025). */
const FILE_NAME_FIELDS = ["file_name", "filename"];
const FILE_TYPE_FIELDS = ["mime_type", "content_type"];

function emptyValue(f: FieldSpec): unknown {
  // An untouched checkbox stays "not set" unless the API documents a default (FE-P0-004).
  if (f.kind === "boolean") return typeof f.default === "boolean" ? f.default : undefined;
  if (f.kind === "lines") return [];
  if (f.kind === "refs") return [];
  if (f.default !== undefined && f.default !== null && typeof f.default !== "object") return String(f.default);
  return "";
}

const lineIdentity = Symbol("form line");
let nextLineIdentity = 0;

function lineValues(fields: FieldSpec[], overrides: Overrides, row: Values, prefix: string) {
  return { ...initialValues(fields, overrides, row, prefix), [lineIdentity]: ++nextLineIdentity };
}

export function initialValues(fields: FieldSpec[], overrides: Overrides, initial: Values = {}, prefix = ""): Values {
  const out: Values = {};
  for (const f of fields) {
    const o = overrides[prefix + f.name] ?? (prefix ? undefined : overrides[f.name]) ?? overrides[f.name];
    let v = initial[f.name] ?? o?.default ?? emptyValue(f);
    if (f.kind === "lines" && Array.isArray(v)) {
      v = (v as Values[]).map((row) => lineValues(f.fields ?? [], overrides, row, `${prefix}${f.name}.`));
      if ((v as Values[]).length === 0 && (f.minItems ?? 0) > 0) v = [lineValues(f.fields ?? [], overrides, {}, `${prefix}${f.name}.`)];
    }
    if (f.kind === "json" && typeof v === "object" && v !== null) v = JSON.stringify(v, null, 2);
    if (f.kind === "strings" && Array.isArray(v)) v = (v as unknown[]).join(", ");
    if ((f.kind === "decimal" || f.kind === "integer") && typeof v === "number") v = String(v);
    if (f.kind === "datetime" && typeof v === "string") v = toLocalInput(v);
    if (f.kind === "date" && typeof v === "string" && v.length > 10) v = v.slice(0, 10);
    if (v === null) v = f.kind === "boolean" ? undefined : f.kind === "lines" || f.kind === "refs" ? [] : "";
    out[f.name] = v;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Client-side checks (FE-P1-031)                                       */
/* ------------------------------------------------------------------ */

function isBlank(v: unknown) {
  return v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
}

const DECIMAL = /^-?\d+(\.\d+)?$/;

/** Problems a person can fix before sending: missing values, ranges, lengths, patterns, line counts. */
export function validate(fields: FieldSpec[], values: Values, overrides: Overrides = {}, prefix = "", keyPrefix = ""): Errors {
  const errors: Errors = {};
  for (const f of fields) {
    const o = overrides[prefix + f.name] ?? overrides[f.name];
    const key = `${keyPrefix}${f.name}`;
    const v = values[f.name];
    const label = o?.label ?? f.label;
    if ((o?.hidden && o.default === undefined) || o?.visibleWhen?.(values) === false) continue;
    if (f.kind === "lines") {
      const rows = ((v as Values[]) ?? []).filter((r) => !rowIsBlank(f.fields ?? [], r));
      if ((f.minItems ?? 0) > rows.length) errors[key] = `Add at least ${f.minItems} ${f.minItems === 1 ? "line" : "lines"}.`;
      if (f.maxItems !== undefined && rows.length > f.maxItems) errors[key] = `No more than ${f.maxItems} lines.`;
      ((v as Values[]) ?? []).forEach((r, i) => {
        if (rowIsBlank(f.fields ?? [], r)) return;
        Object.assign(errors, validate(f.fields ?? [], r, overrides, `${prefix}${f.name}.`, `${key}.${i}.`));
      });
      continue;
    }
    if (isBlank(v)) {
      if (f.required && f.kind !== "boolean" && !o?.hidden) errors[key] = `${label} is required.`;
      continue;
    }
    if (f.kind === "decimal" || f.kind === "integer") {
      const s = String(v).trim();
      if (f.kind === "integer" ? !/^-?\d+$/.test(s) : !DECIMAL.test(s)) { errors[key] = f.kind === "integer" ? "Enter a whole number." : "Enter a number, e.g. 12.5"; continue; }
      const below = (limit: number) => compareDecimals(s, limit) === -1;
      const above = (limit: number) => compareDecimals(s, limit) === 1;
      if (f.kind === "integer" && !Number.isSafeInteger(Number(s))) errors[key] = "Enter a whole number within the supported range.";
      else if (f.minimum !== undefined && below(f.minimum)) errors[key] = `Must be at least ${f.minimum}.`;
      else if (f.exclusiveMinimum !== undefined && !above(f.exclusiveMinimum)) errors[key] = f.exclusiveMinimum === 0 ? "Must be more than 0." : `Must be more than ${f.exclusiveMinimum}.`;
      else if (f.maximum !== undefined && above(f.maximum)) errors[key] = `Must be at most ${f.maximum}.`;
      else if (f.exclusiveMaximum !== undefined && !below(f.exclusiveMaximum)) errors[key] = `Must be less than ${f.exclusiveMaximum}.`;
      continue;
    }
    if (typeof v === "string") {
      const s = v.trim();
      if (f.minLength !== undefined && s.length < f.minLength) errors[key] = `At least ${f.minLength} characters.`;
      else if (f.maxLength !== undefined && s.length > f.maxLength) errors[key] = `At most ${f.maxLength} characters.`;
      else if (f.pattern && f.kind === "text") {
        try { if (!new RegExp(f.pattern).test(s)) errors[key] = `${label} is not in the expected format.`; } catch { /* pattern the browser can't read: leave to the server */ }
      }
      if (f.kind === "json") { try { JSON.parse(s); } catch { errors[key] = `${label} must be valid JSON.`; } }
      if (f.kind === "datetime") { try { fromLocalInput(s); } catch { errors[key] = "Enter a valid date and time."; } }
    }
  }
  return errors;
}

function rowIsBlank(fields: FieldSpec[], row: Values): boolean {
  return fields.every((f) => {
    const v = row[f.name];
    if (f.kind === "boolean") return v === undefined || v === false || v === f.default;
    if (f.kind === "lines") return !Array.isArray(v) || (v as Values[]).every((r) => rowIsBlank(f.fields ?? [], r));
    return isBlank(v) || (f.default !== undefined && String(v) === String(f.default));
  });
}

/* ------------------------------------------------------------------ */
/* Building the request body (FE-P0-004)                                */
/* ------------------------------------------------------------------ */

export type BuildOptions = {
  /** POST: send what was entered. PATCH: send only what changed. PUT: send a full replacement. */
  method?: string;
  /** The values the form opened with, to tell changed from unchanged (PATCH). */
  initial?: Values;
  /** Top-level fields the person changed (an emptied list then means "send []"). */
  touched?: Set<string>;
  overrides?: Overrides;
};

function convert(f: FieldSpec, v: unknown): unknown {
  switch (f.kind) {
    case "integer": {
      const integer = Number(String(v).trim());
      if (!Number.isSafeInteger(integer)) throw new Error(`${f.label} must be a whole number within the supported range.`);
      return integer;
    }
    case "decimal": return String(v).trim(); // decimals stay strings: no float rounding
    case "strings": return String(v).split(",").map((x) => x.trim()).filter(Boolean);
    case "json": try { return JSON.parse(String(v)); } catch { throw new Error(`${f.label} must be valid JSON`); }
    case "datetime": return fromLocalInput(String(v));
    case "text": case "textarea": return typeof v === "string" ? v.trim() : v;
    default: return v;
  }
}

/** One field's value as it would be sent, or `undefined` for "leave it out". */
function sendValue(f: FieldSpec, v: unknown, method: string, touched: boolean): unknown {
  if (f.kind === "boolean") {
    if (typeof v === "boolean") return v;
    return f.requiredKey ? false : undefined;
  }
  if (f.kind === "lines") {
    const rows = ((v as Values[]) ?? []).filter((r) => !rowIsBlank(f.fields ?? [], r)).map((r) => buildBody(f.fields ?? [], r, { method: "POST" }));
    if (rows.length || f.requiredKey || touched || method === "PUT") return rows;
    return undefined;
  }
  if (f.kind === "refs") {
    const arr = (v as string[]) ?? [];
    if (arr.length || f.requiredKey || touched || method === "PUT") return arr;
    return undefined;
  }
  if (isBlank(v)) {
    // Empty: "clear" where the API allows null; otherwise omit and let validation/server explain.
    if (method === "POST") return f.requiredKey && f.nullable ? null : undefined;
    return f.nullable ? null : undefined;
  }
  return convert(f, v);
}

export function buildBody(fields: FieldSpec[], values: Values, opts: BuildOptions = {}): Values {
  const method = (opts.method ?? "POST").toUpperCase();
  const out: Values = {};
  const initialSent = opts.initial ? Object.fromEntries(fields.map((f) => [f.name, safeSend(f, opts.initial![f.name], method)])) : null;
  for (const f of fields) {
    const o = opts.overrides?.[f.name];
    if (o?.visibleWhen?.(values) === false) continue;
    const touched = !!opts.touched?.has(f.name);
    const value = sendValue(f, values[f.name], method, touched);
    if (method === "PATCH" && initialSent && !(o?.hidden && o.default !== undefined)) {
      // Unchanged fields are not resent, so a stale prefill never overwrites a newer server value.
      const previous = initialSent[f.name];
      const unchanged = f.name === "unit_ids" && Array.isArray(value) && Array.isArray(previous)
        ? value.length === previous.length && value.every((id) => previous.includes(id))
        : JSON.stringify(value) === JSON.stringify(previous);
      if (unchanged) continue;
      if (value === undefined) continue;
    }
    if (value !== undefined) out[f.name] = value;
  }
  return out;
}

function safeSend(f: FieldSpec, v: unknown, method: string) {
  try { return sendValue(f, v, method, f.kind === "refs"); } catch { return undefined; }
}

function visibleLineErrors(errors: Errors, fields: FieldSpec[], values: Values): Errors {
  return Object.fromEntries(Object.entries(errors).map(([path, message]) => {
    const visible = path.split(".");
    let currentFields = fields;
    let currentValues = values;
    for (let i = 0; i + 1 < visible.length; i += 2) {
      const field = currentFields.find((candidate) => candidate.name === visible[i] && candidate.kind === "lines");
      const rows = field && currentValues[field.name];
      const submittedIndex = visible[i + 1];
      if (!field || !Array.isArray(rows) || !/^[0-9]+$/.test(submittedIndex)) break;
      const children = field.fields ?? [];
      const retained = (rows as Values[]).flatMap((row, index) => rowIsBlank(children, row) ? [] : [index]);
      const visibleIndex = retained[Number(submittedIndex)];
      if (visibleIndex === undefined) break;
      visible[i + 1] = String(visibleIndex);
      currentFields = children;
      currentValues = rows[visibleIndex] as Values;
    }
    return [visible.join("."), message];
  }));
}

/** Server field errors keyed like the form ("lines.1.quantity"); body-level ones under "". */
export function errorMap(error: unknown): Errors {
  if (!(error instanceof ApiError)) return {};
  const out: Errors = {};
  for (const e of error.fieldErrors) {
    const loc = e.loc[0] === "body" ? e.loc.slice(1) : e.loc;
    out[loc.length ? loc.join(".") : ""] = e.msg;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* One input                                                            */
/* ------------------------------------------------------------------ */

const DEFAULT_ACCEPT = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

export type FileMeta = { name: string; type: string; size: number };

function Input({ f, value, onChange, override, compact, error, scopeUnit, onFile, onPending }: {
  f: FieldSpec; value: unknown; onChange: (v: unknown) => void; override?: FieldOverride; compact?: boolean; error?: string;
  scopeUnit?: string | null; onFile?: (meta: FileMeta | null) => void; onPending?: (pending: boolean) => void;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const invalid = !!error;
  const label = override?.label ?? f.label;
  const hint = override?.hint ?? f.description;
  const describedBy = error || hint ? hintId : undefined;
  const common = { id, "aria-invalid": invalid || undefined, "aria-label": compact ? label : undefined, "aria-describedby": describedBy, disabled: override?.readOnly };
  const [fileState, setFileState] = useState<{ reading: boolean; problem: string | null; name?: string }>({ reading: false, problem: null });
  let control: ReactNode;
  if (override?.options) {
    control = (
      <select {...common} className="select" value={String(f.kind === "boolean" ? value === true : value ?? "")} required={f.required}
        onChange={(e) => onChange(f.kind === "boolean" ? e.target.value === "true" : e.target.value)}>
        {f.kind !== "boolean" && <option value="">Choose…</option>}
        {override.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  } else switch (f.kind) {
    case "boolean":
      control = <label className="check"><input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />{compact ? "" : "Yes"}</label>;
      break;
    case "enum":
      control = (
        <select {...common} className="select" value={String(value ?? "")} required={f.required} onChange={(e) => onChange(e.target.value)}>
          <option value="">{f.required ? "Choose…" : "—"}</option>
          {f.enum!.map((e) => <option key={e} value={e}>{e.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}</option>)}
        </select>
      );
      break;
    case "ref":
      control = <RefPicker id={id} name={f.name} value={String(value ?? "")} required={f.required} onChange={onChange} lookupQuery={override?.lookupQuery}
        invalid={invalid} ariaLabel={compact ? label : undefined} describedBy={describedBy} scopeUnit={scopeUnit} disabled={override?.readOnly} />;
      break;
    case "refs":
      control = <MultiRefPicker name={f.name} value={(value as string[]) ?? []} onChange={onChange} lookupQuery={override?.lookupQuery} scopeUnit={scopeUnit} describedBy={describedBy} label={label} />;
      break;
    case "textarea":
      control = <textarea {...common} className="textarea" rows={compact ? 1 : 3} value={String(value ?? "")} required={f.required} minLength={f.minLength} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "json":
      control = <textarea {...common} className="textarea mono" rows={4} value={String(value ?? "")} placeholder="{ }" onChange={(e) => onChange(e.target.value)} />;
      break;
    case "decimal":
      control = <input {...common} className="input num" inputMode="decimal" value={String(value ?? "")} required={f.required} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "integer":
      control = <input {...common} className="input num" type="number" step={1} min={f.minimum ?? (f.exclusiveMinimum !== undefined ? f.exclusiveMinimum + 1 : undefined)} max={f.maximum} value={String(value ?? "")} required={f.required} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "date":
      control = <input {...common} className="input" type="date" value={String(value ?? "")} required={f.required} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "datetime":
      control = <input {...common} className="input" type="datetime-local" value={String(value ?? "")} required={f.required} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "time":
      control = <input {...common} className="input" type="time" value={String(value ?? "")} required={f.required} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "file": {
      const accept = override?.accept ?? DEFAULT_ACCEPT;
      // Base64 text of maxLength characters holds about 3/4 as many bytes.
      const limit = override?.maxBytes ?? (f.maxLength ? Math.floor((f.maxLength * 3) / 4) : undefined);
      control = (
        <>
          <input {...common} className="input" type="file" accept={accept.join(",")} style={{ paddingTop: 7 }} required={f.required && !value} onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) { onChange(""); onFile?.(null); setFileState({ reading: false, problem: null }); return; }
            if (accept.length && !accept.includes(file.type)) {
              e.target.value = "";
              onChange(""); onFile?.(null);
              setFileState({ reading: false, problem: `This file type (${file.type || "unknown"}) is not accepted. Use ${accept.map((a) => a.split("/")[1].toUpperCase()).join(", ")}.` });
              return;
            }
            if (limit && file.size > limit) {
              e.target.value = "";
              onChange(""); onFile?.(null);
              setFileState({ reading: false, problem: `The file is ${(file.size / 1048576).toFixed(1)} MB; the most allowed is ${(limit / 1048576).toFixed(1)} MB.` });
              return;
            }
            setFileState({ reading: true, problem: null, name: file.name });
            onPending?.(true);
            const reader = new FileReader();
            reader.onload = () => {
              onChange(String(reader.result).replace(/^data:[^,]*,/, ""));
              onFile?.({ name: file.name, type: file.type, size: file.size });
              setFileState({ reading: false, problem: null, name: file.name });
              onPending?.(false);
            };
            reader.onerror = () => {
              onChange(""); onFile?.(null);
              setFileState({ reading: false, problem: "The file could not be read. Choose it again." });
              onPending?.(false);
            };
            reader.readAsDataURL(file);
          }} />
          {fileState.reading && <span className="small muted" role="status">Reading {fileState.name}…</span>}
          {fileState.problem && <span className="error" role="alert">{fileState.problem}</span>}
        </>
      );
      break;
    }
    case "strings":
      control = <input {...common} className="input" value={String(value ?? "")} placeholder={f.enum ? f.enum.join(", ") : "Comma-separated"} onChange={(e) => onChange(e.target.value)} />;
      break;
    default:
      control = <input {...common} className="input" value={String(value ?? "")} required={f.required} minLength={f.minLength} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} />;
  }
  if (compact) return <>{control}{error && <span id={hintId} className="error small" style={{ color: "var(--bad)" }}>{error}</span>}</>;
  const wide = f.kind === "textarea" || f.kind === "json" || f.kind === "refs";
  const labelEl = f.kind === "refs"
    ? <span className="label" style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>{label}{f.required && <span aria-hidden="true" style={{ color: "var(--bad)" }}> *</span>}</span>
    : <label htmlFor={id} className="label" style={{ fontSize: 13, fontWeight: 600, color: "var(--ink)" }}>{label}{f.required && <span aria-hidden="true" style={{ color: "var(--bad)" }}> *</span>}</label>;
  return (
    <div className={`field${wide ? " full" : ""}`} data-field={f.name}>
      {labelEl}
      {control}
      {error ? <span id={hintId} className="error" role="alert">{error}</span> : hint ? <span id={hintId} className="hint">{hint}</span> : null}
      {override?.afterControl?.(value)}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Lines (arrays of objects), with nested lines such as schedules      */
/* ------------------------------------------------------------------ */

const PLANT_SCOPED = new Set(["store_id", "from_store_id", "default_store_id", "fg_store_id", "lot_id", "work_order_id", "machine_id", "mould_id", "instrument_id", "department_id", "account_id", "expense_account_id"]);

function clearPlantInputs(fields: FieldSpec[], values: Values) {
  for (const field of fields) {
    const { name, kind } = field;
    if (kind === "lines" && Array.isArray(values[name])) {
      values[name] = (values[name] as Values[]).map((row) => {
        const next = { ...row };
        clearPlantInputs(field.fields ?? [], next);
        return next;
      });
    } else if (PLANT_SCOPED.has(name)) {
      values[name] = kind === "refs" ? [] : "";
    }
  }
}

function LinesEditor({ f, rows, onChange, overrides, errors, prefix = "", keyPrefix = "", scopeUnit, nested }: {
  f: FieldSpec; rows: Values[]; onChange: (rows: Values[]) => void; overrides: Overrides; errors: Errors;
  prefix?: string; keyPrefix?: string; scopeUnit?: string | null; nested?: boolean;
}) {
  const p = `${prefix}${f.name}.`;
  const ov = (c: FieldSpec) => overrides[`${p}${c.name}`] ?? (nested ? undefined : overrides[c.name]);
  const cols = (f.fields ?? []).filter((c) => c.kind !== "lines" && !ov(c)?.hidden);
  const subLists = (f.fields ?? []).filter((c) => c.kind === "lines" && !ov(c)?.hidden);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const blank = () => lineValues(f.fields ?? [], overrides, {}, p);
  const set = (i: number, key: string, v: unknown) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  const key = `${keyPrefix}${f.name}`;
  const label = overrides[`${prefix}${f.name}`]?.label ?? (nested ? undefined : overrides[f.name]?.label) ?? f.label;
  const hint = overrides[`${prefix}${f.name}`]?.hint;
  const full = f.maxItems !== undefined && rows.length >= f.maxItems;
  return (
    <div className="field full" role="group" aria-label={label} data-field={key}>
      <span className="label" style={{ fontSize: nested ? 12 : 13, fontWeight: 600, color: "var(--ink)" }}>{label}{f.maxItems ? <span className="muted" style={{ fontWeight: 400 }}> (up to {f.maxItems})</span> : null}</span>
      {hint && <span className="hint">{hint}</span>}
      <div className="table-wrap" tabIndex={0} aria-label={`${label} table`} style={{ border: "1px solid var(--line)", borderRadius: 8 }}>
        <table className="table line-editor" role="table" style={{ minWidth: Math.max(nested ? 320 : 480, cols.length * 170) }}>
          <thead>
            <tr>
              <th style={{ width: 36 }}>#</th>
              {cols.map((c) => <th key={c.name}>{ov(c)?.label ?? c.label}{c.required && " *"}</th>)}
              {subLists.map((c) => <th key={c.name}>{ov(c)?.label ?? c.label}</th>)}
              <th style={{ width: 48 }}><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const id = (r as Values & { [lineIdentity]?: number })[lineIdentity] ?? i;
              return <RowWithSubs key={id} i={i} r={r} cols={cols} subLists={subLists} ov={ov} errors={errors} rowKey={`${key}.${i}`} scopeUnit={scopeUnit}
                set={set} remove={() => onChange(rows.filter((_, j) => j !== i))} expanded={!!expanded[id] || subLists.some((child) => Object.keys(errors).some((k) => k.startsWith(`${key}.${i}.${child.name}`)))} toggle={() => setExpanded({ ...expanded, [id]: !expanded[id] })}
                overrides={overrides} prefix={p} lineLabel={label} />;
            })}
          </tbody>
        </table>
      </div>
      <div><button type="button" className="btn btn-sm" disabled={full} onClick={() => onChange([...rows, blank()])}><Plus size={16} />Add {nested ? "row" : "line"}</button></div>
      {errors[key] && <span className="error" role="alert">{errors[key]}</span>}
    </div>
  );
}

function RowWithSubs({ i, r, cols, subLists, ov, errors, rowKey, scopeUnit, set, remove, expanded, toggle, overrides, prefix, lineLabel }: {
  i: number; r: Values; cols: FieldSpec[]; subLists: FieldSpec[]; ov: (c: FieldSpec) => FieldOverride | undefined; errors: Errors; rowKey: string;
  scopeUnit?: string | null; set: (i: number, key: string, v: unknown) => void; remove: () => void; expanded: boolean; toggle: () => void;
  overrides: Overrides; prefix: string; lineLabel: string;
}) {
  return (
    <>
      <tr className="line-editor-row" role="row">
        <td className="muted line-editor-number" role="cell" style={{ paddingTop: 20 }}><span className="line-mobile-label">Line </span>{i + 1}</td>
        {cols.map((c) => (
          <td key={c.name} role="cell" data-field={`${rowKey}.${c.name}`} style={{ minWidth: c.kind === "ref" ? 220 : c.kind === "boolean" ? 60 : 130 }}>
            <span className="line-mobile-label">{ov(c)?.label ?? c.label}{c.required && " *"}</span>
            <Input f={c} compact value={r[c.name]} override={{ ...ov(c), label: `${ov(c)?.label ?? c.label}, ${lineLabel.toLowerCase()} ${i + 1}` }}
              onChange={(v) => set(i, c.name, v)} error={errors[`${rowKey}.${c.name}`]} scopeUnit={scopeUnit} />
          </td>
        ))}
        {subLists.map((c) => {
          const n = ((r[c.name] as Values[]) ?? []).length;
          const bad = Object.keys(errors).some((k) => k.startsWith(`${rowKey}.${c.name}`));
          return (
            <td key={c.name}>
              <button type="button" className="btn btn-sm" aria-expanded={expanded} onClick={toggle} style={bad ? { borderColor: "var(--bad)" } : undefined}>
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{ov(c)?.label ?? c.label} ({n})
              </button>
            </td>
          );
        })}
        <td>
          <button type="button" className="btn btn-ghost btn-sm" aria-label={`Remove ${lineLabel.toLowerCase()} ${i + 1}`} onClick={remove}>
            <Trash2 size={16} />
          </button>
        </td>
      </tr>
      {expanded && subLists.map((c) => (
        <tr key={`${c.name}-sub`} className="line-editor-details" role="row">
          <td />
          <td colSpan={cols.length + subLists.length + 1} style={{ background: "var(--bg-subtle, #f8f9fb)" }}>
            <LinesEditor f={c} rows={(r[c.name] as Values[]) ?? []} onChange={(rows) => set(i, c.name, rows)} overrides={overrides} errors={errors}
              prefix={prefix} keyPrefix={`${rowKey}.`} scopeUnit={scopeUnit} nested />
          </td>
        </tr>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* The form                                                             */
/* ------------------------------------------------------------------ */

export function useBodyFields(method: string, path: string, enabled = true) {
  return useQuery({ queryKey: ["spec", method, path], queryFn: () => bodyFields(method, path), enabled, staleTime: Infinity, retry: false });
}

export type FormProps = {
  method: string; path: string; overrides?: Overrides; initial?: Values;
  onSubmit: (body: Values) => void | (() => void) | Promise<void | (() => void)>; submitLabel?: string; onCancel?: () => void;
  busy?: boolean; error?: unknown; plantField?: boolean;
  /** Told about every change, with the body that would be sent now (or null if it can't be built). */
  onValuesChange?: (values: Values, body: Values | null) => void;
  /** Endpoint rules the schema cannot express (e.g. "a file or text, not both"). Keys as in errorMap. */
  check?: (body: Values, values: Values) => Errors | null;
  /** Shown above the buttons (e.g. a preview of what will happen). */
  extra?: ReactNode;
  /** When set, the submit button is disabled and this says why. */
  blockedReason?: string | null;
  /** Hide the buttons (the caller provides its own). */
  hideActions?: boolean;
};

export function SchemaForm({ method, path, overrides = {}, initial, onSubmit, submitLabel = "Save", onCancel, busy, error, plantField = true, onValuesChange, check, extra, blockedReason, hideActions }: FormProps) {
  const spec = useBodyFields(method, path);
  const { plantId, plant, scopeVersion } = useSession();
  const [values, setValuesState] = useState<Values | null>(null);
  const [opened, setOpened] = useState<{ values: Values; scope: number } | null>(null);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [localErrors, setLocalErrors] = useState<Errors>({});
  const [localError, setLocalError] = useState<unknown>(null);
  const [pendingFiles, setPendingFiles] = useState(0);
  const [scopeNotice, setScopeNotice] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const saving = useRef(false);
  const submittedValues = useRef<Values | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const dirty = !!opened && !!values && JSON.stringify(values) !== JSON.stringify(opened.values);
  const { markClean, confirmDiscard } = useDraft(formRef, dirty);

  const mergedOverrides = useMemo<Overrides>(() => (
    plantField && plantId && overrides.unit_id?.default === undefined
      ? { ...overrides, unit_id: { ...overrides.unit_id, default: plantId } }
      : overrides
  ), [overrides, plantId, plantField]);

  const fields = useMemo(() => spec.data ?? [], [spec.data]);
  const fileNameField = fields.find((f) => FILE_NAME_FIELDS.includes(f.name));
  const fileTypeField = fields.find((f) => FILE_TYPE_FIELDS.includes(f.name));
  const hasFile = fields.some((f) => f.kind === "file");
  const effectiveOverrides = useMemo<Overrides>(() => {
    if (!hasFile) return mergedOverrides;
    const o = { ...mergedOverrides };
    for (const f of [fileNameField, fileTypeField]) if (f) o[f.name] = { ...o[f.name], hidden: true };
    // The accepted file types are the ones the API lists for the type field.
    for (const f of fields) if (f.kind === "file" && fileTypeField?.enum && !o[f.name]?.accept) o[f.name] = { ...o[f.name], accept: fileTypeField.enum };
    return o;
  }, [mergedOverrides, hasFile, fileNameField, fileTypeField, fields]);

  const setValues = (v: Values) => {
    setValuesState(v);
    if (onValuesChange) {
      let body: Values | null = null;
      try { body = buildBody(fields, v, { method, initial: opened?.values, touched, overrides: effectiveOverrides }); } catch { body = null; }
      onValuesChange(v, body);
    }
  };

  useEffect(() => {
    if (spec.data && values === null) {
      const v = initialValues(spec.data, effectiveOverrides, initial);
      setOpened({ values: v, scope: scopeVersion });
      setValues(v);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec.data, values]);

  // The plant changed while this form was open: start again so no store, lot or order of the old
  // plant is sent with the new one (FE-P0-003).
  useEffect(() => {
    if (!plantField || !opened || opened.scope === scopeVersion || !spec.data) return;
    const v = initialValues(spec.data, effectiveOverrides);
    setOpened({ values: v, scope: scopeVersion });
    setTouched(new Set());
    setLocalErrors({});
    setLocalError(null);
    setValues(v);
    if (dirty) setScopeNotice(`You switched the plant to ${plant ? `${plant.code} · ${plant.name}` : "all plants"}. The form was cleared so nothing from the previous plant is sent.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeVersion]);

  // The chosen plant may arrive after the form opened: fill it in if still empty.
  useEffect(() => {
    if (!plantField || !plantId || !values || opened?.scope !== scopeVersion || !fields.some((f) => f.name === "unit_id")) return;
    if (!values.unit_id && !touched.has("unit_id")) {
      setOpened((current) => current && { ...current, values: { ...current.values, unit_id: plantId } });
      setValues({ ...values, unit_id: plantId });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plantField, plantId, values, fields, touched, opened, scopeVersion]);

  if (spec.isPending) return <Spinner label="Loading the form" />;
  if (spec.error) return <ErrorAlert error={spec.error} title="This form is not available" onRetry={() => void spec.refetch()} />;
  if (!values) return <Spinner />;
  const serverErrors = submittedValues.current && submittedValues.current !== values
    ? {} : visibleLineErrors(errorMap(error), fields, values);
  const errors = { ...serverErrors, ...localErrors };
  const visible = fields.filter((f) => {
    const override = effectiveOverrides[f.name];
    return !override?.hidden && override?.visibleWhen?.(values) !== false;
  });
  const scopeUnit = (values.unit_id as string | undefined) || plantId;

  const setField = (name: string, v: unknown) => {
    const next: Values = { ...values, [name]: v };
    // A different plant on the form makes its plant-scoped choices invalid.
    if (name === "unit_id" && v !== values.unit_id) {
      clearPlantInputs(fields, next);
    }
    const cleared = v === values[name] ? [] : effectiveOverrides[name]?.clearOnChange ?? [];
    for (const field of cleared) next[field] = undefined;
    setTouched((t) => new Set(t).add(name));
    setLocalErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) =>
      key !== name && !key.startsWith(name + ".") && !cleared.some((field) => key === field || key.startsWith(field + ".")))));
    setValues(next);
  };
  const setFileMeta = (meta: FileMeta | null) => {
    setValuesState((cur) => {
      const next = { ...(cur ?? {}) };
      if (fileNameField) next[fileNameField.name] = meta?.name ?? "";
      if (fileTypeField) next[fileTypeField.name] = meta?.type ?? "";
      return next;
    });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (pendingFiles > 0 || blockedReason || busy || saving.current) return;
    const problems = validate(fields, values, effectiveOverrides);
    let body: Values | null = null;
    if (Object.keys(problems).length === 0) {
      try {
        body = buildBody(fields, values, { method, initial: opened?.values, touched, overrides: effectiveOverrides });
      } catch (err) {
        setLocalError(err);
        return;
      }
      Object.assign(problems, visibleLineErrors(check?.(body, values) ?? {}, fields, values));
    }
    setLocalErrors(problems);
    if (Object.keys(problems).length || !body) {
      // Move focus to the first field that needs attention.
      const first = Object.keys(problems).find(Boolean);
      if (first) requestAnimationFrame(() => focusProblem(first));
      return;
    }
    if (method.toUpperCase() === "PATCH" && Object.keys(body).length === 0) {
      setLocalError(new ApiError(0, "Nothing has changed, so there is nothing to save.", null));
      return;
    }
    saving.current = true;
    submittedValues.current = values;
    setSubmitting(true);
    try {
      const afterSave = await onSubmit(body);
      if (!formRef.current?.isConnected) return;
      markClean();
      setOpened({ values, scope: scopeVersion });
      if (typeof afterSave === "function") afterSave();
    } catch (err) {
      setLocalError(err);
    } finally {
      saving.current = false;
      setSubmitting(false);
    }
  };

  const generalProblem = localErrors[""] ?? serverErrors[""];
  const describeField = (key: string) => key.split(".").map((part) => /^\d+$/.test(part) ? `row ${Number(part) + 1}` : labelFor(part)).join(" · ");
  const fieldNames = new Set(fields.map((f) => f.name));
  const orphan = Object.entries(errors).filter(([k]) => k && !fieldNames.has(k.split(".")[0]));
  const fieldProblems = Object.entries(errors).filter(([key]) => key && fieldNames.has(key.split(".")[0]));
  const summaryCount = fieldProblems.length;
  const focusProblem = (key: string) => {
    const groups = Array.from(formRef.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []);
    const target = groups.find((node) => node.dataset.field === key) ??
      groups.find((node) => node.dataset.field === key.split(".")[0]);
    target?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
  };
  return (
    <form ref={formRef} className="stack" onSubmit={submit} noValidate>
      {scopeNotice && <Notice tone="warn">{scopeNotice}</Notice>}
      <ErrorAlert error={localError ?? error} showFieldErrors={false} />
      {(summaryCount > 0 || generalProblem) && <div className="alert alert-bad" role="alert">
        <div className="alert-body">
          {summaryCount > 0 && <p className="strong">{summaryCount === 1 ? "One field needs attention." : `${summaryCount} fields need attention.`}</p>}
          {generalProblem && <p>{generalProblem}</p>}
          {summaryCount > 0 && <ul className="field-error-list">{fieldProblems.map(([key]) => (
            <li key={key}><button type="button" className="text-link" onClick={() => focusProblem(key)}>{describeField(key)}</button></li>
          ))}</ul>}
        </div>
      </div>}
      {orphan.length > 0 && <div className="alert alert-error" role="alert"><div className="alert-body">{orphan.map(([k, m]) => <div key={k}>{k}: {m}</div>)}</div></div>}
      <fieldset className="schema-form-fields" disabled={busy || submitting}>
        <div className="form">
        {visible.map((f) => f.kind === "lines" ? (
          <LinesEditor key={f.name} f={f} rows={(values[f.name] as Values[]) ?? []} overrides={effectiveOverrides} errors={errors} scopeUnit={scopeUnit}
            onChange={(rows) => setField(f.name, rows)} />
        ) : (
          <Input key={f.name} f={f} value={values[f.name]} override={effectiveOverrides[f.name]} error={errors[f.name]} scopeUnit={scopeUnit}
            onChange={(v) => setField(f.name, v)} onFile={setFileMeta} onPending={(p) => setPendingFiles((n) => Math.max(0, n + (p ? 1 : -1)))} />
        ))}
        </div>
        {extra}
      </fieldset>
      {!hideActions && (
        <div className="form-actions">
          {blockedReason && <span className="small muted" role="status" style={{ marginRight: "auto" }}>{blockedReason}</span>}
          {onCancel && <button type="button" className="btn" disabled={busy || submitting} onClick={() => { if (confirmDiscard()) { markClean(); onCancel(); } }}>Cancel</button>}
          <button type="submit" className="btn btn-primary" disabled={busy || submitting || pendingFiles > 0 || !!blockedReason} aria-disabled={busy || submitting || pendingFiles > 0 || !!blockedReason || undefined}>
            {busy || submitting ? "Saving…" : pendingFiles > 0 ? "Reading file…" : submitLabel}
          </button>
        </div>
      )}
    </form>
  );
}
