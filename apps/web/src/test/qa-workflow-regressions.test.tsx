import { act, cleanup, configure, getConfig, screen, waitFor } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AcceptInvitationPage } from "../auth/AuthPages";
import { useMine } from "../modules/common";
import { HrModule } from "../modules/people";
import { ids, json, makeMe, makeSession, mockFetch, renderWith } from "./utils";

const auth = vi.hoisted(() => ({
  useSession: vi.fn(), getSession: vi.fn(), acceptInvitation: vi.fn(), refetch: vi.fn(),
}));
vi.mock("../auth/auth-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("../auth/auth-client")>(),
  authClient: {
    useSession: auth.useSession,
    getSession: auth.getSession,
    organization: { acceptInvitation: auth.acceptInvitation },
  },
}));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

function authSession(id: string) {
  return { session: { id }, user: { id: `user-${id}` } };
}

describe("invitation session changes", () => {
  let session: ReturnType<typeof authSession> | null;
  beforeEach(() => {
    session = null;
    auth.useSession.mockImplementation(() => ({
      data: session, error: null, isPending: false, isRefetching: false, refetch: auth.refetch,
    }));
    auth.getSession.mockImplementation(async () => ({ data: session, error: null }));
  });

  it("checks the authenticated session after sign-in and accepts the invitation once", async () => {
    mockFetch((req) => req.path === "/api/v1/me" ? json(makeMe()) : undefined);
    auth.acceptInvitation.mockResolvedValue({ data: { id: "invite-signin" }, error: null });
    const route = { path: "/accept-invitation/invite-signin", route: "/accept-invitation/:id" };
    const view = renderWith(<AcceptInvitationPage />, route);
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
    expect(auth.acceptInvitation).not.toHaveBeenCalled();

    session = authSession("signed-in");
    view.rerender(<AcceptInvitationPage />);
    expect(await screen.findByTestId("navigated")).toBeVisible();
    expect(auth.getSession).toHaveBeenCalledExactlyOnceWith({ query: { disableCookieCache: true } });
    expect(auth.acceptInvitation).toHaveBeenCalledExactlyOnceWith({ invitationId: "invite-signin" });
  });

  it("shows sign-in on sign-out and ignores an old acceptance response", async () => {
    const http = mockFetch((req) => req.path === "/api/v1/me" ? json(makeMe()) : undefined);
    session = authSession("old-session");
    let finish!: (value: unknown) => void;
    auth.acceptInvitation.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const view = renderWith(<AcceptInvitationPage />, {
      path: "/accept-invitation/invite-signout", route: "/accept-invitation/:id",
    });
    await waitFor(() => expect(auth.acceptInvitation).toHaveBeenCalledOnce());

    session = null;
    view.rerender(<AcceptInvitationPage />);
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeVisible();
    await act(async () => { finish({ data: { id: "invite-signout" }, error: null }); });
    expect(screen.queryByTestId("navigated")).toBeNull();
    expect(http.calls).toEqual([]);
  });

  it("does not accept using a session different from the one on screen", async () => {
    mockFetch();
    session = authSession("cached-user");
    auth.getSession.mockResolvedValue({ data: authSession("current-user"), error: null });
    auth.acceptInvitation.mockResolvedValue({ data: null, error: { message: "Unexpected acceptance" } });
    renderWith(<AcceptInvitationPage />, {
      path: "/accept-invitation/invite-current", route: "/accept-invitation/:id",
    });
    await waitFor(() => expect(auth.refetch).toHaveBeenCalled());
    expect(auth.acceptInvitation).not.toHaveBeenCalled();
  });

  it("sends one acceptance during Strict Mode effect replays", async () => {
    mockFetch((req) => req.path === "/api/v1/me" ? json(makeMe()) : undefined);
    session = authSession("strict-mode");
    auth.acceptInvitation.mockResolvedValue({ data: { id: "invite-strict" }, error: null });
    const { reactStrictMode } = getConfig();
    configure({ reactStrictMode: true });
    try {
      renderWith(<AcceptInvitationPage />, {
        path: "/accept-invitation/invite-strict", route: "/accept-invitation/:id",
      });
    } finally {
      configure({ reactStrictMode });
    }
    expect(await screen.findByTestId("navigated")).toBeVisible();
    expect(auth.acceptInvitation).toHaveBeenCalledOnce();
  });

  it("does not send acceptance after leaving the page during session verification", async () => {
    mockFetch();
    const signedIn = authSession("leaving");
    session = signedIn;
    let finish!: (value: unknown) => void;
    auth.getSession.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const view = renderWith(<AcceptInvitationPage />, {
      path: "/accept-invitation/invite-leaving", route: "/accept-invitation/:id",
    });
    await waitFor(() => expect(auth.getSession).toHaveBeenCalledOnce());
    view.unmount();
    await act(async () => { finish({ data: signedIn, error: null }); });
    expect(auth.acceptInvitation).not.toHaveBeenCalled();
  });
});

const oldId = "00000000-0000-4000-8000-000000000201";

function Ownership({ path, idKey }: { path: string; idKey: string }) {
  const mine = useMine(path, idKey, oldId);
  return <div>{mine === undefined ? "Ownership unavailable" : mine ? "Owned by me" : "Not owned by me"}</div>;
}

describe("ownership of older records", () => {
  it.each([
    ["/procurement/indents", "indent_id"],
    ["/kaizen", "kaizen_id"],
  ])("recognizes an owned %s record beyond result 200", async (path, idKey) => {
    const http = mockFetch((req) => {
      if (req.path !== "/api/v1" + path || req.query.mine !== "true") return undefined;
      const offset = Number(req.query.offset ?? 0);
      const items = offset === 0 ? Array.from({ length: 200 }, (_, i) => ({ [idKey]: String(i + 1) }))
        : offset === 200 ? [{ [idKey]: oldId }] : [];
      return json({ items, total: 201, limit: 200, offset });
    });
    renderWith(<Ownership path={path} idKey={idKey} />);
    expect(await screen.findByText("Owned by me")).toBeVisible();
    expect(http.calls.map((req) => Number(req.query.offset ?? 0))).toEqual([0, 200]);
  });

  it("reports not owned only after the last page", async () => {
    const http = mockFetch((req) => {
      const offset = Number(req.query.offset ?? 0);
      const items = offset === 0 ? Array.from({ length: 200 }, (_, i) => ({ kaizen_id: String(i + 1) }))
        : [{ kaizen_id: "a-different-record" }];
      return json({ items, total: 201, limit: 200, offset });
    });
    renderWith(<Ownership path="/kaizen" idKey="kaizen_id" />);
    expect(await screen.findByText("Not owned by me")).toBeVisible();
    expect(http.calls.map((req) => Number(req.query.offset ?? 0))).toEqual([0, 200]);
  });

  it("leaves ownership unknown when a later page cannot be read", async () => {
    const http = mockFetch((req) => {
      if (req.query.offset === "200") return json({ detail: "Unavailable" }, 503);
      return json({ items: Array.from({ length: 200 }, (_, i) => ({ kaizen_id: String(i + 1) })), total: 201, limit: 200, offset: 0 });
    });
    const view = renderWith(<Ownership path="/kaizen" idKey="kaizen_id" />);
    await waitFor(() => {
      expect(http.calls).toHaveLength(2);
      expect(view.client.isFetching()).toBe(0);
    });
    expect(screen.getByText("Ownership unavailable")).toBeVisible();
  });
});

const appraisalId = "00000000-0000-4000-8000-0000000000a1";
const employeeId = "00000000-0000-4000-8000-0000000000e1";
const reviewerId = "00000000-0000-4000-8000-0000000000e2";
const employeePath = `/api/v1/hr/employees/${employeeId}`;

function reviewFixture(opts: {
  permissions?: string[]; plant?: string; managerId?: string | null; own?: boolean;
  reportsToReviewer?: boolean; employeeUnavailable?: boolean; reviewerUnlinked?: boolean;
  beforeEmployeeResponse?: Promise<void>;
}, client?: QueryClient) {
  const me = makeMe({ permissions: opts.permissions ?? ["hr.manage", "leave.apply"], modules: ["hr"], unit_ids: [ids.plantA] });
  const session = makeSession({ me });
  const loggedInEmployee = opts.own ? employeeId : reviewerId;
  const http = mockFetch((req) => {
    if (req.path === `/api/v1/hr/appraisals/${appraisalId}`) {
      return json({ appraisal_id: appraisalId, employee_id: employeeId, employee_name: "QA Employee", fiscal_year: 2026, status: "MANAGER_REVIEW" });
    }
    if (req.path === "/api/v1/hr/me") {
      return opts.reviewerUnlinked ? json({ detail: "Employee not found" }, 404) : json({ employee_id: loggedInEmployee });
    }
    if (req.path === `/api/v1/hr/employees/${loggedInEmployee}/team`) {
      return json(opts.reportsToReviewer ? [{ employee_id: employeeId }] : []);
    }
    if (req.path === employeePath) {
      const response = () => opts.employeeUnavailable
        ? json({ detail: "Employee not found" }, 404)
        : json({ employee_id: employeeId, manager_id: opts.managerId ?? null, unit_id: opts.plant ?? ids.plantA });
      return opts.beforeEmployeeResponse ? opts.beforeEmployeeResponse.then(response) : response();
    }
  });
  const view = renderWith(<HrModule />, {
    path: `/hr/appraisals/${appraisalId}`, route: "/hr/*", session, client,
  });
  return { ...view, http };
}

describe("manager review on appraisals", () => {
  it("lets HR review an appraisal for an employee confirmed to have no manager in scope", async () => {
    const { http } = reviewFixture({});
    expect(await screen.findByRole("button", { name: "Manager review" })).toBeEnabled();
    expect(http.calls).toContainEqual(expect.objectContaining({ method: "GET", path: employeePath }));
    expect(http.writes()).toEqual([]);
  });

  it("still lets a reporting manager review without HR permission", async () => {
    const { http } = reviewFixture({ permissions: ["leave.apply"], managerId: reviewerId, reportsToReviewer: true });
    expect(await screen.findByRole("button", { name: "Manager review" })).toBeEnabled();
    expect(http.calls.some((r) => r.path === employeePath)).toBe(false);
  });

  it("lets authorized HR review a managerless appraisal when HR has no linked employee record", async () => {
    const { http } = reviewFixture({ reviewerUnlinked: true });
    expect(await screen.findByRole("button", { name: "Manager review" })).toBeEnabled();
    expect(http.calls.some((r) => r.path.endsWith("/team"))).toBe(false);
  });

  it("waits for fresh employee data when reopening a previously managerless appraisal", async () => {
    const prior = reviewFixture({});
    expect(await screen.findByRole("button", { name: "Manager review" })).toBeEnabled();
    prior.unmount();

    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const { client, http } = reviewFixture({ managerId: "new-manager", beforeEmployeeResponse: pending }, prior.client);
    try {
      await waitFor(() => expect(http.calls.some((r) => r.path === employeePath)).toBe(true));
      expect(screen.queryByRole("button", { name: "Manager review" })).toBeNull();
    } finally {
      await act(async () => { finish(); });
    }
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: "Manager review" })).toBeNull();
  });

  it.each([
    { reason: "another plant", opts: { plant: ids.plantB } },
    { reason: "an assigned manager", opts: { managerId: "other-manager" } },
    { reason: "their own appraisal", opts: { own: true } },
    { reason: "missing employee data", opts: { employeeUnavailable: true } },
    { reason: "no HR permission", opts: { permissions: ["leave.apply"] } },
    { reason: "no leave permission", opts: { permissions: ["hr.manage"] } },
  ])("hides the HR review action for $reason", async ({ opts }) => {
    const { client, http } = reviewFixture(opts);
    expect(await screen.findByRole("heading", { name: /QA Employee.*2026/ })).toBeVisible();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByRole("button", { name: "Manager review" })).toBeNull();
    expect(http.writes()).toEqual([]);
  });
});
