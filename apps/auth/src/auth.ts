import "dotenv/config";
import { betterAuth } from "better-auth";
import { organization, twoFactor } from "better-auth/plugins";
import { PostgresDialect } from "kysely";
import { Pool } from "pg";
import { auditor } from "./audit.js";
import { ipAddressOptions } from "./client-ip.js";
import { APIError } from "better-auth/api";
import { lockout, securityPlugin, suspension } from "./guard.js";
import { sendAuthEmail } from "./mailer.js";
import { hashPassword, verifyPassword } from "./password.js";
import { shopFloorPlugin } from "./shopfloor.js";
import { isSsoPath, socialProviders } from "./sso.js";

const required = (key: string, fallback?: string) => {
  const value = process.env[key] ?? fallback;
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const authSecret = process.env.BETTER_AUTH_SECRET ??
  (process.env.NODE_ENV === "production" ? undefined : "local-only-secret-change-this-before-production-123456");

// Development switch for when no mail service is available yet (for example the DNS for the
// sending domain is not set up): new accounts are marked verified at creation and no
// verification email is attempted. It must never run in production.
const skipEmailVerification = process.env.AUTH_SKIP_EMAIL_VERIFICATION === "true";
if (skipEmailVerification && process.env.NODE_ENV === "production") {
  throw new Error("AUTH_SKIP_EMAIL_VERIFICATION must not be enabled in production");
}
if (skipEmailVerification) {
  console.warn("[auth] AUTH_SKIP_EMAIL_VERIFICATION is on: new accounts are verified without an email. Development only.");
}

export const pool = new Pool({
  connectionString: required("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/heyyerp"),
});
export const record = auditor(pool, process.env.V_RUB_ORG_SLUG ?? "v-rub-suspensions");

export const auth = betterAuth({
  appName: "heyyERP · V-Rub Suspensions",
  baseURL: required("AUTH_BASE_URL", "http://localhost:3001"),
  secret: authSecret ?? required("BETTER_AUTH_SECRET"),
  trustedOrigins: [required("WEB_BASE_URL", "http://localhost:5173")],
  database: {
    dialect: new PostgresDialect({ pool }),
    type: "postgres",
    schemaName: "auth",
  },
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    minPasswordLength: 12,
    maxPasswordLength: 128,
    password: { hash: hashPassword, verify: verifyPassword }, // Argon2id (BRD 9.4)
    onPasswordReset: async ({ user }) => {
      // Only someone who reads this mailbox gets here: the address is theirs, and any lock ends.
      await pool.query('UPDATE auth."user" SET "emailVerified" = true WHERE id = $1', [user.id]);
      await lockout(pool).clear(user.email.toLowerCase());
      await lockout(pool).clear(`pin:${user.email.toLowerCase()}`);
      await pool.query('DELETE FROM auth."pin" WHERE "userId" = $1', [user.id]); // a new PIN is set again
      await record("auth.password_reset", { userId: user.id, email: user.email }, { by: "link" });
    },
    resetPasswordTokenExpiresIn: 600,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => sendAuthEmail({
      to: user.email,
      subject: "Reset your heyyERP password",
      text: `Reset your password within 10 minutes: ${url}`,
      html: `<p>Use the link below within 10 minutes to reset your heyyERP password.</p><p><a href="${url}">Reset password</a></p>`,
    }),
  },
  emailVerification: {
    sendOnSignUp: !skipEmailVerification,
    sendOnSignIn: true,
    expiresIn: 600,
    autoSignInAfterVerification: false,
    sendVerificationEmail: async ({ user, url }) => sendAuthEmail({
      to: user.email,
      subject: "Verify your heyyERP email",
      text: `Verify your email within 10 minutes: ${url}`,
      html: `<p>Verify your email address within 10 minutes.</p><p><a href="${url}">Verify email</a></p>`,
    }),
  },
  socialProviders: socialProviders(),
  // A provider's verified address joins the account the administrator made for it.
  account: { accountLinking: { enabled: true, trustedProviders: ["microsoft", "google"] } },
  session: {
    additionalFields: {
      // How the person signed in ("password", "pin" or "sso"): the ERP API reads it.
      method: { type: "string", required: false, defaultValue: "password", input: false },
      terminalId: { type: "string", required: false, input: false },
    },
  },
  plugins: [
    organization({
      allowUserToCreateOrganization: false,
      requireEmailVerificationOnInvitation: true,
      invitationExpiresIn: 604800, // 7 days; verification and reset links stay at 10 minutes
      async sendInvitationEmail(data) {
        const url = `${required("WEB_BASE_URL", "http://localhost:5173")}/accept-invitation/${encodeURIComponent(data.id)}`;
        await sendAuthEmail({
          to: data.email,
          subject: `Invitation to join ${data.organization.name} on heyyERP`,
          text: `You have been invited to join ${data.organization.name}. Accept the invitation: ${url}`,
          html: `<p>You have been invited to join ${data.organization.name}.</p><p><a href="${url}">Accept invitation</a></p>`,
        });
      },
    }),
    twoFactor({ issuer: "heyyERP · V-Rub Suspensions", backupCodeOptions: { amount: 10, length: 10 } }),
    shopFloorPlugin(pool, record),
    // Last: its checks run after the second-factor plugin has said whether the person is in.
    securityPlugin(pool, record),
  ],
  databaseHooks: {
    ...(skipEmailVerification
      ? { user: { create: { before: async (user) => ({ data: { ...user, emailVerified: true } }) } } }
      : {}),
    session: {
      create: {
        before: async (session, context) => {
          if (await suspension(pool).isSuspended(session.userId)) {
            throw new APIError("FORBIDDEN", { code: "ACCOUNT_SUSPENDED", message: "Your access has been suspended. Ask your administrator." });
          }
          return isSsoPath(context?.path) ? { data: { ...session, method: "sso" } } : undefined;
        },
        after: async (session, context) => {
          if (!isSsoPath(context?.path)) return;
          const found = await context!.context.internalAdapter.findUserById(session.userId);
          if (found) await record("auth.sign_in", { userId: found.id, email: found.email }, { method: "sso" });
        },
      },
    },
  },
  rateLimit: {
    enabled: process.env.NODE_ENV !== "test", // the tests make many requests from one place
    window: 60,
    max: 10,
    // The ERP API checks the session on every request from one server address, so a shared
    // 10/minute limit would sign everyone out. Throttle the API itself instead (Phase 12).
    customRules: { "/get-session": false },
  },
  advanced: {
    cookiePrefix: "heyyerp",
    ipAddress: ipAddressOptions(process.env),
    useSecureCookies: process.env.NODE_ENV === "production",
    crossSubDomainCookies: { enabled: false },
  },
});

export type AuthInstance = typeof auth;
