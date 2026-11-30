import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Paperclip } from "lucide-react";
import { Link } from "react-router-dom";
import { ApiError, download } from "../api/client";
import { Card, EmptyState, ErrorAlert, PageHeader, Spinner, TabLinks } from "../components/ui";
import { dateTime } from "../lib/format";
import { AutoTable, Facts } from "../kit/AutoView";
import { call, rowsOf } from "../kit/http";
import { ActionButton, NeedInput, useRequired, type ActionDef } from "../kit/Resource";
import { withDefaults } from "../kit/spec";
import { useCanOpen, useSession } from "../app/session";

type Row = Record<string, unknown>;

/** Module heading with its section tabs, around one tab's content. */
export function Tabbed({ title, subtitle, tabs, children }: {
  title: string; subtitle?: string; tabs: { to: string; label: string; end?: boolean }[]; children: ReactNode;
}) {
  const canOpen = useCanOpen();
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} />
      <TabLinks tabs={tabs.filter((tab) => canOpen(tab.to))} />
      {children}
    </>
  );
}

/** A card that loads one GET and shows it as a table (lists) or facts (objects). */
export function Panel({ title, path, params, query, columns, actions, record, rowLink, notFound = "Nothing recorded yet", render, rowActions, moreTo }: {
  title: string; path: string; params?: Record<string, string>; query?: Record<string, unknown>; columns?: string[];
  actions?: ActionDef[]; record?: Row; rowLink?: (r: Row) => string | null; notFound?: string;
  render?: (data: unknown) => ReactNode;
  /** Link to the full list when the panel shows only the first page (FE-P1-033). */
  moreTo?: string;
  /** Actions on each row; the row's fields plus `params` fill the path. */
  rowActions?: ActionDef[];
}) {
  const { plantId } = useSession();
  const canOpen = useCanOpen();
  const req = useRequired(path);
  const filled = withDefaults(req.data ?? [], query ?? {}, plantId);
  const res = useQuery({ queryKey: ["panel", path, params, filled.query], queryFn: () => call("GET", path, { params, query: filled.query }), retry: false, enabled: !!req.data && filled.missing.length === 0 });
  const missing = res.error instanceof ApiError && res.error.status === 404;
  // Extra information the role may not see: leave it out rather than show a refusal.
  if (res.error instanceof ApiError && res.error.status === 403) return null;
  return (
    <Card title={title} bodyless
      actions={actions?.map((a) => <ActionButton key={a.label} action={a} record={{ ...(record ?? {}), ...(params ?? {}) }} onDone={() => void res.refetch()} />)}>
      {filled.missing.length > 0 && req.data ? <div className="card-body"><NeedInput missing={filled.missing} /></div>
        : res.isPending ? <div className="card-body"><Spinner /></div>
        : missing ? <div className="empty" style={{ padding: 24 }}>{notFound}</div>
        : res.error ? <div className="card-body"><ErrorAlert error={res.error} /></div>
        : render ? render(res.data)
        : Array.isArray(res.data) || rowsOf(res.data).rows.length ? <><AutoTable rows={rowsOf<Row>(res.data).rows} columns={columns} rowLink={rowLink && ((row) => {
              const to = rowLink(row);
              return to && canOpen(to) ? to : null;
            })} empty={notFound}
            rowActions={rowActions && ((r) => rowActions.map((a) => <ActionButton key={a.label} action={{ ...a, params: a.params ?? (() => ({ ...(params ?? {}), ...strings(r) })) }} record={{ ...(record ?? {}), ...r }} onDone={() => void res.refetch()} />))} />
            <Truncated data={res.data} moreTo={moreTo && canOpen(moreTo) ? moreTo : undefined} /></>
        : res.data && typeof res.data === "object" ? <ObjectView data={res.data as Row} empty={notFound} />
        : <div className="empty" style={{ padding: 24 }}>{notFound}</div>}
    </Card>
  );
}

/** "Showing 50 of 120" under a panel that holds only the first page. */
function Truncated({ data, moreTo }: { data: unknown; moreTo?: string }) {
  const { rows, total } = rowsOf(data);
  if (total === null || total <= rows.length) return null;
  return <div className="pager"><span>Showing the first {rows.length} of {total}.</span>{moreTo && <Link to={moreTo} className="btn btn-sm">See all</Link>}</div>;
}

/** Standard "Edit" action: PATCH/PUT with the record's current values pre-filled. */
export function editAction(path: string, permission?: string, label = "Edit", method: "PATCH" | "PUT" = "PATCH"): ActionDef {
  return { label, method, path, permission, initial: (r) => r };
}

export const isStatus = (...s: string[]) => (r: Row) => s.includes(String(r.status));
export const notStatus = (...s: string[]) => (r: Row) => !s.includes(String(r.status));

function strings(r: Row): Record<string, string> {
  return Object.fromEntries(Object.entries(r).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, String(v)]));
}

/** A record's line items with per-line actions (e.g. inspect a GRN line). */
export function LinesCard({ title, rows, columns, actions, record, onDone }: {
  title: string; rows: Row[]; columns?: string[]; actions?: ActionDef[]; record?: Row; onDone?: () => void;
}) {
  return (
    <Card title={`${title} (${rows.length})`} bodyless>
      <AutoTable rows={rows} columns={columns}
        rowActions={actions && ((r) => actions.map((a) => <ActionButton key={a.label} action={a} record={{ ...(record ?? {}), ...r }} onDone={onDone} />))} />
    </Card>
  );
}

/** Facts card for the scalar fields only (nested lists are rendered separately). */
export function Summary({ data, omit }: { data: Row; omit?: string[] }) {
  return <Card title="Details"><Facts data={data} omit={omit} /></Card>;
}

/** Options for a line field picked from the parent record's own lines. */
export function lineOptions(rows: unknown, value: string, label: (r: Row) => string) {
  return ((rows as Row[]) ?? []).map((r) => ({ value: String(r[value]), label: label(r) }));
}

/** "Raise NCR" from the record the problem is about, so the source is filled in. */
export function ncrAction(sourceType: string, idKey: string): ActionDef {
  return {
    label: "Raise NCR", method: "POST", path: "/quality/ncrs", permission: "ncr",
    overrides: (r) => ({ source_type: { hidden: true, default: sourceType }, source_id: { hidden: true, default: r[idKey] } }),
    then: (res) => `/quality/ncrs/${res.ncr_id}`,
  };
}

/** "Put on QA hold" from the record itself. */
export function holdAction(subjectType: string, idKey: string, when?: (r: Row) => boolean): ActionDef {
  return {
    label: "Put on QA hold", method: "POST", path: "/quality/holds", permission: "qa.approve", tone: "danger", when,
    overrides: (r) => ({ subject_type: { hidden: true, default: subjectType }, subject_id: { hidden: true, default: r[idKey] } }),
    then: (res) => `/quality/holds/${res.hold_id}`,
  };
}

/** Any object: its plain fields as facts, each list inside it as a table. */
export function ObjectView({ data, empty = "Nothing recorded yet" }: { data: Row; empty?: string }) {
  const lists = Object.entries(data).filter(([, v]) => Array.isArray(v) && (v as unknown[]).some((x) => x && typeof x === "object"));
  const emptyLists = Object.entries(data).filter(([, v]) => Array.isArray(v) && (v as unknown[]).length === 0);
  const scalars = Object.fromEntries(Object.entries(data).filter(([, v]) => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => typeof x !== "object") && v.length > 0)));
  const hasScalars = Object.keys(scalars).some((k) => !/_id$/.test(k));
  if (!hasScalars && lists.length === 0) return <div className="empty" style={{ padding: 24 }}>{empty}</div>;
  return (
    <div className="stack" style={{ padding: 16 }}>
      {hasScalars && <Facts data={scalars} />}
      {lists.map(([k, v]) => <LinesCard key={k} title={k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())} rows={v as Row[]} />)}
      {lists.length === 0 && emptyLists.length > 0 && <div className="muted small">{emptyLists.map(([k]) => k.replace(/_/g, " ")).join(", ")}: none yet</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Attachments on a kaizen or a breakdown (FE-P1-023, FE-P1-025)        */
/* ------------------------------------------------------------------ */

export const MAX_ATTACHMENTS = 10;
type Attachment = { attachment_id: string; file_name: string; content_type: string; size_bytes: number; uploaded_by_name: string | null; uploaded_at: string };

/**
 * List, upload (one file: name and type are taken from it), download and remove. The API decides
 * who may add or remove; `canAdd` and `managerPermission` only decide which buttons to offer.
 * `uploaded_by_name` is a display name, so the uploader check is a hint and the server's 403 rules.
 */
export function Attachments({ entityType, entityId, canAdd, managerPermission }: {
  entityType: "kaizen" | "breakdown"; entityId: string; canAdd: boolean; managerPermission: string;
}) {
  const { can, me } = useSession();
  const qc = useQueryClient();
  const key = ["attachments", entityType, entityId];
  const list = useQuery({ queryKey: key, queryFn: () => call<Attachment[]>("GET", "/attachments", { query: { entity_type: entityType, entity_id: entityId } }), retry: false });
  const [dl, setDl] = useState<{ id: string | null; error: unknown }>({ id: null, error: null });
  if (list.error instanceof ApiError && list.error.status === 403) return null;
  const files = list.data ?? [];
  const full = files.length >= MAX_ATTACHMENTS;
  const mayRemove = (a: Attachment) => can(managerPermission) || (!!a.uploaded_by_name && a.uploaded_by_name === me.display_name);
  return (
    <Card title={`Attachments${list.data ? ` (${files.length} of ${MAX_ATTACHMENTS})` : ""}`} bodyless
      actions={canAdd && !full ? (
        <ActionButton record={{}} onDone={() => void qc.invalidateQueries({ queryKey: key })} action={{
          label: "Attach a file", method: "POST", path: "/attachments", permission: "kaizen.submit", title: "Attach a photo or PDF",
          overrides: { entity_type: { hidden: true, default: entityType }, entity_id: { hidden: true, default: entityId },
            content_base64: { label: "File", hint: "JPG, PNG, WebP or PDF. The company sets the largest size; a file that is too big is refused." } },
        }} />
      ) : full ? <span className="small muted">At most {MAX_ATTACHMENTS} files</span> : null}>
      {dl.error ? <div className="card-body"><ErrorAlert error={dl.error} /></div> : null}
      {list.isPending ? <div className="card-body"><Spinner /></div>
        : list.error ? <div className="card-body"><ErrorAlert error={list.error} onRetry={() => void list.refetch()} /></div>
        : files.length === 0 ? <EmptyState title="No attachments" />
        : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>File</th><th>Type</th><th className="num">Size</th><th>Added by</th><th>Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{files.map((a) => (
              <tr key={a.attachment_id}>
                <td><Paperclip size={14} aria-hidden="true" /> {a.file_name}</td>
                <td>{a.content_type.split("/")[1]?.toUpperCase()}</td>
                <td className="num">{(a.size_bytes / 1024).toFixed(0)} KB</td>
                <td>{a.uploaded_by_name ?? "—"}</td>
                <td>{dateTime(a.uploaded_at)}</td>
                <td className="num" style={{ whiteSpace: "nowrap" }}>
                  <button type="button" className="btn btn-sm" aria-label={`Download ${a.file_name}`} disabled={dl.id === a.attachment_id}
                    onClick={() => { setDl({ id: a.attachment_id, error: null }); download(`/attachments/${a.attachment_id}/content`, a.file_name).then(() => setDl({ id: null, error: null })).catch((error: unknown) => setDl({ id: null, error })); }}>
                    <Download size={14} />{dl.id === a.attachment_id ? "…" : ""}
                  </button>
                  {mayRemove(a) && (
                    <ActionButton record={{ attachment_id: a.attachment_id }} onDone={() => void qc.invalidateQueries({ queryKey: key })} action={{
                      label: "Remove", method: "POST", path: "/attachments/{attachment_id}/remove", permission: "kaizen.submit", tone: "danger", title: `Remove ${a.file_name}?`,
                      confirm: `Remove ${a.file_name}? Only the person who added it or the record's manager can do this.` }} />
                  )}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
    </Card>
  );
}

/**
 * Whether a record is the signed-in person's own, using the list endpoint's `mine` filter (the API
 * compares its own user ids). /me carries the Better Auth id, which is not the ERP id, so it is
 * never compared with a record's requester or submitter (FE-P0-006, FE-P1-013, FE-P1-024).
 * undefined while unknown; the server's 403 stays the authority.
 */
export function useMine(listPath: string, idKey: string, id: string | undefined, extra: Record<string, unknown> = {}) {
  const { me } = useSession();
  const q = useQuery({
    queryKey: ["mine", listPath, id, extra, me.user_id],
    queryFn: async ({ signal }) => {
      let offset = 0;
      for (;;) {
        signal.throwIfAborted();
        const page = await call("GET", listPath, { query: { ...extra, mine: true, limit: 200, offset } });
        const { rows, total } = rowsOf<Row>(page);
        if (rows.some((r) => String(r[idKey]) === id)) return true;
        offset += rows.length;
        if (total !== null && offset >= total) return false;
        if (!rows.length || total === null) throw new Error("Could not verify record ownership from the paginated list.");
      }
    },
    enabled: !!id,
    retry: false,
  });
  return q.isPending || q.error ? undefined : q.data;
}
