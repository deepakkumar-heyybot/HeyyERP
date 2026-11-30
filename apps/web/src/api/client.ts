import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema";

export type Schemas = components["schemas"];

import { API_URL, apiUrl } from "./config";

export { API_URL, apiUrl };

/** One field problem from a 422 response. */
export type FieldError = { loc: (string | number)[]; msg: string };

/**
 * Every refusal from the ERP API, normalised. `message` is always safe to show: the backend
 * writes `detail` for people (section 6 of the backend guide), so it is shown as is.
 */
export class ApiError extends Error {
  status: number;
  requestId: string | null;
  fieldErrors: FieldError[];

  constructor(status: number, message: string, requestId: string | null, fieldErrors: FieldError[] = []) {
    super(message);
    this.status = status;
    this.requestId = requestId;
    this.fieldErrors = fieldErrors;
  }

  /** The message for one form field, matched on the last part of `loc` (e.g. "gstin"). */
  fieldMessage(field: string): string | undefined {
    return this.fieldErrors.find((e) => e.loc[e.loc.length - 1] === field)?.msg;
  }
}

const GENERIC: Record<number, string> = {
  401: "Your session has ended. Please sign in again.",
  403: "You do not have access to this.",
  404: "Not found. It may not exist, or it belongs to a plant outside your access.",
  409: "This could not be done in its current state.",
  503: "The sign-in service is not reachable. Try again in a moment.",
};

export async function toApiError(response: Response, body: unknown): Promise<ApiError> {
  const requestId = response.headers.get("X-Request-ID");
  const detail = (body as { detail?: unknown } | undefined)?.detail;
  if (Array.isArray(detail)) {
    const errors = (detail as FieldError[]).map((e) => ({ ...e, msg: String(e.msg).replace(/^Value error, /, "") }));
    const summary = errors.length === 1 ? errors[0].msg : "Some fields need attention.";
    return new ApiError(response.status, summary, requestId, errors);
  }
  const message =
    typeof detail === "string" && detail
      ? detail
      : GENERIC[response.status] ?? `Something went wrong on the server (error ${response.status}).`;
  return new ApiError(response.status, message, requestId);
}

/** Listeners told about a 401 anywhere, so the app can send the person to sign in. */
const unauthorizedListeners = new Set<() => void>();
export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

export function notifyUnauthorized(): void {
  unauthorizedListeners.forEach((l) => l());
}

const watch401: Middleware = {
  onResponse({ response }) {
    if (response.status === 401) notifyUnauthorized();
    return undefined;
  },
};

// Typed, generic and file requests share one origin, cookie policy and 401 handling (FE-P0-007).
// fetch is looked up at call time so a wrapper or test double installed later is used.
export const api = createClient<paths>({ baseUrl: API_URL, credentials: "include", fetch: (input: Request) => globalThis.fetch(input) });
api.use(watch401);

type Result<T> = { data?: T; error?: unknown; response: Response };

/** Turn an openapi-fetch result into data or a thrown ApiError. */
export async function unwrap<T>(promise: Promise<Result<T>>): Promise<T> {
  let result: Result<T>;
  try {
    result = await promise;
  } catch {
    throw new ApiError(0, "Cannot reach the ERP server. Check your connection and try again.", null);
  }
  if (result.response.ok) return result.data as T;
  throw await toApiError(result.response, result.error);
}

/* ------------------------------------------------------------------ */
/* File downloads (FE-P1-019, FE-P1-030)                                */
/* ------------------------------------------------------------------ */

const EXTENSIONS: Record<string, string> = {
  "text/csv": "csv",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "application/json": "json",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "text/plain": "txt",
};
const FORMAT_EXTENSIONS: Record<string, string> = { csv: "csv", pdf: "pdf", excel: "xlsx", xlsx: "xlsx", json: "json" };

/** The extension for a report format or a response type; Excel is always `.xlsx`. */
export function extensionFor(contentType: string | null, format?: string): string | null {
  if (format && FORMAT_EXTENSIONS[format.toLowerCase()]) return FORMAT_EXTENSIONS[format.toLowerCase()];
  const type = (contentType ?? "").split(";")[0].trim().toLowerCase();
  return EXTENSIONS[type] ?? null;
}

/** A file name that is safe to save: no folders, control characters or reserved characters. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]+/g, "_").replace(/^\.+/, "").trim();
  return cleaned.slice(0, 150) || "download";
}

/** The server's file name from Content-Disposition, when the header is readable. */
export function fileNameFromDisposition(disposition: string | null): string | null {
  if (!disposition) return null;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(disposition)?.[1];
  if (star) {
    try { return decodeURIComponent(star.trim().replace(/^"|"$/g, "")); } catch { /* fall through */ }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(disposition)?.[1];
  return plain ? plain.trim() : null;
}

/** Name to save a download under: the server's name, else the fallback with the right extension. */
export function chooseFileName(response: Response, fallbackName: string, format?: string): string {
  const server = fileNameFromDisposition(response.headers.get("Content-Disposition"));
  if (server) return safeFileName(server);
  const ext = extensionFor(response.headers.get("Content-Type"), format);
  const stem = safeFileName(fallbackName).replace(/\.[A-Za-z0-9]{1,5}$/, "");
  return ext ? `${stem}.${ext}` : safeFileName(fallbackName);
}

/** Fetch a protected file with the session cookie; failures become an ApiError like any other call. */
export async function fetchFile(path: string, fallbackName: string, format?: string): Promise<{ blob: Blob; name: string; type: string }> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), { credentials: "include" });
  } catch {
    throw new ApiError(0, "Cannot reach the ERP server. Check your connection and try again.", null);
  }
  if (response.status === 401) notifyUnauthorized();
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let body: unknown;
    try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
    throw await toApiError(response, body);
  }
  const blob = await response.blob();
  return { blob, name: chooseFileName(response, fallbackName, format), type: response.headers.get("Content-Type") ?? blob.type };
}

/** Download a file (CSV, Excel, PDF, attachment) from the API and save it. */
export async function download(path: string, fallbackName: string, format?: string): Promise<string> {
  const { blob, name } = await fetchFile(path, fallbackName, format);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  const revoke = URL.revokeObjectURL?.bind(URL);
  if (revoke) setTimeout(() => revoke(url), 1000);
  return name;
}

/** A list page as the API returns it. */
export type Page<T> = { items: T[]; total: number; limit: number; offset: number };
