// Account lockout (BRD 9.4: after five failed sign-ins) and the sign-in audit trail.
//
// Every password attempt is counted before it is checked, in one atomic statement, so parallel
// guesses cannot slip past the limit; a successful sign-in clears the count. A locked address is
// refused even with the right password until the lock runs out or the password is reset. Addresses
// that have no account are counted the same way, so the answer does not reveal which exist.
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import type { Pool } from "pg";
import type { auditor } from "./audit.js";
import { hashPassword, isArgon2 } from "./password.js";

export const MAX_FAILURES = Number(process.env.AUTH_LOCKOUT_FAILURES ?? 5);
export const LOCK_MINUTES = Number(process.env.AUTH_LOCKOUT_MINUTES ?? 15);

const SECOND_STEP = new Set(["/two-factor/verify-totp", "/two-factor/verify-backup-code", "/two-factor/verify-otp"]);
const address = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function lockout(pool: Pool) {
  const table = 'auth."loginGuard"';
  return {
    /** Count this attempt; returns false when the address is locked. */
    async attempt(key: string): Promise<boolean> {
      const result = await pool.query(
        `INSERT INTO ${table} (id, key, failures) VALUES (gen_random_uuid()::text, $1, 1)
         ON CONFLICT (key) DO UPDATE SET
           failures = CASE WHEN ${table}."lockedUntil" <= now() THEN 1 ELSE ${table}.failures + 1 END,
           "lockedUntil" = CASE WHEN ${table}."lockedUntil" <= now() THEN NULL ELSE ${table}."lockedUntil" END
         RETURNING failures, ("lockedUntil" > now()) AS locked`,
        [key],
      );
      const row = result.rows[0] as { failures: number; locked: boolean | null };
      return !row.locked && row.failures <= MAX_FAILURES;
    },
    /** The attempt was wrong; lock if that was the last one allowed. Returns true if it locked. */
    async failed(key: string): Promise<boolean> {
      const result = await pool.query(
        `UPDATE ${table} SET "lockedUntil" = now() + make_interval(mins => $3)
          WHERE key = $1 AND failures >= $2 AND "lockedUntil" IS NULL RETURNING key`,
        [key, MAX_FAILURES, LOCK_MINUTES],
      );
      return (result.rowCount ?? 0) > 0;
    },
    async clear(key: string): Promise<void> {
      await pool.query(`DELETE FROM ${table} WHERE key = $1`, [key]);
    },
  };
}

// A suspended person cannot sign in by any route. The mark lives in the same table as the lock
// (its own key, locked "forever") so no new table is needed; the ERP API holds the real status.
export function suspension(pool: Pool) {
  const key = (userId: string) => `suspended:${userId}`;
  return {
    async suspend(userId: string): Promise<void> {
      await pool.query(
        `INSERT INTO auth."loginGuard" (id, key, failures, "lockedUntil") VALUES (gen_random_uuid()::text, $1, 0, 'infinity')
         ON CONFLICT (key) DO UPDATE SET "lockedUntil" = 'infinity'`, [key(userId)]);
    },
    async resume(userId: string): Promise<void> {
      await pool.query(`DELETE FROM auth."loginGuard" WHERE key = $1`, [key(userId)]);
    },
    async isSuspended(userId: string): Promise<boolean> {
      const found = await pool.query(`SELECT 1 FROM auth."loginGuard" WHERE key = $1 AND "lockedUntil" > now()`, [key(userId)]);
      return (found.rowCount ?? 0) > 0;
    },
  };
}

export function securityPlugin(pool: Pool, record: ReturnType<typeof auditor>) {
  const guard = lockout(pool);
  return {
    id: "heyyerp-security",
    schema: {
      loginGuard: {
        fields: {
          key: { type: "string", required: true, unique: true },
          failures: { type: "number", required: true },
          lockedUntil: { type: "date", required: false },
        },
      },
    },
    hooks: {
      before: [
        {
          // Addresses under this domain stand for a worker's mobile number; only the
          // administrator's route makes them.
          matcher: (ctx) => ctx.path === "/sign-up/email" || ctx.path === "/change-email",
          handler: createAuthMiddleware(async (ctx) => {
            if (address(ctx.body?.email ?? ctx.body?.newEmail).endsWith("@no-email.invalid")) {
              throw new APIError("BAD_REQUEST", { code: "RESERVED_ADDRESS", message: "That e-mail address cannot be used" });
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const email = address(ctx.body?.email);
            if (!(await guard.attempt(email))) {
              await record("auth.sign_in_failed", { email }, { reason: "locked" });
              throw new APIError("FORBIDDEN", {
                code: "ACCOUNT_LOCKED",
                message: `Too many failed sign-ins. Try again in ${LOCK_MINUTES} minutes, or reset your password.`,
              });
            }
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            const current = await getSessionFromCtx(ctx);
            if (current) await record("auth.sign_out", { userId: current.user.id, email: current.user.email });
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            const email = address(ctx.body?.email);
            const returned = ctx.context.returned;
            if (returned instanceof APIError) {
              if (returned.statusCode === 401) {
                await record("auth.sign_in_failed", { email }, { reason: "credentials" });
                if (await guard.failed(email)) {
                  await record("auth.locked", { email }, { minutes: LOCK_MINUTES, failures: MAX_FAILURES });
                }
              } else if (returned.statusCode !== 403 || (returned.body as { code?: string })?.code !== "ACCOUNT_LOCKED") {
                await guard.clear(email); // the password was right (for example, address not verified)
              }
              return;
            }
            await guard.clear(email);
            await upgradeHash(ctx, email, String(ctx.body?.password ?? ""));
            // With a second factor the person is not signed in yet; that is logged on verification.
            const made = ctx.context.newSession;
            if (made && !(returned as { twoFactorRedirect?: boolean } | undefined)?.twoFactorRedirect) {
              await record("auth.sign_in", { userId: made.user.id, email: made.user.email });
            }
          }),
        },
        {
          matcher: (ctx) => SECOND_STEP.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const made = ctx.context.newSession;
            if (made && !(ctx.context.returned instanceof APIError)) {
              await record("auth.sign_in", { userId: made.user.id, email: made.user.email }, { second_factor: true });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

type HookContext = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

async function upgradeHash(ctx: HookContext, email: string, password: string): Promise<void> {
  const found = await ctx.context.internalAdapter.findUserByEmail(email, { includeAccounts: true });
  const credential = found?.accounts.find((a) => a.providerId === "credential");
  if (found && credential?.password && !isArgon2(credential.password)) {
    await ctx.context.internalAdapter.updatePassword(found.user.id, await hashPassword(password));
  }
}
