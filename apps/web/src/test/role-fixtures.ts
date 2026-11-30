import { ids, makeMe } from "./utils";

const broad = "procurement inventory manufacturing quality sales finance gst maintenance hr kaizen reports admin routes ai";
const common = ["leave.apply", "kaizen.submit"];
// Representative BRD grants for frontend mocks. Runtime access always comes from /me.
export const roleFixtures = [
  ["ADMIN", broad, "admin approval.view_all approval.override", "Users & access", "/admin/users", ""],
  ["MD", broad, "approval.view_all", "Company settings", "/admin/settings", "/admin/users/new"],
  ["PLANT_HEAD", broad, "approval.view_all po.create inv.issue inv.count mfg.plan mfg.entry route.move indent.raise mnt.breakdown kaizen.manage", "Manufacturing", "/manufacturing", "/admin/users"],
  ["PURCHASE", "procurement inventory routes reports kaizen ai", "indent.raise po.create vendor.manage", "Procurement", "/procurement", "/inventory/issues/new"],
  ["STORES", "procurement inventory routes reports kaizen", "indent.raise grn.post inv.issue inv.transfer inv.count challan", "Inventory", "/inventory", "/sales/orders/new"],
  ["QA", "quality routes inventory manufacturing procurement reports", "qa.approve ncr indent.raise", "Quality", "/quality", "/manufacturing/work-orders/new"],
  ["PROD", "routes manufacturing inventory quality maintenance reports ai", "mfg.plan mfg.entry route.move inv.issue indent.raise mnt.breakdown", "Manufacturing", "/manufacturing", "/quality/plans/new"],
  ["SALES", "sales inventory reports ai", "sales.order sales.quote sales.dispatch challan scrap.sale", "Sales & dispatch", "/sales", "/procurement/purchase-orders/new"],
  ["ACCOUNTS", "finance gst procurement sales inventory maintenance reports ai", "fin.bill fin.voucher fin.pay asset.manage gst", "Finance", "/finance", "/sales/orders/new"],
  ["HR", "hr kaizen reports", "hr.manage kaizen.manage", "HR", "/hr", "/finance/bills/new"],
  ["MAINT", "maintenance inventory routes", "mnt mnt.breakdown indent.raise", "Maintenance", "/maintenance", "/manufacturing/work-orders/new"],
  ["OPERATOR", "routes manufacturing kaizen", "mfg.entry route.move mnt.breakdown", "Manufacturing", "/manufacturing", "/approvals"],
].map(([role, modules, grants, link, to, denied]) => ({ role, modules: modules.split(" "), grants: grants.split(" "), link, to, denied }));

export function brdSession(role: string) {
  const fixture = roleFixtures.find((row) => row.role === role);
  if (!fixture) throw new Error(`No role fixture for ${role}`);
  return makeMe({
    role, roles: [role], display_name: "Fixture User",
    modules: role === "OPERATOR" ? fixture.modules : ["home", "approvals", ...fixture.modules],
    permissions: [...common, ...fixture.grants],
    all_plants: ["ADMIN", "MD", "PLANT_HEAD"].includes(role),
    unit_ids: [ids.plantA],
  });
}
