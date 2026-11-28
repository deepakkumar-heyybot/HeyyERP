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
    internal = (await import("../src/internal.js")).internalRoutes(auth, loaded.record);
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
    const mail = [...mails].reverse().find((m) => m.to === to && m.subject.startsWith("Reset"));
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

  it("ends every session of a person on request", async () => {
    const email = "revoke@vrub.example";
    await signUp(email);
    const cookie = cookieOf(await signIn(email));
    const userId = (await sessionOf(cookie)).user.id;
    expect((await asApi(`/users/${userId}/revoke-sessions`)).status).toBe(200);
    expect(await sessionOf(cookie)).toBeNull();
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
