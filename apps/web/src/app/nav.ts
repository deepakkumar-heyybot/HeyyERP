import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRight, BarChart3, Boxes, CalendarDays, Building2, ClipboardCheck, Cog, Factory, LayoutDashboard, IndianRupee, Landmark, Lightbulb,
  PackageSearch, Settings2, ShieldCheck, ShoppingCart, Truck, Users, Wrench, BookOpen, Award,
} from "lucide-react";

import { routeAccess } from "./routeAccess";

export type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Optional navigation module. Route access is also checked. */
  module?: string;
  badge?: "approvals";
  /** Permission the entry needs besides the module. */
  permission?: string;
  /** Other paths that count as this entry being open. */
  match?: string[];
  /** Hide the entry for people who have this module (they reach the screen from the module). */
  unlessModule?: string;
};

export type NavSection = { title?: string; items: NavItem[] };

export const NAV: NavSection[] = [
  {
    items: [
      { to: "/", label: "Dashboard", icon: LayoutDashboard },
      { to: "/approvals", label: "Approvals", icon: ClipboardCheck, module: "approvals", badge: "approvals" },
      { to: "/my/leave", label: "My leave", icon: CalendarDays },
      { to: "/my/appraisals", label: "My appraisals", icon: Award, permission: "leave.apply" },
      { to: "/procurement/my-indents", label: "My Indents", icon: ShoppingCart, permission: "indent.raise", unlessModule: "procurement", match: ["/procurement/indents/"] },
      { to: "/maintenance/breakdowns/new", label: "Report breakdown", icon: Wrench, unlessModule: "maintenance" },
      { to: "/kaizen/new", label: "Submit a kaizen idea", icon: Lightbulb, unlessModule: "kaizen" },
      { to: "/sales/challans/new", label: "New challan", icon: Truck, unlessModule: "sales" },
    ],
  },
  {
    title: "Master data",
    items: [
      { to: "/masters/plants", label: "Organisation", icon: Building2, match: ["/masters/departments", "/masters/stores"] },
      { to: "/masters/customers", label: "Customers & vendors", icon: Users, match: ["/masters/vendors"] },
      { to: "/engineering/items", label: "Items, BOMs, routes", icon: PackageSearch, match: ["/engineering"] },
      { to: "/masters/reference", label: "Reference data", icon: BookOpen },
    ],
  },
  {
    title: "Operations",
    items: [
      { to: "/procurement", label: "Procurement", icon: ShoppingCart, module: "procurement" },
      { to: "/inventory", label: "Inventory", icon: Boxes, module: "inventory" },
      { to: "/manufacturing", label: "Manufacturing", icon: Factory, module: "manufacturing" },
      { to: "/quality", label: "Quality", icon: ShieldCheck, module: "quality" },
      { to: "/sales", label: "Sales & dispatch", icon: Truck, module: "sales" },
      { to: "/inter-unit", label: "Inter-unit", icon: ArrowLeftRight },
    ],
  },
  {
    title: "Back office",
    items: [
      { to: "/finance", label: "Finance", icon: IndianRupee, module: "finance" },
      { to: "/gst", label: "GST & TDS", icon: Landmark, module: "gst" },
      { to: "/maintenance", label: "Maintenance", icon: Wrench, module: "maintenance" },
      { to: "/hr", label: "HR", icon: Users, module: "hr" },
      { to: "/kaizen", label: "Kaizen", icon: Lightbulb, module: "kaizen" },
      { to: "/reports", label: "Reports", icon: BarChart3, module: "reports" },
    ],
  },
  {
    title: "Administration",
    items: [
      { to: "/admin/users", label: "Users & access", icon: Settings2, module: "admin", permission: "admin", match: ["/admin/organization", "/admin/roles", "/admin/approval-rules", "/admin/audit-log", "/admin/jobs"] },
      { to: "/admin/settings", label: "Company settings", icon: Cog, module: "admin" },
    ],
  },
];

export function visibleNav(role: string, hasModule: (m: string) => boolean, can: (p: string) => boolean): NavSection[] {
  return NAV.map((s) => ({
    ...s,
    items: s.items.filter((i) =>
      routeAccess(i.to, hasModule, can, role).allowed &&
      (!i.module || hasModule(i.module)) &&
      (!i.permission || can(i.permission)) &&
      !(i.unlessModule && hasModule(i.unlessModule)),
    ),
  }))
    .filter((s) => s.items.length > 0);
}
