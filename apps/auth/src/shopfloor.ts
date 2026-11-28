// Shop-floor sign-in (BRD FR-ADM-07, 9.4): a short PIN, only on computers an administrator has
// registered, signed out after ten minutes without use.
//
// A terminal is a secret the administrator is shown once; entering it on a computer leaves a signed,
// http-only cookie. A person sets a six-digit PIN while signed in, with their password. People who
// use a second factor, and Administrator, MD and Accounts, can never use a PIN, and the ERP API
// refuses a PIN session for any role that needs a second factor. Wrong PINs lock like wrong
// passwords. A PIN session is not refreshed by Better Auth: each use moves its end ten minutes on
// (on the server), and it ends for good after one shift. Such a session cannot change passwords,
// the second factor or the account.
import { createHash, randomBytes } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx, sessionMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { Pool } from "pg";
import { z } from "zod";
import { type auditor, erpRole } from "./audit.js";
import { LOCK_MINUTES, lockout } from "./guard.js";
import { hashPassword, verifyPassword } from "./password.js";

export const PIN_IDLE_MINUTES = Number(process.env.PIN_IDLE_MINUTES ?? 10);
export const PIN_SHIFT_HOURS = Number(process.env.PIN_SHIFT_HOURS ?? 12);
const NEVER_BY_PIN = ["ADMIN", "MD", "ACCOUNTS"];
const COOKIE = "heyyerp.terminal";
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

  return {
    id: "heyyerp-shopfloor",
    schema: {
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

      signInPin: createAuthEndpoint("/pin/sign-in", { method: "POST", body: z.object({ email: z.string().max(254), pin: z.string().max(12) }) },
        async (ctx) => {
          const terminalId = await ctx.getSignedCookie(COOKIE, ctx.context.secret);
          const terminal = terminalId ? await ctx.context.adapter.findOne<{ id: string; name: string; active: boolean }>({
            model: "terminal", where: [{ field: "id", value: terminalId }],
          }) : null;
          if (!terminal?.active) throw new APIError("FORBIDDEN", { code: "TERMINAL_NOT_REGISTERED", message: "PIN sign-in works only on a registered shop-floor terminal" });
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
          const session = await ctx.context.internalAdapter.createSession(user.id, true, {
            method: "pin", terminalId: terminal.id, expiresAt: new Date(Date.now() + PIN_IDLE_MINUTES * 60_000),
          }, true);
          await setSessionCookie(ctx, { session, user: found!.user }, true);
          await record("auth.sign_in", { userId: user.id, email }, { method: "pin", terminal: terminal.name });
          return ctx.json({ signedIn: true });
        }),
    },
    hooks: {
      before: [
        {
          matcher: (ctx) => NOT_FOR_PIN.some((p) => (ctx.path ?? "").startsWith(p)),
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);
            if ((current?.session as { method?: string } | undefined)?.method === "pin") {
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
            if (session?.method !== "pin") return;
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
