import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Copy, Inbox, Info, X } from "lucide-react";
import { useDraftConfirmation } from "../app/drafts";
import { ApiError } from "../api/client";
import { humanize } from "../lib/format";

/* ---------------- Status badge ---------------- */

type Tone = "ok" | "warn" | "bad" | "info" | "neutral";

const TONES: Record<string, Tone> = {};
const assign = (tone: Tone, codes: string) => codes.split(" ").forEach((c) => (TONES[c] = tone));
assign("ok", "APPROVED AVAILABLE ACTIVE RECEIVED PAID POSTED READY PACKED OK ACCEPTED ACCEPT COMPLETED COMPLETE GENERATED DONE PASS PASSED CONVERTED DELIVERED RETURNED SETTLED MATCHED RESOLVED FG_STORE IN_STOCK");
assign("warn", "PENDING_APPROVAL PENDING QA_HOLD AWAITING_QA MATURING DUE_SOON QUEUED SUBMITTED RECOUNT AWAITING_DECISION PARTIAL WEIGHED NEVER");
assign("bad", "REJECTED REJECT QUARANTINE BLOCKED EXPIRED FAILED FAIL OVERDUE ON_HOLD HOLD SCRAPPED BREAKDOWN DOWN EXCEPTION MISMATCH");
assign("info", "OPEN IN_PROGRESS PARTIALLY_RECEIVED MIXING SENT DISPATCHED RELEASED PLANNED ORDERED PARTIALLY_DISPATCHED PARTIALLY_PAID INVOICED SHIPPED");
assign("neutral", "DRAFT CANCELLED CLOSED INACTIVE CONSUMED SUPERSEDED REVERSED RETIRED NONE");

export function toneFor(status: string | null | undefined): Tone {
  return (status && TONES[status.toUpperCase()]) || "neutral";
}

export function StatusBadge({ status, label, tone }: { status: string | null | undefined; label?: string; tone?: Tone }) {
  return <span className={`badge badge-${tone ?? toneFor(status)}`}>{label ?? humanize(status)}</span>;
}

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/* ---------------- Page structure ---------------- */

export function PageHeader({ title, subtitle, actions, crumbs }: {
  title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; crumbs?: { label: string; to?: string }[];
}) {
  // A page title per screen, so tabs, history and screen readers say where you are (FE-P2-010).
  const text = typeof title === "string" ? title : crumbs?.length ? crumbs[crumbs.length - 1].label : null;
  useEffect(() => { if (text) document.title = `${text} · heyyERP`; }, [text]);
  return (
    <div className="stack" style={{ gap: 10 }}>
      {crumbs && (
        <nav aria-label="Breadcrumb" className="breadcrumb">
          {crumbs.map((c, i) => (
            <span key={i} className="row" style={{ gap: 8 }}>
              {i > 0 && <span aria-hidden="true">/</span>}
              {c.to ? <NavLink to={c.to}>{c.label}</NavLink> : <span aria-current={i === crumbs.length - 1 ? "page" : undefined} style={{ color: "var(--ink)" }}>{c.label}</span>}
            </span>
          ))}
        </nav>
      )}
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions && <div className="row">{actions}</div>}
      </div>
    </div>
  );
}

export function Card({ title, actions, children, bodyless, className = "" }: {
  title?: ReactNode; actions?: ReactNode; children: ReactNode; bodyless?: boolean; className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <div className="card-head">
          {typeof title === "string" ? <h2>{title}</h2> : title}
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      {bodyless ? children : <div className="card-body">{children}</div>}
    </section>
  );
}

export function TabLinks({ tabs }: { tabs: { to: string; label: ReactNode; end?: boolean }[] }) {
  return (
    <nav className="tabs" aria-label="Sections">
      {tabs.map((t) => (
        <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}

/* ---------------- Feedback ---------------- */

export function ErrorAlert({ error, title, onRetry, showFieldErrors = true }: { error: unknown; title?: string; onRetry?: () => void; showFieldErrors?: boolean }) {
  if (!error) return null;
  const api = error instanceof ApiError ? error : null;
  const statusTitle = api && ({ 0: "Connection or request problem", 401: "Sign-in required", 403: "Access denied",
    404: "Not found", 409: "This request conflicts with the current state", 422: "Check the submitted information" } as Record<number, string>)[api.status];
  const heading = title ?? statusTitle ?? (api && api.status >= 500 ? "Service unavailable" : undefined);
  const message = api ? api.message : error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div className="alert alert-bad" role="alert">
      <AlertTriangle size={18} aria-hidden="true" style={{ flex: "none", marginTop: 2 }} />
      <div className="alert-body">
        {heading && heading !== message && <div className="strong" style={{ color: "inherit" }}>{heading}</div>}
        <div>{message}</div>
        {showFieldErrors && api && api.fieldErrors.length > 1 && (
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {api.fieldErrors.map((e, i) => <li key={i}>{String(e.loc[e.loc.length - 1])}: {e.msg}</li>)}
          </ul>
        )}
        {api?.requestId && <RequestId id={api.requestId} />}
      </div>
      {onRetry && <button type="button" className="btn btn-sm" onClick={onRetry}>Try again</button>}
    </div>
  );
}

function RequestId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="row" style={{ gap: 6, marginTop: 4 }}>
      <span className="req">Reference {id}</span>
      <button
        type="button" className="btn btn-ghost btn-sm" style={{ height: 24, padding: "0 6px" }}
        aria-label="Copy reference" onClick={() => { void navigator.clipboard?.writeText(id); setCopied(true); }}
      >
        {copied ? <CheckCircle2 size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "ok"; children: ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "warn" ? AlertTriangle : Info;
  return (
    <div className={`alert alert-${tone}`} role="status">
      <Icon size={18} aria-hidden="true" style={{ flex: "none", marginTop: 2 }} />
      <div className="alert-body">{children}</div>
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <Inbox size={28} aria-hidden="true" />
      <h3>{title}</h3>
      {children && <div>{children}</div>}
      {action}
    </div>
  );
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return <span className="row" style={{ gap: 8 }} role="status"><span className="spinner" aria-hidden="true" /><span className="muted">{label}…</span></span>;
}

export function SkeletonRows({ rows = 5, cols = 5 }: { rows?: number; cols?: number }) {
  return (
    <tbody aria-busy="true">
      {Array.from({ length: rows }, (_, r) => (
        <tr key={r}>{Array.from({ length: cols }, (_, c) => <td key={c}><div className="skeleton" style={{ width: `${50 + ((r * 7 + c * 13) % 40)}%` }} /></td>)}</tr>
      ))}
    </tbody>
  );
}

/* ---------------- Forms ---------------- */

export function Field({ label, hint, error, children, full }: {
  label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; full?: boolean;
}) {
  return (
    <label className={`field${full ? " full" : ""}`}>
      <span className="label">{label}</span>
      {children}
      {error ? <span className="error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

/* ---------------- Pager ---------------- */

export function Pager({ total, limit, offset, onChange }: {
  total: number; limit: number; offset: number; onChange: (offset: number) => void;
}) {
  if (total === 0) return null;
  const from = Math.min(offset + 1, total);
  const to = Math.min(offset + limit, total);
  return (
    <div className="pager">
      <span>{from.toLocaleString("en-IN")}–{to.toLocaleString("en-IN")} of {total.toLocaleString("en-IN")}</span>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-sm" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>Previous</button>
        <button type="button" className="btn btn-sm" disabled={to >= total} onClick={() => onChange(offset + limit)}>Next</button>
      </div>
    </div>
  );
}

/* ---------------- Dialog ---------------- */

export function Dialog({ open, title, onClose, children, footer }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const confirmDiscard = useDraftConfirmation();
  const dismiss = () => { if (confirmDiscard(ref.current)) onClose(); };
  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const opener = document.activeElement;
    if (!dialog.open) {
      if (dialog.showModal) dialog.showModal(); else dialog.setAttribute("open", "");
    }
    return () => {
      if (dialog.open) {
        if (dialog.close) dialog.close(); else dialog.removeAttribute("open");
      }
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" onCancel={(e) => { e.preventDefault(); dismiss(); }} aria-labelledby={titleId}>
      {open && (
        <>
          <div className="dialog-head row">
            <h2 id={titleId} style={{ flex: 1 }}>{title}</h2>
            <button type="button" className="btn btn-ghost btn-sm" aria-label="Close" onClick={dismiss}><X size={18} /></button>
          </div>
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </>
      )}
    </dialog>
  );
}

/* ---------------- Toasts ---------------- */

type ToastItem = { id: number; text: string };
const ToastContext = createContext<(text: string) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const current = timers.current;
    return () => { current.forEach(clearTimeout); current.clear(); };
  }, []);
  const push = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs, { id, text }]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setItems((xs) => xs.filter((x) => x.id !== id));
    }, 4000);
    timers.current.add(timer);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">
        {items.map((t) => <div key={t.id} className="toast"><CheckCircle2 size={18} aria-hidden="true" />{t.text}</div>)}
      </div>
    </ToastContext.Provider>
  );
}

export const useToast = () => useContext(ToastContext);
