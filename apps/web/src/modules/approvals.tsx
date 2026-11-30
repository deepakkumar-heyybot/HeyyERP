import { useRef, useState, type FormEvent } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, unwrap, type Schemas } from "../api/client";
import { useDraft } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Badge, Card, Dialog, EmptyState, ErrorAlert, Field, Notice, PageHeader, Pager, Spinner, StatusBadge, TabLinks, useToast } from "../components/ui";
import { RefPicker } from "../kit/SchemaForm";
import { date, dateTime, duration, fromLocalInput, money } from "../lib/format";
import { parseOffset } from "../lib/useListParams";

type Detail = Schemas["ApprovalDetail"];

const DOC_NAMES: Record<string, string> = {
  bill: "Supplier bill", bom: "BOM revision", count: "Stock count", indent: "Indent", kaizen: "Kaizen",
  leave: "Leave", po: "Purchase order", review: "Appraisal", scrap: "Scrap sale", vendor: "Vendor onboarding",
};
/** The record an approval is about. */
export const DOC_ROUTES: Record<string, string> = {
  bill: "/finance/bills", bom: "/engineering/boms", count: "/inventory/counts", indent: "/procurement/indents",
  kaizen: "/kaizen", leave: "/hr/leaves", po: "/procurement/purchase-orders", review: "/hr/appraisals",
  scrap: "/sales/scrap-sales", vendor: "/masters/vendors",
};

function DueText({ dueAt, overdue }: { dueAt: string | null | undefined; overdue: boolean }) {
  if (!dueAt) return null;
  const ms = new Date(dueAt).getTime() - Date.now();
  return overdue
    ? <span className="small" style={{ color: "var(--bad)", fontWeight: 600 }}>Overdue {duration(ms)}</span>
    : <span className="small muted">Due in {duration(ms)}</span>;
}

function Inbox() {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const { hash } = useLocation();
  const canViewAll = can("approval.view_all");
  const wantsAll = params.get("scope") === "all";
  const redirectToMine = wantsAll && !canViewAll;
  const scope = wantsAll && canViewAll ? "all" : "mine";
  const requestedState = params.get("state");
  const state = requestedState === "APPROVED" || requestedState === "REJECTED" || requestedState === "CANCELLED" ? requestedState : "PENDING";
  const offset = redirectToMine ? 0 : parseOffset(params.get("offset"));
  const list = useQuery({
    queryKey: ["approvals", scope, state, offset],
    queryFn: () => unwrap(api.GET("/api/v1/approvals", { params: { query: { scope, state, limit: 50, offset } } })),
    enabled: !redirectToMine,
  });
  if (redirectToMine) {
    const personal = new URLSearchParams(params);
    personal.set("scope", "mine");
    personal.delete("offset");
    return <Navigate to={{ search: `?${personal}`, hash }} replace />;
  }
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); n.set(k, v); n.delete("offset"); return n; });

  return (
    <>
      <PageHeader title="Approvals" subtitle="Indents, purchase orders, BOM revisions, counts, scrap sales, bills, vendors, leave and kaizen"
        actions={<><button className="btn" disabled={list.isFetching} onClick={() => void list.refetch()}>Refresh</button><Link to="/approvals/delegations" className="btn">Delegate while away</Link></>} />
      <div className="row" style={{ justifyContent: "space-between" }}>
        <nav className="tabs" aria-label="Scope" style={{ flex: 1 }}>
          <button className={`tab${scope === "mine" ? " active" : ""}`} aria-pressed={scope === "mine"} onClick={() => set("scope", "mine")}>Waiting for me</button>
          {canViewAll && <button className={`tab${scope === "all" ? " active" : ""}`} aria-pressed={scope === "all"} onClick={() => set("scope", "all")}>All</button>}
        </nav>
        <label className="row" style={{ gap: 8 }}><span className="small strong">State</span>
          <select className="select" style={{ width: "auto" }} value={state} onChange={(e) => set("state", e.target.value)}>
            <option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </label>
      </div>
      <p className="small muted" role="status">{list.isSuccess ? list.data.total + (list.data.total === 1 ? " approval" : " approvals") : ""}</p>
      <Card bodyless>
        {list.isPending ? <div className="card-body"><Spinner /></div>
          : list.error ? <div className="card-body"><ErrorAlert error={list.error} onRetry={() => void list.refetch()} /></div>
          : list.data.items.length === 0 ? <EmptyState title={state === "PENDING" ? "Nothing waiting" : "No approvals here"} />
          : (
            <>
              {list.data.items.map((a) => (
                <Link key={a.approval_id} to={`/approvals/${a.approval_id}`} className="list-row" style={{ flexWrap: "wrap", minHeight: 44 }}>
                  <span style={{ flex: "1 1 14rem", minWidth: 0, overflowWrap: "anywhere" }}>
                    <span className="row" style={{ gap: 8 }}><Badge>{DOC_NAMES[a.document_type] ?? a.document_type}</Badge><span className="strong">{a.title}</span></span>
                    <span className="small muted">{a.status === "PENDING" ? `Step ${a.current_step}: ${a.step_label}` : <StatusBadge status={a.status} />} · from {a.submitted_by_name} · {dateTime(a.submitted_at)}</span>
                  </span>
                  <span style={{ textAlign: "right" }}>
                    <span className="strong" style={{ display: "block" }}>{a.amount ? money(a.amount) : ""}</span>
                    {a.status === "PENDING" && <DueText dueAt={a.due_at} overdue={a.overdue} />}
                  </span>
                </Link>
              ))}
              <Pager total={list.data.total} limit={50} offset={offset} onChange={(o) => setParams((p) => { const n = new URLSearchParams(p); n.set("offset", String(o)); return n; })} />
            </>
          )}
      </Card>
    </>
  );
}

export function RouteSteps({ steps, current, status }: { steps: Detail["steps"]; current: number; status: string }) {
  return (
    <ol className="steps">
      {steps.map((s, i) => {
        const done = s.state === "APPROVED" || s.state === "SKIPPED" || s.decision === "APPROVE";
        const rejected = s.state === "REJECTED" || s.decision === "REJECT";
        const isCurrent = status === "PENDING" && s.seq === current;
        return (
          <li key={s.seq} className="step">
            <span className="step-rail">
              <span className={`step-dot ${rejected ? "rejected" : done ? "done" : isCurrent ? "current" : "todo"}`}>{done ? "✓" : rejected ? "✕" : s.seq}</span>
              {i < steps.length - 1 && <span className="step-line" />}
            </span>
            <span className="step-body">
              <span className="strong" style={{ display: "block" }}>{s.label} <span className="muted small">({s.role})</span></span>
              <span className="small muted">
                {s.state.toLowerCase().replace(/_/g, " ")}
                {s.decided_by && ` · ${s.decided_by}`}{s.decided_at && ` · ${dateTime(s.decided_at)}`}
              </span>
              {s.note && <span className="small" style={{ display: "block" }}>“{s.note}”</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** What the person reviewed and confirmed: frozen when the confirmation opens (FE-P0-005). */
export type DecisionIntent = { decision: "APPROVE" | "REJECT"; note: string | null; step: number; key: string };

export function makeIntent(decision: "APPROVE" | "REJECT", note: string, step: number): DecisionIntent {
  return { decision, note: note.trim() || null, step, key: crypto.randomUUID() };
}

/** The request for one intent. A retry of the same intent sends the same key, so it applies once. */
export function decideRequest(approvalId: string, intent: DecisionIntent) {
  return {
    params: { path: { approval_id: approvalId } },
    headers: { "Idempotency-Key": intent.key },
    body: { decision: intent.decision, note: intent.note, step: intent.step },
  };
}

function ApprovalDetail() {
  const { id = "" } = useParams();
  return <ApprovalRecord key={id} id={id} />;
}

/**
 * Advisory only. The approval read contract has no eligibility field (audit C-02), and user-assigned
 * steps, delegation and overrides are decided by the server, so the buttons stay available and the
 * server's answer is final. This only explains, from the step role and the caller's own roles, why a
 * decision may be refused.
 */
export function stepRoleHint(stepRole: string | null | undefined, myRoles: readonly string[], canOverride: boolean): string | null {
  if (!stepRole || canOverride || myRoles.includes(stepRole)) return null;
  return `Your role (${myRoles.join(", ") || "none"}) does not hold this step. The server accepts your decision only if the step is assigned or delegated to you; otherwise it will refuse it.`;
}

function ApprovalRecord({ id }: { id: string }) {
  const qc = useQueryClient();
  const { me, can } = useSession();
  const toast = useToast();
  const canOpen = useCanOpen();
  const [note, setNote] = useState("");
  const [intent, setIntent] = useState<DecisionIntent | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const detail = useQuery({
    queryKey: ["approval", id],
    queryFn: () => unwrap(api.GET("/api/v1/approvals/{approval_id}", { params: { path: { approval_id: id } } })),
  });
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const draft = useDraft(noteRef, detail.isSuccess && detail.data.status === "PENDING" && !!note.trim());
  const decide = useMutation({
    mutationFn: (i: DecisionIntent) => unwrap(api.POST("/api/v1/approvals/{approval_id}/decide", decideRequest(id, i))),
    onSuccess: (data, i) => {
      draft.markClean();
      setIntent(null);
      setNote("");
      toast(i.decision === "APPROVE" ? "Approved" : "Rejected");
      qc.setQueryData(["approval", id], data);
      // Inbox, the sidebar badge and the document itself all change.
      void qc.invalidateQueries({ queryKey: ["approvals"] });
      void qc.invalidateQueries({ queryKey: ["approval", id] });
      void qc.invalidateQueries({ queryKey: ["record"] });
      void qc.invalidateQueries({ queryKey: ["list"] });
      void qc.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        // The step moved on (someone else decided). Show the new state and ask for a fresh review.
        setIntent(null);
        setStale(`${err.message} The approval has been refreshed: review it again before deciding.`);
        void detail.refetch();
        void qc.invalidateQueries({ queryKey: ["approvals"] });
      } else if (err instanceof ApiError && err.status !== 0) {
        setIntent(null);
        void detail.refetch();
      }
      // status 0 = the answer never arrived: keep the dialog and the same key so "Try again" is safe.
    },
  });

  if (detail.isPending) return <Spinner />;
  if (detail.error) return <><PageHeader title="Approval" crumbs={[{ label: "Approvals", to: "/approvals" }]} /><ErrorAlert error={detail.error} onRetry={() => void detail.refetch()} /></>;
  const a = detail.data;
  const docRoute = Object.hasOwn(DOC_ROUTES, a.document_type) ? DOC_ROUTES[a.document_type] : null;
  const docTo = docRoute && a.document_id ? `${docRoute}/${encodeURIComponent(a.document_id)}` : null;
  const pending = a.status === "PENDING";
  const lost = decide.error instanceof ApiError && decide.error.status === 0;
  const open = (decision: "APPROVE" | "REJECT") => { decide.reset(); setStale(null); setIntent(makeIntent(decision, note, a.current_step)); };

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Approvals", to: "/approvals" }, { label: a.title ?? "Approval" }]}
        title={<span className="row" style={{ gap: 12 }}>{a.title}<StatusBadge status={a.status} /></span>}
        subtitle={`${DOC_NAMES[a.document_type] ?? a.document_type} · submitted ${dateTime(a.submitted_at)} by ${a.submitted_by_name}${a.rule ? ` · rule ${a.rule}` : ""}`}
        actions={docTo && canOpen(docTo) && <Link className="btn" to={docTo}>Open {DOC_NAMES[a.document_type]?.toLowerCase() ?? "document"}</Link>}
      />
      <div className="grid-2">
        <Card title="Approval route">
          <RouteSteps steps={a.steps} current={a.current_step} status={a.status} />
        </Card>
        <Card title="Decision">
          <div className="stack">
            {a.amount && <div><div className="small muted">Value</div><div style={{ fontSize: 26, fontWeight: 700, color: "var(--ink)" }}>{money(a.amount)}</div></div>}
            {pending && a.due_at && <div><DueText dueAt={a.due_at} overdue={a.overdue} /> <span className="small muted">({date(a.due_at.slice(0, 10))})</span></div>}
            {stale && <Notice tone="warn">{stale}</Notice>}
            {!intent && <ErrorAlert error={decide.error} />}
            {pending ? (
              <>
                <div className="small"><span className="muted">Waiting on step {a.current_step}:</span> <span className="strong">{a.step_label}</span>{a.step_role ? <span className="muted"> ({a.step_role})</span> : null}</div>
                {a.submitted_by_me ? <Notice>You submitted this request, so someone else has to decide it.</Notice> : <>
                <Notice>{a.step_role && <>This step is held by the {a.step_role} role. </>}The server checks decision eligibility, including the current assignment and delegation.</Notice>
                {stepRoleHint(a.step_role, me.roles?.length ? me.roles : [me.role], can("approval.override")) && <Notice tone="warn">{stepRoleHint(a.step_role, me.roles?.length ? me.roles : [me.role], can("approval.override"))}</Notice>}
                <Field label={<>Note <span className="muted" style={{ fontWeight: 400 }}>— required to reject</span></>}>
                  <textarea ref={noteRef} className="textarea" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note for the requester" />
                </Field>
                <div className="form-actions">
                  <button className="btn btn-danger" disabled={decide.isPending || !note.trim()} onClick={() => open("REJECT")}
                    title={note.trim() ? undefined : "Write a note to reject"}>Reject</button>
                  <button className="btn btn-primary" disabled={decide.isPending} onClick={() => open("APPROVE")}>Approve</button>
                </div>
                {!note.trim() && <span className="small muted">Rejecting needs a note.</span>}
                </>}
              </>
            ) : <Notice tone={a.status === "APPROVED" ? "ok" : "warn"}>This approval is {a.status.toLowerCase()}.</Notice>}
          </div>
        </Card>
      </div>
      <Dialog open={intent !== null} title={intent?.decision === "APPROVE" ? `Approve step ${intent.step}?` : `Reject step ${intent?.step ?? ""}?`} onClose={() => { if (!decide.isPending) setIntent(null); }}
        footer={<>
          <button className="btn" disabled={decide.isPending} onClick={() => setIntent(null)}>Cancel</button>
          <button className={intent?.decision === "APPROVE" ? "btn btn-primary" : "btn btn-danger"} disabled={decide.isPending} onClick={() => intent && decide.mutate(intent)}>
            {decide.isPending ? "Sending…" : lost ? "Try again" : intent?.decision === "APPROVE" ? "Approve" : "Reject"}
          </button>
        </>}>
        <p style={{ margin: 0 }}>{a.title}{a.amount ? ` · ${money(a.amount)}` : ""}</p>
        <p className="small muted" style={{ margin: 0 }}>Step {intent?.step}: {a.steps.find((s) => s.seq === intent?.step)?.label ?? a.step_label}</p>
        {intent?.note && <p className="muted" style={{ margin: 0 }}>Note: “{intent.note}”</p>}
        {intent && <ErrorAlert error={decide.error} />}
        {lost && <p className="small muted" style={{ margin: 0 }}>The answer did not arrive. Trying again is safe: the same decision is sent and applied once.</p>}
      </Dialog>
    </>
  );
}

type Delegation = Schemas["DelegationOut"];
type DelegationScope = "given" | "received" | "all";

const emptyDelegation: Schemas["DelegationIn"] = { to_user_id: "", valid_from: "", valid_to: "" };
const delegationTime = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

function DelegationPeriod({ delegation }: { delegation: Delegation }) {
  return <span className="small muted">
    <time dateTime={delegation.valid_from}>{delegationTime.format(new Date(delegation.valid_from))}</time>
    {" to "}
    <time dateTime={delegation.valid_to}>{delegationTime.format(new Date(delegation.valid_to))}</time>
  </span>;
}

function DelegationStatus({ delegation }: { delegation: Delegation }) {
  if (!delegation.active) return <Badge>Revoked</Badge>;
  if (delegation.in_force) return <Badge tone="ok">In force</Badge>;
  return Date.parse(delegation.valid_to) < Date.now() ? <Badge>Expired</Badge> : <Badge tone="info">Scheduled</Badge>;
}

function Delegations() {
  const qc = useQueryClient();
  const toast = useToast();
  const { can, me } = useSession();
  const [selected, setSelected] = useState<DelegationScope>("given");
  const [target, setTarget] = useState<Delegation | null>(null);
  const [form, setForm] = useState(emptyDelegation);
  const [validation, setValidation] = useState<Error | null>(null);
  const canViewAll = can("approval.view_all");
  const canOverride = can("approval.override");
  const canChooseColleague = can("admin"); // The existing colleague directory requires admin.
  const formRef = useRef<HTMLFormElement>(null);
  const draft = useDraft(formRef, canChooseColleague && !!(form.to_user_id || form.valid_from || form.valid_to));
  const canReadProfile = can("leave.apply");
  const profile = useQuery({
    queryKey: ["delegation-profile", me.user_id],
    queryFn: () => unwrap(api.GET("/api/v1/hr/me")),
    enabled: canReadProfile,
    retry: false,
  });
  // /me returns the auth subject. The linked employee record supplies the ERP user id.
  const erpUser = canReadProfile && profile.isSuccess ? profile.data?.user_id : null;
  const showAll = selected === "all" && canViewAll;
  const list = useQuery({
    queryKey: ["delegations", me.user_id, showAll],
    queryFn: () => unwrap(api.GET("/api/v1/approvals/delegations", { params: { query: { all_: showAll } } })),
  });
  const policy = useQuery({
    queryKey: ["settings", "delegationMaxDays"],
    queryFn: () => unwrap(api.GET("/api/v1/settings/{key}", { params: { path: { key: "delegationMaxDays" } } })),
    retry: false,
  });
  const maxDays = typeof policy.data?.value === "number" && Number.isSafeInteger(policy.data.value) && policy.data.value >= 0
    ? policy.data.value : null;
  const refresh = () => qc.invalidateQueries({ queryKey: ["delegations", me.user_id] });
  const create = useMutation({
    mutationFn: (body: Schemas["DelegationIn"]) => unwrap(api.POST("/api/v1/approvals/delegations", { body })),
    onSuccess: () => {
      draft.markClean();
      setForm(emptyDelegation);
      toast("Delegation saved");
      return refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (delegation_id: string) => unwrap(api.POST("/api/v1/approvals/delegations/{delegation_id}/revoke", { params: { path: { delegation_id } } })),
    onSuccess: (updated) => {
      qc.setQueriesData<Delegation[]>({ queryKey: ["delegations", me.user_id] },
        (rows) => rows?.map((d) => d.delegation_id === updated.delegation_id ? updated : d));
      toast("Delegation revoked");
      setTarget(null);
      return refresh();
    },
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) void refresh();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!canChooseColleague || !form.to_user_id || create.isPending) return;
    create.reset();
    const from = Date.parse(form.valid_from);
    const to = Date.parse(form.valid_to);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
      setValidation(new Error("To must be after From."));
    } else if (maxDays !== null && to - from > maxDays * 86_400_000) {
      setValidation(new Error("A delegation can last at most " + maxDays + " days."));
    } else if (erpUser && form.to_user_id === erpUser) {
      setValidation(new Error("You cannot delegate to yourself."));
    } else {
      setValidation(null);
      create.mutate({ to_user_id: form.to_user_id, valid_from: fromLocalInput(form.valid_from), valid_to: fromLocalInput(form.valid_to) });
    }
  };

  const scope = showAll ? "all" : selected === "received" ? "received" : "given";
  const rows = list.data?.filter((d) => showAll || !erpUser || (scope === "received" ? d.to_user_id === erpUser : d.from_user_id === erpUser));
  const scopeLabel = showAll ? "Everyone" : !erpUser ? "Given and received" : scope === "received" ? "Received" : "Given";
  const capped = list.isSuccess && list.data.length === 200;
  const emptyTitle = erpUser && !showAll ? `No ${scope} delegations` : "No delegations";
  const mayRevoke = (d: Delegation) => d.active && (canOverride || d.from_user_id === erpUser);
  const targetStillAllowed = !list.error && rows?.some((d) => d.delegation_id === target?.delegation_id && mayRevoke(d));
  const close = () => { if (!revoke.isPending) setTarget(null); };

  return (
    <>
      <PageHeader crumbs={[{ label: "Approvals", to: "/approvals" }, { label: "Delegation" }]} title="Delegate approvals"
        subtitle="Give a colleague approval authority for your role for a set period." />
      <Card title="New delegation">
        <div className="stack">
          {maxDays !== null && <p className="small muted" style={{ margin: 0 }}>Maximum delegation length is {maxDays} days.</p>}
          <ErrorAlert error={policy.error} title="Could not load the delegation limit" onRetry={() => void policy.refetch()} />
          {canChooseColleague ? (
            <form ref={formRef} className="stack" onSubmit={submit}>
              <ErrorAlert error={validation ?? create.error} />
              <div className="form">
                <Field label="Colleague"><RefPicker name="to_user_id" ariaLabel="Colleague" value={form.to_user_id} required disabled={create.isPending}
                  lookupQuery={{ user_status: "ACTIVE" }} onChange={(v) => setForm({ ...form, to_user_id: v })} /></Field>
                <Field label="From"><input className="input" type="datetime-local" required disabled={create.isPending} value={form.valid_from}
                  onChange={(e) => setForm({ ...form, valid_from: e.target.value })} /></Field>
                <Field label="To"><input className="input" type="datetime-local" required disabled={create.isPending} value={form.valid_to}
                  onChange={(e) => setForm({ ...form, valid_to: e.target.value })} /></Field>
              </div>
              <span className="small muted">Times use your device time zone.</span>
              <div className="form-actions"><button className="btn btn-primary" disabled={create.isPending || !form.to_user_id}>{create.isPending ? "Saving…" : "Save delegation"}</button></div>
            </form>
          ) : <Notice>Your role cannot browse the colleague directory. Ask an administrator about setting up a delegation.</Notice>}
        </div>
      </Card>
      <Card title="Delegations" actions={<button type="button" className="btn" disabled={list.isFetching} onClick={() => {
        void list.refetch();
        if (canReadProfile && !erpUser) void profile.refetch();
      }}>Refresh</button>} bodyless>
        {(erpUser || canViewAll) && (
          <nav className="tabs" aria-label="Delegation scope">
            {erpUser ? <>
              <button type="button" className={scope === "given" ? "tab active" : "tab"} aria-pressed={scope === "given"} onClick={() => setSelected("given")}>Given</button>
              <button type="button" className={scope === "received" ? "tab active" : "tab"} aria-pressed={scope === "received"} onClick={() => setSelected("received")}>Received</button>
            </> : <button type="button" className={!showAll ? "tab active" : "tab"} aria-pressed={!showAll} onClick={() => setSelected("given")}>Given and received</button>}
            {canViewAll && <button type="button" className={showAll ? "tab active" : "tab"} aria-pressed={showAll} onClick={() => setSelected("all")}>Everyone</button>}
          </nav>
        )}
        {!erpUser && !showAll && <div className="card-body small muted">
          {canReadProfile && profile.isPending ? "Checking your ERP profile…" : "Showing given and received together. Your ERP user could not be verified from a linked employee record."}
        </div>}
        <div className="card-body small muted" role="status">
          {list.isSuccess && rows ? `${rows.length} ${rows.length === 1 ? "delegation" : "delegations"} shown · ${scopeLabel}` : null}
        </div>
        {list.isPending ? <div className="card-body"><Spinner /></div>
          : list.error ? <div className="card-body"><ErrorAlert error={list.error} onRetry={() => void list.refetch()} /></div>
          : !rows?.length ? <EmptyState title={capped ? `${emptyTitle} in the returned list` : emptyTitle} />
          : <ul aria-label="Delegations" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {rows.map((d) => (
                <li key={d.delegation_id} className="list-row" style={{ flexWrap: "wrap", overflowWrap: "anywhere" }}>
                  <div style={{ flex: "1 1 16rem", minWidth: 0 }}>
                    <div className="row"><strong>{d.from_name ?? d.from_user_id}</strong><span className="muted">to</span><strong>{d.to_name ?? d.to_user_id}</strong><DelegationStatus delegation={d} /></div>
                    {d.role && <div className="small muted">{d.role}</div>}
                    <DelegationPeriod delegation={d} />
                  </div>
                  {mayRevoke(d) && <button type="button" className="btn btn-danger" style={{ minHeight: 44 }}
                    aria-label={`Revoke delegation to ${d.to_name ?? d.to_user_id}`} onClick={() => { revoke.reset(); setTarget(d); }}>Revoke</button>}
                </li>
              ))}
            </ul>}
        {capped && <div className="pager">The server returned its maximum of 200 delegations. Older delegations may exist.</div>}
      </Card>
      <Dialog open={target !== null} title="Revoke delegation?" onClose={close} footer={<>
        <button type="button" className="btn" disabled={revoke.isPending} onClick={close}>Cancel</button>
        <button type="button" className="btn btn-danger" disabled={revoke.isPending || !targetStillAllowed}
          onClick={() => { if (target && targetStillAllowed && !revoke.isPending) revoke.mutate(target.delegation_id); }}>
          {revoke.isPending ? "Revoking…" : "Revoke delegation"}
        </button>
      </>}>
        {target && <>
          <p>This ends the delegation from {target.from_name ?? target.from_user_id} to {target.to_name ?? target.to_user_id}.</p>
          <DelegationPeriod delegation={target} />
        </>}
        <ErrorAlert error={revoke.error} />
        {!targetStillAllowed && !revoke.isPending && <Notice tone="warn">This delegation can no longer be revoked from this view.</Notice>}
      </Dialog>
    </>
  );
}

export function ApprovalsModule() {
  return (
    <Routes>
      <Route index element={<Inbox />} />
      <Route path="delegations" element={<Delegations />} />
      <Route path=":id" element={<ApprovalDetail />} />
    </Routes>
  );
}

/* ---------------- Public approve-by-link page (no sign-in) ---------------- */

function tokenEnding(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  if (error.status === 404) return "Approval link is invalid";
  if (error.status !== 410) return undefined;
  switch (error.message) {
    case "This link has already been used": return "Approval link already used";
    case "This link has expired": return "Approval link expired";
    case "This step has already been decided": return "Approval step already decided";
    default: return "Approval link can no longer be used";
  }
}

export function PublicApprovalPage() {
  const { token = "" } = useParams();
  return <PublicApprovalLink key={token} token={token} />;
}

function PublicApprovalLink({ token }: { token: string }) {
  const [note, setNote] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const navigate = useNavigate();
  const link = useQuery({
    queryKey: ["public-link", token],
    queryFn: () => unwrap(api.GET("/api/v1/public/approval-links/{token}", { params: { path: { token } } })),
    retry: false,
  });
  const decide = useMutation({
    mutationFn: (decision: "APPROVE" | "REJECT") => unwrap(api.POST("/api/v1/public/approval-links/{token}/decide", { params: { path: { token } }, body: { decision, note: note.trim() || null } })),
    onSuccess: (_, d) => setDone(d === "APPROVE" ? "Approved. Thank you." : "Rejected. The requester will see your note."),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void link.refetch();
    },
  });
  const error = tokenEnding(decide.error) ? decide.error : link.error;
  const ending = tokenEnding(error);
  const needsReplacement = error instanceof ApiError && (error.status === 404 || error.message === "This link has expired");
  return (
    <div className="center-screen">
      <div className="card" style={{ width: "min(480px, 100%)" }}>
        <div className="card-head"><h1 style={{ fontSize: 18 }}>heyyERP approval</h1></div>
        <div className="card-body stack">
          {done ? <Notice tone="ok">{done}</Notice> : link.isPending ? <Spinner /> : error ? (
            <>
              <ErrorAlert error={error} title={ending ?? "Could not load the approval link"}
                onRetry={ending ? undefined : () => void link.refetch()} />
              {needsReplacement && <p className="small muted">Ask the requester for a new approval link if a decision is still needed.</p>}
              <button className="btn" onClick={() => navigate("/sign-in")}>Sign in to heyyERP</button>
            </>
          ) : link.data ? (
            <>
              <div><div className="strong" style={{ fontSize: 17 }}>{link.data.title}</div>
                <div className="muted small">{DOC_NAMES[link.data.document_type] ?? link.data.document_type} · {link.data.step_label} · from {link.data.requested_by}</div></div>
              {link.data.amount && <div style={{ fontSize: 26, fontWeight: 700, color: "var(--ink)" }}>{money(link.data.amount)}</div>}
              <div className="small muted">Link valid until {dateTime(link.data.expires_at)}</div>
              <ErrorAlert error={decide.error} />
              <Field label="Note (required to reject)"><textarea className="textarea" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
              <div className="form-actions">
                <button className="btn btn-danger btn-lg" disabled={link.isFetching || decide.isPending || !note.trim()} onClick={() => decide.mutate("REJECT")}>Reject</button>
                <button className="btn btn-primary btn-lg" disabled={link.isFetching || decide.isPending} onClick={() => decide.mutate("APPROVE")}>Approve</button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export { TabLinks };
