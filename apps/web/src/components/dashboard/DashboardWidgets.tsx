import { AlertCircle, ArrowRight, CheckCircle2, CircleHelp, TriangleAlert, XCircle } from "lucide-react";
import { Link } from "react-router-dom";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Card, EmptyState, ErrorAlert, Spinner } from "../ui";
import type { DashboardTone } from "../../lib/dashboardData";

type QueryState<T> = Pick<UseQueryResult<T>, "data" | "isPending" | "isError" | "refetch">;

export function DashboardStatus({ tone, children }: { tone: DashboardTone; children: ReactNode }) {
  const Icon = tone === "good" ? CheckCircle2
    : tone === "attention" ? TriangleAlert
      : tone === "critical" ? XCircle
        : tone === "brand" ? ArrowRight : CircleHelp;
  return <span className={`dashboard-status dashboard-tone-${tone}`}><Icon size={14} aria-hidden="true" />{children}</span>;
}

export function DashboardMetric<T>({ label, query, value, note, tone, status, to, format = String }: {
  label: string;
  query?: QueryState<T>;
  value: number | string | null;
  note?: ReactNode;
  tone?: DashboardTone;
  status?: string;
  to?: string;
  format?: (value: number | string) => string;
}) {
  const body = (
    <>
      <span className="dashboard-metric-label">{label}</span>
      {query?.isPending ? <span className="skeleton dashboard-metric-skeleton" role="status" aria-label={`Loading ${label}`} />
        : query?.isError ? <span className="dashboard-metric-error" role="status">Could not load</span>
          : <strong className={`dashboard-metric-value${value === null ? " is-unknown" : ""}`}>{value === null ? "—" : format(value)}</strong>}
      {query?.isError ? <span className="dashboard-metric-note">Latest refresh failed.</span>
        : note && <span className="dashboard-metric-note">{note}</span>}
      {!query?.isPending && !query?.isError && <DashboardStatus tone={tone ?? "neutral"}>{status ?? (value === null ? "No data" : "Status unavailable")}</DashboardStatus>}
    </>
  );
  return (
    <article className={`dashboard-metric${to ? " dashboard-metric-link" : ""}`}>
      {to ? <Link to={to} className="dashboard-metric-content">{body}</Link> : <div className="dashboard-metric-content">{body}</div>}
      {query?.isError && <button type="button" className="btn btn-sm" aria-label={`Retry ${label}`} onClick={() => void query.refetch()}>Retry</button>}
    </article>
  );
}

export function DashboardPanel<T>({ title, subtitle, query, empty, emptyTitle, children }: {
  title: string;
  subtitle?: string;
  query: QueryState<T>;
  empty: boolean;
  emptyTitle: string;
  children: ReactNode;
}) {
  const dataAvailable = query.data !== undefined;
  return (
    <Card title={title} className="dashboard-chart-panel">
      {subtitle && <p className="dashboard-chart-subtitle">{subtitle}</p>}
      {query.isPending && <Spinner label={`Loading ${title}`} />}
      {query.isError && !dataAvailable && <ErrorAlert error={new Error(`Could not load ${title.toLowerCase()}.`)} title={`Could not load ${title.toLowerCase()}`} onRetry={() => void query.refetch()} />}
      {query.isError && dataAvailable && <div className="dashboard-refresh-error" role="status"><AlertCircle size={16} aria-hidden="true" /> Latest refresh failed; showing the last successful data.</div>}
      {dataAvailable && !empty && children}
      {dataAvailable && !query.isError && empty && <EmptyState title={emptyTitle} />}
      {!dataAvailable && !query.isPending && !query.isError && <EmptyState title={emptyTitle} />}
    </Card>
  );
}

export type DashboardBar = { label: string; value: number | null; tone?: DashboardTone };
export type DashboardBarGroup = { label: string; bars: DashboardBar[] };

export function DashboardBarChart({ rows, ariaLabel }: { rows: DashboardBarGroup[]; ariaLabel: string }) {
  const values = rows.flatMap((row) => row.bars.map((bar) => bar.value).filter((value): value is number => value !== null));
  const max = Math.max(1, ...values);
  const legend = [...new Map(rows.flatMap((row) => row.bars).filter((bar) => bar.value !== null).map((bar) => [bar.label, bar.tone ?? "brand"] as const))];
  return (
    <div className="dashboard-bar-chart" role="group" aria-label={ariaLabel}>
      {legend.length > 1 && <div className="dashboard-chart-legend" aria-label="Chart legend">
        {legend.map(([label, tone]) => <DashboardStatus key={label} tone={tone}>{label}</DashboardStatus>)}
      </div>}
      <ol className="dashboard-chart-rows">
        {rows.map((row) => <li key={row.label} className="dashboard-chart-group">
          <strong className="dashboard-chart-group-label">{row.label}</strong>
          {row.bars.map((bar) => bar.value === null ? null : (
            <div key={bar.label} className="dashboard-chart-row">
              {rows.some((item) => item.bars.length > 1) && <span className="dashboard-chart-series-label">{bar.label}</span>}
              <span className={`dashboard-chart-track dashboard-tone-fill-${bar.tone ?? "brand"}`} aria-hidden="true">
                <span style={{ width: `${Math.max(0, Math.min(100, Math.abs(bar.value) / max * 100))}%` }} />
              </span>
              <span className="dashboard-chart-value">{bar.value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>
            </div>
          ))}
        </li>)}
      </ol>
    </div>
  );
}

export function DashboardUnavailable({ message }: { message: string }) {
  return <div className="dashboard-unavailable"><CircleHelp size={18} aria-hidden="true" /><span>{message}</span></div>;
}
