import { useState } from "react";
import { Link, Route, Routes, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCanOpen, useSession } from "../app/session";
import { Card, ErrorAlert, Notice, PageHeader, Spinner, StatusBadge, useToast } from "../components/ui";
import { call, rowsOf } from "../kit/http";
import { ActionButton, CreatePage, DetailPage, ListPage, QueryView, useRecord, type ActionDef } from "../kit/Resource";
import { SchemaForm } from "../kit/SchemaForm";
import { api, ApiError, unwrap, type Schemas } from "../api/client";
import { businessDate, date } from "../lib/format";
import { Attachments, Panel, Summary, Tabbed, editAction, isStatus, useMine } from "./common";
import { AttendanceImport, BreakdownFacts, BreakdownWorkRow, KaizenYearSummary, MouldLifeRows, PmFacts, PmTaskHistory, PmWorkRow, RecordLink, ReliabilityReport, WorkFacts, kaizenAmount } from "./people-work-queues";

type Row = Record<string, unknown>;

/* ================= Maintenance ================= */
const mTabs = [
  { to: "/maintenance/pm", label: "Preventive maintenance" },
  { to: "/maintenance/breakdowns", label: "Breakdowns" },
  { to: "/maintenance/moulds", label: "Mould life" },
  { to: "/maintenance/reliability", label: "MTTR / MTBF" },
];
const M = ({ children }: { children: React.ReactNode }) => <Tabbed title="Maintenance" tabs={mTabs}>{children}</Tabbed>;

const PmPlans = () => (
  <M>
    <ListPage embedded title="PM plans" path="/maintenance/pm-plans" plantParam="unit_id" filters={["status", "machine_id", "mould_id", { name: "active", kind: "bool" }]}
      columns={[{ key: "work", label: "Preventive maintenance work", render: (r) => <PmWorkRow plan={r as Schemas["heyyerp_api__maintenance__pm__PlanOut"]} /> }]}
      create={{ to: "/maintenance/pm/new", label: "New PM plan", permission: "mnt" }} />
  </M>
);
const PmDetail = () => (
  <DetailPage path="/maintenance/pm-plans/{plan_id}" idParam="plan_id" crumbs={[{ label: "PM plans", to: "/maintenance/pm" }]}
    title={(r) => `${r.equipment_code} · ${r.title}`} status={(r) => r.active ? String(r.pm_status) : "INACTIVE"}
    actions={[editAction("/maintenance/pm-plans/{plan_id}", "mnt"),
      { label: "Mark done", method: "POST", path: "/maintenance/pm-plans/{plan_id}/done", permission: "mnt", tone: "primary", when: (r) => !!r.active,
        extra: () => <p className="small muted">Recording completion starts the next interval. Leave the completion time blank to use the current time.</p> },
    ]}
    render={(r) => <>
      <Card title="Schedule"><PmFacts plan={r as Schemas["heyyerp_api__maintenance__pm__PlanOut"]} /></Card>
      <Panel title="History" path="/maintenance/pm-plans/{plan_id}/history" params={{ plan_id: String(r.plan_id ?? r.pm_plan_id) }}
        render={(tasks) => <PmTaskHistory tasks={tasks as Schemas["TaskOut"][]} />} />
    </>} />
);
const Breakdowns = () => (
  <M>
    <ListPage embedded title="Breakdowns" path="/maintenance/breakdowns" plantParam="unit_id" filters={["machine_id", "status"]}
      columns={[{ key: "incident", label: "Incidents", render: (r) => <BreakdownWorkRow record={r as Schemas["BreakdownSummary"]} /> }]}
      create={{ to: "/maintenance/breakdowns/new", label: "Report breakdown", permission: "mnt.breakdown" }} />
  </M>
);
const BreakdownDetail = () => {
  const { can } = useSession();
  return (
    <DetailPage path="/maintenance/breakdowns/{breakdown_id}" idParam="breakdown_id" crumbs={[{ label: "Breakdowns", to: "/maintenance/breakdowns" }]}
      title={(r) => `${r.breakdown_no} · ${r.machine_code}`} subtitle={(r) => `${r.description ?? ""}${r.reported_by_name ? ` · reported by ${r.reported_by_name}` : ""}`}
      actions={[
        { label: "Issue spares", method: "POST", path: "/maintenance/breakdowns/{breakdown_id}/spares", permission: "mnt", when: isStatus("OPEN"),
          overrides: (r) => ({ store_id: { lookupQuery: { unit_id: r.unit_id, store_type: "SPARES" }, hint: "The spares store the parts come from." } }) },
        { label: "Close", title: "Close breakdown?", submitLabel: "Close breakdown", method: "POST", path: "/maintenance/breakdowns/{breakdown_id}/close", permission: "mnt", tone: "primary", when: isStatus("OPEN"),
          extra: (r) => <p className="small muted">This closes {String(r.breakdown_no)} on {String(r.machine_code)}. Leave the end time blank to use the current time.</p> },
      ]}
      render={(r) => (
        <>
          <Card title="Incident">
            <div className="stack">
              <BreakdownFacts record={r as Schemas["BreakdownOut"]} />
              <WorkFacts entries={[["Cause", r.cause as string | null], ["Corrective action", r.corrective_action as string | null]]} />
            </div>
          </Card>
          <Card title="Spares used" bodyless>
            <SparesTable rows={(r.spares as Row[]) ?? []} />
          </Card>
          {/* The reporter or maintenance may attach evidence; the API checks which. */}
          <Attachments entityType="breakdown" entityId={String(r.breakdown_id)} canAdd={can("mnt") || can("mnt.breakdown")} managerPermission="mnt" />
        </>
      )} />
  );
};
function SparesTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <div className="empty" style={{ padding: 20 }}>No spares issued.</div>;
  const cols = ["item_code", "lot_no", "store_code", "quantity", "uom_code", "issued_at"].filter((c) => rows.some((x) => x[c] !== undefined));
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Spares issued"><table className="table">
      <caption className="sr-only">Spares issued</caption>
      <thead><tr>{cols.map((c) => <th scope="col" key={c} className={c === "quantity" ? "num" : undefined}>{c.replace(/_/g, " ").replace(/^\w/, (x) => x.toUpperCase())}</th>)}</tr></thead>
      <tbody>{rows.map((x, i) => <tr key={i}>{cols.map((c) => <td key={c} className={c === "quantity" ? "num" : undefined}>
        {c === "item_code" && x.item_id ? <RecordLink to={`/engineering/items/${x.item_id}`}>{String(x[c] ?? "—")}</RecordLink> : String(x[c] ?? "—")}
      </td>)}</tr>)}</tbody>
    </table></div>
  );
}

/**
 * Reporting a breakdown needs only mnt.breakdown (FE-P1-023). Someone without the maintenance module
 * cannot read breakdowns back, so the saved record is shown from the create response, with the
 * attachment upload the reporter is allowed to make.
 */
function ReportBreakdown() {
  const canOpen = useCanOpen();
  const toast = useToast();
  const qc = useQueryClient();
  const [saved, setSaved] = useState<Row | null>(null);
  const m = useMutation({
    mutationFn: (body: Row) => call<Row>("POST", "/maintenance/breakdowns", { body }),
    onSuccess: (r) => { toast("Breakdown reported"); void qc.invalidateQueries(); setSaved(r); },
  });
  const reader = canOpen("/maintenance/breakdowns");
  return (
    <>
      <PageHeader crumbs={reader ? [{ label: "Breakdowns", to: "/maintenance/breakdowns" }, { label: "Report a breakdown" }] : [{ label: "Report a breakdown" }]} title="Report a breakdown" />
      {saved ? (
        <div className="stack">
          <Notice tone="ok">Breakdown {String(saved.breakdown_no)} on {String(saved.machine_code)} is reported. Maintenance has been told.</Notice>
          <Card title="Incident">
            <div className="stack">
              <BreakdownFacts record={saved as Schemas["BreakdownOut"]} />
              <WorkFacts entries={[["Description", saved.description as string | null], ["Reported by", saved.reported_by_name as string | null]]} />
            </div>
          </Card>
          <Attachments entityType="breakdown" entityId={String(saved.breakdown_id)} canAdd managerPermission="mnt" />
          <div className="row">
            {reader && <Link className="btn btn-primary" to={`/maintenance/breakdowns/${saved.breakdown_id}`}>Open the breakdown</Link>}
            <button type="button" className="btn" onClick={() => { setSaved(null); m.reset(); }}>Report another</button>
          </div>
        </div>
      ) : (
        <Card>
          <SchemaForm method="POST" path="/maintenance/breakdowns" submitLabel="Report" busy={m.isPending} error={m.error}
            onSubmit={(b) => m.mutateAsync(b).then(() => undefined)} />
        </Card>
      )}
    </>
  );
}
function MouldLife() {
  const canOpen = useCanOpen();
  const { plantId } = useSession();
  return (
    <M>
      <Panel title="Moulds over their shot limit" path="/maintenance/moulds-over-limit" query={{ unit_id: plantId ?? undefined }} notFound="No mould is over its limit."
        render={(data) => <MouldLifeRows rows={data as Schemas["MouldLife"][]} />} />
      {canOpen("/manufacturing/machines") && <Notice tone="info">Record shots and see a mould's life from the mould page under Manufacturing → Machines &amp; moulds.</Notice>}
    </M>
  );
}
const Reliability = () => (
  <M><ReliabilityReport /></M>
);

export function MaintenanceModule() {
  return (
    <Routes>
      <Route index element={<PmPlans />} />
      <Route path="pm" element={<PmPlans />} />
      <Route path="pm/new" element={<CreatePage title="New PM plan" subtitle="By days, by mould shots, or both." path="/maintenance/pm-plans" crumbs={[{ label: "PM plans", to: "/maintenance/pm" }]} then={(r) => `/maintenance/pm/${r.pm_plan_id}`} />} />
      <Route path="pm/:id" element={<PmDetail />} />
      <Route path="breakdowns" element={<Breakdowns />} />
      <Route path="breakdowns/new" element={<ReportBreakdown />} />
      <Route path="breakdowns/:id" element={<BreakdownDetail />} />
      <Route path="moulds" element={<MouldLife />} />
      <Route path="reliability" element={<Reliability />} />
    </Routes>
  );
}

/* ================= HR ================= */
const hTabs = [
  { to: "/hr/me", label: "My leave" },
  { to: "/hr/employees", label: "Employees" },
  { to: "/hr/leaves", label: "Leave requests" },
  { to: "/hr/attendance", label: "Attendance" },
  { to: "/hr/appraisals", label: "Appraisals" },
  { to: "/hr/calendar", label: "Holidays & shifts" },
  { to: "/hr/leave-types", label: "Leave types" },
];
const H = ({ children }: { children: React.ReactNode }) => <Tabbed title="HR" tabs={hTabs}>{children}</Tabbed>;

/**
 * The signed-in person's employee record (FE-P0-006). Ownership is decided from this ERP record,
 * never from the Better Auth user id in /me. `null`: no employee record is linked.
 */
export function useHrMe() {
  const { me } = useSession();
  return useQuery({
    queryKey: ["hr-me", me.user_id],
    queryFn: async () => {
      try { return await unwrap(api.GET("/api/v1/hr/me")); } catch (e) { if (e instanceof ApiError && e.status === 404) return null; throw e; }
    },
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** Everyone who reports to this employee, directly or further down (the API's own team read). */
export function useTeamIds(employeeId: string | undefined) {
  return useQuery({
    queryKey: ["hr-team", employeeId],
    queryFn: async () => {
      try {
        return new Set(rowsOf<Row>(await call("GET", "/hr/employees/{employee_id}/team", { params: { employee_id: employeeId } })).rows.map((r) => String(r.employee_id)));
      } catch (e) { if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return null; throw e; }
    },
    enabled: !!employeeId,
    retry: false,
  });
}

/** Who may cancel a leave in the API: the employee or HR; approved leave only before it starts. */
export function leaveCancellable(r: Row, myEmployeeId: string | null | undefined, isHr: boolean, today = businessDate()) {
  const mine = !!myEmployeeId && r.employee_id === myEmployeeId;
  if (!(mine || isHr)) return false;
  if (r.status === "PENDING_APPROVAL") return true;
  return r.status === "APPROVED" && String(r.start_date) > today;
}

function cancelLeave(): ActionDef {
  return { label: "Cancel leave", method: "POST", path: "/hr/leaves/{request_id}/cancel", permission: "leave.apply", tone: "danger", confirm: "Cancel this leave request?" };
}

function LeaveDetailFor({ crumbs }: { crumbs: { label: string; to?: string }[] }) {
  const { can } = useSession();
  const canOpen = useCanOpen();
  const hrMe = useHrMe();
  const myId = hrMe.isSuccess && typeof hrMe.data?.employee_id === "string" ? hrMe.data.employee_id : null;
  return (
    <DetailPage path="/hr/leaves/{request_id}" idParam="request_id" crumbs={crumbs}
      title={(r) => `${r.employee_name} · ${r.leave_type_code}`} subtitle={(r) => `${date(String(r.start_date))} to ${date(String(r.end_date))} · ${String(r.requested_days)} days`}
      actions={[{ ...cancelLeave(), when: (r) => !hrMe.isPending && leaveCancellable(r, myId, can("hr.manage")) }]}
      render={(r) => {
        const leave = r as Schemas["LeaveOut"];
        const calendar = new URLSearchParams({ date_from: leave.start_date, date_to: leave.end_date, view: "calendar" });
        return <>
          <Card title="Leave request" actions={leave.status === "APPROVED" && canOpen("/hr/leaves")
            ? <Link className="btn" to={`/hr/leaves?${calendar}`}>View leave calendar</Link> : undefined}>
            <WorkFacts entries={[
              ["Employee", <RecordLink to={`/hr/employees/${leave.employee_id}`}>{leave.employee_no}</RecordLink>],
              ["Leave type", leave.leave_type_code],
              ["From", date(leave.start_date)],
              ["To", date(leave.end_date)],
              ["Requested days", leave.requested_days],
              ["Half day", leave.half_day ? "Yes" : "No"],
              ["Reason", leave.reason],
            ]} />
          </Card>
          <ApprovalReference approvalId={leave.approval_id} />
        </>;
      }} />
  );
}

function MyLeave({ standalone = false }: { standalone?: boolean }) {
  const me = useHrMe();
  const canOpen = useCanOpen();
  const content = (
    <>
      {me.isPending ? <Spinner /> : me.error ? <ErrorAlert error={me.error} onRetry={() => void me.refetch()} /> : !me.data ? (
        <Notice tone="info">You don't have an employee record yet. HR links your sign-in to your employee record.</Notice>
      ) : (
        <>
          <Card title={`${me.data.full_name} · ${me.data.employee_no}`} actions={<ActionButton action={{ label: "Apply for leave", method: "POST", path: "/hr/leaves", tone: "primary", permission: "leave.apply", overrides: { employee_id: { hidden: true, default: me.data.employee_id } } }} record={{}} />}>
            <WorkFacts entries={[
              ["Employee number", <RecordLink to={`/hr/employees/${me.data.employee_id}`}>{me.data.employee_no}</RecordLink>],
              ["Title", me.data.job_title],
              ["Department", me.data.department_name],
              ["Manager", me.data.manager_name],
              ["Employment status", me.data.employment_status ? <StatusBadge status={me.data.employment_status} /> : null],
              ["Joined", date(me.data.date_joined)],
              ...(me.data.date_left ? [["Left", date(me.data.date_left)] as [string, string]] : []),
            ]} />
          </Card>
          <Panel title="My leave balance" path="/hr/leave-balances" query={{ employee_id: me.data.employee_id }} columns={["leave_type_code", "leave_year", "opening_days", "accrued_days", "used_days", "pending_days", "available_days"]} />
          <Panel title="My leave requests" path="/hr/leaves" query={{ employee_id: me.data.employee_id, limit: 50 }} columns={["leave_type_code", "start_date", "end_date", "requested_days", "status"]}
            rowLink={(r) => `${standalone ? "/my/leaves" : "/hr/leaves"}/${r.leave_request_id}`} />
          {canOpen("/my/appraisals") && <Card title="Appraisals"><Link to="/my/appraisals">My appraisals{Number(me.data.direct_reports) > 0 ? " and my team's" : ""} →</Link></Card>}
        </>
      )}
    </>
  );
  return standalone ? <><PageHeader title="My leave" subtitle="Your balance and requests. Requests go to your manager for approval." />{content}</> : <H>{content}</H>;
}

/** Self-service for everyone (no HR module needed): own leave balance, requests and cancelling. */
export function SelfServiceModule() {
  return (
    <Routes>
      <Route path="leave" element={<MyLeave standalone />} />
      <Route path="leaves/:id" element={<LeaveDetailFor crumbs={[{ label: "My leave", to: "/my/leave" }]} />} />
      <Route path="appraisals" element={<MyAppraisals />} />
      <Route path="appraisals/:id" element={<AppraisalDetailFor crumbs={[{ label: "My appraisals", to: "/my/appraisals" }]} />} />
    </Routes>
  );
}
const Employees = () => (
  <H>
    <ListPage embedded title="Employees" path="/hr/employees" plantParam="unit_id" filters={["q", "department_id", "status"]}
      columns={[{ key: "employee_no", label: "No." }, { key: "full_name", label: "Name" }, { key: "job_title", label: "Title" }, { key: "department_name", label: "Department" }, { key: "manager_name", label: "Manager" }, { key: "employment_status", label: "Status" }, { key: "date_joined", label: "Joined" }]}
      rowLink={(r) => `/hr/employees/${r.employee_id}`} create={{ to: "/hr/employees/new", label: "New employee", permission: "hr.manage" }} />
  </H>
);
const EmployeeDetail = () => (
  <DetailPage path="/hr/employees/{employee_id}" idParam="employee_id" crumbs={[{ label: "Employees", to: "/hr/employees" }]}
    title={(r) => `${r.employee_no} · ${r.full_name}`} status={(r) => String(r.employment_status)} subtitle={(r) => String(r.job_title ?? "")}
    actions={[
      editAction("/hr/employees/{employee_id}", "hr.manage"),
      { label: "Exit", method: "POST", path: "/hr/employees/{employee_id}/exit", permission: "hr.manage", tone: "danger", when: (r) => r.employment_status === "ACTIVE" },
      { label: "Reinstate", method: "POST", path: "/hr/employees/{employee_id}/reinstate", permission: "hr.manage", when: (r) => r.employment_status === "EXITED", confirm: "Reinstate this employee?" },
      { label: "Adjust leave", method: "POST", path: "/hr/leave-balances/adjust", permission: "hr.manage", overrides: (r) => ({ employee_id: { hidden: true, default: r.employee_id } }) },
    ]}
    render={(r) => (
      <>
        <Summary data={r} omit={["direct_reports"]} />
        <Panel title="Team" path="/hr/employees/{employee_id}/team" params={{ employee_id: String(r.employee_id) }} notFound="No direct reports." rowLink={(x) => `/hr/employees/${x.employee_id}`} columns={["employee_no", "full_name", "job_title", "depth"]} />
        <Panel title="Leave balance" path="/hr/leave-balances" query={{ employee_id: r.employee_id }} columns={["leave_type_code", "leave_year", "opening_days", "accrued_days", "adjusted_days", "used_days", "pending_days", "available_days"]} />
      </>
    )} />
);
function Leaves() {
  const [params] = useSearchParams();
  const calendar = params.get("view") === "calendar";
  return (
    <H>
      <nav className="tabs" aria-label="HR leave view">
        <Link to={workspaceView(params)} className={calendar ? "tab" : "tab active"} aria-current={!calendar ? "page" : undefined}>Leave requests</Link>
        <Link to={workspaceView(params, "calendar")} className={calendar ? "tab active" : "tab"} aria-current={calendar ? "page" : undefined}>Leave calendar</Link>
      </nav>
      {calendar ? <>
        <p className="small muted">Approved leave in your selected plant and date range.</p>
        <QueryView key="calendar" embedded title="Leave calendar" path="/hr/leave-calendar" plantParam="unit_id"
          inputs={[{ name: "date_from", kind: "date" }, { name: "date_to", kind: "date" }]}
          columns={["employee_no", "employee_name", "leave_type_code", "start_date", "end_date", "requested_days"]}
          rowLink={(r) => `/hr/employees/${r.employee_id}`} empty="Nobody on leave in this period." />
      </> : <ListPage key="requests" embedded title="Leave requests" path="/hr/leaves" filters={["employee_id", "status", { name: "date_from", kind: "date" }, { name: "date_to", kind: "date" }]}
        columns={[{ key: "employee_name", label: "Employee" }, { key: "leave_type_code", label: "Type" }, { key: "start_date", label: "From" }, { key: "end_date", label: "To" }, { key: "requested_days", label: "Days", num: true }, { key: "half_day" }, { key: "status" }]}
        rowLink={(r) => `/hr/leaves/${r.leave_request_id}`} />}
    </H>
  );
}
const LeaveDetail = () => <LeaveDetailFor crumbs={[{ label: "Leave requests", to: "/hr/leaves" }]} />;
const Attendance = () => (
  <H>
    <ListPage embedded title="Attendance" path="/hr/attendance" plantParam="unit_id" filters={["employee_id", { name: "date_from", kind: "date" }, { name: "date_to", kind: "date" }]}
      columns={[{ key: "employee_name", label: "Employee" }, { key: "work_date", label: "Date" }, { key: "shift_code", label: "Shift" }, { key: "check_in" }, { key: "check_out" }, { key: "hours", num: true }, { key: "source" }]}
      actions={<>
        <AttendanceImport />
        <ActionButton action={{ label: "Record attendance", method: "POST", path: "/hr/attendance", permission: "hr.manage", tone: "primary" }} record={{}} />
      </>} />
    <h2>Monthly attendance summary</h2>
    <QueryView embedded title="Monthly summary" path="/hr/attendance/summary" plantParam="unit_id" inputs={[{ name: "month", label: "Month (any day in it)" }]}
      columns={["employee_no", "employee_name", "present_days", "hours_worked", "leave_days", "absent_days", "late_days"]} />
  </H>
);
const Appraisals = () => (
  <H>
    <ListPage embedded title="Appraisals" path="/hr/appraisals" filters={["fiscal_year", "status", "employee_id"]}
      columns={[{ key: "employee_name", label: "Employee" }, { key: "fiscal_year", label: "Year" }, { key: "status" }, { key: "self_score", num: true }, { key: "manager_score", num: true }, { key: "hr_score", num: true }, { key: "final_score", num: true }]}
      rowLink={(r) => `/hr/appraisals/${r.appraisal_id}`}
      actions={<ActionButton action={{ label: "Open appraisal cycle", method: "POST", path: "/hr/appraisals/open", permission: "hr.manage", tone: "primary" }} record={{}} />} />
  </H>
);
/** Which appraisal step this person can take, from the API's own reads (FE-P0-006, FE-P1-022). */
export function appraisalRole(r: Row, myEmployeeId: string | null | undefined, team: Set<string> | undefined) {
  const own = !!myEmployeeId && r.employee_id === myEmployeeId;
  const manager = !own && !!team?.has(String(r.employee_id));
  return { own, manager };
}

function AppraisalDetailFor({ crumbs }: { crumbs: { label: string; to?: string }[] }) {
  const { id } = useParams();
  const { me, hasModule, can } = useSession();
  const path = "/hr/appraisals/{appraisal_id}";
  const record = useRecord(path, "appraisal_id", id);
  const hrMe = useHrMe();
  const myId = hrMe.isSuccess && typeof hrMe.data?.employee_id === "string" ? hrMe.data.employee_id : undefined;
  const team = useTeamIds(myId);
  const ready = !hrMe.isPending && (!myId || !team.isPending);
  const role = (r: Row) => appraisalRole(r, myId, team.isSuccess ? team.data ?? undefined : undefined);
  const employeeId = record.data?.employee_id;
  const checkHrFallback = record.isSuccess && record.data.status === "MANAGER_REVIEW"
    && typeof employeeId === "string" && !!employeeId && employeeId !== myId
    && hrMe.isSuccess && (!!myId || hrMe.data === null)
    && can("leave.apply") && can("hr.manage") && hasModule("hr");
  const employee = useQuery({
    queryKey: ["appraisal-review-employee", me.user_id, employeeId],
    queryFn: () => unwrap(api.GET("/api/v1/hr/employees/{employee_id}", {
      params: { path: { employee_id: String(employeeId) } },
    })),
    enabled: checkHrFallback,
    staleTime: 0,
    retry: false,
  });
  const hrMayReview = checkHrFallback && employee.fetchStatus === "idle"
    && employee.isSuccess && employee.data.employee_id === employeeId
    && employee.data.manager_id === null && typeof employee.data.unit_id === "string" && !!employee.data.unit_id
    && (me.all_plants || me.unit_ids.includes(employee.data.unit_id));

  return (
    <DetailPage path={path} idParam="appraisal_id" crumbs={crumbs}
      title={(r) => `${r.employee_name} · ${r.fiscal_year}`}
      subtitle={(r) => (ready ? (role(r).own ? "Your appraisal" : role(r).manager ? "Someone in your team" : "") : "")}
      actions={[
        { label: "Self review", method: "POST", path: "/hr/appraisals/{appraisal_id}/self", permission: "leave.apply", tone: "primary", when: (r) => ready && r.status === "SELF_REVIEW" && role(r).own },
        { label: "Manager review", method: "POST", path: "/hr/appraisals/{appraisal_id}/manager", permission: "leave.apply", tone: "primary",
          when: (r) => r.status === "MANAGER_REVIEW" && !role(r).own
            && ((ready && role(r).manager) || (hrMayReview && r.employee_id === employeeId)) },
        { label: "HR score", method: "POST", path: "/hr/appraisals/{appraisal_id}/hr-score", permission: "hr.manage", tone: "primary", when: isStatus("PENDING_APPROVAL") },
        { label: "Reopen", method: "POST", path: "/hr/appraisals/{appraisal_id}/reopen", permission: "hr.manage", when: isStatus("REJECTED"), confirm: "Send this rejected appraisal back to the manager?" },
      ]}
      render={(r) => <>
        {hrMe.error && (r.status === "SELF_REVIEW" || r.status === "MANAGER_REVIEW") && !hrMayReview && (
          <ErrorAlert error={hrMe.error} title="Could not verify your employee record" onRetry={() => void hrMe.refetch()} />
        )}
        {r.status === "MANAGER_REVIEW" && myId && !role(r).own && !hrMayReview && (team.error || team.data === null) && (
          <Notice tone="warn">Team access could not be verified. Manager review requires a confirmed team record.</Notice>
        )}
        {hrMe.isSuccess && hrMe.data === null && !hrMayReview && (
          <Notice>HR can link your sign-in to an employee record for self-service reviews.</Notice>
        )}
        <AppraisalSummary appraisal={r as Schemas["AppraisalOut"]} />
      </>} />
  );
}
const AppraisalDetail = () => <AppraisalDetailFor crumbs={[{ label: "Appraisals", to: "/hr/appraisals" }]} />;

function AppraisalSummary({ appraisal }: { appraisal: Schemas["AppraisalOut"] }) {
  return <>
    <Card title="Appraisal review">
      <div className="stack">
        <WorkFacts entries={[
          ["Employee number", <RecordLink to={`/hr/employees/${appraisal.employee_id}`}>{appraisal.employee_no}</RecordLink>],
          ["Self score", appraisal.self_score],
          ["Manager score", appraisal.manager_score],
          ["HR score", appraisal.hr_score],
          ["Final score", appraisal.final_score],
        ]} />
        {(appraisal.self_comment || appraisal.manager_comment || appraisal.hr_comment) && <WorkFacts entries={[
          ["Self comment", appraisal.self_comment],
          ["Manager comment", appraisal.manager_comment],
          ["HR comment", appraisal.hr_comment],
        ]} />}
      </div>
    </Card>
    <ApprovalReference approvalId={appraisal.approval_id} />
  </>;
}

/** Self-service: the person's own appraisals and, for managers, their team's (the API scopes the list). */
function MyAppraisals() {
  const canOpen = useCanOpen();
  return (
    <>
      <PageHeader title="My appraisals" subtitle="Your own appraisal, and your team's when you manage people."
        actions={canOpen("/my/leave") ? <Link className="btn" to="/my/leave">My leave</Link> : undefined} />
      <ListPage embedded title="Appraisals" path="/hr/appraisals" filters={["fiscal_year", "status"]}
        columns={[{ key: "employee_name", label: "Employee" }, { key: "fiscal_year", label: "Year" }, { key: "status" }, { key: "self_score", num: true }, { key: "manager_score", num: true }, { key: "final_score", num: true }]}
        rowLink={(r) => `/my/appraisals/${r.appraisal_id}`} empty="No appraisals for you or your team yet." />
    </>
  );
}
function workspaceView(params: URLSearchParams, view?: string) {
  const next = new URLSearchParams(params);
  if (view) next.set("view", view);
  else next.delete("view");
  next.delete("offset");
  return { search: next.size ? `?${next}` : "" };
}

function Calendar() {
  const [params] = useSearchParams();
  const shifts = params.get("view") === "shifts";
  return (
    <H>
      <nav className="tabs" aria-label="HR calendar view">
        <Link to={workspaceView(params)} className={shifts ? "tab" : "tab active"} aria-current={!shifts ? "page" : undefined}>Holidays</Link>
        <Link to={workspaceView(params, "shifts")} className={shifts ? "tab active" : "tab"} aria-current={shifts ? "page" : undefined}>Shifts</Link>
      </nav>
      {!shifts ? <ListPage key="holidays" embedded title="Holidays" path="/hr/holidays" rowKey={(r) => String(r.holiday_id)} plantParam="unit_id" filters={["year"]}
        columns={[{ key: "holiday_date", label: "Date" }, { key: "name" }, { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> },
          { key: "x", label: "", render: (r) => <ActionButton action={editAction("/hr/holidays/{holiday_id}", "hr.manage")} record={r} /> }]}
        actions={<>
          <ActionButton action={{ label: "Add many", method: "POST", path: "/hr/holidays/bulk", permission: "hr.manage" }} record={{}} />
          <ActionButton action={{ label: "Add holiday", method: "POST", path: "/hr/holidays", permission: "hr.manage", tone: "primary" }} record={{}} />
        </>} />
      : <ListPage key="shifts" embedded title="Shifts" path="/hr/shifts" rowKey={(r) => String(r.shift_id)} plantParam="unit_id"
        columns={[{ key: "code" }, { key: "name" }, { key: "start_time", label: "Start" }, { key: "end_time", label: "End" }, { key: "grace_minutes", label: "Grace (min)", num: true },
          { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> },
          { key: "x", label: "", render: (r) => <ActionButton action={editAction("/hr/shifts/{shift_id}", "hr.manage")} record={r} /> }]}
        actions={<ActionButton action={{ label: "New shift", method: "POST", path: "/hr/shifts", permission: "hr.manage", tone: "primary" }} record={{}} />} />}
    </H>
  );
}
const LeaveTypes = () => (
  <H>
    <ListPage embedded title="Leave types" path="/hr/leave-types" rowKey={(r) => String(r.leave_type_id)}
      columns={[{ key: "code" }, { key: "name" }, { key: "annual_default_days", label: "Days a year", num: true }, { key: "unpaid" }, { key: "accrual" }, { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> },
        { key: "x", label: "", render: (r) => <ActionButton action={editAction("/hr/leave-types/{leave_type_id}", "hr.manage")} record={r} /> }]}
      actions={<>
        <ActionButton action={{ label: "Load standard types", method: "POST", path: "/hr/leave-types/seed-default", permission: "hr.manage" }} record={{}} />
        <ActionButton action={{ label: "New leave type", method: "POST", path: "/hr/leave-types", permission: "hr.manage", tone: "primary" }} record={{}} />
      </>} />
  </H>
);

export function HrModule() {
  return (
    <Routes>
      <Route index element={<MyLeave />} />
      <Route path="me" element={<MyLeave />} />
      <Route path="employees" element={<Employees />} />
      <Route path="employees/new" element={<CreatePage title="New employee" path="/hr/employees" crumbs={[{ label: "Employees", to: "/hr/employees" }]} then={(r) => `/hr/employees/${r.employee_id}`} />} />
      <Route path="employees/:id" element={<EmployeeDetail />} />
      <Route path="leaves" element={<Leaves />} />
      <Route path="leaves/:id" element={<LeaveDetail />} />
      <Route path="attendance" element={<Attendance />} />
      <Route path="appraisals" element={<Appraisals />} />
      <Route path="appraisals/:id" element={<AppraisalDetail />} />
      <Route path="calendar" element={<Calendar />} />
      <Route path="leave-types" element={<LeaveTypes />} />
    </Routes>
  );
}

/* ================= Kaizen ================= */
function ApprovalReference({ approvalId }: { approvalId: unknown }) {
  const canOpen = useCanOpen();
  if (typeof approvalId !== "string" || !approvalId) return null;
  const to = `/approvals/${approvalId}`;
  return <Card title="Approval">{canOpen(to) ? <Link className="btn" to={to}>View approval</Link> : <span className="muted">Your role cannot open this approval.</span>}</Card>;
}

const Kaizens = () => (
  <>
    <PageHeader title="Kaizen" subtitle="Improvement ideas: submit, two-step approval, implementation and savings" />
    <ListPage embedded title="Kaizen" path="/kaizen" plantParam="unit_id" filters={["q", "category", "status", "department_id", { name: "mine", kind: "bool", label: "Only mine" }]}
      columns={[{ key: "kaizen_no", label: "Kaizen" }, { key: "title" }, { key: "category" }, { key: "submitter_name", label: "By" }, { key: "department_name", label: "Department" },
        { key: "estimated_saving", label: "Est. saving", num: true, render: (r) => kaizenAmount(r.estimated_saving as string | null) }, { key: "score", num: true }, { key: "status" }]}
      rowLink={(r) => `/kaizen/${r.kaizen_id}`} create={{ to: "/kaizen/new", label: "Submit an idea", permission: "kaizen.submit" }} />
    <KaizenYearSummary />
  </>
);
export function kaizenActions(mine: boolean | undefined, evaluator: boolean): ActionDef[] {
  const owner = mine === true;
  const awaitingDecision = isStatus("SUBMITTED", "UNDER_EVALUATION");
  const approved = isStatus("APPROVED", "IMPLEMENTED");
  return [
    { label: "Edit", method: "PATCH", path: "/kaizen/{kaizen_id}", permission: "kaizen.submit", when: (r) => owner && r.status === "SUBMITTED", initial: (r) => r },
    { label: "Evaluate", method: "POST", path: "/kaizen/{kaizen_id}/evaluate", permission: "kaizen.manage", tone: "primary",
      when: (r) => mine === false && awaitingDecision(r),
      initial: (r) => ({ score: r.score, verified_saving: r.verified_saving, note: r.evaluation_note }) },
    { label: "Resubmit", method: "POST", path: "/kaizen/{kaizen_id}/resubmit", permission: "kaizen.submit", tone: "primary", when: (r) => owner && r.status === "REJECTED", initial: (r) => r },
    // Implementation and cancellation require kaizen.submit plus either ownership or kaizen.manage.
    { label: "Mark implemented", method: "POST", path: "/kaizen/{kaizen_id}/implemented", permission: "kaizen.submit", tone: "primary",
      when: (r) => r.status === "APPROVED" && (owner || evaluator) },
    { label: "Record savings", method: "POST", path: "/kaizen/{kaizen_id}/savings", permission: "kaizen.manage", when: approved,
      extra: () => <p className="small muted">Saving a month again replaces its existing amount and note.</p> },
    { label: "Reward paid", method: "POST", path: "/kaizen/{kaizen_id}/reward-paid", permission: "kaizen.manage",
      when: (r) => approved(r) && Number(r.reward_amount) > 0 && !r.reward_paid_on,
      extra: (r) => <p className="small muted">Record the date when the {kaizenAmount(r.reward_amount as string)} reward was paid.</p> },
    { label: "Cancel", method: "POST", path: "/kaizen/{kaizen_id}/cancel", permission: "kaizen.submit", tone: "danger",
      when: (r) => (owner || evaluator) && awaitingDecision(r), confirm: owner ? "Cancel this kaizen?" : "Cancel this kaizen as the evaluator?" },
  ];
}

function KaizenDetail() {
  const { can } = useSession();
  const { id } = useParams();
  const manages = can("kaizen.manage");
  const record = useRecord("/kaizen/{kaizen_id}", "kaizen_id", id);
  const checkOwner = record.isSuccess && (can("kaizen.submit") || (manages && isStatus("SUBMITTED", "UNDER_EVALUATION")(record.data)));
  const known = useMine("/kaizen", "kaizen_id", checkOwner ? id : undefined);
  return (
    <DetailPage path="/kaizen/{kaizen_id}" idParam="kaizen_id" crumbs={[{ label: "Kaizen", to: "/kaizen" }]}
      title={(r) => `${r.kaizen_no ?? "Kaizen"} · ${r.title}`}
      subtitle={(r) => `${r.category} · by ${r.submitter_name ?? "—"}${known ? " (you)" : ""}`}
      actions={kaizenActions(known, manages)}
      render={(r) => (
        <>
          {checkOwner && known === undefined && <Notice>Ownership could not be verified yet. Actions that depend on ownership need a confirmed record.</Notice>}
          <ApprovalReference approvalId={r.approval_id} />
          <Card title="Improvement idea">
            <WorkFacts entries={[
              ["Problem", <span style={{ whiteSpace: "pre-wrap" }}>{String(r.problem_description ?? "—")}</span>],
              ["Proposed change", <span style={{ whiteSpace: "pre-wrap" }}>{String(r.proposed_change ?? "—")}</span>],
              ["Baseline", r.baseline_value as string | null],
              ["Achieved value", r.achieved_value as string | null],
            ]} />
          </Card>
          {(r.score != null || r.evaluation_note) && <Card title="Evaluation">
            <WorkFacts entries={[
              ["Score", r.score as string | null],
              ["Evaluation note", r.evaluation_note ? <span style={{ whiteSpace: "pre-wrap" }}>{String(r.evaluation_note)}</span> : null],
            ]} />
          </Card>}
          <Card title="Savings and reward">
            <WorkFacts entries={[
              ["Estimated saving", kaizenAmount(r.estimated_saving as string | null)],
              ["Verified saving", kaizenAmount(r.verified_saving as string | null)],
              ["Realised saving", kaizenAmount(r.realised_saving as string | null)],
              ["Reward amount", kaizenAmount(r.reward_amount as string | null)],
              ["Reward paid on", r.reward_paid_on ? date(String(r.reward_paid_on)) : null],
            ]} />
          </Card>
          <Summary data={r} omit={["approval_id", "problem_description", "proposed_change", "baseline_value", "achieved_value", "score", "evaluation_note",
            "estimated_saving", "verified_saving", "realised_saving", "reward_amount", "reward_paid_on"]} />
          <Panel title="Monthly savings" path="/kaizen/{kaizen_id}/savings" params={{ kaizen_id: String(r.kaizen_id) }} notFound="No savings recorded."
            render={(data) => {
              const savings = data as Schemas["SavingOut"][];
              return savings.length ? <ul aria-label="Monthly savings" style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {savings.map((saving) => <li className="list-row" key={saving.saving_month} style={{ display: "block" }}>
                  <WorkFacts entries={[["Month", date(saving.saving_month)], ["Amount", kaizenAmount(saving.amount)], ["Note", saving.note]]} />
                </li>)}
              </ul> : <div className="card-body muted">No savings recorded.</div>;
            }} />
          <Attachments entityType="kaizen" entityId={String(r.kaizen_id)} canAdd={known === true || manages} managerPermission="kaizen.manage" />
        </>
      )} />
  );
}

export function KaizenModule() {
  return (
    <Routes>
      <Route index element={<Kaizens />} />
      <Route path="new" element={<CreatePage title="Submit an improvement idea" path="/kaizen" crumbs={[{ label: "Kaizen", to: "/kaizen" }]} then={(r) => `/kaizen/${r.kaizen_id}`} successMessage={(r) => r.kaizen_no ? `Kaizen ${r.kaizen_no} submitted.` : "Kaizen submitted."} />} />
      <Route path=":id" element={<KaizenDetail />} />
    </Routes>
  );
}
