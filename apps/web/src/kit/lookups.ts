/**
 * How a form field that holds an id is filled: which list endpoint offers the choices and how a
 * row is labelled. Keyed by the field name used in the API's request bodies.
 */
type Row = Record<string, unknown>;
export type Lookup = {
  path: string;
  value: string;
  label: (r: Row) => string;
  /** The list endpoint takes a free-text `q` filter. */
  search?: boolean;
  query?: Record<string, unknown>;
  /** Choices belong to one plant: the list is filtered by the form's plant (FE-P1-029). */
  scoped?: boolean;
  /** What one choice is called, for messages ("No stores to choose from"). */
  noun?: string;
  /**
   * When the list is refused (403), may the person type an id instead? Only where an operator can
   * actually learn the id from another screen; otherwise the picker says the list is not available.
   */
  idFallback?: boolean;
};

const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const codeName = (r: Row) => [s(r.code), s(r.name)].filter(Boolean).join(" · ");

const plants: Lookup = { path: "/org/units", value: "unit_id", label: codeName, query: { active: true }, noun: "plants" };
const stores: Lookup = { path: "/org/stores", value: "store_id", label: codeName, query: { active: true }, scoped: true, noun: "stores" };
const items: Lookup = { path: "/product/items", value: "item_id", label: (r) => `${s(r.code)} · ${s(r.name)} (${s(r.uom_code)})`, search: true, query: { active: true } };
const vendors: Lookup = { path: "/parties/vendors", value: "vendor_id", label: (r) => `${codeName(r)}${r.status !== "APPROVED" ? ` (${s(r.status).toLowerCase().replace(/_/g, " ")})` : ""}`, search: true };
const customers: Lookup = { path: "/parties/customers", value: "customer_id", label: codeName, search: true, query: { active: true } };
const employees: Lookup = { path: "/hr/employees", value: "employee_id", label: (r) => `${s(r.employee_no)} · ${s(r.full_name)}`, search: true, noun: "employees" };
const accounts: Lookup = { path: "/finance/accounts", value: "account_id", label: codeName, query: { active: true }, scoped: true, noun: "accounts" };
// The people directory is admin-only in the API; non-admins cannot learn a user id elsewhere.
const users: Lookup = { path: "/admin/users", value: "user_id", label: (r) => `${s(r.display_name) || s(r.email)} (${s(r.role)})`, noun: "people" };

export const LOOKUPS: Record<string, Lookup> = {
  unit_id: plants, unit_ids: plants, from_unit_id: plants, to_unit_id: plants,
  store_id: stores, from_store_id: stores, to_store_id: stores, default_store_id: stores, fg_store_id: stores,
  item_id: items, component_item_id: items, output_item_id: items, part_item_id: items,
  vendor_id: vendors, vendor_ids: vendors,
  customer_id: customers,
  uom_code: { path: "/ref/uom", value: "code", label: (r) => `${s(r.code)} · ${s(r.name)}` },
  route_code: { path: "/product/routes", value: "code", label: (r) => `${s(r.code)} · ${s(r.name)}`, query: { active: true } },
  tax_code_id: { path: "/ref/tax-codes", value: "tax_code_id", label: (r) => `${s(r.code)} (${Number(r.gst_rate)}%)`, query: { active: true } },
  payment_term_id: { path: "/ref/payment-terms", value: "payment_term_id", label: (r) => `${s(r.name)} (${s(r.due_days)} days)` },
  category_id: { path: "/ref/item-categories", value: "category_id", label: codeName },
  parent_category_id: { path: "/ref/item-categories", value: "category_id", label: codeName },
  department_id: { path: "/org/departments", value: "department_id", label: codeName, query: { active: true }, scoped: true },
  parent_department_id: { path: "/org/departments", value: "department_id", label: codeName, query: { active: true }, scoped: true },
  machine_id: { path: "/manufacturing/machines", value: "machine_id", label: codeName, query: { active: true }, scoped: true },
  mould_id: { path: "/manufacturing/moulds", value: "mould_id", label: (r) => `${s(r.code)}${r.part_code ? ` · ${s(r.part_code)}` : ""}`, query: { active: true }, scoped: true },
  compound_id: { path: "/manufacturing/compounds", value: "compound_id", label: codeName, query: { active: true } },
  employee_id: employees, manager_id: employees,
  account_id: accounts, expense_account_id: accounts,
  leave_type_id: { path: "/hr/leave-types", value: "leave_type_id", label: (r) => `${s(r.name)}${r.unpaid ? " (unpaid)" : ""}` },
  work_order_id: { path: "/manufacturing/work-orders", value: "work_order_id", label: (r) => `${s(r.work_order_no)} · ${s(r.item_code)} (${s(r.status).toLowerCase().replace(/_/g, " ")})`, scoped: true },
  so_id: { path: "/sales/orders", value: "so_id", label: (r) => `${s(r.so_no)} · ${s(r.customer_name)}` },
  po_id: { path: "/procurement/purchase-orders", value: "po_id", label: (r) => `${s(r.po_no)} · ${s(r.vendor_name)} (${s(r.status).toLowerCase().replace(/_/g, " ")})` },
  indent_ids: { path: "/procurement/indents", value: "indent_id", label: (r) => `${s(r.indent_no)} · ${s(r.indent_type)}`, query: { status: "APPROVED" } },
  rfq_id: { path: "/procurement/rfqs", value: "rfq_id", label: (r) => `${s(r.rfq_no)} (${s(r.status).toLowerCase()})` },
  instrument_id: { path: "/quality/instruments", value: "instrument_id", label: (r) => `${codeName(r)} (${s(r.calibration_status).toLowerCase().replace(/_/g, " ")})`, query: { active: true }, scoped: true },
  lot_id: { path: "/inventory/stock", value: "lot_id", label: (r) => `${s(r.lot_no)} · ${s(r.item_code)} · ${s(r.available)} ${s(r.uom_code)} in ${s(r.store_code)}`, scoped: true },
  user_id: users, to_user_id: users, owner_user_id: users, actor_user_id: users,
  bill_id: { path: "/finance/bills", value: "bill_id", label: (r) => `${s(r.supplier_invoice_no)} · ${s(r.vendor_code)} · ${s(r.outstanding)} due` },
  invoice_id: { path: "/sales/invoices", value: "invoice_id", label: (r) => `${s(r.invoice_no)} · ${s(r.customer_code)} · ${s(r.outstanding)} due` },
  transfer_id: { path: "/inventory/transfers", value: "transfer_id", label: (r) => `${s(r.transfer_no)}` },
};

/** NCR source pickers, one per source type the API resolves (FE-P1-017). */
export const NCR_SOURCES: Record<string, Lookup | null> = {
  STOCK_LOT: { path: "/inventory/stock", value: "lot_id", label: (r) => `${s(r.lot_no)} · ${s(r.item_code)} in ${s(r.store_code)}`, scoped: true, noun: "stock lots" },
  COMPOUND_BATCH: { path: "/manufacturing/batches", value: "batch_id", label: (r) => `${s(r.batch_no)} · ${s(r.compound_code)} (${s(r.status).toLowerCase()})`, noun: "compound batches" },
  PROD_LOT: { path: "/manufacturing/lots", value: "prod_lot_id", label: (r) => `${s(r.lot_no)} · ${s(r.item_code)} at ${s(r.stage_name)}`, noun: "production lots" },
  SUPPLIER: vendors,
  CUSTOMER_COMPLAINT: { ...customers, query: {} },
  GRN_LINE: null, // no list of receipt lines: raised from the goods receipt itself
};
for (const [k, v] of Object.entries(NCR_SOURCES)) if (v) LOOKUPS[`ncr_source_${k}`] = v;

export function lookupFor(name: string): Lookup | undefined {
  return LOOKUPS[name];
}
