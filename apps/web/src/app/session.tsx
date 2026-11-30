import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, ApiError, unwrap, type Schemas } from "../api/client";
import { ErrorAlert, Spinner } from "../components/ui";
import { useSignOut } from "./signout";
import { routeAccess } from "./routeAccess";

export type Me = Schemas["MeResponse"];
export type Plant = Schemas["UnitOut"];

export function isRecoverableRefreshError(error: unknown) {
  return !(error instanceof ApiError) || error.status === 0 || error.status >= 500;
}

export function useMeQuery() {
  return useQuery({
    queryKey: ["me"],
    queryFn: () => unwrap(api.GET("/api/v1/me")),
    retry: false,
    staleTime: 60_000,
  });
}

type Session = {
  me: Me;
  can: (permission: string) => boolean;
  hasModule: (module: string) => boolean;
  /** Plants this person may work in (active only). */
  plants: Plant[];
  /** The plant chosen in the top bar; null means "all my plants". Always one of `plants`. */
  plantId: string | null;
  plant: Plant | null;
  setPlantId: (id: string | null) => void;
  /** Goes up by one every time the plant changes, so open drafts can drop stale choices. */
  scopeVersion: number;
  signOut: () => Promise<void>;
  signOutPending: boolean;
  signOutError: string | null;
};

/** Exported for tests, which provide a fixed session without the plant request. */
export const SessionContext = createContext<Session | null>(null);
export type { Session };
/** The stored plant belongs to one person: another account in the same browser never inherits it. */
export const plantKey = (userId: string) => `heyyerp.plant.${userId}`;

function readStoredPlant(userId: string): string | null {
  try { return localStorage.getItem(plantKey(userId)); } catch { return null; }
}
function writeStoredPlant(userId: string, id: string | null) {
  try { id ? localStorage.setItem(plantKey(userId), id) : localStorage.removeItem(plantKey(userId)); } catch { /* private mode */ }
}

/**
 * The plant a person starts in (FE-P0-003): the stored choice only when it is still one of their
 * active plants, otherwise their only plant, otherwise "all my plants".
 */
export function validPlant(stored: string | null, plants: Plant[]): string | null {
  if (plants.length === 1) return plants[0].unit_id;
  if (stored && plants.some((p) => p.unit_id === stored)) return stored;
  return null;
}

export function plantScopeLabel(plants: readonly Plant[], plant: Plant | null, allPlants: boolean): string {
  if (plants.length === 0) return "No active plants available";
  if (plant) return `${plant.code} · ${plant.name}`;
  return allPlants ? "All plants" : "All my assigned plants";
}

async function loadActivePlants() {
  const items: Plant[] = [];
  const seen = new Set<string>();
  for (let offset = 0; ;) {
    const page = await unwrap(api.GET("/api/v1/org/units", {
      params: { query: { active: true, limit: 200, ...(offset ? { offset } : {}) } },
    }));
    if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total) || page.total < 0
        || (page.offset !== undefined && page.offset !== offset)) {
      throw new Error("The plant list returned an invalid page.");
    }
    for (const unit of page.items) {
      if (seen.has(unit.unit_id)) throw new Error("The plant list changed while it was loading. Try again.");
      seen.add(unit.unit_id);
      items.push(unit);
    }
    offset += page.items.length;
    if (offset >= page.total) return items;
    if (!page.items.length) throw new Error("The plant list was incomplete.");
  }
}

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const plantsQuery = useQuery({
    queryKey: ["plants", "active", me.user_id],
    queryFn: loadActivePlants,
    staleTime: 5 * 60_000,
  });

  const plants = useMemo(() => {
    const all = (plantsQuery.data ?? []).filter((unit) => unit.active);
    return me.all_plants ? all : all.filter((p) => me.unit_ids.includes(p.unit_id));
  }, [plantsQuery.data, me]);

  // Nothing that depends on the plant mounts until the stored choice has been checked against /me.
  const [choice, setChoice] = useState<{ id: string | null; version: number } | null>(null);
  useEffect(() => {
    if (!plantsQuery.data) return;
    setChoice((current) => {
      const stored = current ? current.id : readStoredPlant(me.user_id);
      const id = validPlant(stored, plants);
      if (stored !== id) writeStoredPlant(me.user_id, id);
      if (current && current.id === id) return current;
      return { id, version: (current?.version ?? 0) + (current ? 1 : 0) };
    });
  }, [plants, plantsQuery.data, me.user_id]);

  const setPlantId = useCallback((id: string | null) => {
    if (id !== null && !plants.some((item) => item.unit_id === id)) return;
    const next = validPlant(id, plants);
    writeStoredPlant(me.user_id, next);
    setChoice((c) => (c && c.id === next ? c : { id: next, version: (c?.version ?? 0) + 1 }));
  }, [plants, me.user_id]);

  const { signOut, pending: signOutPending, error: signOutError } = useSignOut();

  const value = useMemo<Session | null>(() => {
    if (!choice) return null;
    const plantId = validPlant(choice.id, plants);
    const perms = new Set(me.permissions);
    const modules = new Set(me.modules);
    return {
      me,
      can: (p) => perms.has(p),
      hasModule: (m) => modules.has(m),
      plants,
      plantId,
      plant: plants.find((p) => p.unit_id === plantId) ?? null,
      setPlantId,
      scopeVersion: choice.version + (choice.id === plantId ? 0 : 1),
      signOut,
      signOutPending,
      signOutError,
    };
  }, [me, plants, choice, setPlantId, signOut, signOutPending, signOutError]);

  if (plantsQuery.error && (!plantsQuery.data || !isRecoverableRefreshError(plantsQuery.error))) {
    return (
      <div className="center-screen">
        <div style={{ width: "min(480px, 100%)" }}>
          <ErrorAlert error={plantsQuery.error} title="Your plants could not be loaded" onRetry={() => void plantsQuery.refetch()} />
        </div>
      </div>
    );
  }
  if (!value) return <div className="center-screen"><Spinner label="Loading your plants" /></div>;
  return <SessionContext.Provider value={value}>
    {plantsQuery.error && <aside className="refresh-notice">
      <ErrorAlert error={plantsQuery.error} title="Could not refresh your plants. Showing the last available list."
        onRetry={() => void plantsQuery.refetch()} />
    </aside>}
    {children}
  </SessionContext.Provider>;
}

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}

export function useCanOpen() {
  const { me, hasModule, can } = useSession();
  return (to: string) => routeAccess(to, hasModule, can, me.role).allowed;
}

/** Render children only when the person holds the permission (convenience, not security). */
export function Can({ permission, children }: { permission: string; children: ReactNode }) {
  return useSession().can(permission) ? <>{children}</> : null;
}

export const ROLE_NAMES: Record<string, string> = {
  ADMIN: "System admin", MD: "Managing Director", PLANT_HEAD: "Plant Head", PURCHASE: "Purchase Manager",
  STORES: "Stores In-charge", QA: "Quality Head", PROD: "Production Manager", SALES: "Sales & Dispatch",
  ACCOUNTS: "Finance Controller", HR: "HR Manager", MAINT: "Maintenance Engineer", OPERATOR: "Shop-floor Operator",
};
