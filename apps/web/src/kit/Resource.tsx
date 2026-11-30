import { useEffect, useId, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Plus, SlidersHorizontal, X } from "lucide-react";
import { ApiError, apiUrl, download } from "../api/client";
import { useCanOpen, useSession } from "../app/session";
import { landingPath } from "../app/routeAccess";
import { Card, Dialog, EmptyState, ErrorAlert, Field, Notice, PageHeader, Pager, SkeletonRows, Spinner, StatusBadge, useToast } from "../components/ui";
import { useListParams } from "../lib/useListParams";
import { useListOrigin, useListReturnState, useReturnToList } from "../lib/listOrigin";
import { AutoTable, AutoView, formatValue, isNumericKey } from "./AutoView";
import { call, fillPath, rowsOf, toQuery, type Method } from "./http";
import { lookupFor } from "./lookups";
import { RefPicker, SchemaForm, useBodyFields, type Overrides } from "./SchemaForm";
import { labelFor, loadSpec, requiredQuery, withDefaults } from "./spec";

type Row = Record<string, unknown>;

export function useOpenAfterSave() {
  const navigate = useNavigate();
  const { me, hasModule, can } = useSession();
  const canOpen = useCanOpen();
  const restore = useReturnToList();
  const state = useListReturnState();
  return (to: string, fallback: "stay" | "landing" = "landing") => {
    if (canOpen(to)) navigate(restore(to), { state });
    else if (fallback === "landing") navigate(landingPath(me.role, hasModule, can), { replace: true });
  };
}

/* ------------------------------------------------------------------ */
/* Lists                                                                */
/* ------------------------------------------------------------------ */

export type Col = { key: string; label?: string; render?: (r: Row) => ReactNode; num?: boolean };
export type FilterDef = string | { name: string; label?: string; emptyLabel?: string; options?: { value: string; label: string }[]; kind?: "text" | "date" | "bool" };

export type ListConfig = {
  title: string;
  subtitle?: string;
  path: string;
  columns: Col[];
  filters?: FilterDef[];
  /**
   * Query parameter that takes the plant chosen in the top bar. By default `unit_id` is sent when
   * the endpoint declares it (FE-P0-003); `false` turns that off for an all-plant list.
   */
  plantParam?: string | false;
  rowLink?: (r: Row) => string | null;
  rowKey?: (r: Row) => string;
  create?: { to: string; label: string; permission?: string };
  actions?: ReactNode;
  query?: Record<string, unknown>;
  empty?: string;
  emptyFiltered?: string;
  pageSize?: number;
  /** Stack cells as labelled cards at phone widths for lists that do not need comparison. */
  mobileCards?: boolean;
  /** Hide the page header (when embedded under a module header). */
  embedded?: boolean;
};

/** The plant parameter a list uses: the configured one, else `unit_id` when the endpoint declares it. */
export function plantParamFor(configured: string | false | undefined, declared: Record<string, unknown> | undefined): string | null {
  if (configured === false) return null;
  if (configured) return configured;
  return declared && "unit_id" in declared ? "unit_id" : null;
}

/** Back to the first page when the plant changes, so an offset from the old plant's list is not reused. */
function useResetOnScope(setOffset: (n: number) => void, offset: number) {
  const { scopeVersion } = useSession();
  const [seen, setSeen] = useState(scopeVersion);
  const reset = seen !== scopeVersion;
  useEffect(() => {
    if (!reset) return;
    if (offset !== 0) setOffset(0);
    else setSeen(scopeVersion);
  }, [offset, reset, scopeVersion, setOffset]);
  return reset ? 0 : offset;
}

/** "Showing: Plant A" or "Showing: all your plants", so the view is not mistaken for the permission. */
export function ScopeNote({ param }: { param: string | null }) {
  const { plant, plants } = useSession();
  if (!param || plants.length < 2) return null;
  return <span className="small muted" role="status">Showing: {plant ? `${plant.code} · ${plant.name}` : "all your plants"}</span>;
}

function useQueryParamSpec(path: string) {
  return useQuery({
    queryKey: ["spec-query", path],
    queryFn: async () => {
      const spec = await loadSpec();
      const op = spec.paths[`/api/v1${path}`]?.get as { parameters?: { name: string; in: string; schema?: Record<string, unknown> }[] } | undefined;
      const out: Record<string, { enum?: string[]; type?: string }> = {};
      for (const p of op?.parameters ?? []) {
        if (p.in !== "query") continue;
        const sch = (p.schema?.anyOf as Record<string, unknown>[] | undefined)?.find((x) => x.type !== "null") ?? p.schema ?? {};
        out[p.name] = { enum: sch.enum as string[] | undefined, type: (sch.format as string) === "date" ? "date" : (sch.type as string) };
      }
      return out;
    },
    staleTime: Infinity,
  });
}

/** A list answer is a bare array or a page object with `items` (FE-P1-033). */
export function isListShape(data: unknown): boolean {
  return Array.isArray(data) || (!!data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items));
}

function FilterControl({ def, value, onChange, specs }: {
  def: FilterDef; value: string; onChange: (v: string) => void; specs: Record<string, { enum?: string[]; type?: string }>;
}) {
  const d = typeof def === "string" ? { name: def } : def;
  const label = d.label ?? (d.name === "q" ? "Search" : labelFor(d.name));
  const sp = specs[d.name] ?? {};
  const id = useId();
  let control: ReactNode;
  if (d.options || sp.enum) {
    const opts = d.options ?? sp.enum!.map((e) => ({ value: e, label: e.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) }));
    control = <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}><option value="">{d.emptyLabel ?? "All"}</option>{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
  } else if (d.kind === "bool" || sp.type === "boolean") {
    control = <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}><option value="">{d.emptyLabel ?? "All"}</option><option value="true">Yes</option><option value="false">No</option></select>;
  } else if (d.kind === "date" || sp.type === "date" || /date|_from$|_to$|as_of|^on$/.test(d.name)) {
    control = <input id={id} type="date" className="input" value={value} onChange={(e) => onChange(e.target.value)} />;
  } else if (lookupFor(d.name)) {
    control = <FilterPicker id={id} name={d.name} value={value} onChange={onChange} />;
  } else {
    control = <input id={id} className="input" value={value} placeholder={d.name === "q" ? "Code or name" : undefined} onChange={(e) => onChange(e.target.value)} />;
  }
  return <div className={`field${d.name === "q" ? " grow" : ""}`}><label htmlFor={id} className="label" style={{ fontSize: 12, fontWeight: 600 }}>{label}</label>{control}</div>;
}

function FilterPicker(p: { id: string; name: string; value: string; onChange: (v: string) => void }) {
  const { plantId } = useSession();
  return <RefPicker {...p} scopeUnit={plantId} />;
}

export function ListPage(cfg: ListConfig) {
  const { plantId, can } = useSession();
  const names = (cfg.filters ?? []).map((f) => (typeof f === "string" ? f : f.name));
  const defaults = Object.fromEntries(names.map((n) => [n, ""])) as Record<string, string>;
  const [stableDefaults] = useState(defaults);
  const lp = useListParams(stableDefaults, cfg.pageSize ?? 50);
  const specs = useQueryParamSpec(cfg.path);
  const req = useRequired(cfg.path);
  const offset = useResetOnScope(lp.setOffset, lp.offset);
  const plantParam = plantParamFor(cfg.plantParam, specs.data);
  const filled = withDefaults(req.data ?? [], { ...cfg.query, ...(plantParam && plantId ? { [plantParam]: plantId } : {}), ...lp.query, limit: lp.limit, offset }, plantId);
  const query = filled.query;
  const list = useQuery({ queryKey: ["list", cfg.path, query], queryFn: () => call("GET", cfg.path, { query }), enabled: !!req.data && !!specs.data && filled.missing.length === 0 });
  const { rows, total } = rowsOf(list.data);
  const badShape = list.data !== undefined && !isListShape(list.data);
  const origin = useListOrigin();
  const canOpen = useCanOpen();
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const filtersId = useId();
  const active = (cfg.filters ?? []).flatMap((def) => {
    const filter = typeof def === "string" ? { name: def } : def;
    const value = lp.filters[filter.name];
    if (!value) return [];
    const label = filter.label ?? (filter.name === "q" ? "Search" : labelFor(filter.name));
    const detail = lookupFor(filter.name) ? null : filter.options?.find((o) => o.value === value)?.label ?? value;
    return [{ name: filter.name, label, detail }];
  });
  const create = cfg.create && canOpen(cfg.create.to) && (!cfg.create.permission || can(cfg.create.permission)) ? cfg.create : null;
  const createLink = create && <Link to={create.to} state={origin} className="btn btn-primary"><Plus size={16} />{create.label}</Link>;

  return (
    <>
      {!cfg.embedded && (
        <PageHeader title={cfg.title} subtitle={cfg.subtitle} actions={<>
          {cfg.actions}
          {createLink}
        </>} />
      )}
      {(names.length > 0 || (cfg.embedded && (createLink || cfg.actions))) && (
        <div className="list-filters" data-expanded={filtersExpanded || undefined}>
          <div className="filters">
            {names.length > 0 && <button type="button" className="btn filter-toggle" aria-expanded={filtersExpanded} aria-controls={filtersId}
              onClick={() => setFiltersExpanded((expanded) => !expanded)}>
              <SlidersHorizontal size={16} aria-hidden="true" />Filters{active.length > 0 && ` (${active.length})`}
            </button>}
            <div id={filtersId} className="filters list-filter-fields" role={names.length > 0 ? "search" : undefined} aria-label={names.length > 0 ? cfg.title + " filters" : undefined}>
              {(cfg.filters ?? []).map((f) => {
                const n = typeof f === "string" ? f : f.name;
                return <FilterControl key={n} def={f} value={lp.filters[n] ?? ""} onChange={(v) => lp.setFilter(n, v)} specs={specs.data ?? {}} />;
              })}
            </div>
            {cfg.embedded && (cfg.actions || createLink) && <div className="filter-actions">{cfg.actions}{createLink}</div>}
          </div>
          {active.length > 0 && <div className="row filter-summary" aria-label="Active filters">
            {active.map(({ name, label, detail }) => (
              <button key={name} type="button" className="btn btn-sm filter-chip" aria-label={`Remove ${label} filter`} onClick={() => lp.setFilter(name, "")}>
                {label}{detail && ` · ${detail}`}<X size={14} aria-hidden="true" />
              </button>
            ))}
            <button type="button" className="btn btn-sm" onClick={lp.clearFilters}>Clear filters</button>
          </div>}
        </div>
      )}
      <ScopeNote param={plantParam} />
      {req.error || specs.error ? <ErrorAlert error={req.error ?? specs.error} title="Could not load the list settings"
        onRetry={() => { if (req.error) void req.refetch(); if (specs.error) void specs.refetch(); }} />
        : filled.missing.length > 0 && req.data ? <NeedInput missing={filled.missing} /> : <Card bodyless>
        {list.error ? <div className="card-body"><ErrorAlert error={list.error}
          title={list.data !== undefined ? "The latest refresh failed" : undefined} onRetry={() => void list.refetch()} /></div>
          : badShape ? <div className="card-body"><ErrorAlert error={new ApiError(0, "The list came back in a form this screen does not understand, so nothing is shown rather than a misleading empty list.", null)} onRetry={() => void list.refetch()} /></div> : (
          <>
            <div className="table-wrap" role="region" aria-label={cfg.title + " results"} tabIndex={0}>
              <table className={cfg.mobileCards ? "table table-primary mobile-records" : "table table-primary"} role={cfg.mobileCards ? "table" : undefined}>
                <caption className="sr-only">{cfg.title}</caption>
                <thead><tr>{cfg.columns.map((c) => <th scope="col" key={c.key} className={c.num ? "num" : undefined}>{c.label ?? labelFor(c.key)}</th>)}</tr></thead>
                {list.isPending ? <SkeletonRows cols={cfg.columns.length} /> : (
                  <tbody role={cfg.mobileCards ? "rowgroup" : undefined}>
                    {rows.map((r, i) => {
                      const target = cfg.rowLink?.(r as Row);
                      const to = target && canOpen(target) ? target : null;
                      return (
                        <tr key={cfg.rowKey?.(r as Row) ?? target ?? i} role={cfg.mobileCards ? "row" : undefined}>
                          {cfg.columns.map((c, j) => (
                            <td key={c.key} role={cfg.mobileCards ? "cell" : undefined} className={c.num || isNumericKey(c.key, (r as Row)[c.key]) ? "num" : undefined}>
                              {cfg.mobileCards && <span className="mobile-record-label" aria-hidden="true">{c.label ?? labelFor(c.key)}</span>}
                              {c.render ? c.render(r as Row) : to && j === 0 ? <Link to={to} state={origin} className="strong">{formatValue(c.key, (r as Row)[c.key])}</Link> : formatValue(c.key, (r as Row)[c.key], r as Row)}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                )}
              </table>
            </div>
            {!list.isPending && rows.length === 0 && <EmptyState title={(Object.keys(lp.query).length && cfg.emptyFiltered) || cfg.empty || "Nothing found"}>{Object.keys(lp.query).length ? "Try clearing the filters." : null}</EmptyState>}
            {total !== null ? <Pager total={total} limit={lp.limit} offset={offset} onChange={lp.setOffset} />
              : rows.length > 0 && <div className="pager"><span>{rows.length} shown</span></div>}
            {!list.isPending && <div className="sr-only" role="status">{total ?? rows.length} results</div>}
          </>
        )}
      </Card>}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Actions                                                              */
/* ------------------------------------------------------------------ */

export type ActionDef = {
  label: string;
  method: Method;
  path: string;
  /** Path parameters; the record's own fields are used by default. */
  params?: (r: Row) => Record<string, string>;
  permission?: string;
  /** Allowed when the person holds any one of these (e.g. GST work: gst or sales.dispatch). */
  anyPermission?: string[];
  when?: (r: Row) => boolean;
  tone?: "primary" | "danger" | "default";
  /** Confirmation text for an action without a body; may depend on the record (e.g. a reversal). */
  confirm?: string | ((r: Row) => string);
  /** Query parameters sent with the request (from the record, or chosen in `queryInputs`). */
  query?: (r: Row) => Record<string, unknown>;
  /** Query parameters the person fills in the dialog (e.g. a month). */
  queryInputs?: { name: string; label: string; type?: "date" | "text"; default?: (r: Row) => string }[];
  overrides?: Overrides | ((r: Row) => Overrides);
  initial?: (r: Row) => Row;
  /** Where to go afterwards: a route built from the response, or stay and refresh. */
  then?: (result: Row, record: Row) => string | void;
  idempotent?: boolean;
  /** GET that returns a file. */
  download?: string;
  title?: string;
  submitLabel?: string;
  /** Path parameters the person chooses in the dialog (e.g. the plant for a per-plant policy). */
  pathInputs?: { name: string; label: string }[];
  /** Name for a downloaded file when the server's name cannot be read. */
  downloadName?: (r: Row) => string;
  /** Endpoint rules beyond the schema; returns field errors keyed like the form. */
  check?: (body: Row, record: Row) => Record<string, string> | null;
  /** Extra content inside the dialog form (e.g. the effect of the action). */
  extra?: (r: Row) => ReactNode;
};

/** The state of an action's request contract (FE-P0-008). */
export type ContractState = "pending" | "unavailable" | "no-body" | "body";
export function contractState(fields: { isPending: boolean; error: unknown; data: unknown }): ContractState {
  if (fields.isPending) return "pending";
  if (fields.error) return "unavailable";
  return Array.isArray(fields.data) && fields.data.length > 0 ? "body" : "no-body";
}

/** Path values still missing for an action (from the record or chosen in the dialog). */
export function missingPathParams(path: string, params: Record<string, string | undefined>): string[] {
  return [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !params[k]);
}

/** A short "where" line for confirmations: the record's plant, when it has one. */
export function plantOf(record: Row): string | null {
  const code = record.unit_code ?? record.plant_code;
  const name = record.unit_name ?? record.plant_name;
  if (code || name) return [code, name].filter(Boolean).join(" · ");
  return null;
}

export function ActionButton({ action, record: currentRecord, onDone }: { action: ActionDef; record: Row; onDone?: () => void }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const [captured, setCaptured] = useState<Row | null>(null);
  const record = open && captured ? captured : currentRecord;
  const openAfterSave = useOpenAfterSave();
  const toast = useToast();
  const qc = useQueryClient();
  const fields = useBodyFields(action.method, action.path, open && !action.download);
  const [extra, setExtra] = useState<Record<string, string>>({});
  const [qvals, setQvals] = useState<Record<string, string>>({});
  // One key per intent: a retry after an unknown outcome reuses it; opening the dialog again makes a new one.
  const [intentKey, setIntentKey] = useState<string>(() => crypto.randomUUID());
  const baseParams = action.params?.(record) ?? Object.fromEntries(Object.entries(record).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, String(v)]));
  const params = { ...baseParams, ...extra };
  const query = { ...(action.query?.(record) ?? {}), ...qvals };
  const missing = [...missingPathParams(action.path, params), ...(action.queryInputs ?? []).filter((q) => !query[q.name]).map((q) => q.name)];
  const finish = (result: Row) => {
    setOpen(false);
    toast(`${action.label}: done`);
    void qc.invalidateQueries();
    const to = action.then?.(result ?? {}, record);
    if (to) openAfterSave(to, "stay");
    onDone?.();
  };
  const mutation = useMutation({
    mutationFn: (body: Row | undefined) => {
      if (missing.length) throw new ApiError(0, "Fill in every required choice first.", null);
      return call<Row>(action.method, action.path, { params, body, query, headers: action.idempotent ? { "Idempotency-Key": intentKey } : undefined });
    },
    onSuccess: (result, body) => { if (body === undefined) finish(result); },
  });
  const [dl, setDl] = useState<{ pending: boolean; error: unknown }>({ pending: false, error: null });

  if (action.permission && !can(action.permission)) return null;
  if (action.anyPermission && !action.anyPermission.some(can)) return null;
  if (action.when && !action.when(currentRecord)) return null;
  const cls = `btn${action.tone === "primary" ? " btn-primary" : action.tone === "danger" ? " btn-danger" : ""}`;

  if (action.download) {
    const fallback = action.downloadName?.(record) ?? action.label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const run = () => {
      setDl({ pending: true, error: null });
      download(fillPath(action.download!, params), fallback)
        .then(() => setDl({ pending: false, error: null }))
        .catch((error: unknown) => setDl({ pending: false, error }));
    };
    return (
      <>
        <button type="button" className="btn" disabled={dl.pending || missing.length > 0} aria-busy={dl.pending || undefined} onClick={run}>
          <Download size={16} />{dl.pending ? "Preparing…" : action.label}
        </button>
        {dl.error ? <ErrorAlert error={dl.error} onRetry={run} /> : null}
      </>
    );
  }

  const overrides = typeof action.overrides === "function" ? action.overrides(record) : action.overrides;
  const state = contractState(fields);
  const where = plantOf(record);
  const openDialog = () => {
    mutation.reset();
    setCaptured(currentRecord);
    setExtra({});
    setIntentKey(crypto.randomUUID());
    setQvals(Object.fromEntries((action.queryInputs ?? []).filter((q) => q.default).map((q) => [q.name, q.default!(record)])));
    setOpen(true);
  };
  const confirmText = typeof action.confirm === "function" ? action.confirm(record) : action.confirm;
  // After an unknown outcome (network failure) the same key is reused, so the server applies it once.
  const lostResponse = mutation.error instanceof ApiError && mutation.error.status === 0;
  return (
    <>
      <button type="button" className={cls} onClick={openDialog}>{action.label}</button>
      <Dialog open={open} title={action.title ?? action.label} onClose={() => setOpen(false)}
        footer={state === "no-body" ? <>
          <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
          <button type="button" className={cls === "btn" ? "btn btn-primary" : cls} disabled={mutation.isPending || missing.length > 0} onClick={() => mutation.mutate(undefined)}>
            {mutation.isPending ? "Working…" : lostResponse ? "Try again" : action.submitLabel ?? action.label}
          </button>
        </> : state !== "body" ? <button type="button" className="btn" onClick={() => setOpen(false)}>Close</button> : undefined}>
        {where && <p className="small muted" style={{ margin: "0 0 8px" }}>Plant: <span className="strong">{where}</span></p>}
        {action.pathInputs?.map((p) => (
          <div key={p.name} className="field">
            <label className="label" htmlFor={`pi-${p.name}`} style={{ fontSize: 13, fontWeight: 600 }}>{p.label} *</label>
            {lookupFor(p.name)
              ? <RefPicker id={`pi-${p.name}`} name={p.name} required value={extra[p.name] ?? ""} onChange={(v) => setExtra({ ...extra, [p.name]: v })} />
              : <input id={`pi-${p.name}`} className="input" required value={extra[p.name] ?? ""} onChange={(e) => setExtra({ ...extra, [p.name]: e.target.value })} />}
          </div>
        ))}
        {action.queryInputs?.map((q) => (
          <div key={q.name} className="field">
            <label className="label" htmlFor={`qi-${q.name}`} style={{ fontSize: 13, fontWeight: 600 }}>{q.label} *</label>
            {lookupFor(q.name)
              ? <RefPicker id={`qi-${q.name}`} name={q.name} required value={qvals[q.name] ?? ""} onChange={(v) => setQvals({ ...qvals, [q.name]: v })} />
              : <input id={`qi-${q.name}`} className="input" type={q.type ?? "text"} required value={qvals[q.name] ?? ""} onChange={(e) => setQvals({ ...qvals, [q.name]: e.target.value })} />}
          </div>
        ))}
        {state === "pending" ? <Spinner label="Loading the form" />
          : state === "unavailable" ? <ErrorAlert error={fields.error} title="This action is not available right now" onRetry={() => void fields.refetch()} />
          : state === "body" ? (
            <SchemaForm method={action.method} path={action.path} overrides={overrides} initial={action.initial?.(record)} plantField={false}
              submitLabel={lostResponse ? "Try again" : action.submitLabel ?? action.label} busy={mutation.isPending} error={mutation.error}
              blockedReason={missing.length ? `Choose ${missing.map(labelFor).join(", ").toLowerCase()} first.` : null}
              check={action.check ? (body) => action.check!(body, record) : undefined} extra={action.extra?.(record)}
              onCancel={() => setOpen(false)} onSubmit={async (body) => { const result = await mutation.mutateAsync(body); return () => finish(result); }} />
          ) : (
            <>
              <p style={{ margin: 0 }}>{confirmText ?? `${action.label}?`}</p>
              {action.extra?.(record)}
              {missing.length > 0 && <p className="small muted">Choose {missing.map(labelFor).join(", ").toLowerCase()} first.</p>}
              <ErrorAlert error={mutation.error} />
              {lostResponse && action.idempotent && <p className="small muted">The answer did not arrive. Trying again is safe: it will not be applied twice.</p>}
            </>
          )}
      </Dialog>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Detail                                                               */
/* ------------------------------------------------------------------ */

export type RelatedList = { title: string; path: string; query: (r: Row) => Record<string, unknown>; columns?: string[]; rowLink?: (r: Row) => string | null };

export type DetailConfig = {
  path: string;
  idParam: string;
  title: (r: Row) => ReactNode;
  subtitle?: (r: Row) => ReactNode;
  status?: (r: Row) => string | null | undefined;
  crumbs: { label: string; to?: string }[];
  actions?: ActionDef[];
  render?: (r: Row, refetch: () => void) => ReactNode;
  omit?: string[];
  tableColumns?: Record<string, string[]>;
  related?: RelatedList[];
};

function Related({ rel, record }: { rel: RelatedList; record: Row }) {
  const q = rel.query(record);
  const res = useQuery({ queryKey: ["list", rel.path, q], queryFn: () => call("GET", rel.path, { query: q }) });
  if (res.error instanceof ApiError && res.error.status === 403) return null;
  return (
    <Card title={rel.title} bodyless>
      {res.isPending ? <div className="card-body"><Spinner /></div> : res.error ? <div className="card-body"><ErrorAlert error={res.error} /></div>
        : <AutoTable rows={rowsOf<Row>(res.data).rows} columns={rel.columns} rowLink={rel.rowLink} />}
    </Card>
  );
}

export function useRequired(path: string) {
  return useQuery({ queryKey: ["spec-required", path], queryFn: () => requiredQuery(path), staleTime: Infinity });
}

/** Shown instead of data when an input the endpoint needs is missing (usually the plant). */
export function NeedInput({ missing }: { missing: string[] }) {
  return (
    <div className="alert alert-info" role="status">
      <div className="alert-body">
        {missing.includes("unit_id") ? "Choose a plant in the top bar to see this." : `Fill in ${missing.map(labelFor).join(", ")} to see this.`}
      </div>
    </div>
  );
}

export function useRecord(path: string, idParam: string, id: string | undefined) {
  return useQuery({ queryKey: ["record", path, id], queryFn: () => call<Row>("GET", path, { params: { [idParam]: id } }), enabled: !!id });
}

export function DetailPage(cfg: DetailConfig) {
  const { id } = useParams();
  const canOpen = useCanOpen();
  const restore = useReturnToList();
  const crumbs = cfg.crumbs.filter((crumb) => !crumb.to || canOpen(crumb.to))
    .map((crumb) => crumb.to ? { ...crumb, to: restore(crumb.to) } : crumb);
  const rec = useRecord(cfg.path, cfg.idParam, id);
  if (rec.isPending) return <Spinner />;
  if (rec.error) return <><PageHeader title="Not available" crumbs={crumbs} /><ErrorAlert error={rec.error} onRetry={() => void rec.refetch()} /></>;
  const r = { ...rec.data, [cfg.idParam]: rec.data[cfg.idParam] ?? id } as Row;
  const status = cfg.status ? cfg.status(r) : (r.status as string | undefined);
  return (
    <>
      <PageHeader
        crumbs={[...crumbs, { label: String(typeof cfg.title(r) === "string" ? cfg.title(r) : "Detail") }]}
        title={<span className="row" style={{ gap: 12 }}>{cfg.title(r)}{status && <StatusBadge status={status} />}</span>}
        subtitle={cfg.subtitle?.(r)}
        actions={cfg.actions?.map((a) => <ActionButton key={a.label} action={a} record={r} onDone={() => void rec.refetch()} />)}
      />
      {cfg.render ? cfg.render(r, () => void rec.refetch()) : <AutoView data={r} omit={cfg.omit} tableColumns={cfg.tableColumns} />}
      {cfg.related?.map((rel) => <Related key={rel.title} rel={rel} record={r} />)}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Create                                                               */
/* ------------------------------------------------------------------ */

export type CreateConfig = {
  title: string;
  subtitle?: string;
  path: string;
  method?: Method;
  crumbs: { label: string; to?: string }[];
  overrides?: Overrides;
  initial?: Row;
  then: (result: Row) => string;
  successMessage?: (result: Row) => string;
  plantField?: boolean;
  submitLabel?: string;
  request?: (body: Row) => Promise<Row>;
  blockedReason?: string | null;
  /** Endpoint rules beyond the schema (e.g. delivery schedules); errors keyed like the form. */
  check?: (body: Row, values: Row) => Record<string, string> | null;
  /** Extra content above the buttons (e.g. a price lookup). */
  extra?: ReactNode;
  onValuesChange?: (values: Row, body: Row | null) => void;
};

export function CreatePage(cfg: CreateConfig) {
  const navigate = useNavigate();
  const canOpen = useCanOpen();
  const openAfterSave = useOpenAfterSave();
  const restore = useReturnToList();
  const { me, hasModule, can } = useSession();
  const crumbs = cfg.crumbs.filter((crumb) => !crumb.to || canOpen(crumb.to))
    .map((crumb) => crumb.to ? { ...crumb, to: restore(crumb.to) } : crumb);
  const returnPath = crumbs.filter((crumb) => crumb.to).at(-1)?.to ?? landingPath(me.role, hasModule, can);
  // Another screen may hand over a prefilled draft (e.g. "Raise indent" from a reorder row).
  const handed = (useLocation().state as { prefill?: Row } | null)?.prefill;
  const initial = handed ? { ...cfg.initial, ...handed } : cfg.initial;
  const toast = useToast();
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (body: Row) => cfg.request ? cfg.request(body) : call<Row>(cfg.method ?? "POST", cfg.path, { body }),
  });
  const finish = (result: Row) => {
    toast(cfg.successMessage?.(result ?? {}) ?? `${cfg.title}: saved`);
    void qc.invalidateQueries();
    openAfterSave(cfg.then(result ?? {}));
  };
  return (
    <>
      <PageHeader crumbs={[...crumbs, { label: cfg.title }]} title={cfg.title} subtitle={cfg.subtitle} />
      <Card>
        {handed && <Notice>Filled in from the previous screen. Check every field before saving.</Notice>}
        <SchemaForm method={cfg.method ?? "POST"} path={cfg.path} overrides={cfg.overrides} initial={initial} plantField={cfg.plantField}
          submitLabel={cfg.submitLabel ?? "Save"} busy={m.isPending} error={m.error} blockedReason={cfg.blockedReason} check={cfg.check} extra={cfg.extra} onValuesChange={cfg.onValuesChange}
          onCancel={() => navigate(returnPath)} onSubmit={async (body) => { const result = await m.mutateAsync(body); return () => finish(result); }} />
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Report-style pages: a GET with a few inputs, shown as a table        */
/* ------------------------------------------------------------------ */

export function QueryView({ title, subtitle, path, inputs = [], plantParam: configured, columns, rowLink, embedded, transform, empty }: {
  title: string; subtitle?: string; path: string; inputs?: FilterDef[]; plantParam?: string | false; columns?: string[];
  rowLink?: (r: Row) => string | null; embedded?: boolean; transform?: (data: unknown) => Row[] | Row; empty?: string;
}) {
  const { plantId } = useSession();
  const names = inputs.map((f) => (typeof f === "string" ? f : f.name));
  const [stableDefaults] = useState(Object.fromEntries(names.map((n) => [n, ""])) as Record<string, string>);
  const lp = useListParams(stableDefaults);
  const specs = useQueryParamSpec(path);
  const req = useRequired(path);
  const plantParam = plantParamFor(configured, specs.data);
  const filled = withDefaults(req.data ?? [], { ...(plantParam && plantId ? { [plantParam]: plantId } : {}), ...lp.query }, plantId);
  const query = filled.query;
  const res = useQuery({ queryKey: ["view", path, query], queryFn: () => call("GET", path, { query }), enabled: !!req.data && !!specs.data && filled.missing.length === 0 });
  const data = res.data === undefined ? undefined : transform ? transform(res.data) : res.data;
  const page = rowsOf<Row>(data);
  return (
    <>
      {!embedded && <PageHeader title={title} subtitle={subtitle} />}
      {names.length > 0 && (
        <div className="filters">
          {inputs.map((f) => { const n = typeof f === "string" ? f : f.name; return <FilterControl key={n} def={f} value={lp.filters[n] ?? ""} onChange={(v) => lp.setFilter(n, v)} specs={specs.data ?? {}} />; })}
        </div>
      )}
      {req.error || specs.error ? <ErrorAlert error={req.error ?? specs.error} title="Could not load the report settings"
        onRetry={() => { if (req.error) void req.refetch(); if (specs.error) void specs.refetch(); }} />
        : filled.missing.length > 0 && req.data ? <NeedInput missing={filled.missing} /> : res.isPending ? <Spinner /> : res.error ? <ErrorAlert error={res.error} onRetry={() => void res.refetch()} /> : Array.isArray(data) || rowsOf(data).rows.length || (data && typeof data === "object" && "items" in (data as object)) ? (
        <Card bodyless>
          <AutoTable rows={page.rows} columns={columns} rowLink={rowLink} empty={empty} label={title} />
          {page.total !== null && page.total > page.rows.length && <div className="pager" role="status">
            Showing {page.rows.length} of {page.total}. Narrow your filters to see more specific results.
          </div>}
        </Card>
      ) : data && typeof data === "object" ? <AutoView data={data as Row} /> : <Card><span className="muted">No data</span></Card>}
    </>
  );
}

/** Build an absolute API link (for plain anchors, e.g. a public page). */
export const apiHref = (path: string, query?: Record<string, unknown>) => `${apiUrl(path)}${toQuery(query)}`;
export { Field };
