import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bell, LogOut, Menu, Search, X } from "lucide-react";
import { api, unwrap } from "../api/client";
import { Spinner } from "../components/ui";
import { financialYear, initials } from "../lib/format";
import { useDraftConfirmation } from "./drafts";
import { NAV, visibleNav } from "./nav";
import { landingPath, routeAccess } from "./routeAccess";
import { plantScopeLabel, ROLE_NAMES, useSession } from "./session";

export function useApprovalCount(enabled: boolean) {
  return useQuery({
    queryKey: ["approvals", "count"],
    queryFn: () => unwrap(api.GET("/api/v1/approvals/count")),
    enabled,
    refetchInterval: 60_000,
  });
}

export function useUnreadCount() {
  return useQuery({
    queryKey: ["notifications", "count"],
    queryFn: () => unwrap(api.GET("/api/v1/notifications/count")),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

export function AppShell() {
  const { me, hasModule, can, plants, plantId, setPlantId, signOut, signOutPending, signOutError } = useSession();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  const path = useRef(location.pathname);
  const main = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  const sections = useMemo(() => visibleNav(me.role, hasModule, can), [me.role, hasModule, can]);
  const approvals = useApprovalCount(routeAccess("/approvals", hasModule, can, me.role).allowed);
  const unread = useUnreadCount();
  const [jump, setJump] = useState("");
  const [jumpError, setJumpError] = useState(false);
  const confirmDiscard = useDraftConfirmation();

  useEffect(() => {
    if (path.current === location.pathname) return;
    path.current = location.pathname;
    setOpen(false);
    const frame = requestAnimationFrame(() => main.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const compact = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 1023px)") : undefined;
    const closeOnDesktop = () => { if (!compact?.matches) setOpen(false); };
    compact?.addEventListener("change", closeOnDesktop);
    const panel = drawer.current;
    if (panel && !panel.open) {
      if (panel.showModal) panel.showModal();
      else panel.setAttribute("open", "");
    }
    close.current?.focus();
    return () => {
      compact?.removeEventListener("change", closeOnDesktop);
      if (panel?.open && panel.close) panel.close();
      else panel?.removeAttribute("open");
      if (menu.current?.isConnected) menu.current.focus();
    };
  }, [open]);

  const allItems = sections.flatMap((s) => s.items);
  const onJump = (e: FormEvent) => {
    e.preventDefault();
    const q = jump.trim().toLowerCase();
    if (!q) return;
    const hit = allItems.find((i) => i.label.toLowerCase() === q) ?? allItems.find((i) => i.label.toLowerCase().includes(q));
    setJumpError(!hit);
    if (hit) { navigate(hit.to); setJump(""); setOpen(false); }
  };

  const pageJump = (compact = false) => (
    <form className={compact ? "search drawer-search" : "search hide-sm"} role="search" onSubmit={onJump}>
      <Search size={16} aria-hidden="true" />
      <label htmlFor={compact ? "drawer-jump" : "jump"} className="sr-only">Go to a page</label>
      <input id={compact ? "drawer-jump" : "jump"} list="jump-pages" placeholder="Go to a page" value={jump}
        onChange={(event) => { setJump(event.target.value); setJumpError(false); }} />
      {jumpError && <span className="jump-feedback" role="status">No permitted page matches.</span>}
    </form>
  );

  const navigation = (
    <>
        <NavLink to={landingPath(me.role, hasModule, can)} className="brand">
          <span className="brand-mark" aria-hidden="true">h</span>
          <span><span className="brand-name">heyyERP</span><span className="brand-org">V-Rub Suspensions</span></span>
        </NavLink>
        {sections.map((section, si) => (
          <div key={si} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {section.title && <div className="nav-section">{section.title}</div>}
            {section.items.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.to === "/"}
                className={({ isActive }) => `nav-link${isActive || item.match?.some((m) => location.pathname.toLowerCase().startsWith(m.toLowerCase())) ? " active" : ""}`}>
                <item.icon size={18} strokeWidth={1.8} aria-hidden="true" />
                <span>{item.label}</span>
                {item.badge === "approvals" && (approvals.data?.pending ?? 0) > 0 && (
                  <span className="nav-badge" aria-label={`${approvals.data!.pending} waiting`}>{approvals.data!.pending}</span>
                )}
              </NavLink>
            ))}
          </div>
        ))}
    </>
  );

  return (
    <div className="shell">
      <a href="#main" className="skip-link">Skip to content</a>
      <nav aria-label="Main" className="sidebar" inert={open} aria-hidden={open || undefined}>{navigation}</nav>
      <dialog ref={drawer} id="main-navigation" className="navigation-drawer" aria-label="Main navigation"
        onCancel={(event) => { event.preventDefault(); setOpen(false); }}
        onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
        {open && <nav aria-label="Main" className="navigation-drawer-content">
          <button ref={close} type="button" className="btn icon-btn drawer-close" aria-label="Close menu" onClick={() => setOpen(false)}>
            <X size={20} aria-hidden="true" />
          </button>
          {pageJump(true)}
          {navigation}
        </nav>}
      </dialog>

      <div className="main-col">
        <header className="topbar">
          <button ref={menu} type="button" className="btn icon-btn menu-btn" aria-label="Open menu" aria-expanded={open} aria-controls="main-navigation" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            <Menu size={20} />
          </button>
          {pageJump()}
          <datalist id="jump-pages">{allItems.map((i) => <option key={i.to} value={i.label} />)}</datalist>
          <div className="spacer" />
          {plants.length > 1 ? (
            <label className="row plant-picker">
              <span className="sr-only">Plant</span>
              <select className="select" aria-label="Plant shown" value={plantId ?? ""} onChange={(event) => {
                const next = event.target.value || null;
                if (next !== plantId && confirmDiscard()) setPlantId(next);
              }}>
                <option value="">{plantScopeLabel(plants, null, me.all_plants)}</option>
                {plants.map((p) => <option key={p.unit_id} value={p.unit_id}>{p.code} · {p.name}</option>)}
              </select>
            </label>
          ) : (
            <span className="chip plant-scope" aria-live="polite">
              {plants.length === 1 && <span aria-hidden="true" style={{ flex: "0 0 8px", height: 8, borderRadius: 4, background: "#12b76a", marginRight: 8 }} />}
              <span>{plantScopeLabel(plants, plants[0] ?? null, me.all_plants)}</span>
            </span>
          )}
          <span className="chip hide-sm">{financialYear()}</span>
          <NavLink to="/notifications" className="btn icon-btn" aria-label={`Notifications${unread.data?.unread ? `, ${unread.data.unread} unread` : ""}`}>
            <Bell size={18} strokeWidth={1.8} />
            {(unread.data?.unread ?? 0) > 0 && <span className="dot" aria-hidden="true" />}
          </NavLink>
          <div className="user-menu">
            <span className="avatar" aria-hidden="true">{initials(me.display_name || me.email)}</span>
            <span className="user-name">
              <span className="strong">{me.display_name || me.email}</span>
              <span className="small muted">{ROLE_NAMES[me.role] ?? me.role}</span>
            </span>
            <button type="button" className="btn btn-ghost icon-btn" aria-label={signOutPending ? "Signing out" : "Sign out"} title="Sign out"
              disabled={signOutPending} aria-busy={signOutPending || undefined} onClick={() => { if (confirmDiscard()) void signOut(); }}>
              <LogOut size={18} />
            </button>
          </div>
        </header>
        {signOutError && <div className="alert alert-error" role="alert" style={{ margin: "12px 24px 0" }}><div className="alert-body">{signOutError}</div></div>}
        <main ref={main} id="main" className="content" tabIndex={-1}>
          <Suspense fallback={<Spinner label="Loading this page" />}><Outlet /></Suspense>
        </main>
      </div>
    </div>
  );
}

export { NAV };
