import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { Card, Spinner } from "./components/ui";
import { AccessGate, NoAccess } from "./app/AccessGate";
import { AppShell } from "./app/AppShell";
import { NAV } from "./app/nav";
import { landingPath } from "./app/routeAccess";
import { useSession } from "./app/session";
import {
  AcceptInvitationPage, ForgotPasswordPage, ResetPasswordPage, SignInPage, SignUpPage, TotpSetupPage, TwoFactorPage, VerifiedPage,
} from "./auth/AuthPages";
import { ComingSoon, ModuleGuard, NotFound, RouteGuard } from "./pages/Status";
import { ChunkBoundary } from "./components/ErrorBoundary";

const HomePage = lazy(() => import("./pages/Home").then((m) => ({ default: m.HomePage })));
const NotificationsPage = lazy(() => import("./pages/Notifications").then((m) => ({ default: m.NotificationsPage })));
const ApprovalsModule = lazy(() => import("./modules/approvals").then((m) => ({ default: m.ApprovalsModule })));
const PublicApprovalPage = lazy(() => import("./modules/approvals").then((m) => ({ default: m.PublicApprovalPage })));
const MastersModule = lazy(() => import("./modules/masters").then((m) => ({ default: m.MastersModule })));
const EngineeringModule = lazy(() => import("./modules/engineering").then((m) => ({ default: m.EngineeringModule })));
const ProcurementModule = lazy(() => import("./modules/procurement").then((m) => ({ default: m.ProcurementModule })));
const InventoryModule = lazy(() => import("./modules/inventory").then((m) => ({ default: m.InventoryModule })));
const ManufacturingModule = lazy(() => import("./modules/manufacturing").then((m) => ({ default: m.ManufacturingModule })));
const QualityModule = lazy(() => import("./modules/quality").then((m) => ({ default: m.QualityModule })));
const SalesModule = lazy(() => import("./modules/sales").then((m) => ({ default: m.SalesModule })));
const FinanceModule = lazy(() => import("./modules/finance").then((m) => ({ default: m.FinanceModule })));
const GstModule = lazy(() => import("./modules/finance").then((m) => ({ default: m.GstModule })));
const HrModule = lazy(() => import("./modules/people").then((m) => ({ default: m.HrModule })));
const KaizenModule = lazy(() => import("./modules/people").then((m) => ({ default: m.KaizenModule })));
const MaintenanceModule = lazy(() => import("./modules/people").then((m) => ({ default: m.MaintenanceModule })));
const SelfServiceModule = lazy(() => import("./modules/people").then((m) => ({ default: m.SelfServiceModule })));
const AdminModule = lazy(() => import("./modules/admin").then((m) => ({ default: m.AdminModule })));
const InterUnitModule = lazy(() => import("./modules/inter-unit").then((m) => ({ default: m.InterUnitModule })));
const ReportsModule = lazy(() => import("./modules/admin").then((m) => ({ default: m.ReportsModule })));

/**
 * Built modules: route prefix → element. Access to each path (module and, for write screens,
 * permission) is decided by the route registry in app/routeAccess.ts through RouteGuard.
 */
const MODULES: { path: string; element: React.ReactNode }[] = [
  { path: "approvals", element: <ApprovalsModule /> },
  { path: "masters", element: <MastersModule /> },
  { path: "engineering", element: <EngineeringModule /> },
  { path: "procurement", element: <ProcurementModule /> },
  { path: "inventory", element: <InventoryModule /> },
  { path: "manufacturing", element: <ManufacturingModule /> },
  { path: "quality", element: <QualityModule /> },
  { path: "sales", element: <SalesModule /> },
  { path: "finance", element: <FinanceModule /> },
  { path: "gst", element: <GstModule /> },
  { path: "maintenance", element: <MaintenanceModule /> },
  { path: "hr", element: <HrModule /> },
  { path: "my", element: <SelfServiceModule /> },
  { path: "kaizen", element: <KaizenModule /> },
  { path: "reports", element: <ReportsModule /> },
  { path: "inter-unit", element: <InterUnitModule /> },
  { path: "admin", element: <AdminModule /> },
];

/** Module screens not built yet: each top-level menu path shows an honest placeholder. */
const upcoming = NAV.flatMap((s) => s.items).filter((i) => i.to !== "/" && !MODULES.some((m) => i.to.slice(1).startsWith(m.path)));

function LandingPage() {
  const { me, hasModule, can } = useSession();
  if (me.role !== "OPERATOR") return <ChunkBoundary><HomePage /></ChunkBoundary>;
  const to = landingPath(me.role, hasModule, can);
  if (to !== "/") return <ChunkBoundary><HomePage /></ChunkBoundary>;
  return (
    <Card>
      <div className="empty" role="alert">
        <h3>You don't have access to Production Routes</h3>
        <p style={{ margin: 0 }}>Ask an administrator to check your Manufacturing access.</p>
      </div>
    </Card>
  );
}

function LegacyHomeRedirect() {
  const { me, hasModule, can } = useSession();
  return <Navigate to={me.role === "OPERATOR" ? landingPath(me.role, hasModule, can) : "/"} replace />;
}

export function App() {
  return (
    <Suspense fallback={<div className="center-screen"><Spinner /></div>}>
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/sign-up" element={<SignUpPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/verified" element={<VerifiedPage />} />
      <Route path="/two-factor" element={<TwoFactorPage />} />
      <Route path="/setup-2fa" element={<TotpSetupPage />} />
      <Route path="/accept-invitation/:id" element={<AcceptInvitationPage />} />
      <Route path="/no-access" element={<NoAccess />} />
      <Route path="/approve/:token" element={<PublicApprovalPage />} />

      <Route element={<AccessGate />}>
        <Route element={<AppShell />}>
          <Route index element={<LandingPage />} />
          <Route path="notifications" element={<ChunkBoundary><NotificationsPage /></ChunkBoundary>} />
          {MODULES.map((m) => (
            <Route key={m.path} path={`${m.path}/*`} element={<RouteGuard><ChunkBoundary>{m.element}</ChunkBoundary></RouteGuard>} />
          ))}
          {upcoming.map((item) => (
            <Route
              key={item.to}
              path={`${item.to.slice(1)}/*`}
              element={item.module ? <ModuleGuard module={item.module}><ComingSoon /></ModuleGuard> : <ComingSoon />}
            />
          ))}
          <Route path="home" element={<LegacyHomeRedirect />} />
          <Route path="*" element={<NotFound />} />
        </Route>
      </Route>
    </Routes>
    </Suspense>
  );
}
