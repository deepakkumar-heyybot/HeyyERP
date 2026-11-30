import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AcceptInvitationPage, ForgotPasswordPage, SignUpPage } from "../auth/AuthPages";
import { json, makeMe, mockFetch, on, renderWith } from "./utils";

const auth = vi.hoisted(() => ({ signUp: vi.fn(), reset: vi.fn(), useSession: vi.fn(), getSession: vi.fn(), accept: vi.fn() }));
vi.mock("../auth/auth-client", async (original) => ({
  ...await original<typeof import("../auth/auth-client")>(),
  authClient: { signUp: { email: auth.signUp }, requestPasswordReset: auth.reset, useSession: auth.useSession, getSession: auth.getSession,
    organization: { acceptInvitation: auth.accept } },
}));
beforeEach(() => vi.resetAllMocks());

it.each([null, { code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", status: 422, message: "User already exists" }])(
  "uses the same sign-up confirmation for new and existing addresses (%s)", async (error) => {
    auth.signUp.mockResolvedValue({ error });
    renderWith(<SignUpPage />);
    fireEvent.change(screen.getByRole("textbox", { name: "Full name" }), { target: { value: "Test User" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Work email" }), { target: { value: "person@example.test" } });
    fireEvent.change(screen.getByLabelText(/^Password/), { target: { value: "example-only-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText(/Check your inbox for next steps/i)).toBeVisible();
    expect(screen.queryByText(/already exists/i)).toBeNull();
  },
);

it("reports a failed password-reset request and retains the entered email for retry", async () => {
  auth.reset.mockResolvedValueOnce({ error: { status: 503, message: "Mail error" } }).mockResolvedValueOnce({ error: null });
  renderWith(<ForgotPasswordPage />);
  const email = screen.getByRole("textbox", { name: "Email" });
  fireEvent.change(email, { target: { value: "person@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
  expect(await screen.findByText(/Could not request a reset link/i)).toBeVisible();
  expect(email).toHaveValue("person@example.test");
  fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
  expect(await screen.findByText(/If an account uses that email/i)).toBeVisible();
});

afterEach(() => vi.unstubAllGlobals());

it("retries the ERP access check after accepting an invitation once", async () => {
  const session = { data: { session: { id: "fixture-session" } }, error: null };
  auth.useSession.mockReturnValue({ ...session, isPending: false, refetch: vi.fn() });
  auth.getSession.mockResolvedValue(session);
  auth.accept.mockResolvedValue({ error: null });
  let calls = 0;
  mockFetch(on("GET", "/api/v1/me", () => ++calls === 1 ? json({ detail: "ERP temporarily unavailable" }, 503) : json(makeMe())));
  renderWith(<AcceptInvitationPage />, { path: "/accept-invitation/fixture-invite", route: "/accept-invitation/:id" });
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(await screen.findByTestId("navigated")).toBeVisible();
  expect(calls).toBe(2);
  expect(auth.accept).toHaveBeenCalledTimes(1);
});
