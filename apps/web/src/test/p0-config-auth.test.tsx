/** FE-P0-001, FE-P0-002, FE-P0-007: service URLs, sign-out and transient data. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { apiUrl, normalizeOrigin, resolveConfig } from "../api/config";
import { api, unwrap } from "../api/client";
import { call } from "../kit/http";
import { authClient } from "../auth/auth-client";
import { performSignOut, useSignOut } from "../app/signout";
import { clearTransientState, onAuthChange } from "../app/transient";
import { json, mockFetch, newQueryClient, on } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("FE-P0-007 service origins", () => {
  it("normalises trailing slashes and a prefix added by hand", () => {
    expect(normalizeOrigin("https://erp.example.com/", "X", null).origin).toBe("https://erp.example.com");
    expect(normalizeOrigin("https://erp.example.com/api/v1/", "X", null).origin).toBe("https://erp.example.com");
    expect(normalizeOrigin("https://auth.example.com/api/auth", "X", null).origin).toBe("https://auth.example.com");
    expect(normalizeOrigin(" http://localhost:8000 ", "X", null).origin).toBe("http://localhost:8000");
    expect(normalizeOrigin("https://example.com/erp/", "X", null).origin).toBe("https://example.com/erp");
  });

  it("refuses bad values with a useful message", () => {
    expect(normalizeOrigin("erp.example.com", "VITE_API_URL", null).error).toMatch(/VITE_API_URL is not a valid URL/);
    expect(normalizeOrigin("ftp://x.example.com", "VITE_API_URL", null).error).toMatch(/http:\/\/ or https:\/\//);
    expect(normalizeOrigin("https://x.example.com/?a=1", "VITE_API_URL", null).error).toMatch(/query string/);
  });

  it("has local defaults in development but none in a production build", () => {
    expect(resolveConfig({ PROD: false })).toEqual({ apiOrigin: "http://localhost:8000", authOrigin: "http://localhost:3001", errors: [] });
    const prod = resolveConfig({ PROD: true });
    expect(prod.errors).toHaveLength(2);
    expect(prod.errors[0]).toMatch(/VITE_API_URL is not set/);
    const fixture = resolveConfig({ PROD: true, VITE_API_URL: "https://api.vrub.example/", VITE_AUTH_URL: "https://auth.vrub.example" });
    expect(fixture).toEqual({ apiOrigin: "https://api.vrub.example", authOrigin: "https://auth.vrub.example", errors: [] });
  });

  it("adds /api/v1 exactly once whichever path style is used", () => {
    expect(apiUrl("/me", "https://api.x")).toBe("https://api.x/api/v1/me");
    expect(apiUrl("/api/v1/me", "https://api.x")).toBe("https://api.x/api/v1/me");
    expect(apiUrl("/api/v1/reports/x?format=csv", "https://api.x")).toBe("https://api.x/api/v1/reports/x?format=csv");
  });

  it("typed, generic and auth calls hit the exact URLs with cookies", async () => {
    const f = mockFetch(
      on("GET", "/api/v1/me", () => json({ user_id: "u" })),
      on("GET", "/api/v1/procurement/indents", () => json({ items: [], total: 0, limit: 50, offset: 0 })),
      on("GET", "/api/auth/get-session", () => json(null)),
    );
    await unwrap(api.GET("/api/v1/me"));
    await call("GET", "/procurement/indents", { query: { status: "DRAFT", empty: "" } });
    await call("GET", "/api/v1/procurement/indents");
    await authClient.getSession();
    expect(f.calls.map((c) => c.url)).toEqual([
      "http://localhost:8000/api/v1/me",
      "http://localhost:8000/api/v1/procurement/indents?status=DRAFT",
      "http://localhost:8000/api/v1/procurement/indents",
      "http://localhost:3001/api/auth/get-session",
    ]);
    expect(f.calls.slice(0, 3).every((c) => c.credentials === "include")).toBe(true);
  });
});

describe("FE-P0-001 sign-out", () => {
  const deps = () => ({ clearCache: vi.fn(), redirect: vi.fn() });

  it("clears local state and leaves only after the server confirms", async () => {
    sessionStorage.setItem("issue-plan", "{}");
    const d = deps();
    const out = await performSignOut({ ...d, signOut: async () => ({ data: { success: true }, error: null }) });
    expect(out).toEqual({ ok: true });
    expect(d.clearCache).toHaveBeenCalledOnce();
    expect(d.redirect).toHaveBeenCalledWith("/sign-in?signed_out=1");
    expect(sessionStorage.getItem("issue-plan")).toBeNull();
  });

  it("reports a refused sign-out and keeps the session's data", async () => {
    const d = deps();
    const out = await performSignOut({ ...d, signOut: async () => ({ data: null, error: { status: 500, message: "Server error" } }) });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/refused \(Server error\).*still signed in.*Sign out again/);
    expect(d.clearCache).not.toHaveBeenCalled();
    expect(d.redirect).not.toHaveBeenCalled();
  });

  it("reports an offline sign-out without throwing", async () => {
    const d = deps();
    const out = await performSignOut({ ...d, signOut: async () => { throw new TypeError("Failed to fetch"); } });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toMatch(/did not reach the server/);
    expect(d.redirect).not.toHaveBeenCalled();
  });

  it("sends one request however often the button is pressed", async () => {
    let release: () => void = () => undefined;
    const spy = vi.fn(() => new Promise((r) => { release = () => r({ data: null, error: { status: 503, message: "down" } }); }));
    const client = newQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useSignOut(spy), { wrapper });
    act(() => { void result.current.signOut(); void result.current.signOut(); void result.current.signOut(); });
    expect(result.current.pending).toBe(true);
    await act(async () => { release(); });
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.current.error).toMatch(/refused/);
  });
});

describe("FE-P0-002 transient data", () => {
  it("removes previews left by an earlier person and in-memory state on any auth change", () => {
    sessionStorage.setItem("gstr2b", JSON.stringify({ secret: 1 }));
    sessionStorage.setItem("issue-plan", JSON.stringify({ secret: 2 }));
    sessionStorage.setItem("heyyerp.preview.x", "1");
    sessionStorage.setItem("unrelated", "keep");
    const cleared = vi.fn();
    const off = onAuthChange(cleared);
    clearTransientState();
    off();
    expect(sessionStorage.getItem("gstr2b")).toBeNull();
    expect(sessionStorage.getItem("issue-plan")).toBeNull();
    expect(sessionStorage.getItem("heyyerp.preview.x")).toBeNull();
    expect(sessionStorage.getItem("unrelated")).toBe("keep");
    expect(cleared).toHaveBeenCalledOnce();
  });
});
