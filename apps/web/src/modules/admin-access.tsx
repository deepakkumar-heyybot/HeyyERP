import { Check } from "lucide-react";
import { useMemo } from "react";
import type { Schemas } from "../api/client";
import { Notice } from "../components/ui";

type AdminRole = Schemas["heyyerp_api__admin__users__RoleOut"];

/**
 * Plain-language descriptions for permission codes. Wording follows the BRD permission table
 * (section 3) and, for implementation-added codes, the screen each code unlocks in this frontend.
 * A code without a description is still shown by its code; nothing is granted from this list.
 */
export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  "indent.raise": "Raise and submit purchase indents",
  "po.create": "Create RFQs and purchase orders",
  "vendor.manage": "Onboard and maintain vendors",
  "cash.purchase": "Record cash purchases",
  "grn.post": "Post goods receipts (GRN)",
  "inv.issue": "Issue stock to production",
  "inv.transfer": "Transfer stock between stores and plants",
  "inv.count": "Run monthly stock counts",
  "sales.order": "Create sales orders and import customer schedules",
  "sales.quote": "Prepare quotations and price lists",
  "sales.dispatch": "Dispatch goods and raise invoices",
  challan: "Issue returnable and job-work challans",
  "scrap.sale": "Draft scrap and old-asset sales",
  "mfg.plan": "Plan production: work orders, compounds, machines",
  "mfg.entry": "Record shift production entries",
  "route.move": "Move lots through production route stages",
  "qa.approve": "Decide QA gates, inspections and holds",
  ncr: "Raise and progress NCRs (8D)",
  mnt: "Plan maintenance and close breakdowns",
  "mnt.breakdown": "Report a machine breakdown",
  "asset.manage": "Register fixed assets and run depreciation",
  "fin.voucher": "Post vouchers, journals and customer receipts",
  "fin.bill": "Book and match supplier bills",
  "fin.pay": "Run and record supplier payments",
  gst: "GST returns, e-invoice and e-way bill references",
  "hr.manage": "Maintain employees, attendance and appraisals",
  payroll: "Payroll (phase 2 in the BRD)",
  "kaizen.submit": "Submit kaizen improvement ideas",
  "kaizen.manage": "Evaluate kaizen ideas and record savings",
  "leave.apply": "Apply for leave and self-appraisal",
  admin: "Administer users, approval rules and company settings",
  ai: "Use the AI copilot",
  "approval.view_all": "See all pending approvals, not only their own",
  "approval.override": "Decide an approval step as an override",
  "item.manage": "Maintain the item master",
  "bom.manage": "Maintain bills of material",
  "route.manage": "Maintain production routes",
  "customer.manage": "Maintain customers and customer part numbers",
  "org.manage": "Maintain plants, departments and stores",
  "refdata.manage": "Maintain tax codes, categories and payment terms",
};

export const MODULE_LABELS: Readonly<Record<string, string>> = {
  home: "Dashboard", approvals: "Approvals", procurement: "Procurement", inventory: "Inventory", routes: "Production routes",
  manufacturing: "Manufacturing", quality: "Quality", sales: "Sales & dispatch", finance: "Finance", gst: "GST & TDS",
  maintenance: "Maintenance", hr: "HR", kaizen: "Kaizen", reports: "Reports", admin: "Administration", ai: "AI copilot",
};

/** Every module and permission that appears in the role catalog returned by GET /admin/roles. */
export function catalogGrants(roles: AdminRole[]) {
  return {
    modules: [...new Set(roles.flatMap((role) => role.modules))].sort(),
    permissions: [...new Set(roles.flatMap((role) => role.permissions))].sort(),
  };
}

function GrantList({ kind, all, granted, labels }: { kind: string; all: string[]; granted: string[]; labels: Readonly<Record<string, string>> }) {
  if (!all.length) return <p className="small muted">No {kind} in the role catalog.</p>;
  return (
    <ul className="access-grid" aria-label={kind}>
      {all.map((code) => {
        const has = granted.includes(code);
        return (
          <li key={code} className={has ? "is-granted" : undefined}>
            <span className="access-mark" aria-hidden="true">{has ? <Check size={13} strokeWidth={3} /> : null}</span>
            <span className="access-copy">
              <code>{code}</code>
              {labels[code] && <span>{labels[code]}</span>}
              <span className="sr-only">{has ? "Granted" : "Not granted"}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Read-only view of what a role grants. Permissions belong to the role in this API: there is no
 * per-person permission override, so nothing here is editable. Custom-role editing needs the
 * role-administration endpoints that are not in the bundled contract (see the completion report).
 */
export function RoleGrantsGrid({ role, roles, compact = false }: { role: AdminRole; roles: AdminRole[]; compact?: boolean }) {
  const all = catalogGrants(roles);
  return (
    <div className="stack" style={{ gap: 4 }}>
      {!compact && <p className="small muted" style={{ margin: 0 }}>
        {role.name} grants {role.modules.length} {role.modules.length === 1 ? "module" : "modules"} and {role.permissions.length} {role.permissions.length === 1 ? "permission" : "permissions"}.
        Ticked boxes come from the role; a person's access changes only by assigning a different role.
      </p>}
      <h3 className="access-section-title">Modules ({role.modules.length})</h3>
      <GrantList kind="Modules" all={all.modules} granted={role.modules} labels={MODULE_LABELS} />
      <h3 className="access-section-title">Permissions ({role.permissions.length})</h3>
      <GrantList kind="Permissions" all={all.permissions} granted={role.permissions} labels={PERMISSION_LABELS} />
    </div>
  );
}

/** Roles × modules overview, read from the same catalog. */
export function RoleAccessMatrix({ roles }: { roles: AdminRole[] }) {
  const { modules } = catalogGrants(roles);
  if (!modules.length) return null;
  return (
    <div className="table-wrap" role="region" aria-label="Role access matrix" tabIndex={0}>
      <table className="table access-matrix" aria-label="Modules granted by each role">
        <thead><tr><th scope="col">Role</th>{modules.map((module) => <th scope="col" key={module}>{MODULE_LABELS[module] ?? module}</th>)}</tr></thead>
        <tbody>
          {roles.map((role) => (
            <tr key={role.code}>
              <th scope="row"><span className="strong">{role.name}</span> <span className="mono small muted">{role.code}</span></th>
              {modules.map((module) => {
                const has = role.modules.includes(module);
                return <td key={module}>{has ? <><Check size={16} aria-hidden="true" color="var(--accent)" /><span className="sr-only">Granted</span></> : <span className="muted" aria-label="Not granted">—</span>}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Honest list of the administration features the backend has but this release does not expose. */
export function PendingAdminCapabilities() {
  return (
    <Notice>
      Custom role creation and editing, shop-floor worker accounts (no e-mail), shop-floor terminals, customer-portal
      users and bulk approval are not available in this release. Their request formats are not in the bundled API
      contract, so they stay deferred until the backend contract is confirmed.
    </Notice>
  );
}

/**
 * Plant-scope rule from the API's user model (all_plants=true with no plant list, or all_plants=false with at
 * least one plant). Only checked when the submitted change touches plant access, so unrelated edits still save.
 */
export function checkPlantScope(body: Record<string, unknown>, record?: Record<string, unknown>): Record<string, string> | null {
  if (!("all_plants" in body) && !("unit_ids" in body)) return null;
  const allPlants = "all_plants" in body ? body.all_plants : record?.all_plants;
  if (allPlants === true || allPlants === "true") return null;
  const units = "unit_ids" in body ? body.unit_ids : record?.unit_ids;
  if (Array.isArray(units) && units.length > 0) return null;
  return { unit_ids: "Choose at least one plant, or set Plant access to All plants." };
}


/** Only the administrator role may hold these; they are shown but cannot be ticked for anyone else. */
const ADMIN_ONLY_PERMISSIONS = ["admin", "approval.override"];

export type Access = { permissions: string[]; modules: string[] };

/** Is the tick set the role's own? */
export function sameAccess(a: Access, b: Access) {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((code) => y.includes(code));
  return same(a.permissions, b.permissions) && same(a.modules, b.modules);
}

function TickList({ kind, all, ticked, defaults, labels, locked, disabled, onToggle }: {
  kind: string; all: string[]; ticked: string[]; defaults: string[]; labels: Readonly<Record<string, string>>;
  locked: (code: string) => boolean; disabled: boolean; onToggle: (code: string, on: boolean) => void;
}) {
  return (
    <ul className="access-grid access-edit" aria-label={kind}>
      {all.map((code) => {
        const on = ticked.includes(code);
        const isDefault = defaults.includes(code);
        const note = on && !isDefault ? "Extra: added for this person" : !on && isDefault ? "Removed from this person" : isDefault ? "Role default" : "";
        const stop = disabled || (locked(code) && !on);
        return (
          <li key={code} className={`${on ? "is-granted" : ""} ${on && !isDefault ? "is-extra" : ""} ${!on && isDefault ? "is-removed" : ""}`}>
            <label className="access-pick">
              <input type="checkbox" checked={on} disabled={stop} onChange={(event) => onToggle(code, event.target.checked)} />
              <span className="access-copy">
                <code>{code}</code>
                {labels[code] && <span>{labels[code]}</span>}
                {note && <span className="access-note">{note}</span>}
                {locked(code) && !isDefault && <span className="access-note">Administrator only</span>}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Tick boxes for a person's access. A role's own permissions start ticked; untick one to take it away
 * from this person, tick another to give them something their role does not. The role itself is never
 * changed. The server stores only the difference from the role.
 */
export function AccessEditor({ role, roles, value, onChange, disabled = false }: {
  role: AdminRole; roles: AdminRole[]; value: Access; onChange: (next: Access) => void; disabled?: boolean;
}) {
  const all = useMemo(() => catalogGrants(roles), [roles]);
  const toggle = (kind: keyof Access) => (code: string, on: boolean) =>
    onChange({ ...value, [kind]: on ? [...new Set([...value[kind], code])].sort() : value[kind].filter((c) => c !== code) });
  const base: Access = { permissions: role.permissions, modules: role.modules };
  const changed = !sameAccess(value, base);
  return (
    <div className="stack" style={{ gap: 4 }}>
      <p className="small muted" style={{ margin: 0 }}>
        {role.name}'s own access is ticked. Untick to take something away from this person, or tick more to give extra access. The role itself does not change.
      </p>
      <h3 className="access-section-title">Modules ({value.modules.length})</h3>
      <TickList kind="Modules" all={all.modules} ticked={value.modules} defaults={role.modules} labels={MODULE_LABELS}
        locked={(code) => code === "admin"} disabled={disabled} onToggle={toggle("modules")} />
      <h3 className="access-section-title">Permissions ({value.permissions.length})</h3>
      <TickList kind="Permissions" all={all.permissions} ticked={value.permissions} defaults={role.permissions} labels={PERMISSION_LABELS}
        locked={(code) => ADMIN_ONLY_PERMISSIONS.includes(code)} disabled={disabled} onToggle={toggle("permissions")} />
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-sm" disabled={disabled || !changed} onClick={() => onChange(base)}>Back to the role's defaults</button>
        {changed && <span className="small muted">Different from the role</span>}
      </div>
    </div>
  );
}
