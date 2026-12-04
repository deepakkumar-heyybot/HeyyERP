import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Link, Route, Routes, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api, download, unwrap, type Schemas } from "../api/client";
import { useDraft } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Badge, Card, Dialog, EmptyState, ErrorAlert, Field, PageHeader, Spinner, StatusBadge, useToast } from "../components/ui";
import { AutoView, formatValue } from "../kit/AutoView";
import { call, toQuery } from "../kit/http";
import { lookupFor } from "../kit/lookups";
import { CreatePage, DetailPage, ListPage } from "../kit/Resource";
import { RefPicker, type Overrides } from "../kit/SchemaForm";
import { businessDate, dateTime, humanize, money } from "../lib/format";
import { AdminJobMonitor } from "./admin-job-monitor";
import { Tabbed, editAction } from "./common";
import { InvitePerson, OrganizationPage, ResetPasswordButton } from "./admin-team";
import { AccessEditor, PendingAdminCapabilities, RoleAccessMatrix, RoleGrantsGrid, checkPlantScope, sameAccess, type Access } from "./admin-access";

type Row = Record<string, unknown>;
type AdminRole = Schemas["heyyerp_api__admin__users__RoleOut"];
type CompanySetting = Schemas["heyyerp_api__business_rules__api__RuleOut"];
type AuditEntry = Schemas["AuditEntry"];
type ApprovalRule = Schemas["heyyerp_api__workflow__rules__RuleOut"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tabs = [
  { to: "/admin/organization", label: "Organisation" },
  { to: "/admin/users", label: "Users" },
  { to: "/admin/roles", label: "Roles" },
  { to: "/admin/approval-rules", label: "Approval rules" },
  { to: "/admin/settings", label: "Company settings" },
  { to: "/admin/audit-log", label: "Audit log" },
  { to: "/admin/jobs", label: "Background jobs" },
];
function T({ children }: { children: React.ReactNode }) {
  const { can } = useSession();
  // Without the admin permission only the (read-only) company settings are open.
  return <Tabbed title="Administration" tabs={can("admin") ? tabs : tabs.filter((t) => t.to === "/admin/settings")}>{children}</Tabbed>;
}

const Users = () => (
  <T>
    <div className="admin-toolbar"><Link className="btn" to="/admin/users/invite">Invite by email</Link></div>
    <ListPage embedded title="Users" path="/admin/users" filters={["user_status", { name: "role", label: "Role" }]}
      empty="No users have ERP access yet" emptyFiltered="No users match these filters"
      columns={[{ key: "display_name", label: "Name" }, { key: "email" }, { key: "role" },
        { key: "all_plants", label: "Plant access", render: (r) => r.all_plants ? "All plants"
          : Array.isArray(r.unit_ids) && r.unit_ids.length ? `${r.unit_ids.length} assigned` : "No plants assigned" },
        { key: "status", render: (r) => r.invited && r.status === "ACTIVE" ? <Badge tone="warn">Invited, not joined yet</Badge> : <StatusBadge status={String(r.status)} /> }]}
      rowLink={(r) => `/admin/users/${r.user_id}`} create={{ to: "/admin/users/new", label: "Give access", permission: "admin" }} />
    <PendingAdminCapabilities />
  </T>
);
function useRoleCatalog() {
  return useQuery({ queryKey: ["list", "/admin/roles"], queryFn: () => unwrap(api.GET("/api/v1/admin/roles")) });
}

function RoleCatalogFeedback({ catalog }: { catalog: ReturnType<typeof useRoleCatalog> }) {
  const retry = () => void catalog.refetch();
  if (catalog.isPending) return <Spinner label="Loading roles" />;
  if (catalog.error) return <ErrorAlert error={catalog.error} title="Could not load roles" onRetry={retry} />;
  return <EmptyState title="No roles available" action={<button type="button" className="btn btn-sm" onClick={retry}>Try again</button>} />;
}

function accessOverrides(roles: AdminRole[], current?: Row): Overrides {
  const options = roles.map(({ code, name }) => ({ value: code, label: `${name} · ${code}` }));
  const savedRole = current?.role;
  // Keep a saved role selectable for unrelated edits even if it has left the catalog.
  if (typeof savedRole === "string" && savedRole && !options.some(({ value }) => value === savedRole)) {
    options.unshift({ value: savedRole, label: `${savedRole} (current role)` });
  }
  return {
    role_code: {
      label: "Role", options,
      afterControl: (code) => {
        if (!code) return null;
        const role = roles.find((candidate) => candidate.code === code);
        if (!role) return <p className="hint">Permissions for this role are unavailable in the catalog.</p>;
        return <details className="role-preview">
          <summary>Inherited access: {role.modules.length} modules, {role.permissions.length} permissions</summary>
          <RoleGrantsGrid role={role} roles={roles} compact />
        </details>;
      },
    },
    all_plants: {
      label: "Plant access",
      options: [{ value: "false", label: "Selected plants" }, { value: "true", label: "All plants" }],
    },
    unit_ids: {
      label: "Selected plants",
      hint: "Choose at least one plant. To give access to every plant, set Plant access to All plants.",
      visibleWhen: (values) => values.all_plants !== true,
    },
    ...(current ? {
      status: {
        options: current.status === "DEACTIVATED"
          ? [{ value: "DEACTIVATED", label: "Suspended" }, { value: "ACTIVE", label: "Active" }, { value: "LOCKED", label: "Locked" }]
          : [{ value: "ACTIVE", label: "Active" }, { value: "LOCKED", label: "Locked" }],
      },
    } : {}),
  };
}

function checkRole(roles: AdminRole[], value: unknown) {
  return roles.some(({ code }) => code === value) ? null : { role_code: "Choose a role from the catalog." };
}

const usersCrumbs = [{ label: "Users", to: "/admin/users" }];

function GiveAccess() {
  const catalog = useRoleCatalog();
  const title = "Give a person access";
  const subtitle = "They must have signed up and joined the V-Rub organisation first.";
  if (!catalog.isSuccess || !catalog.data.length) {
    return <>
      <PageHeader title={title} subtitle={subtitle} crumbs={[...usersCrumbs, { label: title }]} />
      <Card><RoleCatalogFeedback catalog={catalog} /></Card>
    </>;
  }
  const roles = catalog.data;
  return <CreatePage title={title} subtitle={subtitle} path="/admin/users" crumbs={usersCrumbs}
    overrides={accessOverrides(roles)} plantField={false} check={(body) => checkRole(roles, body.role_code) ?? checkPlantScope(body)}
    then={(r) => `/admin/users/${r.user_id}`} />;
}

/** Suspend: no sign-in and no access at all; the role, plants and extra access are kept for when they return. */
function SuspendUser({ user }: { user: Row }) {
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();
  const toast = useToast();
  const { can } = useSession();
  const id = String(user.user_id);
  const suspended = user.status === "DEACTIVATED";
  const change = useMutation({
    mutationFn: () => call<Row>("POST", suspended ? "/admin/users/{user_id}/unsuspend" : "/admin/users/{user_id}/suspend", { params: { user_id: id } }),
    onSuccess: (saved) => {
      cache.setQueryData(["record", "/admin/users/{user_id}", id], saved);
      void cache.invalidateQueries({ queryKey: ["list", "/admin/users"] });
      void cache.invalidateQueries({ queryKey: ["list", "/admin/audit-log"] });
      void cache.invalidateQueries({ queryKey: ["user-access", id] });
      setOpen(false);
      toast(suspended ? "Access restored. They have exactly what they had before." : "Suspended. They are signed out and cannot sign in.");
    },
  });
  if (!can("admin")) return null;
  const name = String(user.display_name || user.email);
  const verb = suspended ? "Restore access" : "Suspend access";
  return <>
    <button type="button" className={suspended ? "btn btn-primary" : "btn btn-danger"} onClick={() => { change.reset(); setOpen(true); }}>{verb}</button>
    <Dialog open={open} title={suspended ? "Restore this person's access?" : "Suspend this person?"} onClose={() => { if (!change.isPending) setOpen(false); }}
      footer={<>
        <button type="button" className="btn" disabled={change.isPending} onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className={suspended ? "btn btn-primary" : "btn btn-danger"} disabled={change.isPending} onClick={() => change.mutate()}>
          {change.isPending ? "Working…" : verb}
        </button>
      </>}>
      {suspended
        ? <p>{name} will be able to sign in again, with the same role, plants and extra access they had before they were suspended.</p>
        : <p>{name} is signed out now and cannot sign in or open anything until you restore them. Their role, plants and extra access stay on record.</p>}
      <ErrorAlert error={change.error} />
    </Dialog>
  </>;
}

type UserAccess = {
  role: string; editable: boolean; role_permissions: string[]; role_modules: string[]; permissions: string[]; modules: string[];
  extra_permissions: string[]; removed_permissions: string[]; extra_modules: string[]; removed_modules: string[]; mfa_required: boolean;
};

/** What this person can do: their role's access with ticks added or removed. */
function UserAccessCard({ user, roles }: { user: Row; roles: AdminRole[] }) {
  const id = String(user.user_id);
  const cache = useQueryClient();
  const toast = useToast();
  const { can } = useSession();
  const key = ["user-access", id, user.role];
  const access = useQuery({ queryKey: key, queryFn: () => call<UserAccess>("GET", "/admin/users/{user_id}/access", { params: { user_id: id } }) });
  const [draft, setDraft] = useState<Access | null>(null);
  const save = useMutation({
    mutationFn: (body: Access) => call<UserAccess>("PUT", "/admin/users/{user_id}/access", { params: { user_id: id }, body }),
    onSuccess: (saved) => {
      cache.setQueryData(key, saved);
      void cache.invalidateQueries({ queryKey: ["list", "/admin/audit-log"] });
      setDraft(null);
      toast("Access saved. It applies on their next request.");
    },
  });
  if (!can("admin")) return null;
  if (access.isPending) return <Card title="Access"><Spinner label="Loading access" /></Card>;
  if (access.error || !access.data) return <Card title="Access"><ErrorAlert error={access.error} title="Could not load access" onRetry={() => void access.refetch()} /></Card>;
  const data = access.data;
  const role = roles.find((candidate) => candidate.code === data.role);
  if (!role) return null;
  const base = { ...role, permissions: data.role_permissions, modules: data.role_modules };
  const saved: Access = { permissions: data.permissions, modules: data.modules };
  const value = draft ?? saved;
  const dirty = draft !== null && !sameAccess(draft, saved);
  const suspended = user.status === "DEACTIVATED";
  const extras = data.extra_permissions.length + data.extra_modules.length;
  const removed = data.removed_permissions.length + data.removed_modules.length;
  return <Card title="Access"
    actions={data.editable && !suspended ? <button type="button" className="btn btn-primary" disabled={!dirty || save.isPending} onClick={() => draft && save.mutate(draft)}>{save.isPending ? "Saving…" : "Save access"}</button> : undefined}>
    {!data.editable
      ? <p className="small muted">This is an administrator. Administrator access is fixed and cannot be changed.</p>
      : <p className="small muted">
        {extras || removed ? `Different from the ${role.name} role: ${extras} added, ${removed} removed.` : `Same as the ${role.name} role.`}
        {suspended && " Suspended people keep this, but it cannot be used until they are restored."}
        {data.mfa_required && " This access needs the authenticator code at sign-in."}
      </p>}
    <AccessEditor role={base} roles={roles} value={value} onChange={setDraft} disabled={!data.editable || suspended || save.isPending} />
    <ErrorAlert error={save.error} />
  </Card>;
}

function UserDetail() {
  const catalog = useRoleCatalog();
  const roles = catalog.isSuccess && catalog.data.length ? catalog.data : undefined;
  return (
    <DetailPage path="/admin/users/{user_id}" idParam="user_id" crumbs={usersCrumbs}
      title={(r) => String(r.display_name || r.email)} subtitle={(r) => `${r.email} · ${r.role}`}
      actions={roles ? [{
        ...editAction("/admin/users/{user_id}", "admin", "Change role, plants or status"),
        submitLabel: "Save",
        initial: (r) => ({ ...r, role_code: r.role }),
        overrides: (r) => accessOverrides(roles, r),
        check: (body, record) => {
          const scopeIssue = checkPlantScope(body, record);
          if (scopeIssue) return scopeIssue;
          if ("role_code" in body) {
            const issue = checkRole(roles, body.role_code);
            if (issue) return issue;
          }
          if ("status" in body && body.status !== "ACTIVE" && body.status !== "LOCKED")
            return { status: "Choose a status or use Suspend access." };
          return null;
        },
      }] : undefined}
      render={(r) => <>
        {!roles && <Card><RoleCatalogFeedback catalog={catalog} /></Card>}
        <Card title="ERP access" actions={<><ResetPasswordButton user={r} /><SuspendUser user={r} /></>}>
          <span className="row">{r.invited && r.status === "ACTIVE" ? <Badge tone="warn">Invited, not joined yet</Badge> : <StatusBadge status={String(r.status)} />}<span>{r.all_plants ? "All plants"
            : Array.isArray(r.unit_ids) && r.unit_ids.length ? `${r.unit_ids.length} assigned plants` : "No plants assigned"}</span></span>
          {r.invited === true && r.status === "ACTIVE" && <p className="small muted" style={{ marginBottom: 0 }}>This person has not yet set a password. They can sign in only after opening the invitation e-mail and choosing one. If the e-mail did not arrive, use Send invitation again.</p>}
          {r.status === "DEACTIVATED" && <p className="small muted" style={{ marginBottom: 0 }}>Suspended: this person cannot sign in or open anything. Restore access gives back exactly what they had.</p>}
        </Card>
        {roles && <UserAccessCard user={r} roles={roles} />}
        <AutoView data={r} omit={["all_plants", "status"]} />
      </>}
      related={[{ title: "Recent activity", path: "/admin/audit-log", query: (r) => ({ actor_user_id: r.user_id, limit: 20 }), columns: ["occurred_at", "action", "entity_type", "details"] }]} />
  );
}

function Roles() {
  const q = useRoleCatalog();
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const roles = q.data?.filter((r) => [r.code, r.name, ...r.modules, ...r.permissions].some((value) => value.toLowerCase().includes(term))) ?? [];
  return (
    <T>
      {!q.isSuccess || !q.data.length ? <RoleCatalogFeedback catalog={q} /> : <>
        <div className="filters">
          <Field label="Search roles"><input type="search" className="input" placeholder="Role, module or permission" value={search} onChange={(event) => setSearch(event.target.value)} /></Field>
          {search && <button className="btn" type="button" onClick={() => setSearch("")}>Clear search</button>}
        </div>
        <span role="status" className="small muted">{roles.length} of {q.data.length} roles</span>
        <PendingAdminCapabilities />
        <Card title="Role access matrix" actions={<span className="small muted">Read from the role catalog · read-only</span>}>
          <RoleAccessMatrix roles={q.data} />
        </Card>
        {q.data.length >= 2 && <RoleComparison roles={q.data} />}
        {roles.length === 0 ? <EmptyState title="No roles match this search" /> : (
          <div className="grid-2">
            {roles.map((r) => (
              <Card key={r.code} title={<div className="row"><h2>{r.name}</h2><Badge>{r.code}</Badge></div>}>
                <div className="stack" style={{ gap: 8, overflowWrap: "anywhere" }}>
                  <div><span className="small muted">Modules </span>{r.modules.join(", ") || "—"}</div>
                  <div><span className="small muted">Permissions </span><span className="mono small">{r.permissions.join(" · ") || "—"}</span></div>
                  <details className="role-preview"><summary>Show permission grid</summary><RoleGrantsGrid role={r} roles={q.data} /></details>
                </div>
              </Card>
            ))}
          </div>
        )}
      </>}
    </T>
  );
}

function RoleComparison({ roles }: { roles: AdminRole[] }) {
  const [firstCode, setFirstCode] = useState("");
  const [secondCode, setSecondCode] = useState("");
  const first = roles.find((role) => role.code === firstCode);
  const second = roles.find((role) => role.code === secondCode);
  const options = (otherCode: string) => <>
    <option value="">Choose a role</option>
    {roles.map((role) => <option key={role.code} value={role.code} disabled={role.code === otherCode}>{role.name} ({role.code})</option>)}
  </>;

  return <Card title="Compare roles">
    <div className="stack">
      <div className="filters">
        <Field label="First role"><select className="select" value={firstCode} onChange={(event) => setFirstCode(event.target.value)}>{options(secondCode)}</select></Field>
        <Field label="Second role"><select className="select" value={secondCode} onChange={(event) => setSecondCode(event.target.value)}>{options(firstCode)}</select></Field>
      </div>
      {first && second && <div className="table-wrap" role="region" aria-label="Role grants" tabIndex={0}>
        <table className="table" aria-label="Role comparison">
          <thead><tr><th scope="col">Grant</th><th scope="col">{first.code}</th><th scope="col">{second.code}</th></tr></thead>
          {(["modules", "permissions"] as const).map((kind) => {
            const grants = [...new Set([...first[kind], ...second[kind]])].sort();
            return <tbody key={kind}>
              <tr><th scope="rowgroup" colSpan={3}>{humanize(kind)}</th></tr>
              {grants.length > 0 ? grants.map((grant) => <tr key={grant}>
                <th scope="row" className="mono">{grant}</th>
                <td>{first[kind].includes(grant) ? "Granted" : "—"}</td>
                <td>{second[kind].includes(grant) ? "Granted" : "—"}</td>
              </tr>) : <tr><td colSpan={3}>No grants</td></tr>}
            </tbody>;
          })}
        </table>
      </div>}
    </div>
  </Card>;
}

const Rules = () => (
  <T>
    <ListPage embedded title="Approval rules" path="/admin/approval-rules" filters={["document_type"]}
      columns={[{ key: "name" }, { key: "document_type", label: "Document" }, { key: "amount_min", label: "From" }, { key: "amount_max", label: "Up to" }, { key: "priority", num: true }, { key: "sla_hours", label: "SLA (h)", num: true },
        { key: "steps", label: "Steps", render: (r) => ((r.steps as Row[]) ?? []).map((s) => String(s.role_code ?? s.kind)).join(" → ") },
        { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "RETIRED"} /> }]}
      rowLink={(r) => `/admin/approval-rules/${r.rule_id}`} create={{ to: "/admin/approval-rules/new", label: "New rule", permission: "admin" }} />
  </T>
);
function ApprovalRuleSummary({ rule }: { rule: ApprovalRule }) {
  const steps = [...(rule.steps ?? [])].sort((a, b) => a.seq - b.seq);
  return <>
    <Card title="When this rule applies">
      <dl className="facts">
        <div><dt>Document</dt><dd>{humanize(rule.document_type)}</dd></div>
        <div><dt>Version</dt><dd>{rule.version}</dd></div>
        <div><dt>Priority</dt><dd>{rule.priority}</dd></div>
        <div><dt>Minimum amount</dt><dd>{rule.amount_min == null ? "No minimum" : money(rule.amount_min)}</dd></div>
        <div><dt>Maximum amount</dt><dd>{rule.amount_max == null ? "No maximum" : money(rule.amount_max)}</dd></div>
        <div><dt>Time limit</dt><dd>{rule.sla_hours == null ? "No SLA set" : `${rule.sla_hours} hours`}</dd></div>
        <div><dt>Skip requester role</dt><dd>{rule.skip_requester_role ? "Yes" : "No"}</dd></div>
      </dl>
    </Card>
    <Card title="Approval sequence">
      {steps.length === 0 ? <EmptyState title="No approval steps returned" /> : <ol className="stack" aria-label="Approval steps">
        {steps.map((step) => <li key={step.seq} value={step.seq}>
          <strong>{humanize(step.kind)}</strong>
          {step.role_code && <span> · {step.role_code}</span>}
          {step.user_id && <span className="small muted" style={{ overflowWrap: "anywhere" }}> · User {step.user_id}</span>}
        </li>)}
      </ol>}
    </Card>
  </>;
}

const RuleDetail = () => (
  <DetailPage path="/admin/approval-rules/{rule_id}" idParam="rule_id" crumbs={[{ label: "Approval rules", to: "/admin/approval-rules" }]}
    title={(r) => String(r.name ?? r.document_type ?? "Approval rule")} status={(r) => (r.active ? "ACTIVE" : "RETIRED")} subtitle={(r) => `${r.document_type} · version ${r.version}. Documents already in flight keep the route they started with.`}
    actions={[editAction("/admin/approval-rules/{rule_id}", "admin", "Edit", "PUT"),
      { label: "Retire", method: "POST", path: "/admin/approval-rules/{rule_id}/retire", permission: "admin", tone: "danger", when: (r) => !!r.active, confirm: "Retire this rule?" }]}
    render={(rule) => <ApprovalRuleSummary rule={rule as ApprovalRule} />} />
);

/* ---------------- Settings ---------------- */
function SettingEditor({ s, onDone }: { s: CompanySetting; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const current = s.value == null ? "" : String(s.value);
  const [value, setValue] = useState(current);
  const form = useRef<HTMLFormElement>(null);
  const { confirmDiscard, markClean } = useDraft(form, open && value !== current);
  const toast = useToast();
  const m = useMutation({
    mutationFn: () => {
      const kind = String(s.kind);
      let v: unknown = value;
      if (value === "" && s.nullable) v = null;
      else if (kind === "int") v = Number(value);
      else if (kind === "decimal" || kind === "number") v = value;
      else if (kind === "bool") v = value === "true";
      return call("PUT", "/admin/settings/{key}", { params: { key: String(s.key) }, body: { value: v } });
    },
    onSuccess: () => { markClean(); toast("Setting saved"); setOpen(false); onDone(); },
  });
  const options = s.options ?? [];
  const submit = (e: FormEvent) => { e.preventDefault(); if (!m.isPending) m.mutate(); };
  return (
    <>
      <button className="btn btn-sm" onClick={() => { setValue(current); m.reset(); setOpen(true); }}>Change</button>
      <Dialog open={open} title={String(s.description)} onClose={() => { if (!m.isPending) setOpen(false); }}>
        <form ref={form} className="stack" onSubmit={submit}>
          <ErrorAlert error={m.error} />
          <fieldset className="schema-form-fields" disabled={m.isPending}>
          <Field label={`${s.key} (${s.rule})`} hint={`Default: ${String(s.default)}`}>
            {s.kind === "bool" ? (
              <select className="select" value={value} onChange={(e) => setValue(e.target.value)}><option value="true">Yes</option><option value="false">No</option></select>
            ) : options.length ? (
              <select className="select" value={value} onChange={(e) => setValue(e.target.value)}>{s.nullable ? <option value="">Not decided</option> : null}{options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
            ) : (
              <input className="input" value={value} onChange={(e) => setValue(e.target.value)} inputMode={["int", "decimal"].includes(String(s.kind)) ? "decimal" : undefined} />
            )}
          </Field>
          </fieldset>
          <div className="form-actions"><button type="button" className="btn" disabled={m.isPending} onClick={() => { if (confirmDiscard()) setOpen(false); }}>Cancel</button><button className="btn btn-primary" disabled={m.isPending}>Save</button></div>
        </form>
      </Dialog>
    </>
  );
}
function settingValue(value: unknown) {
  if (value === null) return <span className="muted">Not decided</span>;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function SettingHistory({ settingKey, onClose }: { settingKey: string; onClose: () => void }) {
  const history = useQuery({
    queryKey: ["admin", "settings", "history", settingKey],
    queryFn: () => unwrap(api.GET("/api/v1/admin/settings/{key}/history", { params: { path: { key: settingKey } } })),
    staleTime: 0,
  });
  return (
    <Dialog open title={`History of ${settingKey}`} onClose={onClose}>
      {history.isPending || history.isFetching ? <Spinner label="Loading setting history" /> : history.error
        ? <ErrorAlert error={history.error} onRetry={() => void history.refetch()} />
        : history.data.length === 0 ? <EmptyState title="Never changed" /> : (
          <ol className="stack" style={{ paddingInlineStart: 22, overflowWrap: "anywhere" }}>
            {history.data.map((version, index) => (
              <li key={`${version.effective_from}-${index}`}>
                <div className="row">
                  <span className="strong">{settingValue(version.value)}</span>
                  <Badge tone={version.effective_to ? "neutral" : "ok"}>{version.effective_to ? "Superseded" : "Current"}</Badge>
                </div>
                <div className="small muted">
                  <time dateTime={version.effective_from}>{dateTime(version.effective_from)}</time>
                  {version.effective_to && <> to <time dateTime={version.effective_to}>{dateTime(version.effective_to)}</time></>}
                  {version.changed_by && <> · {version.changed_by}</>}
                </div>
              </li>
            ))}
          </ol>
        )}
    </Dialog>
  );
}

function Settings() {
  const { can } = useSession();
  const q = useQuery({ queryKey: ["list", "/settings"], queryFn: () => unwrap(api.GET("/api/v1/settings")) });
  const [history, setHistory] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const settings = q.data?.filter((s) => !term || [s.key, s.rule, s.description].some((value) => value?.toLowerCase().includes(term))) ?? [];
  const editable = can("admin");
  return (
    <T>
      <p className="muted" style={{ margin: 0 }}>Business rules from the BRD. Changes apply immediately, without a software release, and every change is kept.</p>
      {!!q.data?.length && <div className="filters">
        <Field label="Search settings"><input className="input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></Field>
      </div>}
      <Card bodyless>
        {q.isPending ? <div className="card-body"><Spinner /></div>
          : q.error ? <div className="card-body"><ErrorAlert error={q.error} onRetry={() => void q.refetch()} /></div>
          : settings.length === 0 ? <EmptyState title={q.data.length ? "No settings match this search" : "No settings available"} /> : (
          <div className="table-wrap"><table className="table">
            <thead><tr><th>Rule</th><th>What it controls</th><th>Value</th><th>State</th><th>Changed</th>{editable && <th><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>{settings.map((s) => (
              <tr key={String(s.key)}>
                <td><span className="mono">{String(s.key)}</span><span className="sub">{String(s.rule ?? "")}</span></td>
                <td>{String(s.description)}</td>
                <td className="strong">{settingValue(s.value)}{s.is_default ? <span className="sub">default</span> : null}</td>
                <td>{s.status === "AWAITING_DECISION" ? <Badge tone="warn">Awaiting V-Rub</Badge> : <StatusBadge status={String(s.status)} />}</td>
                <td className="small muted">{s.changed_at ? `${dateTime(String(s.changed_at))} · ${s.changed_by}` : "—"}</td>
                {editable && <td className="num"><span className="row" style={{ justifyContent: "flex-end" }}>
                  <SettingEditor s={s} onDone={() => void q.refetch()} />
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setHistory(s.key)}>History</button>
                </span></td>}
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      {editable && history && <SettingHistory key={history} settingKey={history} onClose={() => setHistory(null)} />}
    </T>
  );
}

const auditRecords = new Map([
  ["app_user", { path: "/admin/users", label: "user" }],
  ["approval_rule", { path: "/admin/approval-rules", label: "approval rule" }],
  ["approval", { path: "/approvals", label: "approval" }],
  ["unit", { path: "/masters/plants", label: "plant" }],
  ["department", { path: "/masters/departments", label: "department" }],
  ["store", { path: "/masters/stores", label: "store" }],
  ["customer", { path: "/masters/customers", label: "customer" }],
  ["transfer", { path: "/inventory/transfers", label: "transfer" }],
  ["sales_order", { path: "/sales/orders", label: "order" }],
  ["quotation", { path: "/sales/quotes", label: "quotation" }],
  ["dispatch", { path: "/sales/dispatches", label: "dispatch" }],
  ["invoice", { path: "/sales/invoices", label: "invoice" }],
  ["schedule_import", { path: "/sales/schedule-imports", label: "schedule import" }],
  ["challan", { path: "/sales/challans", label: "challan" }],
  ["scrap_sale", { path: "/sales/scrap-sales", label: "scrap sale" }],
  ["inter_unit_invoice", { path: "/sales/inter-unit", label: "inter-unit invoice" }],
]);

function Audit() {
  const canOpen = useCanOpen();
  const [selected, setSelected] = useState<AuditEntry | null>(null);
  const metadata = Object.entries(selected?.details ?? {});
  const record = selected?.entity_type ? auditRecords.get(selected.entity_type) : undefined;
  const related = record && selected?.entity_id && uuid.test(selected.entity_id)
    ? `${record.path}/${selected.entity_id}` : null;
  return (
    <T>
      <ListPage embedded title="Audit log" path="/admin/audit-log" filters={[{ name: "entity_type", label: "Record type" }, { name: "entity_id", label: "Record ID" }, { name: "action", label: "Action starts with" }, "actor_user_id"]}
        columns={[{ key: "occurred_at", label: "When" }, { key: "actor" }, { key: "actor_role_code", label: "Role" }, { key: "action" }, { key: "entity_type", label: "Record" },
          { key: "details", label: "Metadata", render: (r) => <button className="btn btn-sm btn-ghost" type="button"
            aria-label={`View metadata for audit entry ${r.audit_id}`} onClick={() => setSelected(r as AuditEntry)}>View metadata</button> }]} />
      {selected && <Dialog open title={`Audit entry ${selected.audit_id}`} onClose={() => setSelected(null)}>
        <div className="stack" style={{ overflowWrap: "anywhere" }}>
          <dl className="facts">
            <div><dt>When</dt><dd><time dateTime={selected.occurred_at}>{dateTime(selected.occurred_at)}</time></dd></div>
            <div><dt>Action</dt><dd className="mono">{selected.action}</dd></div>
            <div><dt>Actor</dt><dd>{selected.actor ?? "—"}</dd></div>
            <div><dt>Role</dt><dd>{selected.actor_role_code ?? "—"}</dd></div>
            <div><dt>Record type</dt><dd>{selected.entity_type ?? "—"}</dd></div>
            <div><dt>Record ID</dt><dd className="mono">{selected.entity_id ?? "—"}</dd></div>
          </dl>
          {related && canOpen(related) && <div><Link to={related}>Open {record?.label}</Link></div>}
          {selected.entity_type === "report" && selected.entity_id && canOpen("/reports") && <AuditReportLink reportKey={selected.entity_id} />}
          <h3>Metadata</h3>
          {metadata.length ? <dl className="stack" style={{ gap: 10, margin: 0 }}>
            {metadata.map(([key, value]) => <div key={key}>
              <dt className="small muted">{key}</dt>
              <dd className="mono" style={{ margin: 0, whiteSpace: "pre-wrap" }}>
                {typeof value === "string" && value !== "" ? value : JSON.stringify(value, null, 2)}
              </dd>
            </div>)}
          </dl> : <p className="muted">No metadata recorded.</p>}
        </div>
      </Dialog>}
    </T>
  );
}

export function AdminModule() {
  const { can } = useSession();
  if (!can("admin")) {
    return <Routes><Route path="*" element={<Settings />} /></Routes>;
  }
  return (
    <Routes>
      <Route index element={<Users />} />
      <Route path="users" element={<Users />} />
      <Route path="users/new" element={<GiveAccess />} />
      <Route path="users/invite" element={<InvitePerson />} />
      <Route path="organization" element={<OrganizationPage tabs={(children) => <T>{children}</T>} />} />
      <Route path="users/:id" element={<UserDetail />} />
      <Route path="roles" element={<Roles />} />
      <Route path="approval-rules" element={<Rules />} />
      <Route path="approval-rules/new" element={<CreatePage title="New approval rule" path="/admin/approval-rules" crumbs={[{ label: "Approval rules", to: "/admin/approval-rules" }]} then={(r) => `/admin/approval-rules/${r.rule_id}`} />} />
      <Route path="approval-rules/:id" element={<RuleDetail />} />
      <Route path="settings" element={<Settings />} />
      <Route path="audit-log" element={<Audit />} />
      <Route path="jobs" element={<T><AdminJobMonitor /></T>} />
    </Routes>
  );
}

/* ================= Reports ================= */

type ReportInfo = Schemas["ReportInfo"];
type ReportColumn = Schemas["ColumnInfo"];
type ReportRun = {
  key: string;
  title: string;
  generated_at: string;
  params: Record<string, string>;
  columns: ReportColumn[];
  rows: Row[];
  row_count: number;
  truncated: boolean;
};
const reportFormats = { csv: "CSV", xlsx: "Excel", pdf: "PDF" } as const;
type ReportFormat = keyof typeof reportFormats;
const numericTypes = ["money", "number", "qty", "int", "decimal"];
const reportReferences = ["customer_id", "vendor_id", "item_id", "store_id", "machine_id", "employee_id", "department_id", "account_id"];

function useReportCatalog() {
  return useQuery({ queryKey: ["list", "/reports"], queryFn: () => unwrap(api.GET("/api/v1/reports")) });
}

function AuditReportLink({ reportKey }: { reportKey: string }) {
  const catalog = useReportCatalog();
  return catalog.isSuccess && catalog.data.some((report) => report.key === reportKey)
    ? <div><Link to={`/reports/${encodeURIComponent(reportKey)}`}>Open report</Link></div> : null;
}

function ReportList() {
  const q = useReportCatalog();
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const groups = new Map<string, ReportInfo[]>();
  for (const report of q.data ?? []) {
    if (![report.title, report.description, report.module, report.key].some((value) => value.toLowerCase().includes(term))) continue;
    const reports = groups.get(report.module) ?? [];
    reports.push(report);
    groups.set(report.module, reports);
  }
  return (
    <>
      <PageHeader title="Reports" subtitle="Every report can be filtered and downloaded as CSV, Excel or PDF." />
      {!!q.data?.length && <div className="filters">
        <Field label="Search reports"><input className="input" type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></Field>
      </div>}
      {q.isPending ? <Spinner label="Loading reports" /> : q.error ? <ErrorAlert error={q.error} onRetry={() => void q.refetch()} /> : groups.size === 0 ? (
        <Card><EmptyState title={q.data.length ? "No reports match this search" : "No reports for your role"} /></Card>
      ) : Array.from(groups, ([mod, reps]) => (
        <section key={mod} className="stack" style={{ gap: 10 }}>
          <h2 style={{ fontSize: 16, textTransform: "capitalize" }}>{mod}</h2>
          <div className="grid-tiles">
            {reps.map((r) => (
              <Link key={r.key} to={`/reports/${encodeURIComponent(r.key)}`} className="card tile">
                <span className="strong">{r.title}</span>
                <span className="tile-note">{r.description}</span>
              </Link>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

/** The query a report preview and its downloads both use. */
export function reportQuery(applied: Record<string, string> | null, plantId: string | null): Record<string, string> {
  if (applied) return applied;
  return plantId ? { unit_id: plantId } : {};
}

/** Simple checks the API would make on report filters (dates, ids, numbers, length). */
export function checkReportParams(defs: { name: string; type: string }[], values: Record<string, string>): Record<string, string> {
  const e: Record<string, string> = {};
  for (const p of defs) {
    const name = p.name;
    const v = (values[name] ?? "").trim();
    if (!v) continue;
    if (v.length > 80) e[name] = "At most 80 characters.";
    else if (p.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v)) e[name] = "Use a date (YYYY-MM-DD).";
    else if (p.type === "uuid" && !uuid.test(v)) {
      e[name] = name === "unit_id" || reportReferences.includes(name) ? "Choose from the list." : "Enter a valid ID.";
    }
    else if (p.type === "int" && !/^-?\d+$/.test(v)) e[name] = "A whole number.";
    else if (p.type === "decimal" && !/^-?\d+(\.\d+)?$/.test(v)) e[name] = "A number.";
  }
  return e;
}

function ReportView() {
  const { key = "" } = useParams();
  const { scopeVersion, plantId } = useSession();
  const catalog = useReportCatalog();
  const info = catalog.data?.find((r) => r.key === key);
  if (catalog.isPending) return <Spinner label="Loading report catalog" />;
  if (catalog.error || !info) return <>
    <PageHeader title="Report" crumbs={[{ label: "Reports", to: "/reports" }]} />
    <ErrorAlert error={catalog.error ?? new Error("No such report for your role.")} onRetry={catalog.error ? () => void catalog.refetch() : undefined} />
  </>;
  // Draft and applied filters belong to one report and plant scope (FE-P1-032).
  return <ReportPreview key={JSON.stringify([key, scopeVersion, plantId])} info={info} />;
}

function reportCell(column: ReportColumn, value: unknown) {
  if (value == null || value === "") return <span className="muted">—</span>;
  if (column.type === "money") {
    const text = String(value);
    return money(text);
  }
  if (numericTypes.includes(column.type)) return String(value);
  return formatValue(column.key, value);
}

const reportPhoneQuery = "(max-width: 767px)";
function subscribeReportPhone(change: () => void) {
  const media = window.matchMedia?.(reportPhoneQuery);
  media?.addEventListener("change", change);
  return () => media?.removeEventListener("change", change);
}

function ReportPreview({ info }: { info: ReportInfo }) {
  const { plantId, plants, me } = useSession();
  const cache = useQueryClient();
  const phone = useSyncExternalStore(subscribeReportPhone, () => window.matchMedia?.(reportPhoneQuery).matches ?? false, () => false);
  const [filterSheet, setFilterSheet] = useState(false);
  const { key } = info;
  const path = `/reports/${encodeURIComponent(key)}`;
  const defaults = reportQuery(null, info.params.some((p) => p.name === "unit_id") ? plantId : null);
  const [params, setParams] = useState(defaults);
  const [effective, setEffective] = useState(defaults);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const draft = Object.fromEntries(info.params.map(({ name }) => [name, (params[name] ?? "").trim()]).filter(([, value]) => value));
  const filtersChanged = info.params.some(({ name }) => draft[name] !== effective[name]);
  const hasAppliedFilters = info.params.some(({ name }) => defaults[name] !== effective[name]);
  const canReset = filtersChanged || hasAppliedFilters || Object.keys(formErrors).length > 0;
  const result = useQuery({
    queryKey: ["report", key, effective],
    queryFn: () => call<ReportRun>("GET", path, { query: effective }),
  });
  const exported = useMutation({
    mutationFn: (format: ReportFormat) => download(`${path}${toQuery({ ...effective, format })}`, `${key}_${businessDate().replace(/-/g, "")}`, format),
  });
  const canDownload = result.isSuccess && !result.isFetching && !exported.isPending;
  const get = (format: ReportFormat) => { if (canDownload) exported.mutate(format); };
  const exportFormat = exported.variables;
  const exportLabel = exportFormat && reportFormats[exportFormat];
  const apply = (filters: Record<string, string>) => {
    // A rerun refreshes only the requested filter set, including a cached preview.
    void cache.invalidateQueries({ queryKey: ["report", key, filters], exact: true, refetchType: "none" });
    setEffective(filters);
  };
  const run = (e: FormEvent) => {
    e.preventDefault();
    if (exported.isPending || result.isFetching) return;
    const errs = checkReportParams(info.params, params);
    setFormErrors(errs);
    if (Object.keys(errs).length) return;
    exported.reset();
    if (filtersChanged) apply(draft);
    else void result.refetch();
    setFilterSheet(false);
  };
  const reset = () => {
    setParams(defaults);
    if (hasAppliedFilters) apply(defaults);
    setFormErrors({});
    exported.reset();
  };
  const choosePlant = (unitId: string) => {
    setParams((previous) => ({
      ...Object.fromEntries(Object.entries(previous).filter(([name]) => !lookupFor(name)?.scoped)),
      unit_id: unitId,
    }));
    setFormErrors((previous) => Object.fromEntries(Object.entries(previous)
      .filter(([name]) => name !== "unit_id" && !lookupFor(name)?.scoped)));
  };
  const filters = (
    <form className="filters" noValidate aria-label="Report filters" onSubmit={run}>
    {info.params.map(({ name, type, description }) => {
      const value = params[name] ?? "";
      const set = (next: string) => {
        setParams((previous) => ({ ...previous, [name]: next }));
        setFormErrors((previous) => {
          if (!previous[name]) return previous;
          const remaining = { ...previous };
          delete remaining[name];
          return remaining;
        });
      };
      const id = `rp-${name}`;
      const error = formErrors[name];
      const describedBy = error ? `${id}-error` : undefined;
      return (
        <div key={name} className="field">
          <label className="label" htmlFor={id}>{description || name}</label>
          {type === "uuid" && name === "unit_id" ? (
            <select id={id} className="select" value={value} aria-invalid={!!error || undefined} aria-describedby={describedBy} onChange={(e) => choosePlant(e.target.value)}>
              <option value="">{me.all_plants ? "All plants" : "All assigned plants"}</option>
              {plants.map((plant) => <option key={plant.unit_id} value={plant.unit_id}>{plant.code} · {plant.name}</option>)}
            </select>
          ) : type === "uuid" && reportReferences.includes(name) ? (
            <RefPicker id={id} name={name} value={value} onChange={set} invalid={!!error} describedBy={describedBy} scopeUnit={params.unit_id || null} />
          ) : (
            <input id={id} type={type === "date" ? "date" : "text"} className="input" value={value}
              aria-invalid={!!error || undefined} aria-describedby={describedBy}
              inputMode={type === "int" || type === "decimal" ? "decimal" : undefined} onChange={(e) => set(e.target.value)} />
          )}
          {error && <span id={describedBy} className="error" role="alert">{error}</span>}
        </div>
      );
    })}
    <div className="filter-actions">
      <button type="button" className="btn" onClick={reset} disabled={!canReset || exported.isPending}>Reset filters</button>
      <button type="submit" className="btn btn-primary" disabled={result.isFetching || exported.isPending}>Run</button>
    </div>
  </form>
  );
  return (
    <>
      <PageHeader crumbs={[{ label: "Reports", to: "/reports" }, { label: info.title }]} title={info.title} subtitle={info.description}
        actions={<>
          {(Object.keys(reportFormats) as ReportFormat[]).map((format) => (
            <button type="button" key={format} className="btn" disabled={!canDownload}
              aria-busy={exported.isPending && exported.variables === format || undefined} onClick={() => get(format)}>
              <Download size={16} aria-hidden="true" />{reportFormats[format]}
            </button>
          ))}
        </>} />
      <div className="small muted">
        <div>Downloads use the applied filters. Up to 5,000 rows for PDF and 50,000 rows for CSV and Excel.</div>
        <div role="status">
          {exported.isPending ? `Preparing ${exportLabel} download…` : exported.isSuccess ? `Downloaded ${exported.data}` : null}
        </div>
      </div>
      <ErrorAlert error={exported.error} title={`Could not download ${exportLabel ?? "report"}`}
        onRetry={canDownload && exportFormat ? () => get(exportFormat) : undefined} />
      {info.params.length > 0 && (phone ? <>
        <div><button type="button" className="btn" aria-haspopup="dialog" onClick={() => setFilterSheet(true)}>Filters</button></div>
        <Dialog open={filterSheet} title="Report filters" onClose={() => setFilterSheet(false)}>
          {filterSheet && filters}
        </Dialog>
      </> : filters)}
      {filtersChanged && <span className="small muted" role="status">Run to apply your filter changes.</span>}
      <Card title="Preview" bodyless>
        {result.isPending || result.isFetching ? <div className="card-body"><Spinner label="Running report" /></div>
          : result.error ? <div className="card-body"><ErrorAlert error={result.error} title="Could not run report" onRetry={() => void result.refetch()} /></div>
          : result.data?.rows.length ? (
          <>
            <div className="table-wrap" role="region" aria-label={`${info.title} results`} tabIndex={0}><table className="table">
              <thead><tr>{info.columns.map((column) => <th key={column.key} scope="col" className={numericTypes.includes(column.type) ? "num" : undefined}>{column.label}</th>)}</tr></thead>
              <tbody>{result.data.rows.map((row, i) => (
                <tr key={i}>{info.columns.map((column) => (
                  <td key={column.key} className={numericTypes.includes(column.type) ? "num" : undefined}>{reportCell(column, row[column.key])}</td>
                ))}</tr>
              ))}</tbody>
            </table></div>
            <div className="pager" role="status">
              <span>{result.data.truncated ? "Preview limited to the first " : ""}{result.data.row_count} {result.data.row_count === 1 ? "row" : "rows"} · generated {dateTime(result.data.generated_at)}</span>
            </div>
          </>
        ) : <EmptyState title="No rows for these filters" />}
      </Card>
    </>
  );
}

export function ReportsModule() {
  return (
    <Routes>
      <Route index element={<ReportList />} />
      <Route path=":key" element={<ReportView />} />
    </Routes>
  );
}
