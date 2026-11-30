import { Link, useLocation } from "react-router-dom";
import { landingPath, routeAccess } from "../app/routeAccess";
import { Hammer } from "lucide-react";
import { NAV } from "../app/nav";
import { useSession } from "../app/session";
import { Card, PageHeader } from "../components/ui";

function ReturnLink() {
  const { me, hasModule, can } = useSession();
  const to = landingPath(me.role, hasModule, can);
  const label = me.role !== "OPERATOR" ? "Back to Dashboard"
    : to === "/" ? "Back to start" : "Back to Production Routes";
  return <Link to={to} className="btn">{label}</Link>;
}

/** A module screen planned for a later build stage. Says so plainly instead of pretending. */
export function ComingSoon() {
  const { pathname } = useLocation();
  const item = NAV.flatMap((s) => s.items).find((i) => i.to !== "/" && pathname.startsWith(i.to));
  return (
    <>
      <PageHeader title={item?.label ?? "Coming soon"} />
      <Card>
        <div className="empty">
          <Hammer size={28} aria-hidden="true" />
          <h3>These screens are being built</h3>
          <p style={{ margin: 0, maxWidth: 460 }}>
            The backend for {item?.label.toLowerCase() ?? "this module"} is ready; its screens arrive in a later build stage.
          </p>
          <ReturnLink />
        </div>
      </Card>
    </>
  );
}

/** A module the person's role does not include. The API refuses too; this just explains it. */
export function ModuleGuard({ module, children }: { module: string; children: React.ReactNode }) {
  const { hasModule } = useSession();
  if (hasModule(module)) return <>{children}</>;
  return (
    <Card>
      <div className="empty">
        <h3>Your role doesn't include this area</h3>
        <p style={{ margin: 0 }}>Ask an administrator if you need access.</p>
        <ReturnLink />
      </div>
    </Card>
  );
}

/**
 * Every module screen sits behind this (FE-P1-027): the role's modules and permissions from /me are
 * checked for the exact path before the screen mounts, so no form loads and no request is sent.
 */
export function RouteGuard({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { me, hasModule, can } = useSession();
  const decision = routeAccess(pathname, hasModule, can, me.role);
  if (decision.allowed) return <>{children}</>;
  return (
    <Card>
      <div className="empty" role="alert">
        <h3>{decision.reason === "invalid" ? "Invalid page address" : decision.reason === "permission" ? "Your role can't do this" : "Your role doesn't include this area"}</h3>
        <p style={{ margin: 0 }}>
          {decision.reason === "permission"
            ? `This screen needs the "${decision.rule.permission ?? decision.rule.anyPermission?.join(" or ")}" permission. You can still view the records your role allows.`
            : decision.reason === "invalid" ? "Open the page from the menu or check the address." : "Ask an administrator if you need access."}
        </p>
        <ReturnLink />
      </div>
    </Card>
  );
}

export function NotFound() {
  return (
    <Card>
      <div className="empty">
        <h3>Page not found</h3>
        <p style={{ margin: 0 }}>The address may be wrong, or the record belongs to a plant outside your access.</p>
        <ReturnLink />
      </div>
    </Card>
  );
}
