import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { MemoryRouter, useLocation, useNavigationType } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import type { Schemas } from "../api/client";
import { ToastProvider } from "../components/ui";
import { ids, json, makeMe, mockFetch, newQueryClient, plant } from "./utils";

const ALL_LINK = "/approvals?scope=all&state=APPROVED&offset=50";
const PERSONAL_ROLES = ["PURCHASE", "STORES", "QA", "PROD", "SALES", "ACCOUNTS", "HR", "MAINT"];

function ObserveLocation({ report }: { report: (search: string, action: string) => void }) {
  const { search } = useLocation();
  const action = useNavigationType();
  useLayoutEffect(() => report(search, action), [search, action, report]);
  return null;
}

function openInbox(role: string, permissions: string[] = []) {
  let me = makeMe({
    role, roles: [role], permissions, unit_ids: [ids.plantA],
    modules: role === "OPERATOR" ? ["routes", "manufacturing", "kaizen"] : ["approvals"],
  });
  const client = newQueryClient();
  let location = { search: "", action: "" };
  const http = mockFetch((req) => {
    if (req.method !== "GET") return;
    switch (req.path) {
      case "/api/v1/me": return json(me);
      case "/api/v1/org/units": return json({ items: [plant(ids.plantA, "PA")], total: 1, limit: 200, offset: 0 });
      case "/api/v1/notifications/count": return json({ unread: 0 });
      case "/api/v1/approvals/count": return json({ pending: 0, overdue: 0 });
      case "/api/v1/approvals": {
        const all = req.query.scope === "all";
        if (all && !me.permissions.includes("approval.view_all")) return json({ detail: "Requires approval.view_all" }, 403);
        const offset = Number(req.query.offset);
        const approval: Schemas["ApprovalSummary"] = {
          approval_id: all ? "00000000-0000-4000-8000-0000000002a1" : "00000000-0000-4000-8000-0000000002b1",
          document_type: "po", document_id: "00000000-0000-4000-8000-0000000002d1",
          title: all ? "All-scope approval" : "Personal approval", amount: null,
          status: "APPROVED", current_step: 1, step_label: "Purchase", step_role: "PURCHASE",
          submitted_by_name: "Fixture Submitter", submitted_at: "2026-11-18T05:00:00Z", due_at: null, overdue: false,
        };
        return json({ items: [approval], total: offset + 1, limit: 50, offset });
      }
    }
  });

  // Capture the router location when the HTTP request starts, before the mock awaits its response.
  const requestLocations: string[] = [];
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).pathname === "/api/v1/approvals") requestLocations.push(location.search);
    return http.fn(input, init);
  });

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[ALL_LINK]}>
        <ObserveLocation report={(search, action) => { location = { search, action }; }} />
        <ToastProvider><App /></ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    http, requestLocations, location: () => location,
    inboxQueries: () => http.calls.filter((req) => req.path === "/api/v1/approvals").map((req) => req.query),
    changePermissions: (permissions: string[]) => {
      me = { ...me, permissions };
      client.setQueryData(["me"], me);
    },
  };
}

const minePageOne = { scope: "mine", state: "APPROVED", limit: "50", offset: "0" };

async function expectPersonalInbox(app: ReturnType<typeof openInbox>) {
  expect(await screen.findByRole("link", { name: /Personal approval/ })).toBeVisible();
  expect(screen.getByRole("button", { name: "Waiting for me" })).toHaveClass("active");
  expect(screen.queryByRole("button", { name: "All" })).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("APPROVED");
  expect(app.location()).toEqual({ search: "?scope=mine&state=APPROVED", action: "REPLACE" });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Approvals inbox scope", () => {
  it.each(["ADMIN", "MD", "PLANT_HEAD"])("%s can open the All deep link and switch scopes", async (role) => {
    const app = openInbox(role, ["approval.view_all"]);
    expect(await screen.findByRole("link", { name: /All-scope approval/ })).toBeVisible();
    expect(screen.getByRole("button", { name: "All" })).toHaveClass("active");
    expect(app.inboxQueries()).toEqual([{ ...minePageOne, scope: "all", offset: "50" }]);

    fireEvent.click(screen.getByRole("button", { name: "Waiting for me" }));
    expect(await screen.findByRole("link", { name: /Personal approval/ })).toBeVisible();
    expect(screen.queryByRole("link", { name: /All-scope approval/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(await screen.findByRole("link", { name: /All-scope approval/ })).toBeVisible();
    expect(app.inboxQueries()).toEqual([
      { ...minePageOne, scope: "all", offset: "50" },
      minePageOne,
      { ...minePageOne, scope: "all" },
    ]);
  });

  it.each(PERSONAL_ROLES)("%s redirects a saved All view before requesting page one of the personal inbox", async (role) => {
    const app = openInbox(role);
    await expectPersonalInbox(app);
    expect(app.inboxQueries()).toEqual([minePageOne]);
    expect(app.requestLocations).toEqual(["?scope=mine&state=APPROVED"]);
  });

  it("an approval.override grant alone allows only the personal inbox", async () => {
    const app = openInbox("ADMIN", ["approval.override"]);
    await expectPersonalInbox(app);
    expect(app.inboxQueries()).toEqual([minePageOne]);
    expect(app.requestLocations).toEqual(["?scope=mine&state=APPROVED"]);
  });

  it("does not reuse All results after the session loses approval.view_all", async () => {
    const app = openInbox("PLANT_HEAD", ["approval.view_all"]);
    expect(await screen.findByRole("link", { name: /All-scope approval/ })).toBeVisible();
    act(() => app.changePermissions([]));
    await expectPersonalInbox(app);
    expect(screen.queryByRole("link", { name: /All-scope approval/ })).not.toBeInTheDocument();
    expect(app.requestLocations).toEqual(["?scope=all&state=APPROVED&offset=50", "?scope=mine&state=APPROVED"]);
  });

  it("OPERATOR without the Approvals module gets the route denial instead of an inbox", async () => {
    const app = openInbox("OPERATOR");
    expect(await screen.findByRole("alert")).toHaveTextContent("Your role doesn't include this area");
    expect(screen.queryByRole("button", { name: "All" })).not.toBeInTheDocument();
    expect(app.http.calls.some((req) => req.path.startsWith("/api/v1/approvals"))).toBe(false);
  });
});
