/**
 * The two service origins the browser talks to, checked once at start-up (FE-P0-007).
 *
 * Convention: VITE_API_URL and VITE_AUTH_URL are bare origins such as `https://api.example.com`.
 * The version prefix `/api/v1` and Better Auth's `/api/auth` are added by the code, never by the
 * environment. A trailing slash or an accidental prefix in the value is removed so a request can
 * never be sent to `/api/v1/api/v1/...`.
 *
 * In a production build a missing value is a configuration error, not a silent fallback to
 * localhost: the app shows what is wrong instead of sending cookies to the wrong place.
 */

export const API_PREFIX = "/api/v1";
export const AUTH_PREFIX = "/api/auth";

export type OriginResult = { origin: string; error: string | null };

const LOCAL_DEFAULTS = { api: "http://localhost:8000", auth: "http://localhost:3001" } as const;

/** Normalise one configured origin. `name` is the variable, used in the error message. */
export function normalizeOrigin(raw: string | undefined, name: string, fallback: string | null): OriginResult {
  const value = (raw ?? "").trim();
  if (!value) {
    if (fallback) return { origin: fallback, error: null };
    return { origin: "", error: `${name} is not set. Set it to the service origin, for example https://erp-api.example.com.` };
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { origin: "", error: `${name} is not a valid URL: "${value}".` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { origin: "", error: `${name} must start with http:// or https:// (got "${value}").` };
  }
  if (url.search || url.hash) {
    return { origin: "", error: `${name} must not contain a query string or #fragment.` };
  }
  // Drop trailing slashes and a prefix someone added by hand; keep any deliberate sub-path.
  let path = url.pathname.replace(/\/+$/, "");
  for (const prefix of [API_PREFIX, AUTH_PREFIX]) {
    if (path.endsWith(prefix)) path = path.slice(0, -prefix.length);
  }
  return { origin: `${url.protocol}//${url.host}${path}`, error: null };
}

type Env = { VITE_API_URL?: string; VITE_AUTH_URL?: string; PROD?: boolean; MODE?: string };

export function resolveConfig(env: Env) {
  const prod = !!env.PROD;
  const api = normalizeOrigin(env.VITE_API_URL, "VITE_API_URL", prod ? null : LOCAL_DEFAULTS.api);
  const auth = normalizeOrigin(env.VITE_AUTH_URL, "VITE_AUTH_URL", prod ? null : LOCAL_DEFAULTS.auth);
  const errors = [api.error, auth.error].filter((e): e is string => !!e);
  return { apiOrigin: api.origin, authOrigin: auth.origin, errors };
}

const env = import.meta.env as unknown as Env;
export const CONFIG = resolveConfig(env);
export const API_URL = CONFIG.apiOrigin;
export const AUTH_URL = CONFIG.authOrigin;

/**
 * The one way to build an ERP API URL. `path` is either an OpenAPI path that already starts with
 * `/api/v1`, or a short spec path such as `/procurement/indents`; both give the same URL.
 */
export function apiUrl(path: string, origin: string = API_URL): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  const full = p === API_PREFIX || p.startsWith(`${API_PREFIX}/`) || p.startsWith(`${API_PREFIX}?`) ? p : `${API_PREFIX}${p}`;
  return `${origin}${full}`;
}
