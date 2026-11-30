import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { authClient } from "../auth/auth-client";
import { useDiscardAllDrafts } from "./drafts";
import { clearTransientState } from "./transient";

/** What Better Auth's signOut gives back: `{ error }` on a refusal, otherwise data. */
type AuthResult = { error?: { message?: string; status?: number } | null } | null | undefined;

export type SignOutOutcome = { ok: true } | { ok: false; message: string };

export const SIGN_OUT_RETRY =
  "You are still signed in on the server. Check your connection and press Sign out again. " +
  "If it keeps failing, close this browser window on a shared computer.";

/**
 * The single sign-out flow (FE-P0-001). Local ERP data is removed only after the server has
 * confirmed the session is over; a refusal or a network failure is reported, never hidden.
 * `replace` (not `assign`) keeps the signed-in page out of the Back history.
 */
export async function performSignOut(deps: {
  signOut: () => Promise<AuthResult | unknown>;
  clearCache: () => void;
  redirect: (to: string) => void;
}): Promise<SignOutOutcome> {
  let result: AuthResult;
  try {
    result = (await deps.signOut()) as AuthResult;
  } catch {
    return { ok: false, message: `Sign-out did not reach the server. ${SIGN_OUT_RETRY}` };
  }
  const error = result && typeof result === "object" ? result.error : null;
  if (error) {
    const reason = error.status === 429 ? "Too many attempts; wait a minute." : error.message || `error ${error.status ?? "unknown"}`;
    return { ok: false, message: `Sign-out was refused (${reason}). ${SIGN_OUT_RETRY}` };
  }
  deps.clearCache();
  clearTransientState();
  deps.redirect("/sign-in?signed_out=1");
  return { ok: true };
}

/** Hook for any sign-out button: one request at a time, with the failure kept for display. */
export function useSignOut(signOutRequest: () => Promise<unknown> = () => authClient.signOut()) {
  const qc = useQueryClient();
  const discardDrafts = useDiscardAllDrafts();
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const signOut = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError(null);
    const outcome = await performSignOut({
      signOut: signOutRequest,
      clearCache: () => { discardDrafts(); qc.clear(); },
      redirect: (to) => window.location.replace(to),
    });
    running.current = false;
    setPending(false);
    if (!outcome.ok) setError(outcome.message);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qc, discardDrafts]);
  return { signOut, pending, error, clearError: () => setError(null) };
}
