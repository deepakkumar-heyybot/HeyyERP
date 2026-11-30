import { useLocation } from "react-router-dom";
import { landingPath } from "../app/routeAccess";
import { useCanOpen, useSession } from "../app/session";

export function useListOrigin() {
  const { pathname, search, hash } = useLocation();
  const { plantId, scopeVersion, me } = useSession();
  return { listOrigin: { pathname, search, hash, plantId, scopeVersion, userId: me.user_id } };
}

/** Carry only a same-session, permitted return point through document navigation. */
export function useListReturnState() {
  const state = useLocation().state as Partial<ReturnType<typeof useListOrigin>> | null;
  const { plantId, scopeVersion, me } = useSession();
  const canOpen = useCanOpen();
  const from = state?.listOrigin;
  if (!from || from.plantId !== plantId || from.scopeVersion !== scopeVersion || from.userId !== me.user_id ||
    typeof from.pathname !== "string" || /[\\?#]/.test(from.pathname) || typeof from.search !== "string" || typeof from.hash !== "string" ||
    (from.search && (!from.search.startsWith("?") || from.search.includes("#"))) ||
    (from.hash && !from.hash.startsWith("#")) || !canOpen(from.pathname)) return undefined;
  return { listOrigin: from };
}

export function useReturnToList() {
  const from = useListReturnState()?.listOrigin;
  return (target: string) => {
    if (!from || target.includes("?") || target.includes("#") ||
      from.pathname.replace(/\/$/, "").toLowerCase() !== target.replace(/\/$/, "").toLowerCase()) return target;
    return from.pathname + from.search + from.hash;
  };
}

/** Direct visits still have a useful return destination for permission-only forms. */
export function useGuardedReturn(target: string) {
  const { me, hasModule, can } = useSession();
  const canOpen = useCanOpen();
  const restore = useReturnToList();
  return canOpen(target) ? restore(target) : landingPath(me.role, hasModule, can);
}
