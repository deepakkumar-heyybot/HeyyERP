import { createAuthClient } from "better-auth/react";
import { organizationClient, twoFactorClient } from "better-auth/client/plugins";

import { AUTH_URL } from "../api/config";

export { AUTH_URL };

export const authClient = createAuthClient({
  baseURL: AUTH_URL,
  plugins: [organizationClient(), twoFactorClient()],
  // Same cookie policy as the ERP API client; fetch is looked up at call time (FE-P0-007).
  fetchOptions: { credentials: "include", customFetchImpl: (input, init) => globalThis.fetch(input, init) },
});

/** Better Auth answers with `{ error: { message, status } }`; make that a readable sentence. */
export function authMessage(error: { message?: string; status?: number } | null | undefined, fallback: string): string {
  if (!error) return fallback;
  if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
  return error.message || fallback;
}
