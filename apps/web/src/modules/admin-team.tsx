/**
 * Team administration screens added in the final frontend pass.
 *
 * Contract evidence (docs/BACKEND_FRONTEND_COMPATIBILITY_AUDIT.md, Stage 4 and Stage 12):
 *  - POST /api/v1/admin/users/invite — body `UserIn`, 201 `UserOut`, 422; permission `admin`.
 *    `UserIn` and `UserOut` are in the bundled schema; the path is not, so the untyped `call` is used.
 *  - POST /api/v1/admin/users/{user_id}/reset-password — no JSON body, 200/422; permission `admin`.
 *    The 200 body is not documented, so nothing from it is shown as fact.
 *  - Organisation members and invitations come from the sign-in service's organisation plugin, which the
 *    app already uses to accept invitations (auth-client.ts, AcceptInvitationPage). Read-only here.
 */
import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, MailPlus, Users as UsersIcon } from "lucide-react";
import { ApiError, api, unwrap, type Schemas } from "../api/client";
import { authClient } from "../auth/auth-client";
import { useSession } from "../app/session";
import { call } from "../kit/http";
import { loadAllPages } from "../lib/dashboardData";
import { Badge, Card, Dialog, EmptyState, ErrorAlert, Field, Notice, PageHeader, Spinner, StatusBadge, useToast } from "../components/ui";
import { dateTime } from "../lib/format";
import { AccessEditor, sameAccess, type Access } from "./admin-access";

type AdminRole = Schemas["heyyerp_api__admin__users__RoleOut"];
type UserIn = Schemas["UserIn"];
type UserOut = Schemas["UserOut"] & { email_sent?: boolean; email_note?: string | null };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type InviteValues = { email: string; display_name: string; role_code: string; all_plants: boolean; unit_ids: string[] };

/** Client checks that mirror the API model; the server validates again. */
export function validateInvite(values: InviteValues, roles: readonly AdminRole[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const email = values.email.trim();
  if (!email) errors.email = "Enter the person's work email.";
  else if (!EMAIL.test(email)) errors.email = "Enter a valid email address.";
  if (values.display_name.trim().length > 120) errors.display_name = "Use 120 characters or fewer.";
  if (!roles.some((role) => role.code === values.role_code)) errors.role_code = "Choose a role from the catalog.";
  if (!values.all_plants && values.unit_ids.length === 0) errors.unit_ids = "Choose at least one plant, or choose All plants.";
  return errors;
}

export function inviteBody(values: InviteValues, access?: Access): UserIn & Partial<Access> {
  return {
    ...(access ? { permissions: access.permissions, modules: access.modules } : {}),
    email: values.email.trim(),
    role_code: values.role_code,
    ...(values.display_name.trim() ? { display_name: values.display_name.trim() } : {}),
    all_plants: values.all_plants,
    unit_ids: values.all_plants ? [] : values.unit_ids,
  };
}

function useRoles() {
  return useQuery({ queryKey: ["list", "/admin/roles"], queryFn: () => unwrap(api.GET("/api/v1/admin/roles")) });
}

function unavailable(error: unknown) {
  return error instanceof ApiError && (error.status === 404 || error.status === 405);
}

export function InvitePerson() {
  const roles = useRoles();
  const { plants } = useSession();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<InviteValues>({ email: "", display_name: "", role_code: "", all_plants: false, unit_ids: [] });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [ticks, setTicks] = useState<Access | null>(null); // null: exactly the role's own access
  const invite = useMutation({
    mutationFn: (body: UserIn & Partial<Access>) => call<UserOut>("POST", "/admin/users/invite", { body }),
    onSuccess: (user) => {
      void cache.invalidateQueries({ queryKey: ["list", "/admin/users"] });
      toast(user?.email_sent === false
        ? `Access created for ${user?.email ?? values.email.trim()}, but the invitation e-mail was NOT sent${user.email_note ? `: ${user.email_note}` : ""}. Open the person and use Reset password to send it again.`
        : `Invitation sent to ${user?.email ?? values.email.trim()}.`);
      navigate(user?.user_id ? `/admin/users/${user.user_id}` : "/admin/users");
    },
  });
  const set = <K extends keyof InviteValues>(key: K, value: InviteValues[K]) => {
    if (key === "role_code") setTicks(null); // a different role starts again from its own access
    setValues((current) => ({ ...current, [key]: value }));
  };
  const role = roles.data?.find((candidate) => candidate.code === values.role_code);
  const own: Access | null = role ? { permissions: role.permissions, modules: role.modules } : null;
  const shown = ticks ?? own;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (invite.isPending) return;
    const found = validateInvite(values, roles.data ?? []);
    setErrors(found);
    if (Object.keys(found).length) return;
    invite.mutate(inviteBody(values, ticks && own && !sameAccess(ticks, own) ? ticks : undefined));
  };
  const lost = invite.error instanceof ApiError && invite.error.status === 0;

  return (
    <>
      <PageHeader title="Invite a person" subtitle="Creates their ERP access and asks the sign-in service to e-mail an invitation."
        crumbs={[{ label: "Users", to: "/admin/users" }, { label: "Invite a person" }]} />
      {roles.isPending ? <Card><Spinner label="Loading roles" /></Card>
        : roles.error ? <Card><ErrorAlert error={roles.error} title="Could not load roles" onRetry={() => void roles.refetch()} /></Card>
          : (
            <Card>
              <form className="stack" onSubmit={submit} noValidate>
                <div className="form">
                  <Field label="Work email" error={errors.email}>
                    <input className="input" type="email" autoComplete="off" value={values.email} aria-invalid={!!errors.email || undefined}
                      onChange={(event) => set("email", event.target.value)} />
                  </Field>
                  <Field label={<>Full name <span className="muted" style={{ fontWeight: 400 }}>— optional</span></>} error={errors.display_name}>
                    <input className="input" value={values.display_name} maxLength={120} onChange={(event) => set("display_name", event.target.value)} />
                  </Field>
                  <Field label="Role" error={errors.role_code}>
                    <select className="select" value={values.role_code} aria-invalid={!!errors.role_code || undefined} onChange={(event) => set("role_code", event.target.value)}>
                      <option value="">Choose a role</option>
                      {roles.data.map((option) => <option key={option.code} value={option.code}>{option.name} · {option.code}</option>)}
                    </select>
                  </Field>
                  <Field label="Plant access">
                    <select className="select" value={values.all_plants ? "true" : "false"} onChange={(event) => set("all_plants", event.target.value === "true")}>
                      <option value="false">Selected plants</option>
                      <option value="true">All plants</option>
                    </select>
                  </Field>
                </div>
                {!values.all_plants && (
                  <fieldset className="invite-plants">
                    <legend className="label">Plants</legend>
                    {plants.length === 0 && <p className="small muted">No active plants are available to choose from.</p>}
                    {plants.map((plant) => (
                      <label key={plant.unit_id} className="row" style={{ gap: 8 }}>
                        <input type="checkbox" checked={values.unit_ids.includes(plant.unit_id)}
                          onChange={(event) => set("unit_ids", event.target.checked ? [...values.unit_ids, plant.unit_id] : values.unit_ids.filter((id) => id !== plant.unit_id))} />
                        {plant.code} · {plant.name}
                      </label>
                    ))}
                    {errors.unit_ids && <span className="error">{errors.unit_ids}</span>}
                  </fieldset>
                )}
                {role && roles.data && shown && <details className="role-preview"><summary>Access this role grants: {role.modules.length} modules, {role.permissions.length} permissions. Open to tick more or fewer for this person.</summary><AccessEditor role={role} roles={roles.data} value={shown} onChange={setTicks} /></details>}
                {unavailable(invite.error)
                  ? <Notice tone="warn">The connected API does not offer the invitation service. Use Give access for a person who has already signed up, and ask Deepak to confirm the invitation endpoint is deployed.</Notice>
                  : <ErrorAlert error={invite.error} />}
                {lost && <Notice tone="warn">The answer did not arrive, so the invitation may or may not exist. Check the Users list before trying again.</Notice>}
                <div className="form-actions">
                  <Link className="btn" to="/admin/users">Cancel</Link>
                  <button type="submit" className="btn btn-primary" disabled={invite.isPending}>{invite.isPending ? "Sending…" : "Send invitation"}</button>
                </div>
              </form>
            </Card>
          )}
    </>
  );
}

/** Admin-triggered password reset for one ERP user. */
export function ResetPasswordButton({ user }: { user: Record<string, unknown> }) {
  const { can } = useSession();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const reset = useMutation({
    mutationFn: () => call<{ sent?: boolean }>("POST", "/admin/users/{user_id}/reset-password", { params: { user_id: String(user.user_id) } }),
    onSuccess: (answer) => {
      setOpen(false);
      toast(answer?.sent === false
        ? "The reset link was made, but the e-mail was NOT sent. Check that the mail service is set up, then try again."
        : "E-mail sent: the person gets a link to set a new password.");
    },
  });
  if (!can("admin") || user.status === "DEACTIVATED") return null;
  return <>
    <button type="button" className="btn" onClick={() => { reset.reset(); setOpen(true); }}>{user.invited ? "Send invitation again" : "Reset password"}</button>
    <Dialog open={open} title={user.invited ? "Send the invitation again?" : "Reset this person's password?"} onClose={() => { if (!reset.isPending) setOpen(false); }}
      footer={<>
        <button type="button" className="btn" disabled={reset.isPending} onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={reset.isPending} onClick={() => reset.mutate()}>{reset.isPending ? "Sending…" : user.invited ? "Send invitation" : "Reset password"}</button>
      </>}>
      <p style={{ margin: 0 }}>A one-time link to set a new password is e-mailed to {String(user.display_name || user.email)}. Use this too if the first invitation e-mail never arrived.</p>
      {unavailable(reset.error) ? <Notice tone="warn">The connected API does not offer admin password reset.</Notice> : <ErrorAlert error={reset.error} />}
    </Dialog>
  </>;
}

/* ---------------- Organisation ---------------- */

type OrgMember = { id: string; role: string; createdAt?: string; email: string; name: string };
type OrgInvitation = { id: string; email: string; role: string; status: string; expiresAt?: string };
export type OrgSnapshot = { name: string; slug: string; members: OrgMember[]; invitations: OrgInvitation[] } | null;

const text = (value: unknown) => (typeof value === "string" ? value : "");
/** The sign-in client may turn ISO dates into Date objects; accept both. */
const when = (value: unknown) => (value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : text(value)) || undefined;

/** Read the organisation plugin's answer defensively: only fields that are present are used. */
export function parseOrganization(data: unknown): OrgSnapshot {
  if (!data || typeof data !== "object") return null;
  const org = data as Record<string, unknown>;
  const members = Array.isArray(org.members) ? org.members : [];
  const invitations = Array.isArray(org.invitations) ? org.invitations : [];
  return {
    name: text(org.name), slug: text(org.slug),
    members: members.map((raw) => {
      const member = raw as Record<string, unknown>;
      const user = (member.user ?? {}) as Record<string, unknown>;
      return { id: text(member.id), role: text(member.role), createdAt: when(member.createdAt), email: text(user.email), name: text(user.name) };
    }),
    invitations: invitations.map((raw) => {
      const invitation = raw as Record<string, unknown>;
      return { id: text(invitation.id), email: text(invitation.email), role: text(invitation.role), status: text(invitation.status), expiresAt: when(invitation.expiresAt) };
    }),
  };
}

async function fetchOrganization(): Promise<OrgSnapshot> {
  const result = await authClient.organization.getFullOrganization();
  if (result.error) throw new Error(result.error.message || "The sign-in service did not return the organisation.");
  return parseOrganization(result.data);
}

export function OrganizationPage({ tabs }: { tabs: (children: React.ReactNode) => React.ReactNode }) {
  const { plants, me } = useSession();
  const org = useQuery({ queryKey: ["auth", "organization"], queryFn: fetchOrganization, retry: false });
  const users = useQuery({
    queryKey: ["admin", "users", "all"],
    queryFn: () => loadAllPages((offset, limit) => unwrap(api.GET("/api/v1/admin/users", { params: { query: { limit, offset } } })), 200),
  });
  const erpEmails = useMemo(() => new Set((users.data ?? []).map((user) => (user.email ?? "").toLowerCase()).filter(Boolean)), [users.data]);
  const pendingInvites = (org.data?.invitations ?? []).filter((invitation) => invitation.status.toLowerCase() === "pending");
  const statusCounts = (users.data ?? []).reduce<Record<string, number>>((acc, user) => { acc[user.status] = (acc[user.status] ?? 0) + 1; return acc; }, {});

  return tabs(<>
    <div className="grid-2">
      <Card title={<div className="row"><Building2 size={18} aria-hidden="true" /><h2>Organisation</h2></div>}>
        {org.isPending ? <Spinner label="Loading organisation" />
          : org.error ? <Notice tone="warn">The sign-in service did not return organisation details ({org.error.message}). ERP data below is unaffected.</Notice>
            : !org.data ? <Notice>The sign-in service reports no active organisation for this session.</Notice>
              : <dl className="facts">
                <div><dt>Name</dt><dd>{org.data.name || "—"}</dd></div>
                <div><dt>Identifier</dt><dd className="mono">{org.data.slug || "—"}</dd></div>
                <div><dt>Members in sign-in service</dt><dd>{org.data.members.length}</dd></div>
                <div><dt>Pending invitations</dt><dd>{pendingInvites.length}</dd></div>
              </dl>}
        <p className="small muted" style={{ marginBottom: 0 }}>The ERP tenant is set by the server from this organisation; it cannot be changed or switched here. Creating new organisations is not supported in this release.</p>
      </Card>
      <Card title={<div className="row"><UsersIcon size={18} aria-hidden="true" /><h2>ERP access</h2></div>} actions={<Link to="/admin/users">Manage users</Link>}>
        {users.isPending ? <Spinner label="Loading users" /> : users.error ? <ErrorAlert error={users.error} onRetry={() => void users.refetch()} /> : (
          <dl className="facts">
            <div><dt>People with ERP access</dt><dd>{users.data.length}</dd></div>
            {Object.entries(statusCounts).map(([status, count]) => <div key={status}><dt><StatusBadge status={status} /></dt><dd>{count}</dd></div>)}
            <div><dt>Your role</dt><dd>{me.role}</dd></div>
          </dl>
        )}
      </Card>
    </div>

    <Card title="Plants" actions={<Link to="/masters/plants">Manage plants, departments and stores</Link>} bodyless>
      {!plants.length ? <EmptyState title="No active plants" /> : (
        <div className="table-wrap" role="region" aria-label="Plants" tabIndex={0}>
          <table className="table"><thead><tr><th scope="col">Code</th><th scope="col">Name</th><th scope="col">GSTIN</th><th scope="col">State code</th></tr></thead>
            <tbody>{plants.map((plant) => <tr key={plant.unit_id}><td className="mono strong"><Link to={`/masters/plants/${plant.unit_id}`}>{plant.code}</Link></td><td>{plant.name}</td><td className="mono">{plant.gstin ?? "—"}</td><td>{plant.state_code ?? "—"}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </Card>

    <Card title="Members and invitations" bodyless actions={<Link className="btn btn-sm btn-primary" to="/admin/users/invite"><MailPlus size={15} aria-hidden="true" /> Invite a person</Link>}>
      {org.isPending ? <div className="card-body"><Spinner /></div> : org.error || !org.data ? (
        <div className="card-body"><Notice>Organisation members are read from the sign-in service, which did not return them. The Users tab lists everyone with ERP access.</Notice></div>
      ) : (
        <>
          {pendingInvites.length > 0 && <div className="table-wrap" role="region" aria-label="Pending invitations" tabIndex={0}>
            <table className="table"><caption className="sr-only">Pending invitations</caption>
              <thead><tr><th scope="col">Invited email</th><th scope="col">Sign-in role</th><th scope="col">Status</th><th scope="col">Expires</th></tr></thead>
              <tbody>{pendingInvites.map((invitation) => <tr key={invitation.id}><td>{invitation.email}</td><td>{invitation.role || "—"}</td><td><StatusBadge status={invitation.status.toUpperCase()} /></td><td>{invitation.expiresAt ? dateTime(invitation.expiresAt) : "—"}</td></tr>)}</tbody>
            </table>
          </div>}
          {org.data.members.length === 0 ? <EmptyState title="No members returned" /> : (
            <div className="table-wrap" role="region" aria-label="Organisation members" tabIndex={0}>
              <table className="table" aria-label="Organisation members">
                <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Sign-in role</th><th scope="col">ERP access</th></tr></thead>
                <tbody>{org.data.members.map((member) => {
                  const hasErp = !!member.email && erpEmails.has(member.email.toLowerCase());
                  return <tr key={member.id}><td>{member.name || "—"}</td><td>{member.email || "—"}</td><td>{member.role || "—"}</td>
                    <td>{users.isPending ? "…" : hasErp ? <Badge tone="ok">Has access</Badge> : <span className="row" style={{ gap: 8 }}><Badge tone="warn">Waiting for access</Badge><Link to="/admin/users/new">Give access</Link></span>}</td></tr>;
                })}</tbody>
              </table>
            </div>
          )}
          <p className="small muted" style={{ padding: "0 20px 14px", margin: 0 }}>Sign-in roles belong to the sign-in service; ERP permissions come from the ERP role on the Users tab. Resending or cancelling invitations is not available in this release.</p>
        </>
      )}
    </Card>
  </>);
}
