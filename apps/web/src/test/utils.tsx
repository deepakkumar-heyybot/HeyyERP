/**
 * Test helpers: a fixed session, providers, and a fetch mock that records every request.
 * Nothing here talks to a server; record ids are synthetic.
 */
import { render, type RenderResult } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { vi } from "vitest";
import { SessionContext, type Me, type Plant, type Session } from "../app/session";
import { ToastProvider } from "../components/ui";

export const ids = {
  plantA: "00000000-0000-4000-8000-00000000000a",
  plantB: "00000000-0000-4000-8000-00000000000b",
  user: "00000000-0000-4000-8000-0000000000u1".replace("u1", "01"),
};

export function plant(id: string, code: string): Plant {
  return { unit_id: id, code, name: `Plant ${code}`, gstin: null, state_code: null, active: true } as unknown as Plant;
}

export function makeMe(over: Partial<Me> = {}): Me {
  return {
    user_id: "auth-user-1", email: "qa@example.test", display_name: "QA Person", role: "ADMIN", roles: ["ADMIN"],
    permissions: [], modules: [], all_plants: false, unit_ids: [ids.plantA, ids.plantB],
    mfa_required: false, two_factor_enabled: true, access_granted: true, ...over,
  } as Me;
}

export function makeSession(over: Partial<Session> & { permissions?: string[]; modules?: string[] } = {}): Session {
  const { permissions = [], modules = [], ...rest } = over;
  const me = rest.me ?? makeMe({ permissions, modules });
  const plants = rest.plants ?? [plant(ids.plantA, "PA"), plant(ids.plantB, "PB")];
  const plantId = rest.plantId === undefined ? ids.plantA : rest.plantId;
  return {
    me,
    can: (p) => (me.permissions as string[]).includes(p),
    hasModule: (m) => (me.modules as string[]).includes(m),
    plants,
    plantId,
    plant: plants.find((p) => p.unit_id === plantId) ?? null,
    setPlantId: vi.fn(),
    scopeVersion: 0,
    signOut: vi.fn(async () => undefined),
    signOutPending: false,
    signOutError: null,
    ...rest,
  };
}

export function newQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } } });
}

export function renderWith(ui: ReactNode, opts: { session?: Session; path?: string; route?: string; client?: QueryClient } = {}): RenderResult & { client: QueryClient } {
  const client = opts.client ?? newQueryClient();
  const session = opts.session ?? makeSession();
  const tree = (node: ReactNode) => (
    <QueryClientProvider client={client}>
      <SessionContext.Provider value={session}>
        <ToastProvider>
          <MemoryRouter initialEntries={[opts.path ?? "/"]}>
            {opts.route ? <Routes><Route path={opts.route} element={node} /><Route path="*" element={<div data-testid="navigated" />} /></Routes> : node}
          </MemoryRouter>
        </ToastProvider>
      </SessionContext.Provider>
    </QueryClientProvider>
  );
  const result = render(tree(ui));
  return { ...result, client, rerender: (n: ReactNode) => result.rerender(tree(n)) } as RenderResult & { client: QueryClient };
}

export type Recorded = { method: string; url: string; path: string; query: Record<string, string | string[]>; headers: Record<string, string>; body: unknown; credentials?: RequestCredentials };
type Handler = (req: Recorded) => Response | Promise<Response> | undefined;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** Replace fetch. Handlers are tried in order; the first that returns a Response answers. */
export function mockFetch(...handlers: Handler[]) {
  const calls: Recorded[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null;
    const url = req ? req.url : String(input);
    const u = new URL(url);
    const query: Record<string, string | string[]> = {};
    u.searchParams.forEach((v, k) => { query[k] = query[k] === undefined ? v : ([] as string[]).concat(query[k] as string, v); });
    const headers: Record<string, string> = {};
    new Headers(req ? req.headers : init?.headers).forEach((v, k) => { headers[k] = v; });
    const rawBody = req ? await req.clone().text() : init?.body;
    let body: unknown = rawBody;
    if (typeof rawBody === "string" && rawBody) { try { body = JSON.parse(rawBody); } catch { body = rawBody; } }
    const rec: Recorded = { method: (req?.method ?? init?.method ?? "GET").toUpperCase(), url, path: u.pathname, query, headers, body: rawBody ? body : undefined, credentials: req?.credentials ?? init?.credentials };
    calls.push(rec);
    for (const h of handlers) {
      const r = await h(rec);
      if (r) return r;
    }
    return json({ detail: `No mock for ${rec.method} ${rec.path}` }, 599);
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn, writes: () => calls.filter((c) => c.method !== "GET") };
}

export const on = (method: string, path: string | RegExp, respond: (req: Recorded) => Response | Promise<Response>): Handler =>
  (req) => (req.method === method && (typeof path === "string" ? req.path === path : path.test(req.path)) ? respond(req) : undefined);
