import { useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap, type Schemas } from "../api/client";
import { useCanOpen, useSession } from "../app/session";
import { Badge, Card, Dialog, EmptyState, ErrorAlert, Field, Notice, Spinner, StatusBadge } from "../components/ui";
import { SchemaForm } from "../kit/SchemaForm";
import { date, dateTime, qty } from "../lib/format";
import { useListParams } from "../lib/useListParams";

type Plan = Schemas["heyyerp_api__maintenance__pm__PlanOut"];
type Breakdown = Schemas["BreakdownSummary"];

export function WorkFacts({ entries }: { entries: [label: string, value: ReactNode][] }) {
  return <dl className="facts" style={{ overflowWrap: "anywhere" }}>
    {entries.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}
  </dl>;
}

export function RecordLink({ to, children }: { to: string | null; children: ReactNode }) {
  const canOpen = useCanOpen();
  return to && canOpen(to) ? <Link to={to}>{children}</Link> : <>{children}</>;
}

function WorkQueueRow({ title, to, state, children }: { title: string; to: string; state: ReactNode; children: ReactNode }) {
  const canOpen = useCanOpen();
  return <article className="stack" style={{ gap: 8, whiteSpace: "normal", overflowWrap: "anywhere" }}>
    <div className="row">
      <h3 style={{ margin: 0, fontSize: "inherit" }}>
        {canOpen(to) ? <Link to={to} style={{ display: "inline-flex", alignItems: "center", minHeight: 44 }}>{title}</Link> : title}
      </h3>
      {state}
    </div>
    {children}
  </article>;
}

export function PmWorkRow({ plan }: { plan: Plan }) {
  return <WorkQueueRow title={plan.title} to={`/maintenance/pm/${plan.pm_plan_id}`}
    state={plan.active ? <StatusBadge status={plan.pm_status} /> : <Badge>Inactive</Badge>}>
    <PmFacts plan={plan} />
  </WorkQueueRow>;
}

export function PmFacts({ plan }: { plan: Plan }) {
  const equipment = plan.machine_id ? `/manufacturing/machines/${plan.machine_id}`
    : plan.mould_id ? `/manufacturing/moulds/${plan.mould_id}` : null;
  const interval = [
    plan.interval_days == null ? null : qty(plan.interval_days, "days"),
    plan.interval_shots == null ? null : qty(plan.interval_shots, "shots"),
  ].filter(Boolean).join(" / ");
  return <WorkFacts entries={[
    ["Equipment", <RecordLink to={equipment}>{plan.equipment_code}</RecordLink>],
    ["Next due", plan.next_due_at ? dateTime(plan.next_due_at) : null],
    ["Shot threshold", plan.shots_left == null ? null : `${qty(plan.shots_left)} shots left`],
    ["Interval", interval || null],
    ["Last done", plan.last_done_at ? dateTime(plan.last_done_at) : null],
  ]} />;
}

export function PmTaskHistory({ tasks }: { tasks: Schemas["TaskOut"][] }) {
  if (!tasks.length) return <EmptyState title="No maintenance completions recorded." />;
  return <ol aria-label="PM task history" style={{ margin: 0, padding: 0, listStyle: "none" }}>
    {tasks.map((task) => <li key={task.pm_task_id} className="list-row">
      <WorkFacts entries={[
        ["Status", <StatusBadge status={task.status} />],
        ["Due", dateTime(task.due_at)],
        ["Completed", task.completed_at ? dateTime(task.completed_at) : null],
        ["Shots at completion", task.shots_at_done == null ? null : qty(task.shots_at_done)],
        ["Notes", task.notes ? <span style={{ whiteSpace: "pre-wrap" }}>{task.notes}</span> : null],
      ]} />
    </li>)}
  </ol>;
}

export function BreakdownWorkRow({ record }: { record: Breakdown }) {
  return <WorkQueueRow title={record.breakdown_no} to={`/maintenance/breakdowns/${record.breakdown_id}`}
    state={<StatusBadge status={record.status} />}>
    {record.description && <div>{record.description}</div>}
    <BreakdownFacts record={record} />
  </WorkQueueRow>;
}

export function BreakdownFacts({ record }: { record: Breakdown }) {
  return <WorkFacts entries={[
    ["Machine", <RecordLink to={`/manufacturing/machines/${record.machine_id}`}>{record.machine_code}</RecordLink>],
    ["Started", dateTime(record.started_at)],
    ["Ended", record.ended_at ? dateTime(record.ended_at) : null],
    ["Downtime", record.downtime_minutes == null ? null : qty(record.downtime_minutes, "min")],
  ]} />;
}

export function MouldLifeRows({ rows }: { rows: (Schemas["MouldLife"] & { mould_code?: string })[] }) {
  if (!rows.length) return <EmptyState title="No mould is over its limit." />;
  return <table className="table">
    <caption className="sr-only">Moulds over their shot limit</caption>
    <thead className="sr-only"><tr><th scope="col">Mould life</th></tr></thead>
    <tbody>{rows.map((mould) => <tr key={mould.mould_id}><td>
      <div className="row" style={{ marginBottom: 8, overflowWrap: "anywhere" }}>
        <strong><RecordLink to={`/manufacturing/moulds/${mould.mould_id}`}>{mould.code ?? mould.mould_code}</RecordLink></strong>
        {mould.over_limit && <Badge tone="bad">Over limit</Badge>}
      </div>
      <WorkFacts entries={[
        ["Shots done", qty(mould.shots_done)],
        ["Shot limit", qty(mould.shots_limit)],
        ["Life used", mould.life_used_pct == null ? null : `${mould.life_used_pct}%`],
      ]} />
    </td></tr>)}</tbody>
  </table>;
}

const reliabilityDates = { date_from: "", date_to: "" };

export function ReliabilityReport() {
  const { plantId } = useSession();
  const canOpen = useCanOpen();
  const { filters, setFilter } = useListParams(reliabilityDates);
  const query = {
    unit_id: plantId ?? "",
    date_from: filters.date_from || undefined,
    date_to: filters.date_to || undefined,
  };
  const validRange = !query.date_from || !query.date_to || query.date_from <= query.date_to;
  const result = useQuery({
    queryKey: ["view", "/maintenance/reliability", query],
    queryFn: async () => {
      const report = await unwrap(api.GET("/api/v1/maintenance/reliability", { params: { query } }));
      if (!Array.isArray(report?.machines)) throw new Error("The reliability response is missing machine data.");
      return report;
    },
    enabled: !!plantId && validRange,
  });
  return <>
    <div className="filters">
      <Field label="Date from"><input type="date" className="input" value={filters.date_from} onChange={(e) => setFilter("date_from", e.target.value)} /></Field>
      <Field label="Date to"><input type="date" className="input" value={filters.date_to} onChange={(e) => setFilter("date_to", e.target.value)} /></Field>
    </div>
    {!plantId ? <Notice>Choose a plant to see its reliability metrics.</Notice>
      : !validRange ? <Notice tone="warn">Date to must be on or after date from.</Notice>
      : result.isPending ? <Spinner />
      : result.error ? <ErrorAlert error={result.error} onRetry={() => void result.refetch()} />
      : <Card title="Machine reliability">
        <div className="stack">
          <WorkFacts entries={[
            ["Period", `${date(result.data.date_from)} to ${date(result.data.date_to)}`],
            ["Reporting window", `${result.data.window_hours} hours`],
          ]} />
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Machine reliability">
            <table className="table">
              <caption className="sr-only">Machine reliability</caption>
              <thead><tr><th scope="col">Machine</th><th scope="col" className="num">Breakdowns</th><th scope="col" className="num">Downtime (hours)</th><th scope="col" className="num">MTTR (hours)</th><th scope="col" className="num">MTBF (hours)</th></tr></thead>
              <tbody>{result.data.machines.map((m) => <tr key={m.machine_id}>
                <th scope="row"><RecordLink to={`/manufacturing/machines/${m.machine_id}`}>{m.machine_code}</RecordLink></th>
                <td className="num">
                  {m.breakdowns > 0 && canOpen("/maintenance/breakdowns")
                    ? <Link to={`/maintenance/breakdowns?${new URLSearchParams({ machine_id: m.machine_id })}`}
                        aria-label={`Breakdowns for ${m.machine_code}`} title="Open the machine’s breakdowns across all dates">{m.breakdowns}</Link>
                    : m.breakdowns}
                </td>
                <td className="num">{m.downtime_hours}</td>
                <td className="num">{m.mttr_hours ?? "—"}</td><td className="num">{m.mtbf_hours ?? "—"}</td>
              </tr>)}</tbody>
            </table>
          </div>
          {!result.data.machines.length && <EmptyState title="No machine data for this period." />}
        </div>
      </Card>}
  </>;
}

// Keep the server's scale and digits, including trailing zeros.
export function kaizenAmount(value: string | null | undefined) {
  return value == null || value === "" ? "—" : `₹${value}`;
}

export function KaizenYearSummary() {
  const { plantId } = useSession();
  const [params, setParams] = useSearchParams();
  const year = params.get("year") ?? "";
  const selectedYear = year ? Number(year) : undefined;
  const validYear = selectedYear === undefined || (Number.isInteger(selectedYear) && selectedYear >= 1 && selectedYear <= 9999);
  const query = { unit_id: plantId ?? undefined, year: selectedYear };
  const result = useQuery({
    queryKey: ["view", "/kaizen/summary/year", query],
    queryFn: async () => {
      const report = await unwrap(api.GET("/api/v1/kaizen/summary/year", { params: { query } }));
      if (!report?.by_status || !Array.isArray(report.top_contributors)) throw new Error("The Kaizen response is missing year summary data.");
      return report;
    },
    enabled: validYear,
  });
  const report = result.data;
  return <>
    <div className="filters">
      <Field label="Summary year"><input className="input" type="number" min={1} max={9999} value={year}
        onChange={(e) => {
          const value = e.target.value;
          setParams((previous) => {
            const next = new URLSearchParams(previous);
            if (value) next.set("year", value); else next.delete("year");
            return next;
          }, { replace: true });
        }} /></Field>
    </div>
    {!validYear ? <Notice tone="warn">Enter a calendar year.</Notice>
      : result.isPending ? <Spinner />
      : result.error ? <ErrorAlert error={result.error} onRetry={() => void result.refetch()} />
      : report && <Card title={`Kaizen summary for ${report.year}`}>
        <div className="stack">
          <WorkFacts entries={[
            ["Estimated saving", kaizenAmount(report.estimated_saving)],
            ["Verified saving", kaizenAmount(report.verified_saving)],
            ["Realised saving", kaizenAmount(report.realised_saving)],
          ]} />
          {Object.keys(report.by_status).length > 0 && <ul className="row" aria-label="Ideas by status" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {Object.entries(report.by_status).map(([status, count]) => <li key={status} className="row"><StatusBadge status={status} />{count}</li>)}
          </ul>}
          {report.top_contributors.length ? <div className="table-wrap" tabIndex={0} role="region" aria-label="Top contributors">
            <table className="table">
              <caption>Top contributors</caption>
              <thead><tr><th scope="col">Contributor</th><th scope="col" className="num">Ideas</th><th scope="col" className="num">Approved</th><th scope="col" className="num">Verified saving</th></tr></thead>
              <tbody>{report.top_contributors.map((row, i) => <tr key={i}>
                <th scope="row">{row.submitter_name ?? "—"}</th><td className="num">{row.kaizens}</td>
                <td className="num">{row.approved}</td><td className="num">{kaizenAmount(row.verified_saving)}</td>
              </tr>)}</tbody>
            </table>
          </div> : <EmptyState title="No contributors for this year." />}
        </div>
      </Card>}
  </>;
}

export function AttendanceImport() {
  const { can } = useSession();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [rowsForReview, setRowsForReview] = useState<Partial<Schemas["DeviceRow"]>[]>([]);
  const request = useMutation({
    mutationFn: (body: Schemas["heyyerp_api__hr__attendance__ImportIn"]) => unwrap(api.POST("/api/v1/hr/attendance/import", { body })),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["list", "/hr/attendance"] });
      void qc.invalidateQueries({ queryKey: ["view", "/hr/attendance/summary"] });
    },
  });
  if (!can("hr.manage")) return null;
  const close = () => { if (!request.isPending) setOpen(false); };
  const outcome = request.data;
  const timeIssues = rowsForReview.flatMap((row, index) =>
    row.check_in && row.check_out && Date.parse(row.check_out) < Date.parse(row.check_in)
      ? [{ number: index + 1, employee: row.employee_no }] : [],
  );
  return <>
    <button type="button" className="btn" onClick={() => { request.reset(); setRowsForReview([]); setOpen(true); }}>Import attendance</button>
    <Dialog open={open} title={outcome ? "Attendance import results" : "Import attendance"} onClose={close}
      footer={outcome && <button type="button" className="btn btn-primary" onClick={close}>Done</button>}>
      {outcome ? <div className="stack" style={{ overflowWrap: "anywhere" }}>
        <Notice tone={outcome.unknown_employees.length || outcome.rejected.length ? "warn" : "ok"}>
          {outcome.imported} imported, {outcome.updated} updated
        </Notice>
        {!!outcome.unknown_employees.length && <section>
          <h3>Unmatched employee numbers</h3>
          <p className="small muted">Check the employee number and your plant access before importing again.</p>
          <ul>{outcome.unknown_employees.map((employee) => <li key={employee}>{employee}</li>)}</ul>
        </section>}
        {!!outcome.rejected.length && <section>
          <h3>Rejected records</h3>
          <p className="small muted">Check that checkout is on or after check-in for these records.</p>
          <ul>{outcome.rejected.map((record, i) => <li key={i}>{record}</li>)}</ul>
        </section>}
      </div> : <SchemaForm method="POST" path="/hr/attendance/import" plantField={false} submitLabel="Import attendance"
        onCancel={close} busy={request.isPending} error={request.error}
        onValuesChange={(values, body) => setRowsForReview((body?.records ?? values.records ?? []) as Partial<Schemas["DeviceRow"]>[])}
        extra={<>
          <p className="small muted">Records for the same employee, day and shift update existing attendance.</p>
          {!!timeIssues.length && <Notice tone="warn">
            <p>Review these entries before importing. The server can reject individual rows.</p>
            <ul>{timeIssues.map(({ number, employee }) => <li key={number}>
              Row {number}{employee ? ` (${employee})` : ""}: check-out is before check-in.
            </li>)}</ul>
          </Notice>}
        </>}
        onSubmit={(body) => request.mutateAsync(body as Schemas["heyyerp_api__hr__attendance__ImportIn"]).then(() => undefined)} />}
    </Dialog>
  </>;
}
