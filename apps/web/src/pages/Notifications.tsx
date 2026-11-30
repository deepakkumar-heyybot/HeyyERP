import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap, type Schemas } from "../api/client";
import { useCanOpen } from "../app/session";
import { Card, EmptyState, ErrorAlert, Notice, PageHeader, Spinner } from "../components/ui";
import { dateTime } from "../lib/format";

type Notification = Schemas["NotificationOut"];

/** Where a notification's record lives in the app. Unknown types are shown without a link. */
const ROUTES: Record<string, (id: string) => string> = {
  approval: (id) => `/approvals/${id}`,
  approval_instance: (id) => `/approvals/${id}`,
  purchase_order: (id) => `/procurement/purchase-orders/${id}`,
  indent: (id) => `/procurement/indents/${id}`,
  rfq: (id) => `/procurement/rfqs/${id}`,
  grn: (id) => `/inventory/grns/${id}`,
  stock_count: (id) => `/inventory/counts/${id}`,
  ncr: (id) => `/quality/ncrs/${id}`,
  sales_order: (id) => `/sales/orders/${id}`,
  customer_invoice: (id) => `/sales/invoices/${id}`,
  vendor: (id) => `/masters/vendors/${id}`,
};

export function linkFor(n: Pick<Notification, "reference_type" | "reference_id">): string | null {
  if (!n.reference_type || !n.reference_id) return null;
  const type = n.reference_type.toLowerCase();
  if (!Object.hasOwn(ROUTES, type) || n.reference_id === "." || n.reference_id === "..") return null;
  return ROUTES[type](encodeURIComponent(n.reference_id));
}

/** The API returns the newest notifications up to `limit` (no offset); "Show more" raises the limit. */
const STEP = 50;
const MAX = 100; // the API's largest limit
const COUNT_KEY = ["notifications", "count"];

export function NotificationsPage() {
  const [query] = useSearchParams();
  const unreadOnly = query.get("show") !== "all";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canOpen = useCanOpen();
  const [limit, setLimit] = useState(STEP);
  const [status, setStatus] = useState<{ message: string; tone: "ok" | "warn" } | null>(null);
  const list = useQuery({
    queryKey: ["notifications", unreadOnly, limit],
    queryFn: () => unwrap(api.GET("/api/v1/notifications", { params: { query: { unread: unreadOnly || undefined, limit } } })),
  });
  // Share the shell's count and refresh it through the same notifications invalidation.
  const count = useQuery({
    queryKey: COUNT_KEY,
    queryFn: () => unwrap(api.GET("/api/v1/notifications/count")),
    retry: false,
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["notifications"] });
  const markRead = useMutation({
    mutationFn: (id: string) => unwrap(api.POST("/api/v1/notifications/{notification_id}/read", { params: { path: { notification_id: id } } })),
    onSuccess: refresh,
  });
  const readAll = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/notifications/read-all")),
    onSuccess: (updated) => {
      qc.setQueryData(COUNT_KEY, updated);
      setStatus({ message: "All notifications are marked as read.", tone: "ok" });
      return refresh();
    },
  });
  const busy = markRead.isPending || readAll.isPending;

  /** Mark read (and say so if that failed), then open the record only when the role can open that screen. */
  const open = async (n: Notification) => {
    if (busy) return;
    setStatus(null);
    const to = linkFor(n);
    const restricted = !!to && !canOpen(to);
    try {
      await markRead.mutateAsync(n.notification_id);
    } catch {
      setStatus({
        message: "This notification could not be marked as read. It stays unread." + (restricted ? " Your role cannot open this record." : ""),
        tone: "warn",
      });
      return;
    }
    if (to && !restricted) navigate(to);
    else setStatus({
      message: "Notification marked as read." + (restricted ? " Your role cannot open this record." : ""),
      tone: "ok",
    });
  };

  return (
    <>
      <PageHeader
        title="Notifications"
        subtitle="Approvals, reminders and alerts sent to you"
        actions={<>
          <button type="button" className="btn" disabled={busy || list.isFetching || count.isFetching} onClick={() => void refresh()}>Refresh</button>
          <button type="button" className="btn" disabled={busy || (count.isSuccess && count.data.unread === 0)}
            onClick={() => { setStatus(null); readAll.mutate(); }}>{readAll.isPending ? "Marking as read…" : "Mark all as read"}</button>
        </>}
      />
      <nav className="tabs" aria-label="Notification view">
        <Link to="/notifications" className={unreadOnly ? "tab active" : "tab"} aria-current={unreadOnly ? "page" : undefined}>Unread</Link>
        <Link to="/notifications?show=all" className={!unreadOnly ? "tab active" : "tab"} aria-current={!unreadOnly ? "page" : undefined}>All</Link>
      </nav>
      <p className="small muted" role="status">{count.isSuccess ? `${count.data.unread} unread` : count.isPending ? "Loading unread count…" : ""}</p>
      <ErrorAlert error={count.error} title="Could not load the unread count" onRetry={() => void count.refetch()} />
      <ErrorAlert error={readAll.error} />
      {status && <Notice tone={status.tone}>{status.message}</Notice>}
      <p className="small muted" role="status">
        {list.isSuccess ? `${list.data.length} ${unreadOnly ? "unread " : ""}${list.data.length === 1 ? "notification" : "notifications"} shown` : null}
      </p>
      <Card bodyless>
        {list.isPending ? <div className="card-body"><Spinner /></div>
          : list.error ? <div className="card-body"><ErrorAlert error={list.error} onRetry={() => void list.refetch()} /></div>
          : list.data.length === 0 ? <EmptyState title={unreadOnly ? "You're all caught up" : "No notifications yet"} />
          : <ul aria-label={unreadOnly ? "Unread notifications" : "All notifications"} style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {list.data.map((n) => {
              const to = linkFor(n);
              const canOpenRecord = !!to && canOpen(to);
              const content = <>
                <span className="strong" style={{ display: "block" }}>{n.subject || "Notification"}</span>
                {n.body && <span className="small muted" style={{ whiteSpace: "pre-line" }}>{n.body}</span>}
                <span className="row small muted">
                  <span>{n.read_at ? "Read" : "Unread"}</span>
                  <time dateTime={n.created_at}>{dateTime(n.created_at)}</time>
                  {to && !canOpenRecord && <span>Record access restricted</span>}
                </span>
              </>;
              return (
                <li key={n.notification_id} style={{ borderBottom: "1px solid var(--line-soft)", overflowWrap: "anywhere" }}>
                  {!n.read_at ? (
                    <button type="button" className="list-row" disabled={busy} onClick={() => void open(n)}
                      style={{ display: "block", width: "100%", border: 0, minHeight: 44, background: "var(--accent-soft)", color: "inherit", textAlign: "left" }}>
                      {content}
                      <span className="small">{markRead.isPending && markRead.variables === n.notification_id ? "Marking as read…" : canOpenRecord ? "Mark as read and open record" : "Mark as read"}</span>
                    </button>
                  ) : canOpenRecord ? (
                    <Link className="list-row" style={{ display: "block", minHeight: 44 }} to={to}>{content}<span className="small">Open record</span></Link>
                  ) : <div className="list-row" style={{ display: "block" }}>{content}</div>}
                </li>
              );
            })}
          </ul>}
        {list.data && list.data.length >= limit && limit < MAX && (
          <div className="pager"><span>Showing the newest {list.data.length}</span><button type="button" className="btn btn-sm" onClick={() => setLimit((l) => Math.min(MAX, l + STEP))}>Show more</button></div>
        )}
        {list.data && list.data.length >= MAX && <div className="pager"><span>Showing the newest {MAX}. Older ones are kept but not listed here.</span></div>}
      </Card>
    </>
  );
}
