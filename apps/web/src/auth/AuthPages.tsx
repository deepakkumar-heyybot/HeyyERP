import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { QRCodeSVG } from "qrcode.react";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { api, ApiError, unwrap } from "../api/client";
import { ErrorAlert, Field, Notice } from "../components/ui";
import { authClient, authMessage } from "./auth-client";
import { clearTransientState } from "../app/transient";
import { landingPath, routeAccess, routePathname } from "../app/routeAccess";

/* ---------- Layout ---------- */

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-page">
      <aside className="auth-side">
        <div className="brand" style={{ padding: 0 }}>
          <span className="brand-mark" aria-hidden="true">h</span>
          <span><span className="brand-name">heyyERP</span><span className="brand-org">V-Rub Suspensions</span></span>
        </div>
        <div className="stack" style={{ gap: 14 }}>
          <h2>Purchase to dispatch, every plant, one system.</h2>
          <p style={{ maxWidth: 420, margin: 0 }}>
            Indents, stores, compound batches, production lots, quality, invoices and approvals for V-Rub's plants.
          </p>
        </div>
        <span className="small" style={{ color: "var(--nav-muted)" }}>Need access? Ask your system administrator for an invitation.</span>
      </aside>
      <main className="auth-main">
        <div className="auth-card">{children}</div>
      </main>
    </div>
  );
}

function PasswordInput({ id, value, onChange, autoComplete, invalid }: {
  id: string; value: string; onChange: (v: string) => void; autoComplete: string; invalid?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <input
        id={id} className="input" type={show ? "text" : "password"} value={value} required
        autoComplete={autoComplete} onChange={(e) => onChange(e.target.value)} style={{ paddingRight: 48 }}
        aria-invalid={invalid || undefined}
      />
      <button
        type="button" className="btn btn-ghost" onClick={() => setShow((s) => !s)}
        aria-label={show ? "Hide password" : "Show password"}
        style={{ position: "absolute", right: 0, top: 0, width: 44, padding: 0 }}
      >
        {show ? <EyeOff size={18} /> : <Eye size={18} />}
      </button>
    </div>
  );
}

const PASSWORD_RULE = "At least 12 characters.";
const strongEnough = (p: string) => p.length >= 12 && p.length <= 128;

const AUTH_PAGES = /^\/(sign-in|sign-up|forgot-password|reset-password|verified|two-factor|setup-2fa|no-access)(\/|$)/i;

/**
 * A return path that stays inside the app (FE-P1-028): one leading slash, no scheme or backslash,
 * and never an auth page (which would loop). Anything else means "home".
 */
export function safeNext(next: string | null | undefined): string | null {
  if (!next) return null;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || /^\/[^/]*:/.test(next)) return null;
  const path = routePathname(next);
  if (!path || path.includes("\\") || AUTH_PAGES.test(path) || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return null;
  return next;
}

const withNext = (path: string, next: string | null) => (next ? `${path}?next=${encodeURIComponent(next)}` : path);

/**
 * After any successful sign-in step: drop what an earlier person left behind, ask the ERP who this
 * is (/me), and continue to the requested screen, through 2FA setup when the role still needs it.
 */
export async function routeAfterSignIn(navigate: (to: string, opts?: { replace?: boolean }) => void, next: string | null) {
  clearTransientState();
  const target = safeNext(next);
  try {
    const me = await unwrap(api.GET("/api/v1/me"));
    if (!me.access_granted) return navigate(withNext("/setup-2fa", target), { replace: true });
    const hasModule = (module: string) => me.modules.includes(module);
    const can = (permission: string) => me.permissions.includes(permission);
    const operatorHome = me.role === "OPERATOR" && target && /^\/(?:home)?$/i.test(routePathname(target) ?? "");
    if (target && !operatorHome && routeAccess(target, hasModule, can, me.role).allowed) {
      return navigate(target, { replace: true });
    }
    const qaQueue = "/quality/queue";
    const defaultPath = me.role === "QA" && routeAccess(qaQueue, hasModule, can, me.role).allowed
      ? qaQueue : landingPath(me.role, hasModule, can);
    navigate(defaultPath, { replace: true });
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return navigate("/no-access", { replace: true });
    throw e;
  }
}

/* ---------- Sign in ---------- */

export function SignInPage() {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const invitationId = query.get("invitationId");
  const [unverified, setUnverified] = useState(false);
  const [resent, setResent] = useState<string | null>(null);
  const resend = async () => {
    setResent(null);
    try {
      const r = await authClient.sendVerificationEmail({ email, callbackURL: `${location.origin}/verified` });
      setResent(r.error ? authMessage(r.error, "Could not send the e-mail. Try again in a minute.") : "Sent. Check your inbox (and spam).");
    } catch { setResent("The sign-in service is not reachable. Try again in a moment."); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setUnverified(false);
    try {
      const result = await authClient.signIn.email({ email, password });
      if (result.error?.status === 403) { setUnverified(true); throw new Error("Your email address is not verified yet. Open the link we e-mailed you, or send a new one below."); }
      if (result.error) throw new Error(authMessage(result.error, "Email or password is not correct."));
      const next = invitationId ? `/accept-invitation/${invitationId}` : safeNext(query.get("next"));
      if ((result.data as { twoFactorRedirect?: boolean } | null)?.twoFactorRedirect) {
        navigate(`/two-factor${next ? `?next=${encodeURIComponent(next)}` : ""}`);
        return;
      }
      qc.removeQueries({ queryKey: ["me"] });
      if (invitationId) { navigate(`/accept-invitation/${invitationId}`); return; }
      await routeAfterSignIn(navigate, safeNext(query.get("next")));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <div><h1>Sign in</h1><p className="muted" style={{ margin: "6px 0 0" }}>Use your work email.</p></div>
      {query.get("expired") && <Notice tone="warn">Your session ended. Please sign in again.</Notice>}
      {query.get("reset") && <Notice tone="ok">Password changed. Sign in with the new password.</Notice>}
      {query.get("signed_out") && <Notice tone="ok">You are signed out.</Notice>}
      <ErrorAlert error={error} />
      {unverified && <div className="row" style={{ gap: 8 }}><button type="button" className="btn btn-sm" onClick={() => void resend()}>Send the verification e-mail again</button>{resent && <span className="small" role="status">{resent}</span>}</div>}
      <form className="stack" onSubmit={submit} noValidate={false}>
        <Field label="Email">
          <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label={<span className="row" style={{ justifyContent: "space-between" }}>Password <Link to="/forgot-password" className="small" style={{ fontWeight: 500 }}>Forgot password?</Link></span>}>
          <PasswordInput id="password" value={password} onChange={setPassword} autoComplete="current-password" />
        </Field>
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="muted small" style={{ margin: 0 }}>
        Invited to heyyERP? <Link to={`/sign-up${invitationId ? `?invitationId=${invitationId}` : ""}`}>Create your account</Link>
      </p>
    </AuthLayout>
  );
}

/* ---------- Sign up ---------- */

export function SignUpPage() {
  const [query] = useSearchParams();
  const invitationId = query.get("invitationId");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!strongEnough(password)) { setError(new Error(`Password: ${PASSWORD_RULE}`)); return; }
    setBusy(true); setError(null);
    try {
      const callbackURL = `${location.origin}${invitationId ? `/accept-invitation/${invitationId}` : "/verified"}`;
      const result = await authClient.signUp.email({ email, password, name, callbackURL });
      if (result.error && result.error.code !== "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
        throw new Error(authMessage(result.error, "Could not create the account."));
      }
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <div><h1>Create your account</h1><p className="muted" style={{ margin: "6px 0 0" }}>An administrator gives you access after you sign up.</p></div>
      {done ? (
        <>
          <Notice tone="ok">Check your inbox for next steps. If you already have access, go to sign in.</Notice>
          <Link className="btn btn-primary btn-lg" to={`/sign-in${invitationId ? `?invitationId=${invitationId}` : ""}`}>Go to sign in</Link>
        </>
      ) : (
        <>
          <ErrorAlert error={error} />
          <form className="stack" onSubmit={submit}>
            <Field label="Full name"><input className="input" autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Work email"><input className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <Field label="Password" hint={PASSWORD_RULE}><PasswordInput id="new-password" value={password} onChange={setPassword} autoComplete="new-password" /></Field>
            <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Creating…" : "Create account"}</button>
          </form>
          <p className="muted small" style={{ margin: 0 }}>Already have an account? <Link to="/sign-in">Sign in</Link></p>
        </>
      )}
    </AuthLayout>
  );
}

/* ---------- Forgot / reset ---------- */

export function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await authClient.requestPasswordReset({ email, redirectTo: `${location.origin}/reset-password` });
      if (result.error && result.error.code !== "USER_NOT_FOUND") {
        const retry = "Could not request a reset link. Try again in a moment.";
        setError(new Error(result.error.status === 429 ? authMessage(result.error, retry) : retry));
        return;
      }
      setSent(true); // Better Auth uses the same response for unknown email addresses.
    } catch {
      setError(new Error("The sign-in service is not reachable. Try again in a moment."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <div><h1>Reset your password</h1><p className="muted" style={{ margin: "6px 0 0" }}>We'll email you a link.</p></div>
      {sent ? (
        <Notice tone="ok">If an account uses that email, check your inbox and spam folder for a reset link.</Notice>
      ) : (
        <>
          <ErrorAlert error={error} />
          <form className="stack" onSubmit={submit}>
            <Field label="Email"><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
          </form>
        </>
      )}
      <Link to="/sign-in">Back to sign in</Link>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const [query] = useSearchParams();
  const navigate = useNavigate();
  const [token] = useState(() => query.get("token"));
  const linkError = query.get("error");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  // Keep the one-time token out of browser history.
  useEffect(() => { if (query.get("token")) window.history.replaceState(null, "", "/reset-password"); }, [query]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!strongEnough(password)) { setError(new Error(`Password: ${PASSWORD_RULE}`)); return; }
    setBusy(true); setError(null);
    try {
      const result = await authClient.resetPassword({ newPassword: password, token: token ?? "" });
      if (result.error) throw new Error(authMessage(result.error, "This reset link is invalid or has expired. Request a new one."));
      navigate("/sign-in?reset=1", { replace: true });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (!token || linkError) {
    return (
      <AuthLayout>
        <h1>Link not valid</h1>
        <Notice tone="warn">This reset link is invalid, already used or expired.</Notice>
        <Link className="btn btn-primary btn-lg" to="/forgot-password">Request a new link</Link>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout>
      <h1>Choose a new password</h1>
      <ErrorAlert error={error} />
      <form className="stack" onSubmit={submit}>
        <Field label="New password" hint={PASSWORD_RULE}><PasswordInput id="new-password" value={password} onChange={setPassword} autoComplete="new-password" /></Field>
        <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
      </form>
    </AuthLayout>
  );
}

export function VerifiedPage() {
  const [query] = useSearchParams();
  const failed = query.get("error");
  return (
    <AuthLayout>
      <h1>{failed ? "Link not valid" : "Email confirmed"}</h1>
      {failed
        ? <Notice tone="warn">This verification link is invalid or expired. Sign in to get a new one.</Notice>
        : <Notice tone="ok">Your email is confirmed. You can sign in now.</Notice>}
      <Link className="btn btn-primary btn-lg" to="/sign-in">Go to sign in</Link>
    </AuthLayout>
  );
}

/* ---------- Two-factor ---------- */

function CodeInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required
      value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 6))}
      style={{ fontFamily: "var(--mono)", fontSize: 22, letterSpacing: "0.4em", height: 52, textAlign: "center" }}
    />
  );
}

export function TwoFactorPage() {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = backup
        ? await authClient.twoFactor.verifyBackupCode({ code: code.trim() })
        : await authClient.twoFactor.verifyTotp({ code });
      if (result.error) throw new Error(authMessage(result.error, "That code is not correct. Try the newest code."));
      qc.removeQueries({ queryKey: ["me"] });
      const next = safeNext(query.get("next"));
      if (next?.startsWith("/accept-invitation/")) { navigate(next); return; }
      await routeAfterSignIn(navigate, next);
    } catch (err) {
      setError(err);
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <div className="row" style={{ gap: 12 }}>
        <ShieldCheck size={28} color="var(--accent)" aria-hidden="true" />
        <div><h1>Two-step check</h1><p className="muted" style={{ margin: 0 }}>{backup ? "Enter one of your backup codes." : "Enter the 6-digit code from your authenticator app."}</p></div>
      </div>
      <ErrorAlert error={error} />
      <form className="stack" onSubmit={submit}>
        <Field label={backup ? "Backup code" : "Code"}>
          {backup
            ? <input className="input" required value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
            : <CodeInput value={code} onChange={setCode} />}
        </Field>
        <button className="btn btn-primary btn-lg" disabled={busy || (!backup && code.length !== 6)}>{busy ? "Checking…" : "Continue"}</button>
      </form>
      <button type="button" className="btn btn-ghost" onClick={() => { setBackup((b) => !b); setCode(""); }}>
        {backup ? "Use authenticator code instead" : "Lost your phone? Use a backup code"}
      </button>
    </AuthLayout>
  );
}

export function TotpSetupPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [query] = useSearchParams();
  const next = safeNext(query.get("next"));
  const [saved, setSaved] = useState(false);
  const [showCodes, setShowCodes] = useState(true);
  const [password, setPassword] = useState("");
  const [uri, setUri] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const secret = uri ? new URL(uri).searchParams.get("secret") : "";

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await authClient.twoFactor.enable({ password });
      if (result.error) throw new Error(authMessage(result.error, "Password is not correct."));
      if (!result.data || !("totpURI" in result.data)) throw new Error("The sign-in service did not return an authenticator key.");
      setUri(result.data.totpURI);
      setCodes(result.data.backupCodes);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const result = await authClient.twoFactor.verifyTotp({ code });
      if (result.error) throw new Error(authMessage(result.error, "That code is not correct. Try the newest code."));
      qc.removeQueries({ queryKey: ["me"] });
      // The codes are no longer needed on screen once two-step sign-in is on.
      setCodes([]);
      setUri("");
      await routeAfterSignIn(navigate, next);
    } catch (err) {
      setError(err);
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout>
      <div><h1>Set up two-step sign-in</h1><p className="muted" style={{ margin: "6px 0 0" }}>Your role needs an authenticator app (Google Authenticator, Microsoft Authenticator or similar).</p></div>
      <ErrorAlert error={error} />
      {!uri ? (
        <form className="stack" onSubmit={start}>
          <Field label="Confirm your password"><PasswordInput id="current-password" value={password} onChange={setPassword} autoComplete="current-password" /></Field>
          <button className="btn btn-primary btn-lg" disabled={busy}>{busy ? "Starting…" : "Continue"}</button>
        </form>
      ) : (
        <form className="stack" onSubmit={confirm}>
          <ol className="stack" style={{ gap: 14, paddingLeft: 18, margin: 0 }}>
            <li>Scan this code with the app.
              <div style={{ background: "#fff", padding: 12, border: "1px solid var(--line)", borderRadius: 8, width: "fit-content", marginTop: 8 }}>
                <QRCodeSVG value={uri} size={168} aria-label="Authenticator QR code" />
              </div>
              <details style={{ marginTop: 6 }}><summary className="small">Can't scan? Enter the key by hand</summary><code className="mono" style={{ wordBreak: "break-all" }}>{secret}</code></details>
            </li>
            <li>Save these backup codes somewhere safe. Each works once if you lose your phone. They are shown only now.
              {showCodes ? (
                <div className="mono" style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 4, marginTop: 8, padding: 10, background: "var(--surface-2)", borderRadius: 8 }} aria-label="Backup codes">
                  {codes.map((c) => <span key={c}>{c}</span>)}
                </div>
              ) : <div className="small muted" style={{ marginTop: 8 }}>Hidden.</div>}
              <div className="row" style={{ gap: 8, marginTop: 6 }}>
                <button type="button" className="btn btn-sm" onClick={() => setShowCodes((v) => !v)}>{showCodes ? "Hide codes" : "Show codes"}</button>
                <button type="button" className="btn btn-sm" onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))}>Copy</button>
              </div>
              <label className="check" style={{ marginTop: 6 }}><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have saved my backup codes</label>
            </li>
            <li>Enter the 6-digit code the app shows.</li>
          </ol>
          <CodeInput value={code} onChange={setCode} />
          <button className="btn btn-primary btn-lg" disabled={busy || code.length !== 6 || !saved}>{busy ? "Checking…" : "Turn on and continue"}</button>
          {!saved && <span className="small muted">Tick "I have saved my backup codes" first.</span>}
        </form>
      )}
    </AuthLayout>
  );
}

/* ---------- Invitations ---------- */

type InviteFailure = { state: "failed" | "retry"; error: unknown };
type InviteOutcome = InviteFailure | { state: "accepted" } | { state: "session-changed" };
const invitationConnectionError = "The sign-in service is not reachable. Check your connection and try again.";

async function acceptForSession(id: string, sessionId: string, isCurrent: () => boolean): Promise<InviteOutcome> {
  try {
    // Acceptance uses the request's cookies. Check the live session before sending it.
    const session = await authClient.getSession({ query: { disableCookieCache: true } });
    if (!isCurrent() || session.error?.status === 401) return { state: "session-changed" };
    if (session.error) return { state: "retry", error: new Error(authMessage(session.error, invitationConnectionError)) };
    if (session.data?.session.id !== sessionId) return { state: "session-changed" };

    const result = await authClient.organization.acceptInvitation({ invitationId: id });
    if (result.error?.status === 401) return { state: "session-changed" };
    if (result.error) {
      const msg = authMessage(result.error, "");
      if (/already (a )?member/i.test(msg)) return { state: "accepted" };
      return { state: "failed", error: new Error(msg || "This invitation is invalid, already used or expired. Ask for a new one.") };
    }
    return { state: "accepted" };
  } catch {
    return { state: "retry", error: new Error(invitationConnectionError) };
  }
}

export function AcceptInvitationPage() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const session = authClient.useSession();
  const sessionId = session.data?.session.id;
  const { isPending, refetch } = session;
  const sessionError = session.error?.status === 401 ? null : session.error;
  const [attempt, setAttempt] = useState(0);
  const identity = JSON.stringify([id, sessionId]);
  const key = JSON.stringify([identity, attempt]);
  const accepted = useRef<string | null>(null);
  const [failure, setFailure] = useState<(InviteFailure & { key: string }) | null>(null);
  const run = useRef<{ key: string; active: boolean; response: Promise<InviteOutcome> } | null>(null);

  useEffect(() => {
    if (!sessionId) {
      run.current = null;
      accepted.current = null;
      return;
    }
    if (isPending || sessionError) return;

    // Share an attempt across effect replays for this mounted invitation and session.
    if (run.current?.key !== key) {
      const response: Promise<InviteOutcome> = accepted.current === identity ? Promise.resolve({ state: "accepted" })
        : acceptForSession(id, sessionId, () => run.current?.key === key && run.current.active);
      run.current = { key, active: true, response };
    }
    const current = run.current;
    current.active = true;
    let cancelled = false;
    const isCurrent = () => !cancelled && run.current === current;
    void current.response.then(async (outcome) => {
      if (!isCurrent()) return;
      if (outcome.state === "session-changed") {
        setFailure({ key, state: "retry", error: new Error("Your session changed. Try again to check the invitation.") });
        void refetch({ query: { disableCookieCache: true } });
        return;
      }
      if (outcome.state !== "accepted") {
        setFailure({ key, ...outcome });
        return;
      }
      accepted.current = identity;
      qc.removeQueries({ queryKey: ["me"] });
      try {
        await routeAfterSignIn((to, opts) => { if (isCurrent()) navigate(to, opts); }, "/");
      } catch (error) {
        if (isCurrent()) setFailure({ key, state: "retry", error });
      }
    });
    return () => {
      cancelled = true;
      current.active = false;
    };
  }, [id, identity, sessionId, isPending, sessionError, refetch, key, navigate, qc]);

  const currentFailure = failure?.key === key ? failure : null;
  const state = isPending || session.isRefetching ? "working"
    : sessionError ? "retry" : !sessionId ? "signin" : currentFailure?.state ?? "working";
  const error = sessionError ? new Error(authMessage(sessionError, invitationConnectionError)) : currentFailure?.error;

  return (
    <AuthLayout>
      <h1>Join V-Rub on heyyERP</h1>
      {state === "working" && <p className="muted">Accepting your invitation…</p>}
      {state === "signin" && (
        <>
          <p className="muted" style={{ margin: 0 }}>Sign in, or create an account with the email the invitation was sent to.</p>
          <Link className="btn btn-primary btn-lg" to={`/sign-in?invitationId=${encodeURIComponent(id)}`}>Sign in</Link>
          <Link className="btn btn-lg" to={`/sign-up?invitationId=${encodeURIComponent(id)}`}>Create account</Link>
        </>
      )}
      {state === "failed" && (<><ErrorAlert error={error} /><Link to="/sign-in">Back to sign in</Link></>)}
      {state === "retry" && (<><ErrorAlert error={error} /><button type="button" className="btn btn-primary" onClick={() => {
        if (sessionError) void refetch({ query: { disableCookieCache: true } });
        setAttempt((value) => value + 1);
      }}>Try again</button></>)}
    </AuthLayout>
  );
}

export { AuthLayout };
