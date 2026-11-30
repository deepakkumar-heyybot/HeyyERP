import { useEffect, useLayoutEffect, useState } from "react";
import { Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Clock, ShieldAlert } from "lucide-react";
import { api, ApiError, onUnauthorized } from "../api/client";
import { AuthLayout } from "../auth/AuthPages";
import { useDiscardAllDrafts } from "./drafts";
import { useSignOut } from "./signout";
import { clearTransientState } from "./transient";
import { ErrorAlert, Spinner } from "../components/ui";
import { isRecoverableRefreshError, SessionProvider, useMeQuery } from "./session";

const accessScopes = new WeakMap<QueryClient, string>();

/** Every signed-in page sits behind this: it asks the API who the person is before showing anything. */
export function AccessGate() {
  const me = useMeQuery();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const discardDrafts = useDiscardAllDrafts();
  const profile = me.data;
  const scope = profile?.access_granted && (!me.error || isRecoverableRefreshError(me.error))
    ? JSON.stringify([profile.user_id, profile.role, profile.all_plants, [...profile.unit_ids].sort(),
      [...profile.modules].sort(), [...profile.permissions].sort()])
    : null;
  const [readyScope, setReadyScope] = useState(() => accessScopes.get(qc));

  useLayoutEffect(() => {
    if (me.isPending) return;
    const old = accessScopes.get(qc);
    if (old && old !== scope) {
      // Protected query keys express request parameters. Some URLs have a different meaning for each viewer.
      qc.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== "me" });
      qc.getMutationCache().clear();
      clearTransientState();
    }
    if (scope) accessScopes.set(qc, scope);
    else accessScopes.delete(qc);
    setReadyScope(scope ?? undefined);
  }, [me.isPending, qc, scope]);
  const next = encodeURIComponent(location.pathname + location.search + location.hash);

  useEffect(() => onUnauthorized(() => {
    discardDrafts();
    qc.clear();
    clearTransientState();
    navigate(`/sign-in?expired=1&next=${next}`, { replace: true });
  }), [navigate, next, qc, discardDrafts]);

  if (me.isPending) {
    return <div className="center-screen"><Spinner label="Checking your access" /></div>;
  }
  if (me.error && (!me.data || !isRecoverableRefreshError(me.error))) {
    const err = me.error;
    if (err instanceof ApiError && err.status === 401) {
      return <Navigate to={`/sign-in?next=${next}`} replace />;
    }
    if (err instanceof ApiError && err.status === 403) return <NoAccess detail={err.message} />;
    return (
      <div className="center-screen">
        <div style={{ width: "min(480px, 100%)" }} className="stack">
          <ErrorAlert error={err} title="heyyERP is not reachable" onRetry={() => void me.refetch()} />
        </div>
      </div>
    );
  }
  if (!me.data?.access_granted) return <Navigate to={`/setup-2fa?next=${next}`} replace />;
  if (readyScope !== scope) return <div className="center-screen"><Spinner label="Updating your access" /></div>;
  return (
    <SessionProvider key={me.data.user_id} me={me.data}>
      {me.error && <aside className="refresh-notice">
        <ErrorAlert error={me.error} title="Could not refresh your access. Retry to check for changes."
          onRetry={() => void me.refetch()} />
      </aside>}
      <Outlet />
    </SessionProvider>
  );
}

/** Signed in but no ERP profile, not in the V-Rub organisation, or deactivated. */
export function NoAccess({ detail }: { detail?: string }) {
  const me = useQuery({
    queryKey: ["me", "no-access"],
    queryFn: async () => {
      const { response, error } = await api.GET("/api/v1/me");
      return response.ok ? null : ((error as unknown as { detail?: string } | undefined)?.detail ?? null);
    },
    enabled: !detail,
    retry: false,
  });
  const signOut = useSignOut();
  const reason = detail ?? me.data ?? undefined;
  const deactivated = reason && /deactivat|inactive/i.test(reason);
  return (
    <AuthLayout>
      <div className="row" style={{ gap: 12 }}>
        {deactivated ? <ShieldAlert size={28} color="var(--bad)" aria-hidden="true" /> : <Clock size={28} color="var(--warn)" aria-hidden="true" />}
        <h1>{deactivated ? "Your access is switched off" : "Waiting for access"}</h1>
      </div>
      <p style={{ margin: 0 }}>
        {deactivated
          ? "An administrator has deactivated your heyyERP account. Contact them if you think this is a mistake."
          : "Your account is signed in. Ask an administrator to check your organisation membership, ERP role and plant assignments."}
      </p>
      {reason && <p className="muted small" style={{ margin: 0 }}>Reason from the server: {reason}</p>}
      {signOut.error && <div className="alert alert-error" role="alert"><div className="alert-body">{signOut.error}</div></div>}
      <button className="btn btn-lg" disabled={signOut.pending} aria-busy={signOut.pending || undefined} onClick={() => void signOut.signOut()}>
        {signOut.pending ? "Signing out…" : "Sign out"}
      </button>
    </AuthLayout>
  );
}
