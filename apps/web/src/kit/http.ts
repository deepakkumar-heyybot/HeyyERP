import { ApiError, apiUrl, notifyUnauthorized, toApiError } from "../api/client";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Fill `{name}` placeholders in an API path. */
export function fillPath(path: string, params: Record<string, string | undefined>): string {
  return path.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = params[k];
    if (!v) throw new Error(`Missing path parameter ${k}`);
    return encodeURIComponent(v);
  });
}

export function toQuery(query?: Record<string, unknown>): string {
  if (!query) return "";
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, String(x)));
    else qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : "";
}

/**
 * Untyped call for the generic screens (the typed `api` client is used by hand-written pages).
 * Paths are written as in the API spec, without the /api/v1 prefix: "/procurement/indents/{indent_id}".
 * A path that already carries the prefix is accepted too; `apiUrl` adds it exactly once.
 */
export async function call<T = unknown>(
  method: Method,
  path: string,
  opts: { params?: Record<string, string | undefined>; query?: Record<string, unknown>; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<T> {
  const url = `${apiUrl(fillPath(path, opts.params ?? {}))}${toQuery(opts.query)}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      credentials: "include",
      signal: opts.signal,
      headers: { ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}), ...opts.headers },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch (error) {
    if (opts.signal?.aborted) throw error;
    throw new ApiError(0, "Cannot reach the ERP server. Check your connection and try again.", null);
  }
  if (response.status === 401) notifyUnauthorized();
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  const body = text ? safeJson(text) : undefined;
  if (!response.ok) throw await toApiError(response, body);
  return body as T;
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

/** A list endpoint may answer with a page object or a bare array; give back rows and total. */
export function rowsOf<T = Record<string, unknown>>(data: unknown): { rows: T[]; total: number | null } {
  if (Array.isArray(data)) return { rows: data as T[], total: null };
  if (data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items)) {
    const d = data as { items: T[]; total?: number };
    return { rows: d.items, total: typeof d.total === "number" ? d.total : null };
  }
  return { rows: [], total: null };
}
