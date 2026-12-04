// What the ERP API asks of the auth service on an administrator's behalf (FR-ADM-01, FR-ADM-03):
// make a sign-in for a new person, send a password reset, and end a person's sessions. Server to
// server only: it needs the shared secret AUTH_INTERNAL_TOKEN (32 characters or more) and answers
// "not found" without it. No password is ever chosen or seen by the administrator: the person
// gets a one-time link and sets their own.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Pool } from "pg";
import type { auditor } from "./audit.js";
import type { AuthInstance } from "./auth.js";
import { suspension } from "./guard.js";
import { mailConfigured, sendAuthEmail, traceMail } from "./mailer.js";
import { keyHash, newTerminalKey } from "./shopfloor.js";
import { normalPhone } from "./sms.js";

const digest = (value: string) => createHash("sha256").update(value).digest();

export function internalRoutes(auth: AuthInstance, record: ReturnType<typeof auditor>, pool: Pool) {
  const app = new Hono();
  const web = () => process.env.WEB_BASE_URL ?? "http://localhost:5173";

  app.use("*", async (context, next) => {
    const secret = process.env.AUTH_INTERNAL_TOKEN ?? "";
    const given = (context.req.header("authorization") ?? "").replace(/^Bearer /, "");
    if (secret.length < 32 || !timingSafeEqual(digest(given), digest(secret))) {
      return context.json({ error: "Not found" }, 404);
    }
    await next();
  });

  const sendReset = (email: string) =>
    auth.api.requestPasswordReset({ body: { email, redirectTo: `${web()}/reset-password` } });

  // An invitation link must outlive the 10 minutes of a "forgot password" link: the person may open
  // the e-mail tomorrow. It is the same kind of one-time link, so the usual reset page takes it.
  const INVITE_DAYS = Number(process.env.AUTH_INVITE_DAYS ?? 7);
  const sendInvite = async (userId: string, email: string, name: string) => {
    const ctx = await auth.$context;
    const token = randomBytes(18).toString("base64url");
    await ctx.internalAdapter.createVerificationValue({
      value: userId, identifier: `reset-password:${token}`, expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
    });
    const url = `${ctx.baseURL}/reset-password/${token}?callbackURL=${encodeURIComponent(`${web()}/reset-password`)}`;
    await sendAuthEmail({
      to: email,
      subject: "You have been invited to heyyERP: set your password",
      text: `Hello ${name}, you have been invited to heyyERP. Set your password within ${INVITE_DAYS} days: ${url}`,
      html: `<p>Hello ${name.replace(/[<>&]/g, "")},</p><p>You have been invited to heyyERP. Use the link below within ${INVITE_DAYS} days to set your password.</p><p><a href="${url}">Set my password</a></p>`,
    });
  };

  app.post("/users", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as { email?: string; name?: string };
    const email = String(body.email ?? "").trim().toLowerCase();
    const name = String(body.name ?? "").trim();
    if (!email.includes("@") || !name) return context.json({ error: "email and name are required" }, 400);
    const ctx = await auth.$context;
    const slug = process.env.V_RUB_ORG_SLUG ?? "v-rub-suspensions";
    const organization = await ctx.adapter.findOne<{ id: string }>({
      model: "organization", where: [{ field: "slug", value: slug }],
    });
    if (!organization) return context.json({ error: `The organization ${slug} does not exist` }, 409);
    let found = await ctx.internalAdapter.findUserByEmail(email, { includeAccounts: true });
    const created = !found;
    if (!found) {
      await ctx.internalAdapter.createUser({ email, name, emailVerified: false }, ctx as never);
      found = await ctx.internalAdapter.findUserByEmail(email, { includeAccounts: true });
    }
    if (!found) return context.json({ error: "The account could not be created" }, 500);
    const userId = found.user.id;
    const member = await ctx.adapter.findOne({
      model: "member",
      where: [{ field: "userId", value: userId }, { field: "organizationId", value: organization.id }],
    });
    if (!member) {
      await ctx.adapter.create({
        model: "member", data: { organizationId: organization.id, userId, role: "member", createdAt: new Date() },
      });
    }
    // The link also proves the address is theirs. Send it again to someone who was invited but has
    // not yet used it (an earlier e-mail may have failed), never to an account already in use.
    const pending = created || !found.accounts.some((a) => a.providerId === "credential" && a.password);
    const mail = pending ? await traceMail(() => sendInvite(userId, email, name)) : undefined;
    return context.json({
      user_id: userId, created, email_sent: mail?.sent ?? false, email_error: mail?.error ?? null,
    }, created ? 201 : 200);
  });

  // A customer's portal login: a sign-in with no membership, so the ERP itself refuses it.
  app.post("/portal-users", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as { email?: string; name?: string };
    const email = String(body.email ?? "").trim().toLowerCase();
    const name = String(body.name ?? "").trim();
    if (!email.includes("@") || !name) return context.json({ error: "email and name are required" }, 400);
    const ctx = await auth.$context;
    let found = await ctx.internalAdapter.findUserByEmail(email);
    const created = !found;
    if (found) {
      const member = await ctx.adapter.findOne({ model: "member", where: [{ field: "userId", value: found.user.id }] });
      if (member) return context.json({ error: "That address belongs to a staff account" }, 409);
    } else {
      await ctx.internalAdapter.createUser({ email, name, emailVerified: false }, ctx as never);
      found = await ctx.internalAdapter.findUserByEmail(email);
    }
    if (!found) return context.json({ error: "The account could not be created" }, 500);
    const mail = created ? await traceMail(() => sendInvite(found.user.id, email, name)) : undefined;
    return context.json({
      user_id: found.user.id, created, email_sent: mail?.sent ?? false, email_error: mail?.error ?? null,
    }, created ? 201 : 200);
  });

  app.post("/users/:id/reset-password", async (context) => {
    const ctx = await auth.$context;
    const user = await ctx.internalAdapter.findUserById(context.req.param("id"));
    if (!user) return context.json({ error: "Not found" }, 404);
    const mail = await traceMail(() => sendReset(user.email));
    await ctx.internalAdapter.deleteUserSessions(user.id);
    await record("auth.password_reset", { userId: user.id, email: user.email }, { by: "administrator", email_sent: mail.sent });
    return context.json({ sent: mail.sent, email_error: mail.error ?? null });
  });

  // Who has finished joining: a password set, a company account linked, or a shop-floor phone.
  // An invited person who has not opened the e-mail is not in this list.
  app.post("/users/activation", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as { ids?: unknown };
    const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 500).map(String);
    if (!ids.length) return context.json({ activated: [] });
    const found = await pool.query(
      `SELECT DISTINCT a."userId" AS id FROM auth.account a
        WHERE a."userId" = ANY($1) AND (a.password IS NOT NULL OR a."providerId" <> 'credential')
       UNION SELECT p."userId" FROM auth."shopPhone" p WHERE p."userId" = ANY($1)`, [ids]);
    return context.json({ activated: found.rows.map((r: { id: string }) => r.id) });
  });

  // Is a mail service set up at all? Says nothing about the secret itself.
  app.get("/mail-status", (context) => context.json({ configured: mailConfigured() }));

  // Suspend or restore a person's sign-in. The ERP API holds the real status; this stops the
  // sign-in itself and ends the sessions already open.
  app.post("/users/:id/suspend", async (context) => {
    const ctx = await auth.$context;
    const id = context.req.param("id");
    if (!(await ctx.internalAdapter.findUserById(id))) return context.json({ error: "Not found" }, 404);
    await suspension(pool).suspend(id);
    await ctx.internalAdapter.deleteUserSessions(id);
    await record("auth.suspended", { userId: id }, { by: "administrator" });
    return context.json({ suspended: true });
  });

  app.post("/users/:id/unsuspend", async (context) => {
    const ctx = await auth.$context;
    const id = context.req.param("id");
    if (!(await ctx.internalAdapter.findUserById(id))) return context.json({ error: "Not found" }, 404);
    await suspension(pool).resume(id);
    await record("auth.unsuspended", { userId: id }, { by: "administrator" });
    return context.json({ suspended: false });
  });

  app.post("/users/:id/revoke-sessions", async (context) => {
    const ctx = await auth.$context;
    await ctx.internalAdapter.deleteUserSessions(context.req.param("id"));
    return context.json({ revoked: true });
  });

  // A worker with no e-mail: a sign-in known by a mobile number, used with a code by SMS. The
  // address is a placeholder that can receive nothing and has no password.
  app.post("/phone-users", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as { phone?: string; name?: string };
    const phone = normalPhone(String(body.phone ?? ""));
    const name = String(body.name ?? "").trim();
    if (!phone || !name) return context.json({ error: "a mobile number and a name are required" }, 400);
    const ctx = await auth.$context;
    const slug = process.env.V_RUB_ORG_SLUG ?? "v-rub-suspensions";
    const organization = await ctx.adapter.findOne<{ id: string }>({ model: "organization", where: [{ field: "slug", value: slug }] });
    if (!organization) return context.json({ error: `The organization ${slug} does not exist` }, 409);
    const email = `phone-${phone.slice(1)}@no-email.invalid`;
    // Never take over an account that already exists: somebody could have made it beforehand.
    if (await ctx.adapter.findOne({ model: "shopPhone", where: [{ field: "phone", value: phone }] })
        || await ctx.internalAdapter.findUserByEmail(email)) {
      return context.json({ error: "That number already has a sign-in" }, 409);
    }
    await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, ctx as never);
    const found = await ctx.internalAdapter.findUserByEmail(email);
    if (!found) return context.json({ error: "The account could not be created" }, 500);
    await ctx.adapter.create({ model: "member", data: { organizationId: organization.id, userId: found.user.id, role: "member", createdAt: new Date() } });
    await ctx.adapter.create({ model: "shopPhone", data: { userId: found.user.id, phone } });
    return context.json({ user_id: found.user.id, phone }, 201);
  });

  // Shop-floor terminals. The key is returned once; only its hash is kept.
  app.post("/terminals", async (context) => {
    const body = (await context.req.json().catch(() => ({}))) as { name?: string };
    const name = String(body.name ?? "").trim();
    if (name.length < 2 || name.length > 80) return context.json({ error: "A terminal needs a name" }, 400);
    const ctx = await auth.$context;
    const key = newTerminalKey();
    const made = await ctx.adapter.create<Record<string, unknown>, { id: string }>({
      model: "terminal", data: { name, keyHash: keyHash(key), active: true, createdAt: new Date() },
    });
    return context.json({ terminal_id: made.id, name, key }, 201);
  });

  app.post("/terminals/list", async (context) => {
    const ctx = await auth.$context;
    const found = await ctx.adapter.findMany<{ id: string; name: string; active: boolean; createdAt: Date }>({
      model: "terminal", sortBy: { field: "createdAt", direction: "desc" }, limit: 200,
    });
    return context.json({
      terminals: found.map((t) => ({ terminal_id: t.id, name: t.name, active: t.active, created_at: t.createdAt })),
    });
  });

  app.post("/terminals/:id/disable", async (context) => {
    const ctx = await auth.$context;
    const id = context.req.param("id");
    const found = await ctx.adapter.findOne({ model: "terminal", where: [{ field: "id", value: id }] });
    if (!found) return context.json({ error: "Not found" }, 404);
    await ctx.adapter.update({ model: "terminal", where: [{ field: "id", value: id }], update: { active: false } });
    await ctx.adapter.deleteMany({ model: "session", where: [{ field: "terminalId", value: id }] });
    return context.json({ disabled: true });
  });

  return app;
}
