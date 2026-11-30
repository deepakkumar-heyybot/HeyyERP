/**
 * Which screens a role may open (FE-P1-027). Checked before a screen mounts, so a pasted link to a
 * form the role cannot use never loads the form or calls the API. Each rule mirrors the permission
 * the API itself enforces for that screen's main request; the API still refuses on its own.
 *
 * Rules are tried in order: write routes first, then module areas. Master data and engineering
 * reads are open to every signed-in person because the API lets everyone read them.
 */
export type RouteRule = {
  pattern: RegExp;
  module?: string;
  /** Permission that can open this exact route without the module. */
  withoutModulePermission?: string;
  permission?: string;
  /** Any one of these permissions is enough. */
  anyPermission?: string[];
  /** Any one of these modules is enough (for hubs that combine two modules' screens). */
  anyModule?: string[];
};

// Match React Router's default case-insensitive paths without changing the URL passed to the page.
const W = (path: string, permission: string): RouteRule => ({ pattern: new RegExp(`^${path.replace(/\//g, "\\/")}/?$`, "i"), permission });

export const ROUTE_RULES: RouteRule[] = [
  // Create screens (permission of the POST they send)
  W("/masters/plants/new", "org.manage"),
  W("/masters/departments/new", "org.manage"),
  W("/masters/stores/new", "org.manage"),
  W("/masters/customers/new", "customer.manage"),
  W("/masters/vendors/new", "vendor.manage"),
  W("/engineering/items/new", "item.manage"),
  W("/engineering/boms/new", "bom.manage"),
  W("/engineering/routes/new", "route.manage"),
  W("/procurement/indents/new", "indent.raise"),
  W("/procurement/rfqs/new", "po.create"),
  W("/procurement/purchase-orders/new", "po.create"),
  W("/inventory/issues/new", "inv.issue"),
  W("/inventory/transfers/new", "inv.transfer"),
  W("/inventory/counts/new", "inv.count"),
  W("/manufacturing/work-orders/new", "mfg.plan"),
  W("/manufacturing/lots/new", "route.move"),
  W("/manufacturing/batches/new", "route.move"),
  W("/manufacturing/compounds/new", "mfg.plan"),
  W("/manufacturing/machines/new", "mfg.plan"),
  W("/manufacturing/shift-entries/new", "mfg.entry"),
  W("/quality/ncrs/new", "ncr"),
  W("/quality/plans/new", "qa.approve"),
  W("/quality/instruments/new", "qa.approve"),
  W("/sales/orders/new", "sales.order"),
  W("/sales/quotes/new", "sales.quote"),
  W("/sales/challans/new", "challan"),
  W("/sales/schedule-imports/new", "sales.order"),
  W("/sales/scrap-sales/new", "scrap.sale"),
  W("/finance/bills/new", "fin.bill"),
  W("/finance/receipts/new", "fin.voucher"),
  W("/finance/journals/new", "fin.voucher"),
  W("/finance/assets/new", "asset.manage"),
  W("/maintenance/pm/new", "mnt"),
  // A shop-floor reporter may report a breakdown without the maintenance module.
  W("/maintenance/breakdowns/new", "mnt.breakdown"),
  W("/hr/employees/new", "hr.manage"),
  W("/kaizen/new", "kaizen.submit"),

  // Administration reads are admin-only in the API; company settings are readable by everyone in the module.
  { pattern: /^\/admin\/settings\/?$/i, module: "admin" },
  { pattern: /^\/admin(\/|$)/i, module: "admin", permission: "admin" },

  // Self-service
  { pattern: /^\/my\/appraisals(\/|$)/i, permission: "leave.apply" },
  { pattern: /^\/my(\/|$)/i },

  // Module areas
  { pattern: /^\/approvals(\/|$)/i, module: "approvals" },
  W("/procurement/my-indents", "indent.raise"),
  {
    pattern: /^\/procurement\/indents\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i,
    module: "procurement",
    withoutModulePermission: "indent.raise",
  },
  { pattern: /^\/procurement(\/|$)/i, module: "procurement" },
  { pattern: /^\/inventory(\/|$)/i, module: "inventory" },
  { pattern: /^\/manufacturing(\/|$)/i, module: "manufacturing" },
  { pattern: /^\/quality(\/|$)/i, module: "quality" },
  { pattern: /^\/sales(\/|$)/i, module: "sales" },
  { pattern: /^\/finance(\/|$)/i, module: "finance" },
  { pattern: /^\/gst(\/|$)/i, module: "gst" },
  { pattern: /^\/maintenance(\/|$)/i, module: "maintenance" },
  { pattern: /^\/hr(\/|$)/i, module: "hr" },
  { pattern: /^\/kaizen(\/|$)/i, module: "kaizen" },
  { pattern: /^\/reports(\/|$)/i, module: "reports" },
  // Inter-unit hub: transfers (inventory) and inter-unit invoices (sales); each section checks its own module.
  { pattern: /^\/inter-unit(\/|$)/i, anyModule: ["inventory", "sales"] },
  { pattern: /^\/(masters|engineering)(\/|$)/i },
];

// React Router decodes segments independently and keeps encoded slashes inside their segment.
export function routePathname(to: string): string | null {
  const [pathname] = to.split(/[?#]/, 1);
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
  try {
    const decoded = pathname.split("/").map((segment) => decodeURIComponent(segment).replace(/\//g, "%2F")).join("/");
    return decoded.replace(/\/+$/, "") || "/";
  } catch {
    return null;
  }
}

export type AccessDecision =
  | { allowed: true }
  | { allowed: false; reason: "invalid" | "role" | "module" }
  | { allowed: false; reason: "permission"; rule: RouteRule };

/** Write rules can allow an individual action without opening its parent module. */
export function routeAccess(to: string, hasModule: (m: string) => boolean, can: (p: string) => boolean, role?: string): AccessDecision {
  const pathname = routePathname(to);
  if (pathname === null) return { allowed: false, reason: "invalid" };
  if (role === "OPERATOR" && /^\/approvals(?:\/|$)/i.test(pathname)) return { allowed: false, reason: "role" };
  const rule = ROUTE_RULES.find((candidate) => candidate.pattern.test(pathname));
  if (!rule) return { allowed: true };
  if (rule.module && !hasModule(rule.module) && !(rule.withoutModulePermission && can(rule.withoutModulePermission))) {
    return { allowed: false, reason: "module" };
  }
  if (rule.anyModule && !rule.anyModule.some(hasModule)) return { allowed: false, reason: "module" };
  if (rule.permission && !can(rule.permission)) return { allowed: false, reason: "permission", rule };
  if (rule.anyPermission && !rule.anyPermission.some(can)) return { allowed: false, reason: "permission", rule };
  return { allowed: true };
}

const OPERATOR_BOARD = "/manufacturing/board";

/** For an Operator without board access, the root shows an access message. */
export function landingPath(role: string, hasModule: (m: string) => boolean, can: (p: string) => boolean): string {
  return role === "OPERATOR" && routeAccess(OPERATOR_BOARD, hasModule, can, role).allowed ? OPERATOR_BOARD : "/";
}
