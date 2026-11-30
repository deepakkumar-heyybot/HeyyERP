/**
 * Every sidebar entry a role can see opens a working page for that role: no "Page not found",
 * no access-denied card and no "coming soon" placeholder. Mocked API; read-only.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import { ToastProvider } from "../components/ui";
import { visibleNav } from "../app/nav";
import { brdSession, roleFixtures } from "./role-fixtures";
import { ids, json, mockFetch, newQueryClient, plant } from "./utils";

const page = (items: unknown[] = []) => ({ items, total: items.length, limit: 50, offset: 0 });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const cases = roleFixtures.flatMap(({ role }) => {
  const me = brdSession(role);
  return visibleNav(me.role, (m) => (me.modules as string[]).includes(m), (p) => (me.permissions as string[]).includes(p))
    .flatMap((section) => section.items).map((item) => ({ role, to: item.to, label: item.label }));
});

describe("sidebar sweep", () => {
  it("covers every role", () => {
    expect(new Set(cases.map((c) => c.role)).size).toBe(roleFixtures.length);
    expect(cases.length).toBeGreaterThan(80);
  });

  it.each(cases)("$role › $label ($to) opens a working page", async ({ role, to }) => {
    const me = brdSession(role);
    const http = mockFetch((req) => {
      if (req.path === "/api/v1/me") return json(me);
      if (req.path === "/api/v1/org/units") return json(page([plant(ids.plantA, "PA"), plant(ids.plantB, "PB")]));
      if (req.method !== "GET") return json({ detail: "Unexpected write" }, 500);
      if (req.path.endsWith("/count")) return json({ pending: 0, unread: 0, overdue: 0 });
      if (req.path === "/api/v1/hr/me") return json({ employee_id: ids.user, full_name: "Fixture User", direct_reports: 0 });
      if (req.path === "/api/v1/maintenance/reliability") return json({ unit_id: ids.plantA, machines: [] });
      if (req.path.startsWith("/api/auth/")) return json(null);
      if (/\/(queue|late-lines|wip|reorder|expiring|settings|catalog|pending|roles|uom|reports|notifications|over-limit|moulds-over-limit|due)$/.test(req.path)) return json([]);
      return json(page());
    });
    render(<QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={[to]}><ToastProvider><App /></ToastProvider></MemoryRouter>
    </QueryClientProvider>);
    await screen.findByRole("navigation", { name: "Main" });
    await waitFor(() => expect(document.querySelector("main h1, main h2, main h3")).not.toBeNull(), { timeout: 4000 });
    const main = document.querySelector("main")!;
    expect(main.textContent).not.toMatch(/Page not found|Your role doesn't include this area|Your role can't do this|Coming soon/);
    expect(http.writes()).toEqual([]);
  });
});
