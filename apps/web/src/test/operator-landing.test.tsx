import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../App";
import type { Me } from "../app/session";
import { ToastProvider } from "../components/ui";
import { ids, json, makeMe, mockFetch, newQueryClient, plant } from "./utils";

vi.mock("../auth/auth-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../auth/auth-client")>(),
  authClient: { signIn: { email: async () => ({ data: {}, error: null }) } },
}));

const operator = makeMe({
  role: "OPERATOR", roles: ["OPERATOR"], display_name: "QA Operator",
  modules: ["routes", "manufacturing", "kaizen"],
  permissions: ["route.move", "mfg.entry", "mnt.breakdown", "kaizen.submit", "leave.apply"],
  unit_ids: [ids.plantA],
});

const qa = makeMe({
  role: "QA", roles: ["QA"], display_name: "Quality Reviewer",
  modules: ["home", "quality", "approvals"],
  permissions: ["qa.approve", "ncr"],
  unit_ids: [ids.plantA],
});

function offlineSession(me: Me = operator) {
  const emptyPage = { items: [], total: 0, limit: 50, offset: 0 };
  return mockFetch((req) => {
    if (req.method !== "GET") return undefined;
    switch (req.path) {
      case "/api/v1/me": return json(me);
      case "/api/v1/org/units": return json({ items: [plant(ids.plantA, "PA")], total: 1, limit: 200, offset: 0 });
      case "/api/v1/notifications/count": return json({ unread: 0 });
      case "/api/v1/manufacturing/lots":
      case "/api/v1/product/routes":
      case "/api/v1/approvals": return json(emptyPage);
      case "/api/v1/manufacturing/wip": return json([]);
      case "/api/v1/quality/queue": return json([]);
      case "/api/v1/approvals/count": return json({ pending: 0, overdue: 0 });
      case "/api/v1/hr/me": return json(null);
    }
  });
}

function Location() {
  const { pathname, search } = useLocation();
  return <output aria-label="Current route">{pathname}{search}</output>;
}

function openApp(path: string) {
  render(
    <QueryClientProvider client={newQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ToastProvider><App /><Location /></ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function signIn(path = "/sign-in") {
  openApp(path);
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "qa@example.test" } });
  fireEvent.change(screen.getByLabelText(/Password/, { selector: "input" }), { target: { value: "fixture-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

async function expectBoard() {
  expect(await screen.findByRole("heading", { name: "Manufacturing" }, { timeout: 4000 })).toBeVisible();
  expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/manufacturing\/board$/);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Operator landing and navigation", () => {
  it.each(["/sign-in", "/sign-in?next=%2F", "/sign-in?next=%2Ffinance"])(
    "opens the existing board after %s without mounting Home or a denied module", async (path) => {
      const http = offlineSession();
      await signIn(path);
      await expectBoard();
      expect(screen.getByRole("link", { name: "Shift entry" })).toHaveAttribute("href", "/manufacturing/shift-entries/new");
      expect(http.calls.some(({ path }) => path === "/api/v1/manufacturing/wip" || path.startsWith("/api/v1/finance/"))).toBe(false);
    },
  );

  it("shows Dashboard but keeps Approvals hidden for the Operator", async () => {
    offlineSession({ ...operator, modules: [...operator.modules, "approvals"] });
    openApp("/manufacturing/board");
    await expectBoard();
    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/");
    expect(nav.queryByRole("link", { name: "Approvals" })).toBeNull();
    for (const label of ["Manufacturing", "My leave", "Report breakdown", "Kaizen"]) {
      expect(nav.getByRole("link", { name: label })).toBeVisible();
    }
    fireEvent.click(nav.getByRole("link", { name: "Dashboard" }));
    expect(await screen.findByRole("heading", { name: /Good .*QA/ })).toBeVisible();
  });

  it("keeps an authorized deep link after sign-in and points the brand back to the board", async () => {
    offlineSession();
    await signIn("/sign-in?next=%2Fmy%2Fleave");
    expect(await screen.findByRole("heading", { name: "My leave" }, { timeout: 4000 })).toBeVisible();
    const brand = screen.getByRole("link", { name: /heyyERP/ });
    expect(brand).toHaveAttribute("href", "/manufacturing/board");
    fireEvent.click(brand);
    await expectBoard();
  });

  it.each([
    ["/approvals", "include this area"],
    ["/Approvals", "include this area"],
    ["/manufacturing/work-orders/new", "can't do this"],
    ["/Manufacturing/Work-Orders/New", "can't do this"],
  ])(
    "blocks an unauthorized direct visit to %s and offers the board as the return destination", async (path, denial) => {
      const http = offlineSession();
      openApp(path);
      expect(await screen.findByRole("alert")).toHaveTextContent(denial);
      expect(screen.queryByRole("heading", { name: /^(Approvals|New work order)$/i })).not.toBeInTheDocument();
      expect(http.calls.some(({ path }) => path.startsWith("/api/v1/approvals") || path.startsWith("/api/v1/manufacturing/work-orders"))).toBe(false);
      const back = screen.getByRole("link", { name: /Back to/ });
      expect(back).toHaveAttribute("href", "/manufacturing/board");
      fireEvent.click(back);
      await expectBoard();
    },
  );

  it("treats the legacy Home path as an entry to the board", async () => {
    offlineSession();
    openApp("/home");
    await expectBoard();
  });

  it("stays on an access message when the operator lacks the board's module", async () => {
    const http = offlineSession({ ...operator, modules: ["routes", "kaizen"] });
    await signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Production Routes/);
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/$/);
    expect(http.calls.some(({ path }) => path.startsWith("/api/v1/manufacturing/"))).toBe(false);
    const brand = screen.getByRole("link", { name: /heyyERP/ });
    fireEvent.click(brand);
    expect(screen.getByRole("alert")).toHaveTextContent(/Production Routes/);
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/$/);
  });

  it("keeps Plant Head on the shared Home page with the original sidebar links", async () => {
    offlineSession(makeMe({
      role: "PLANT_HEAD", roles: ["PLANT_HEAD"], display_name: "QA Plant Head",
      modules: ["home", "manufacturing", "approvals"], all_plants: true,
    }));
    await signIn();
    expect(await screen.findByRole("heading", { name: /Good .*QA/ })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/$/);
    const nav = within(screen.getByRole("navigation", { name: "Main" }));
    expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("href", "/");
    expect(nav.getByRole("link", { name: "Approvals" })).toHaveAttribute("href", "/approvals");
    expect(nav.getByRole("link", { name: /heyyERP/ })).toHaveAttribute("href", "/");
  });
});

describe("QA landing and navigation", () => {
  it("opens the existing Quality Queue directly after sign-in with the quality module", async () => {
    const http = offlineSession(qa);
    await signIn();
    expect(await screen.findByRole("heading", { name: "Nothing waiting for QA" })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/quality\/queue$/);
    expect(http.calls.filter(({ path }) => path === "/api/v1/quality/queue")).toHaveLength(1);
    expect(http.calls.some(({ path }) => path === "/api/v1/approvals")).toBe(false);
  });

  it("can still open Dashboard and Approvals from the sidebar", async () => {
    offlineSession(qa);
    await signIn();
    const nav = within(await screen.findByRole("navigation", { name: "Main" }));
    fireEvent.click(nav.getByRole("link", { name: "Dashboard" }));
    expect(await screen.findByRole("heading", { name: /Good .*Quality/ })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/$/);
    fireEvent.click(nav.getByRole("link", { name: "Approvals" }));
    expect(await screen.findByRole("heading", { name: "Approvals" })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/approvals$/);
  });

  it("resumes an allowed Approvals deep link with its status filter intact", async () => {
    const http = offlineSession(qa);
    await signIn("/sign-in?next=%2Fapprovals%3Fstate%3DAPPROVED");
    expect(await screen.findByRole("heading", { name: "Approvals" })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/approvals\?state=APPROVED$/);
    expect(screen.getByRole("combobox", { name: "State" })).toHaveValue("APPROVED");
    expect(http.calls.some(({ path }) => path === "/api/v1/quality/queue")).toBe(false);
  });

  it.each(["/finance/bills/new", "/%73IGN-IN#return", "/procurement/../sign-in"])("falls back to the QA queue for an inaccessible or auth destination (%s)", async (target) => {
    const http = offlineSession(qa);
    await signIn(`/sign-in?next=${encodeURIComponent(target)}`);
    expect(await screen.findByRole("heading", { name: "Nothing waiting for QA" })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/quality\/queue$/);
    expect(http.calls.some(({ path }) => path.startsWith("/api/v1/finance/"))).toBe(false);
  });

  it("respects an explicit request to return to Home", async () => {
    offlineSession(qa);
    await signIn("/sign-in?next=%2F");
    expect(await screen.findByRole("heading", { name: /Good .*Quality/ })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/$/);
  });

  it("falls back to Home without fetching the queue when the quality module is absent", async () => {
    const http = offlineSession({ ...qa, modules: ["home", "approvals"] });
    await signIn();
    expect(await screen.findByRole("heading", { name: /Good .*Quality/ })).toBeVisible();
    expect(screen.getByLabelText("Current route")).toHaveTextContent(/^\/$/);
    expect(http.calls.some(({ path }) => path === "/api/v1/quality/queue")).toBe(false);
  });
});
