// Sign-in with the company's Microsoft or Google account (BRD FR-ADM-06).
//
// A provider appears only when its credentials are in the server environment. It signs in people
// the administrator has already added (no new accounts). Microsoft needs the company's own tenant
// ID, never "common"; Google can be held to the company's domain. Such a session is marked "sso":
// the ERP API does not take it as a second factor unless the company says its provider enforces one
// (SSO_SATISFIES_MFA on the API).
export function socialProviders(env: NodeJS.ProcessEnv = process.env) {
  const providers: Record<string, Record<string, unknown>> = {};
  if (env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET) {
    const tenant = env.MICROSOFT_TENANT_ID ?? "";
    if (!tenant || ["common", "organizations", "consumers"].includes(tenant.toLowerCase())) {
      throw new Error("MICROSOFT_TENANT_ID must be the company's own directory (tenant) ID");
    }
    providers.microsoft = {
      clientId: env.MICROSOFT_CLIENT_ID, clientSecret: env.MICROSOFT_CLIENT_SECRET,
      tenantId: tenant, disableSignUp: true,
    };
  }
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    providers.google = {
      clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, disableSignUp: true,
      ...(env.GOOGLE_HOSTED_DOMAIN ? { hd: env.GOOGLE_HOSTED_DOMAIN } : {}),
    };
  }
  return providers;
}

/** A session made by a provider's callback or ID token is marked, whatever else made sessions. */
export const isSsoPath = (path: string | undefined) =>
  Boolean(path && (path.startsWith("/callback/") || path === "/sign-in/social"));
