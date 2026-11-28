// Shop-floor sign-in (BRD FR-ADM-06, FR-ADM-07, 9.4): a short PIN, or for workers without e-mail
// a one-time code by SMS, only on computers an administrator has registered, signed out after ten
// minutes without use. A code works once, for five minutes and five tries; a number gets at most one
// a minute and five an hour, and every number gets the same answer, so nobody learns who has one.
//
// A terminal is a secret the administrator is shown once; entering it on a computer leaves a signed,
// http-only cookie. A person sets a six-digit PIN while signed in, with their password. People who
// use a second factor, and Administrator, MD and Accounts, can never use a PIN, and the ERP API
// refuses a PIN session for any role that needs a second factor. Wrong PINs lock like wrong
// passwords. A PIN session is not refreshed by Better Auth: each use moves its end ten minutes on
// (on the server), and it ends for good after one shift. Such a session cannot change passwords,
// the second factor or the account.
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { Pool } from "pg";
import { z } from "zod";
import { type auditor, erpRole } from "./audit.js";
import { LOCK_MINUTES, lockout } from "./guard.js";
import { hashPassword, verifyPassword } from "./password.js";
import { normalPhone, sendSms, smsReady } from "./sms.js";

export const PIN_IDLE_MINUTES = Number(process.env.PIN_IDLE_MINUTES ?? 10);
export const PIN_SHIFT_HOURS = Number(process.env.PIN_SHIFT_HOURS ?? 12);
const NEVER_BY_PIN = ["ADMIN", "MD", "ACCOUNTS"];
const COOKIE = "heyyerp.terminal";
const SHIFT_METHODS = ["pin", "otp"];
export const OTP_MINUTES = 5;
const OTP_TRIES = 5;
const OTP_PER_HOUR = 5;
const NOT_FOR_PIN = ["/change-password", "/change-email", "/two-factor/", "/delete-user", "/update-user", "/organization/", "/link-social", "/unlink-account"];

export const keyHash = (key: string) => createHash("sha256").update(key).digest("hex");
export const newTerminalKey = () => randomBytes(24).toString("base64url");

/** Six digits that are not all the same or a straight run. */
export function weakPin(pin: string): boolean {
  if (!/^\d{6}$/.test(pin) || /^(\d)\1{5}$/.test(pin)) return true;
  const steps = [...pin].slice(1).map((d, i) => Number(d) - Number(pin[i]));
  return steps.every((s) => s === 1) || steps.every((s) => s === -1) || /^(\d\d)\1\1$|^(\d{3})\2$/.test(pin);
}

export function shopFloorPlugin(pool: Pool, record: ReturnType<typeof auditor>) {
  const guard = lockout(pool);
  // Compared against when there is no PIN, so a wrong address takes as long as a wrong PIN.
  const decoy = hashPassword("no-such-pin");
  const roleOf = (userId: string) => erpRole(pool, process.env.V_RUB_ORG_SLUG ?? "v-rub-suspensions", userId);

  type Terminal = { id: string; name: string; active: boolean };
  const requireTerminal = async (ctx: any): Promise<Terminal> => {
    const terminalId = await ctx.getSignedCookie(COOKIE, ctx.context.secret);
    const terminal = terminalId ? await ctx.context.adapter.findOne({ model: "terminal", where: [{ field: "id", value: terminalId }] }) as Terminal | null : null;
    if (!terminal?.active) throw new APIError("FORBIDDEN", { code: "TERMINAL_NOT_REGISTERED", message: "This works only on a registered shop-floor terminal" });
    return terminal;
  };
  /** The person a number belongs to, if they may sign in with a code. */
  const userOfPhone = async (phone: string) => {
    const found = await pool.query(
      `SELECT u.* FROM auth."shopPhone" p JOIN auth."user" u ON u.id = p."userId" WHERE p.phone = $1
        AND u."emailVerified" AND u."twoFactorEnabled" IS NOT TRUE`, [phone]);
    const user = found.rows[0] as { id: string; email: string } | undefined;
    if (!user) return null;
    const role = await roleOf(user.id);
    return role && !NEVER_BY_PIN.includes(role) ? user : null;
  };
  /** A short session on this terminal that only use keeps alive. */
  const startShift = async (ctx: any, user: { id: string; email: string }, method: "pin" | "otp", terminal: Terminal) => {
    const session = await ctx.context.internalAdapter.createSession(user.id, true, {
      method, terminalId: terminal.id, expiresAt: new Date(Date.now() + PIN_IDLE_MINUTES * 60_000),
    }, true);
    const full = await ctx.context.internalAdapter.findUserById(user.id);
    await setSessionCookie(ctx, { session, user: full }, true);
    await record("auth.sign_in", { userId: user.id, email: user.email }, { method, terminal: terminal.name });
  };

  return {
    id: "heyyerp-shopfloor",
    schema: {
      shopPhone: {
        fields: {
          userId: { type: "string", required: true, unique: true },
          phone: { type: "string", required: true, unique: true },
        },
      },
      otp: {
        fields: {
          phone: { type: "string", required: true, unique: true },
          hash: { type: "string", required: false },
          expiresAt: { type: "date", required: true },
          tries: { type: "number", required: true },
          sentAt: { type: "date", required: true },
          windowStart: { type: "date", required: true },
          sent: { type: "number", required: true },
        },
      },
      terminal: {
        fields: {
          name: { type: "string", required: true },
          keyHash: { type: "string", required: true, unique: true },
          active: { type: "boolean", required: true },
          createdAt: { type: "date", required: true },
        },
      },
      pin: {
        fields: {
          userId: { type: "string", required: true, unique: true },
          hash: { type: "string", required: true },
          createdAt: { type: "date", required: true },
        },
      },
    },
    endpoints: {
      enrollTerminal: createAuthEndpoint("/terminal/enroll", { method: "POST", body: z.object({ key: z.string().min(20).max(100) }) },
        async (ctx) => {
          const terminal = await ctx.context.adapter.findOne<{ id: string; name: string; active: boolean }>({
            model: "terminal", where: [{ field: "keyHash", value: keyHash(ctx.body.key) }],
          });
          if (!terminal?.active) throw new APIError("FORBIDDEN", { code: "TERMINAL_NOT_REGISTERED", message: "This terminal key is not registered" });
          await ctx.setSignedCookie(COOKIE, terminal.id, ctx.context.secret, {
            httpOnly: true, sameSite: "lax", path: "/", maxAge: 31_536_000,
            secure: process.env.NODE_ENV === "production",
          });
          return ctx.json({ terminal: terminal.name });
        }),

      setPin: createAuthEndpoint("/pin/set", { method: "POST", use: [sessionMiddleware], body: z.object({ pin: z.string(), password: z.string().max(128) }) },
        async (ctx) => {
          const user = ctx.context.session.user as { id: string; email: string; twoFactorEnabled?: boolean };
          const role = await roleOf(user.id);
          if (user.twoFactorEnabled || !role || NEVER_BY_PIN.includes(role)) {
            throw new APIError("FORBIDDEN", { code: "PIN_NOT_ALLOWED", message: "A PIN is not allowed for this account" });
          }
          const found = await ctx.context.internalAdapter.findUserByEmail(user.email, { includeAccounts: true });
          const stored = found?.accounts.find((a) => a.providerId === "credential")?.password;
          if (!stored || !(await verifyPassword({ hash: stored, password: ctx.body.password }))) {
            throw new APIError("UNAUTHORIZED", { code: "INVALID_PASSWORD", message: "The password is not right" });
          }
          if (weakPin(ctx.body.pin)) {
            throw new APIError("BAD_REQUEST", { code: "WEAK_PIN", message: "Use six digits that are not repeated or in a row" });
          }
          await ctx.context.adapter.deleteMany({ model: "pin", where: [{ field: "userId", value: user.id }] });
          await ctx.context.adapter.create({ model: "pin", data: { userId: user.id, hash: await hashPassword(ctx.body.pin), createdAt: new Date() } });
          await record("auth.pin_set", { userId: user.id, email: user.email });
          return ctx.json({ set: true });
        }),

      removePin: createAuthEndpoint("/pin/remove", { method: "POST", use: [sessionMiddleware] }, async (ctx) => {
        const user = ctx.context.session.user;
        await ctx.context.adapter.deleteMany({ model: "pin", where: [{ field: "userId", value: user.id }] });
        await record("auth.pin_removed", { userId: user.id, email: user.email });
        return ctx.json({ removed: true });
      }),

      sendOtp: createAuthEndpoint("/otp/send", { method: "POST", body: z.object({ phone: z.string().max(20) }) },
        async (ctx) => {
          await requireTerminal(ctx);
          if (!smsReady()) throw new APIError("SERVICE_UNAVAILABLE", { code: "SMS_NOT_SET_UP", message: "Sign-in codes by SMS are not set up" });
          const phone = normalPhone(ctx.body.phone);
          if (!phone) throw new APIError("BAD_REQUEST", { code: "INVALID_PHONE", message: "Give the mobile number" });
          // One statement, so parallel requests cannot get past the limits. No row back: too soon.
          const slot = await pool.query(
            `INSERT INTO auth."otp" (id, phone, hash, "expiresAt", tries, "sentAt", "windowStart", sent)
             VALUES (gen_random_uuid()::text, $1, NULL, now(), 0, now(), now(), 1)
             ON CONFLICT (phone) DO UPDATE SET hash = NULL, tries = 0, "sentAt" = now(),
               "windowStart" = CASE WHEN auth."otp"."windowStart" < now() - interval '1 hour' THEN now() ELSE auth."otp"."windowStart" END,
               sent = CASE WHEN auth."otp"."windowStart" < now() - interval '1 hour' THEN 1 ELSE auth."otp".sent + 1 END
             WHERE auth."otp"."sentAt" < now() - interval '1 minute'
               AND (auth."otp".sent < $2 OR auth."otp"."windowStart" < now() - interval '1 hour')
             RETURNING phone`, [phone, OTP_PER_HOUR]);
          if (!slot.rowCount) throw new APIError("TOO_MANY_REQUESTS", { code: "WAIT_FOR_CODE", message: "Wait before asking for another code" });
          const user = await userOfPhone(phone);
          if (user) {
            const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
            await pool.query(`UPDATE auth."otp" SET hash = $2, "expiresAt" = now() + make_interval(mins => $3) WHERE phone = $1`,
              [phone, await hashPassword(code), OTP_MINUTES]);
            await sendSms(phone, `Your heyyERP sign-in code is ${code}. It works for ${OTP_MINUTES} minutes. Do not share it.`)
              .catch((error) => console.error("[auth] the sign-in code could not be sent:", (error as Error).message));
          }
          return ctx.json({ sent: true });
        }),

      verifyOtp: createAuthEndpoint("/otp/verify", { method: "POST", body: z.object({ phone: z.string().max(20), code: z.string().max(12) }) },
        async (ctx) => {
          const terminal = await requireTerminal(ctx);
          const phone = normalPhone(ctx.body.phone) ?? "";
          const wrong = new APIError("UNAUTHORIZED", { code: "INVALID_CODE", message: "The code is not right or has expired" });
          // Count the try first, in the same statement that hands out the hash.
          const held = await pool.query(
            `UPDATE auth."otp" SET tries = tries + 1 WHERE phone = $1 AND hash IS NOT NULL AND "expiresAt" > now() AND tries < $2 RETURNING hash`,
            [phone, OTP_TRIES]);
          const hash = held.rows[0]?.hash as string | undefined;
          if (!hash || !(await verifyPassword({ hash, password: ctx.body.code }))) {
            await record("auth.sign_in_failed", { email: null }, { reason: "code", method: "otp", terminal: terminal.name });
            throw wrong;
          }
          // Spend it: of two requests with the right code, only one gets this row.
          const spent = await pool.query(`UPDATE auth."otp" SET hash = NULL WHERE phone = $1 AND hash = $2 RETURNING phone`, [phone, hash]);
          const user = spent.rowCount ? await userOfPhone(phone) : null;
          if (!user) throw wrong;
          await startShift(ctx, user, "otp", terminal);
          return ctx.json({ signedIn: true });
        }),

      signInPin: createAuthEndpoint("/pin/sign-in", { method: "POST", body: z.object({ email: z.string().max(254), pin: z.string().max(12) }) },
        async (ctx) => {
          const terminal = await requireTerminal(ctx);
          const email = ctx.body.email.trim().toLowerCase();
          const key = `pin:${email}`;
          if (!(await guard.attempt(key))) {
            await record("auth.sign_in_failed", { email }, { reason: "locked", method: "pin" });
            throw new APIError("FORBIDDEN", { code: "ACCOUNT_LOCKED", message: `Too many wrong PINs. Try again in ${LOCK_MINUTES} minutes.` });
          }
          const found = await ctx.context.internalAdapter.findUserByEmail(email);
          const user = found?.user as { id: string; email: string; emailVerified: boolean; twoFactorEnabled?: boolean } | undefined;
          const saved = user ? await ctx.context.adapter.findOne<{ hash: string }>({ model: "pin", where: [{ field: "userId", value: user.id }] }) : null;
          const right = await verifyPassword({ hash: saved?.hash ?? (await decoy), password: ctx.body.pin });
          const role = user ? await roleOf(user.id) : undefined;
          if (!right || !user || !saved || !user.emailVerified || user.twoFactorEnabled || !role || NEVER_BY_PIN.includes(role)) {
            await record("auth.sign_in_failed", { email }, { reason: "pin", method: "pin", terminal: terminal.name });
            if (await guard.failed(key)) await record("auth.locked", { email }, { method: "pin", minutes: LOCK_MINUTES });
            throw new APIError("UNAUTHORIZED", { code: "INVALID_PIN", message: "The e-mail or PIN is not right" });
          }
          await guard.clear(key);
          await startShift(ctx, found!.user, "pin", terminal);
          return ctx.json({ signedIn: true });
        }),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => NOT_FOR_PIN.some((p) => (ctx.path ?? "").startsWith(p)),
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);
            if (SHIFT_METHODS.includes((current?.session as { method?: string } | undefined)?.method ?? "")) {
              throw new APIError("FORBIDDEN", { code: "SIGN_IN_WITH_PASSWORD", message: "Sign in with your password to change your account" });
            }
          }),
        },
      ],
      after: [
        {
          // The ERP API asks this on every request, so it is where idle time is measured.
          matcher: (ctx) => ctx.path === "/get-session",
          handler: createAuthMiddleware(async (ctx) => {
            const found = ctx.context.returned as { session?: { token: string; method?: string; createdAt: Date; terminalId?: string } } | null;
            const session = found?.session;
            if (!SHIFT_METHODS.includes(session?.method ?? "") || !session) return;
            const terminal = session.terminalId ? await ctx.context.adapter.findOne<{ active: boolean }>({
              model: "terminal", where: [{ field: "id", value: session.terminalId }],
            }) : null;
            if (!terminal?.active || Date.now() - new Date(session.createdAt).getTime() > PIN_SHIFT_HOURS * 3_600_000) {
              await ctx.context.internalAdapter.deleteSession(session.token);
              return ctx.json(null);
            }
            await ctx.context.internalAdapter.updateSession(session.token, {
              expiresAt: new Date(Date.now() + PIN_IDLE_MINUTES * 60_000),
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
