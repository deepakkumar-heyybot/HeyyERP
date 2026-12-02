// Real requests against the real auth handler and a scratch PostgreSQL database that has the ERP
// schema (for the audit log) and Better Auth's own tables. Needs TEST_ADMIN_DATABASE_URL (a login
// that may create databases) and the API's virtualenv (for the ERP migrations).
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import { hashPassword as scryptHash } from "better-auth/crypto";
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ADMIN = process.env.TEST_ADMIN_DATABASE_URL;
const DB = "heyyerp_auth_test";
const TOKEN = "test-internal-token-0123456789-abcdefghij";
const ORIGIN = "http://localhost:5173";
const PASSWORD = "a-long-test-password-1";
const mails: { to: string; subject: string; text: string }[] = [];
const urlFor = (name: string) => ADMIN!.replace(/\/[^/]*$/, `/${name}`);

let auth: typeof import("../src/auth.js").auth;
let pool: pg.Pool;
let internal: ReturnType<typeof import("../src/internal.js").internalRoutes>;
let tenant: string;

async function admin(sql: string) {
  const client = new pg.Client({ connectionString: urlFor("postgres") });
  await client.connect();
  await client.query(sql);
  await client.end();
}

describe.skipIf(!ADMIN)("sign-in security", () => {
  beforeAll(async () => {
    await admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin(`CREATE DATABASE ${DB}`);
    const api = resolve(__dirname, "../../api");
    const python = resolve(api, process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
    execFileSync(process.env.API_PYTHON ?? python, ["-m", "alembic", "upgrade", "head"], {
      cwd: api, stdio: "pipe",
      env: { ...process.env, MIGRATION_DATABASE_URL: urlFor(DB).replace("postgresql://", "postgresql+psycopg://") },
    });
    Object.assign(process.env, {
      NODE_ENV: "test", DATABASE_URL: urlFor(DB), BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
      AUTH_BASE_URL: "http://localhost:3001", WEB_BASE_URL: ORIGIN, AUTH_SKIP_EMAIL_VERIFICATION: "true",
      V_RUB_ORG_SLUG: "v-rub-suspensions", AUTH_INTERNAL_TOKEN: TOKEN,
    });
    (globalThis as Record<string, unknown>).__heyyerpTestMailSink = (m: (typeof mails)[number]) => mails.push(m);
    const loaded = await import("../src/auth.js");
    auth = loaded.auth;
    pool = loaded.pool;
    internal = (await import("../src/internal.js")).internalRoutes(auth, loaded.record, loaded.pool);
    await pool.query("CREATE SCHEMA IF NOT EXISTS auth");
    await (await getMigrations(auth.options)).runMigrations();
    tenant = (await pool.query(
      "INSERT INTO erp.tenant(code, name) VALUES ('v-rub-suspensions', 'V-Rub') RETURNING tenant_id")).rows[0].tenant_id;
    await pool.query(
      `INSERT INTO auth.organization(id, name, slug, "createdAt") VALUES ('vrub', 'V-Rub', 'v-rub-suspensions', now())`);
  }, 240_000);

  afterAll(async () => {
    await pool?.end();
    await admin(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
  }, 60_000);

  const call = (path: string, body?: unknown, cookie?: string) =>
    auth.handler(new Request(`http://localhost:3001/api/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
  const signIn = (email: string, password = PASSWORD) => call("/sign-in/email", { email, password });
  const cookieOf = (response: Response) =>
    response.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => !c!.endsWith("=")).join("; ");
  const sessionOf = async (cookie: string) => (await call("/get-session", undefined, cookie)).json();
  const signUp = async (email: string) => {
    const made = await call("/sign-up/email", { email, password: PASSWORD, name: "Test Person" });
    expect(made.status).toBe(200);
  };
  const events = async (email: string) => (await pool.query(
    "SELECT action FROM erp.audit_log WHERE details->>'email' = $1 ORDER BY audit_id", [email])).rows.map((r) => r.action);
  const storedHash = async (email: string) => (await pool.query(
    `SELECT a.password FROM auth.account a JOIN auth."user" u ON u.id = a."userId" WHERE u.email = $1`,
    [email])).rows[0].password as string;
  const asApi = (path: string, body?: unknown, token = TOKEN) => internal.request(path, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body ?? {}),
  });
  const linkIn = (to: string) => {
    const mail = [...mails].reverse().find((m) => m.to === to && /password/i.test(m.subject));
    return /reset-password\/([A-Za-z0-9_-]+)/.exec(mail?.text ?? "")?.[1];
  };

  it("hashes new passwords with Argon2id and signs in with them", async () => {
    await signUp("argon@vrub.example");
    expect(await storedHash("argon@vrub.example")).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect((await signIn("argon@vrub.example")).status).toBe(200);
    expect((await signIn("argon@vrub.example", "wrong-password-123")).status).toBe(401);
  });

  it("still accepts an older scrypt password and replaces it with Argon2id", async () => {
    await signUp("legacy@vrub.example");
    await pool.query(
      `UPDATE auth.account SET password = $1 WHERE "userId" = (SELECT id FROM auth."user" WHERE email = $2)`,
      [await scryptHash(PASSWORD), "legacy@vrub.example"]);
    expect((await signIn("legacy@vrub.example", "wrong-password-123")).status).toBe(401);
    expect(await storedHash("legacy@vrub.example")).not.toMatch(/argon2id/);
    expect((await signIn("legacy@vrub.example")).status).toBe(200);
    expect(await storedHash("legacy@vrub.example")).toMatch(/^\$argon2id\$/);
    expect((await signIn("legacy@vrub.example")).status).toBe(200);
  });

  it("locks after five wrong passwords, even against the right one, until the lock ends", async () => {
    const email = "lock@vrub.example";
    await signUp(email);
    for (let i = 0; i < 5; i++) expect((await signIn(email, "wrong-password-123")).status).toBe(401);
    const sixth = await signIn(email);
    expect(sixth.status).toBe(403);
    expect((await sixth.json()).code).toBe("ACCOUNT_LOCKED");
    expect((await signIn(email.toUpperCase())).status).toBe(403); // the same address
    expect(await events(email)).toContain("auth.locked");
    await pool.query(`UPDATE auth."loginGuard" SET "lockedUntil" = now() - interval '1 second' WHERE key = $1`, [email]);
    expect((await signIn(email)).status).toBe(200);
  });

  it("counts a success as a clean slate", async () => {
    const email = "slate@vrub.example";
    await signUp(email);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) expect((await signIn(email, "wrong-password-123")).status).toBe(401);
      expect((await signIn(email)).status).toBe(200);
    }
  });

  it("cannot be beaten by guessing in parallel, and treats unknown addresses the same", async () => {
    const email = "nobody@vrub.example";
    const answers = await Promise.all(Array.from({ length: 20 }, () => signIn(email, "wrong-password-123")));
    expect(answers.filter((a) => a.status === 401).length).toBeLessThanOrEqual(5);
    expect(answers.filter((a) => a.status === 403).length).toBeGreaterThanOrEqual(15);
  });

  it("writes sign-in, failed sign-in and sign-out to the ERP audit log with the ERP user", async () => {
    const email = "audit@vrub.example";
    await signUp(email);
    const userId = (await pool.query(`SELECT id FROM auth."user" WHERE email = $1`, [email])).rows[0].id;
    const role = (await pool.query(
      "INSERT INTO erp.role(tenant_id, code, name) VALUES ($1, 'STORES', 'Stores') RETURNING role_id", [tenant])).rows[0].role_id;
    const erpUser = (await pool.query(
      "INSERT INTO erp.app_user(tenant_id, auth_subject, role_id, display_name, email) VALUES ($1,$2,$3,'A',$4) RETURNING user_id",
      [tenant, userId, role, email])).rows[0].user_id;
    await signIn(email, "wrong-password-123");
    const good = await signIn(email);
    const cookie = cookieOf(good);
    expect((await sessionOf(cookie))?.user?.email).toBe(email);
    expect((await call("/sign-out", {}, cookie)).status).toBe(200);
    const trail = await events(email);
    expect(trail).toEqual(expect.arrayContaining(["auth.sign_in_failed", "auth.sign_in", "auth.sign_out"]));
    const rows = (await pool.query(
      "SELECT action, actor_user_id, actor_role_code FROM erp.audit_log WHERE entity_id = $1 AND action IN ('auth.sign_in','auth.sign_out')",
      [userId])).rows;
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.actor_user_id === erpUser && r.actor_role_code === "STORES")).toBe(true);
    const failed = (await pool.query(
      "SELECT actor_user_id FROM erp.audit_log WHERE action = 'auth.sign_in_failed' AND details->>'email' = $1", [email])).rows;
    expect(failed[0].actor_user_id).toBe(erpUser);
  });

  it("with a second factor, signs in (and logs it) only after the code", async () => {
    const email = "totp@vrub.example";
    await signUp(email);
    const first = cookieOf(await signIn(email));
    const enabled = await (await call("/two-factor/enable", { password: PASSWORD }, first)).json();
    const secret = new URL(enabled.totpURI).searchParams.get("secret")!;
    const verified = await call("/two-factor/verify-totp", { code: totp(secret) }, first);
    expect(verified.status).toBe(200);
    const before = (await events(email)).filter((a) => a === "auth.sign_in").length;
    const password = await signIn(email);
    expect((await password.json()).twoFactorRedirect).toBe(true);
    expect((await events(email)).filter((a) => a === "auth.sign_in").length).toBe(before);
    const code = await call("/two-factor/verify-totp", { code: totp(secret) }, cookieOf(password));
    expect(code.status).toBe(200);
    expect((await events(email)).filter((a) => a === "auth.sign_in").length).toBe(before + 1);
  });

  it("answers the internal routes only with the shared secret", async () => {
    expect((await asApi("/users", { email: "x@vrub.example", name: "X" }, "wrong")).status).toBe(404);
    expect((await asApi("/users", { email: "x@vrub.example", name: "X" }, "")).status).toBe(404);
    const kept = process.env.AUTH_INTERNAL_TOKEN;
    process.env.AUTH_INTERNAL_TOKEN = "short";
    expect((await asApi("/users", {}, "short")).status).toBe(404); // too weak a secret switches them off
    process.env.AUTH_INTERNAL_TOKEN = kept;
  });

  it("lets an administrator create a sign-in; the person sets their own password from the link", async () => {
    const email = "invited@vrub.example";
    const made = await asApi("/users", { email: "Invited@vrub.example", name: "Invited Person" });
    expect(made.status).toBe(201);
    const { user_id } = await made.json();
    const member = await pool.query(`SELECT 1 FROM auth.member WHERE "userId" = $1 AND "organizationId" = 'vrub'`, [user_id]);
    expect(member.rowCount).toBe(1);
    expect((await signIn(email)).status).toBe(401); // there is no password yet
    const token = linkIn(email);
    expect(token).toBeTruthy();
    expect((await call("/reset-password", { token, newPassword: "short" })).status).toBe(400);
    expect((await call("/reset-password", { token, newPassword: PASSWORD })).status).toBe(200);
    expect((await signIn(email)).status).toBe(200);
    expect(await storedHash(email)).toMatch(/^\$argon2id\$/);
    const again = await asApi("/users", { email, name: "Invited Person" });
    expect(again.status).toBe(200);
    expect((await again.json()).created).toBe(false);
  });

  it("an administrator's reset ends the sessions and sends a link that also lifts a lock", async () => {
    const email = "reset@vrub.example";
    await signUp(email);
    const cookie = cookieOf(await signIn(email));
    const userId = (await pool.query(`SELECT id FROM auth."user" WHERE email = $1`, [email])).rows[0].id;
    for (let i = 0; i < 5; i++) await signIn(email, "wrong-password-123");
    expect((await signIn(email)).status).toBe(403);
    expect((await asApi(`/users/${userId}/reset-password`)).status).toBe(200);
    expect(await sessionOf(cookie)).toBeNull();
    const next = "another-long-password-2";
    expect((await call("/reset-password", { token: linkIn(email), newPassword: next })).status).toBe(200);
    expect((await signIn(email, next)).status).toBe(200);
    expect((await events(email)).filter((a) => a === "auth.password_reset").length).toBe(2);
    expect((await asApi("/users/does-not-exist/reset-password")).status).toBe(404);
  });

  it("says whether the invitation e-mail really left, and sends it again to someone who never used it", async () => {
    const email = "again@vrub.example";
    const first = await (await asApi("/users", { email, name: "Again Person" })).json();
    expect(first.created).toBe(true);
    expect(first.email_sent).toBe(true);
    const before = mails.filter((m) => m.to === email).length;
    const second = await (await asApi("/users", { email, name: "Again Person" })).json();
    expect(second.created).toBe(false);
    expect(second.email_sent).toBe(true); // still no password set: a new link goes out
    expect(mails.filter((m) => m.to === email).length).toBe(before + 1);
    // Once the person has a password, an invitation again sends nothing.
    expect((await call("/reset-password", { token: linkIn(email), newPassword: PASSWORD })).status).toBe(200);
    const third = await (await asApi("/users", { email, name: "Again Person" })).json();
    expect(third.email_sent).toBe(false);
  });

  it("an invitation link lasts days, not the ten minutes of a forgotten-password link", async () => {
    const email = "lasting@vrub.example";
    await asApi("/users", { email, name: "Lasting Person" });
    const token = linkIn(email)!;
    const stored = await pool.query(`SELECT "expiresAt" FROM auth.verification WHERE identifier = $1`, [`reset-password:${token}`]);
    const days = (new Date(stored.rows[0].expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6);
  });

  it("reports a mail failure instead of looking successful", async () => {
    const sink = (globalThis as Record<string, unknown>).__heyyerpTestMailSink;
    (globalThis as Record<string, unknown>).__heyyerpTestMailSink = () => { throw new Error("mail service refused"); };
    try {
      const body = await (await asApi("/users", { email: "nomail@vrub.example", name: "No Mail" })).json();
      expect(body.created).toBe(true);
      expect(body.email_sent).toBe(false);
      expect(body.email_error).toContain("mail service refused");
    } finally {
      (globalThis as Record<string, unknown>).__heyyerpTestMailSink = sink;
    }
  });

  it("a suspended person cannot sign in, and signs in again once restored", async () => {
    const email = "suspend@vrub.example";
    await signUp(email);
    const cookie = cookieOf(await signIn(email));
    const userId = (await sessionOf(cookie)).user.id;
    expect((await asApi(`/users/${userId}/suspend`)).status).toBe(200);
    expect(await sessionOf(cookie)).toBeNull(); // open sessions end
    const refused = await signIn(email);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("ACCOUNT_SUSPENDED");
    expect((await asApi(`/users/${userId}/unsuspend`)).status).toBe(200);
    expect((await signIn(email)).status).toBe(200);
    expect((await asApi("/users/does-not-exist/suspend")).status).toBe(404);
  });

  it("ends every session of a person on request", async () => {
    const email = "revoke@vrub.example";
    await signUp(email);
    const cookie = cookieOf(await signIn(email));
    const userId = (await sessionOf(cookie)).user.id;
    expect((await asApi(`/users/${userId}/revoke-sessions`)).status).toBe(200);
    expect(await sessionOf(cookie)).toBeNull();
  });

  it("makes a customer's portal login outside the organization, never for a staff address", async () => {
    const email = "buyer@customer.example";
    const made = await asApi("/portal-users", { email, name: "Buyer Person" });
    expect(made.status).toBe(201);
    const { user_id } = await made.json();
    expect((await pool.query(`SELECT 1 FROM auth.member WHERE "userId" = $1`, [user_id])).rowCount).toBe(0);
    expect((await call("/reset-password", { token: linkIn(email), newPassword: PASSWORD })).status).toBe(200);
    expect((await signIn(email)).status).toBe(200);
    const staff = "staffer@vrub.example";
    await asApi("/users", { email: staff, name: "Staff Person" });
    expect((await asApi("/portal-users", { email: staff, name: "Staff Person" })).status).toBe(409);
    expect((await asApi("/portal-users", { email, name: "Buyer Person" }, "wrong")).status).toBe(404);
  });

  // ---------------------------------------------------------------- shop-floor PIN
  const erpPerson = async (email: string, code: string) => {
    await signUp(email);
    const userId = (await pool.query(`SELECT id FROM auth."user" WHERE email = $1`, [email])).rows[0].id;
    const role = (await pool.query(
      `INSERT INTO erp.role(tenant_id, code, name) VALUES ($1, $2, $2)
       ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING role_id`, [tenant, code])).rows[0].role_id;
    await pool.query(
      "INSERT INTO erp.app_user(tenant_id, auth_subject, role_id, display_name, email) VALUES ($1,$2,$3,'P',$4)",
      [tenant, userId, role, email]);
    return { userId: userId as string, cookie: cookieOf(await signIn(email)) };
  };
  const terminal = async (name = "Press shop 1") => {
    const made = await (await asApi("/terminals", { name })).json();
    const enrolled = await call("/terminal/enroll", { key: made.key });
    expect(enrolled.status).toBe(200);
    return { id: made.terminal_id as string, key: made.key as string, cookie: cookieOf(enrolled) };
  };
  const pinIn = (email: string, pin: string, cookie?: string) => call("/pin/sign-in", { email, pin }, cookie);
  const PIN = "482915";

  it("finds a person's role with the service's limited database login, not only as a superuser", async () => {
    const me = await erpPerson("limited@vrub.example", "STORES");
    const api = resolve(__dirname, "../../api");
    const python = resolve(api, process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python");
    execFileSync(process.env.API_PYTHON ?? python, ["-m", "heyyerp_api.cli", "auth-grants"], {
      cwd: api, stdio: "pipe",
      env: {
        ...process.env, DATABASE_URL: urlFor(DB).replace("postgresql://", "postgresql+asyncpg://"),
        MIGRATION_DATABASE_URL: urlFor(DB).replace("postgresql://", "postgresql+psycopg://"),
      },
    });
    const login = "heyyerp_auth_limited_test";
    await admin(`DROP ROLE IF EXISTS ${login}`);
    await admin(`CREATE ROLE ${login} LOGIN PASSWORD 'only-for-this-local-test' NOSUPERUSER NOBYPASSRLS IN ROLE heyyerp_auth_rw`);
    const url = new URL(urlFor(DB));
    url.username = login;
    url.password = "only-for-this-local-test";
    const limited = new pg.Pool({ connectionString: url.toString() });
    try {
      const { erpRole } = await import("../src/audit.js");
      expect(await erpRole(limited, "v-rub-suspensions", me.userId)).toBe("STORES");
      expect(await erpRole(limited, "v-rub-suspensions", "nobody")).toBeUndefined();
    } finally {
      await limited.end();
      await admin(`DROP ROLE IF EXISTS ${login}`);
    }
  }, 120_000);

  it("signs in with a PIN only on a registered terminal", async () => {
    const email = "operator@vrub.example";
    const me = await erpPerson(email, "OPERATOR");
    for (const weak of ["111111", "123456", "654321", "121212", "12345", "abcdef"]) {
      expect((await call("/pin/set", { pin: weak, password: PASSWORD }, me.cookie)).status).toBe(400);
    }
    expect((await call("/pin/set", { pin: PIN, password: "wrong-password-123" }, me.cookie)).status).toBe(401);
    expect((await call("/pin/set", { pin: PIN, password: PASSWORD }, me.cookie)).status).toBe(200);
    const stored = (await pool.query(`SELECT hash FROM auth."pin" WHERE "userId" = $1`, [me.userId])).rows[0].hash;
    expect(stored).toMatch(/^\$argon2id\$/);
    expect((await pinIn(email, PIN)).status).toBe(403); // an ordinary computer
    expect((await call("/terminal/enroll", { key: "x".repeat(32) })).status).toBe(403);
    const press = await terminal();
    const signed = await pinIn(email, PIN, press.cookie);
    expect(signed.status).toBe(200);
    const session = await sessionOf(cookieOf(signed));
    expect(session.session.method).toBe("pin");
    expect((await sessionOf(me.cookie)).session.method).toBe("password");
    expect(await events(email)).toEqual(expect.arrayContaining(["auth.pin_set", "auth.sign_in"]));
  });

  it("ends a PIN session after ten idle minutes, a shift, or when the terminal is disabled", async () => {
    const email = "idle@vrub.example";
    const me = await erpPerson(email, "OPERATOR");
    await call("/pin/set", { pin: PIN, password: PASSWORD }, me.cookie);
    const press = await terminal("Press shop 2");
    const cookie = cookieOf(await pinIn(email, PIN, press.cookie));
    const minutesLeft = async () => Number((await pool.query(
      `SELECT extract(epoch FROM "expiresAt" - now()) / 60 AS m FROM auth.session WHERE "userId" = $1 AND method = 'pin'`,
      [me.userId])).rows[0]?.m ?? -1);
    expect(await minutesLeft()).toBeGreaterThan(9);
    expect(await minutesLeft()).toBeLessThanOrEqual(10);
    await pool.query(`UPDATE auth.session SET "expiresAt" = now() + interval '2 minutes' WHERE method = 'pin' AND "userId" = $1`, [me.userId]);
    expect((await sessionOf(cookie))?.user?.email).toBe(email); // used in time: ten minutes again
    expect(await minutesLeft()).toBeGreaterThan(9);
    await pool.query(`UPDATE auth.session SET "expiresAt" = now() - interval '1 second' WHERE method = 'pin' AND "userId" = $1`, [me.userId]);
    expect(await sessionOf(cookie)).toBeNull(); // left alone too long
    const long = cookieOf(await pinIn(email, PIN, press.cookie));
    await pool.query(`UPDATE auth.session SET "createdAt" = now() - interval '13 hours' WHERE method = 'pin' AND "userId" = $1`, [me.userId]);
    expect(await sessionOf(long)).toBeNull(); // the shift is over
    const last = cookieOf(await pinIn(email, PIN, press.cookie));
    expect((await asApi(`/terminals/${press.id}/disable`)).status).toBe(200);
    expect(await sessionOf(last)).toBeNull();
    expect((await pinIn(email, PIN, press.cookie)).status).toBe(403);
  });

  it("locks wrong PINs and never lets a PIN change the account", async () => {
    const email = "pinlock@vrub.example";
    const me = await erpPerson(email, "OPERATOR");
    await call("/pin/set", { pin: PIN, password: PASSWORD }, me.cookie);
    const press = await terminal("Press shop 3");
    const cookie = cookieOf(await pinIn(email, PIN, press.cookie));
    for (const path of ["/change-password", "/two-factor/enable", "/update-user"]) {
      const refused = await call(path, { currentPassword: PASSWORD, newPassword: PASSWORD, password: PASSWORD, name: "X" }, cookie);
      expect(refused.status).toBe(403);
    }
    for (let i = 0; i < 5; i++) expect((await pinIn(email, "999000", press.cookie)).status).toBe(401);
    expect((await pinIn(email, PIN, press.cookie)).status).toBe(403);
    expect((await signIn(email)).status).toBe(200); // the password still works
    expect(await events(email)).toContain("auth.locked");
  });

  it("signs a worker without e-mail in with a one-time code, on a registered terminal only", async () => {
    const sent: { to: string; text: string }[] = [];
    globalThis.__heyyerpTestSmsSink = (m) => sent.push(m);
    const made = await asApi("/phone-users", { name: "Press Operator", phone: "98765 43210" });
    expect(made.status).toBe(201);
    const { user_id, phone } = await made.json();
    expect(phone).toBe("+919876543210");
    const role = (await pool.query(
      `INSERT INTO erp.role(tenant_id, code, name) VALUES ($1,'OPERATOR','Operator')
       ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name RETURNING role_id`, [tenant])).rows[0].role_id;
    await pool.query("INSERT INTO erp.app_user(tenant_id, auth_subject, role_id, display_name) VALUES ($1,$2,$3,'P')", [tenant, user_id, role]);
    expect((await asApi("/phone-users", { name: "Again", phone: "+919876543210" })).status).toBe(409);
    expect((await call("/sign-up/email", { email: "phone-919000000000@no-email.invalid", password: PASSWORD, name: "X" })).status).toBe(400);

    const press = await terminal("Press shop 5");
    const ask = (number: string, cookie?: string) => call("/otp/send", { phone: number }, cookie);
    const verify = (number: string, code: string) => call("/otp/verify", { phone: number, code }, press.cookie);
    const again = () => pool.query(`UPDATE auth."otp" SET "sentAt" = now() - interval '2 minutes'`);
    expect((await ask(phone)).status).toBe(403); // an ordinary computer
    const stranger = await ask("9123456789", press.cookie);
    const known = await ask(phone, press.cookie);
    expect([stranger.status, known.status]).toEqual([200, 200]);
    expect(await stranger.json()).toEqual(await known.json()); // nobody learns who has a number
    expect(sent.map((m) => m.to)).toEqual([phone]);
    const code = /\b(\d{6})\b/.exec(sent[0]!.text)![1]!;
    expect((await ask(phone, press.cookie)).status).toBe(429); // one a minute
    const signed = await verify(phone, code);
    expect(signed.status).toBe(200);
    expect((await sessionOf(cookieOf(signed))).session.method).toBe("otp");
    expect((await call("/update-user", { name: "Y" }, cookieOf(signed))).status).toBe(403);
    expect((await verify(phone, code)).status).toBe(401); // a code works once

    await again();
    await ask(phone, press.cookie);
    const second = /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1]!;
    const bad = second === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect((await verify(phone, bad)).status).toBe(401);
    expect((await verify(phone, second)).status).toBe(401); // five wrong tries spend it
    await again();
    await ask(phone, press.cookie);
    await pool.query(`UPDATE auth."otp" SET "expiresAt" = now() - interval '1 second' WHERE phone = $1`, [phone]);
    expect((await verify(phone, /\b(\d{6})\b/.exec(sent.at(-1)!.text)![1]!)).status).toBe(401);
    for (let i = 0; i < 2; i++) { await again(); await ask(phone, press.cookie); }
    await again();
    expect((await ask(phone, press.cookie)).status).toBe(429); // five an hour
    const many = await Promise.all(Array.from({ length: 10 }, () => ask("9988776655", press.cookie)));
    expect(many.filter((a) => a.status === 200).length).toBe(1);
    globalThis.__heyyerpTestSmsSink = undefined;
    expect((await ask("9988776600", press.cookie)).status).toBe(503); // no SMS service set up
  });

  it("refuses a PIN to Administrator, MD, Accounts, second-factor users and strangers", async () => {
    const press = await terminal("Press shop 4");
    for (const code of ["ADMIN", "MD", "ACCOUNTS"]) {
      const boss = await erpPerson(`pin-${code.toLowerCase()}@vrub.example`, code);
      expect((await call("/pin/set", { pin: PIN, password: PASSWORD }, boss.cookie)).status).toBe(403);
    }
    const email = "promoted@vrub.example";
    const me = await erpPerson(email, "OPERATOR");
    await call("/pin/set", { pin: PIN, password: PASSWORD }, me.cookie);
    await pool.query(`UPDATE auth."user" SET "twoFactorEnabled" = true WHERE id = $1`, [me.userId]);
    expect((await pinIn(email, PIN, press.cookie)).status).toBe(401);
    expect((await pinIn("stranger@vrub.example", PIN, press.cookie)).status).toBe(401);
  });
});

describe("SSO settings", () => {
  it("offers a provider only with its credentials, for existing people and one company", async () => {
    const { socialProviders, isSsoPath } = await import("../src/sso.js");
    expect(socialProviders({})).toEqual({});
    const google = socialProviders({ GOOGLE_CLIENT_ID: "a", GOOGLE_CLIENT_SECRET: "b", GOOGLE_HOSTED_DOMAIN: "vrub.example" });
    expect(google.google).toMatchObject({ disableSignUp: true, hd: "vrub.example" });
    const both = { MICROSOFT_CLIENT_ID: "a", MICROSOFT_CLIENT_SECRET: "b" };
    expect(() => socialProviders(both)).toThrow(/tenant/);
    expect(() => socialProviders({ ...both, MICROSOFT_TENANT_ID: "common" })).toThrow(/tenant/);
    expect(socialProviders({ ...both, MICROSOFT_TENANT_ID: "11111111-2222" }).microsoft).toMatchObject({ disableSignUp: true });
    expect(["/callback/google", "/sign-in/social"].every(isSsoPath)).toBe(true);
    expect(["/sign-in/email", "/pin/sign-in", undefined].some(isSsoPath)).toBe(false);
  });
});

/** The six-digit code an authenticator app would show for a base32 secret. */
function totp(secret: string): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/=+$/, "").toUpperCase()].map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const at = mac[mac.length - 1]! & 0xf;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
