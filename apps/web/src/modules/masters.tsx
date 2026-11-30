import { useState, type ReactNode } from "react";
import { Route, Routes } from "react-router-dom";
import { useSession } from "../app/session";
import type { components } from "../api/schema";
import { StatusBadge } from "../components/ui";
import { AutoView, Facts } from "../kit/AutoView";
import { ActionButton, CreatePage, DetailPage, ListPage, type ActionDef } from "../kit/Resource";
import { Panel, Tabbed, editAction, ncrAction } from "./common";
import { CustomerStatement } from "./finance-views";

type Row = Record<string, unknown>;
type Schema = components["schemas"];

function MasterSections({ sections }: { sections: Record<string, ReactNode> }) {
  const [selected, setSelected] = useState("Overview");
  const current = Object.hasOwn(sections, selected) ? selected : "Overview";
  return <>
    <div className="row" role="group" aria-label="Record details">
      {Object.keys(sections).map((label) => <button key={label} type="button" aria-pressed={label === current}
        className={`btn btn-sm${label === current ? " btn-primary" : ""}`} onClick={() => setSelected(label)}>{label}</button>)}
    </div>
    {sections[current]}
  </>;
}

const orgTabs = [
  { to: "/masters/plants", label: "Plants" },
  { to: "/masters/departments", label: "Departments" },
  { to: "/masters/stores", label: "Stores" },
];
const partyTabs = [
  { to: "/masters/customers", label: "Customers" },
  { to: "/masters/vendors", label: "Vendors" },
];
const refTabs = [
  { to: "/masters/reference", label: "Payment terms", end: true },
  { to: "/masters/reference/tax-codes", label: "Tax codes" },
  { to: "/masters/reference/categories", label: "Item categories" },
  { to: "/masters/reference/uom", label: "Units of measure" },
];
const active = { key: "active", label: "Status", render: (r: Row) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> };

function inlineEdit(path: string, permission: string, params?: (r: Row) => Record<string, string>): (r: Row) => React.ReactNode {
  const a: ActionDef = { ...editAction(path, permission), tone: "default", params };
  return (r) => <ActionButton action={a} record={r} />;
}

/* ---------- Plants ---------- */
const Plants = () => (
  <Tabbed title="Organisation" tabs={orgTabs}>
    <ListPage embedded title="Plants" path="/org/units" filters={[{ name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "gstin", label: "GSTIN" }, { key: "state_code", label: "State" }, active]}
      rowLink={(r) => `/masters/plants/${r.unit_id}`} create={{ to: "/masters/plants/new", label: "New plant", permission: "org.manage" }} />
  </Tabbed>
);
function PlantDetail() {
  const { can, scopeVersion } = useSession();
  return (
    <DetailPage path="/org/units/{unit_id}" idParam="unit_id" crumbs={[{ label: "Plants", to: "/masters/plants" }]}
      title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
      actions={[editAction("/org/units/{unit_id}", "org.manage"), { label: "Set address", method: "PUT", path: "/org/units/{unit_id}/address", permission: "org.manage" }]}
      render={(r) => <MasterSections key={`${r.unit_id}/${scopeVersion}`} sections={{
        Overview: <AutoView data={r} />,
        ...(can("org.manage") && { "Invoice print profile": (
          <Panel title="Invoice print profile" path="/org/units/{unit_id}/print-profile" params={{ unit_id: String(r.unit_id) }} record={r}
            notFound="No print profile yet. Invoices use defaults."
            render={(d) => {
              const { legal_name, bank_details, terms, signatory, footer } = d as Schema["ProfileOut"];
              return <div className="card-body"><Facts data={{ legal_name, bank_details, terms, signatory, footer }} /></div>;
            }}
            actions={[{ label: "Edit print profile", method: "PUT", path: "/org/units/{unit_id}/print-profile", permission: "org.manage" }]} />
        ) }),
      }} />} />
  );
}

/* ---------- Departments ---------- */
const Departments = () => (
  <Tabbed title="Organisation" tabs={orgTabs}>
    <ListPage embedded title="Departments" path="/org/departments" plantParam="unit_id" filters={[{ name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "head_role_code", label: "Head role" }, active]}
      rowLink={(r) => `/masters/departments/${r.department_id}`} create={{ to: "/masters/departments/new", label: "New department", permission: "org.manage" }} />
  </Tabbed>
);
function organisationActions(kind: "department" | "store", path: string, editFields: string[]): ActionDef[] {
  return [
    { ...editAction(path, "org.manage"), overrides: (r) => ({ active: { visibleWhen: () => !r.active } }) },
    { label: `Deactivate ${kind}`, submitLabel: "Deactivate", method: "PATCH", path, permission: "org.manage", tone: "danger",
      when: (r) => r.active === true, overrides: {
        ...Object.fromEntries(editFields.map((field) => [field, { visibleWhen: () => false }])),
        active: { hidden: true, default: false },
      },
      extra: (r) => <p>Deactivate {String(r.code)} · {String(r.name)}?</p>,
    },
  ];
}
const DepartmentDetail = () => (
  <DetailPage path="/org/departments/{department_id}" idParam="department_id" crumbs={[{ label: "Departments", to: "/masters/departments" }]}
    title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
    actions={organisationActions("department", "/org/departments/{department_id}", ["name", "unit_id", "parent_department_id", "head_role_code"])} />
);

/* ---------- Stores ---------- */
const Stores = () => (
  <Tabbed title="Organisation" tabs={orgTabs}>
    <ListPage embedded title="Stores" path="/org/stores" plantParam="unit_id" filters={["store_type", { name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "store_type", label: "Type", render: (r) => String(r.store_type).replace(/_/g, " ").toLowerCase() }, active]}
      rowLink={(r) => `/masters/stores/${r.store_id}`} create={{ to: "/masters/stores/new", label: "New store", permission: "org.manage" }} />
  </Tabbed>
);
const StoreDetail = () => (
  <DetailPage path="/org/stores/{store_id}" idParam="store_id" crumbs={[{ label: "Stores", to: "/masters/stores" }]}
    title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
    actions={organisationActions("store", "/org/stores/{store_id}", ["name", "store_type"])}
    related={[{ title: "Stock in this store", path: "/inventory/stock", query: (r) => ({ store_id: r.store_id, limit: 50 }), columns: ["lot_no", "item_code", "item_name", "lot_status", "on_hand", "available", "expiry_at"], rowLink: (x) => `/inventory/lots/${x.lot_id}` }]} />
);

/* ---------- Customers ---------- */
const Customers = () => (
  <Tabbed title="Customers & vendors" tabs={partyTabs}>
    <ListPage embedded title="Customers" path="/parties/customers" filters={["q", { name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "gstin", label: "GSTIN" }, { key: "credit_limit" }, active]}
      rowLink={(r) => `/masters/customers/${r.customer_id}`} create={{ to: "/masters/customers/new", label: "New customer", permission: "customer.manage" }} />
  </Tabbed>
);
function CustomerDetail() {
  const { hasModule, scopeVersion } = useSession();
  return (
    <DetailPage path="/parties/customers/{customer_id}" idParam="customer_id" crumbs={[{ label: "Customers", to: "/masters/customers" }]}
      title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
      actions={[editAction("/parties/customers/{customer_id}", "customer.manage"), { label: "Set address", method: "PUT", path: "/parties/customers/{customer_id}/address", permission: "customer.manage" },
        { ...ncrAction("CUSTOMER_COMPLAINT", "customer_id"), label: "Log complaint (NCR)" }]}
      render={(r) => <MasterSections key={`${r.customer_id}/${scopeVersion}`} sections={{
        Overview: <AutoView data={r} />,
        ...(hasModule("sales") && {
          "Credit position": <Panel title="Credit position" path="/sales/customers/{customer_id}/credit" params={{ customer_id: String(r.customer_id) }} />,
          "Sales orders": <Panel title="Sales orders" path="/sales/orders" query={{ customer_id: r.customer_id, limit: 20 }}
            columns={["so_no", "customer_po_no", "order_date", "status"]} rowLink={(x) => `/sales/orders/${x.so_id}`} />,
        }),
        ...(hasModule("finance") && { Statement: <CustomerStatement customerId={String(r.customer_id)} heading="Statement" /> }),
      }} />} />
  );
}

/* ---------- Vendors ---------- */
const Vendors = () => (
  <Tabbed title="Customers & vendors" tabs={partyTabs}>
    <ListPage embedded title="Vendors" path="/parties/vendors" filters={["q", "vendor_status"]}
      columns={[{ key: "code" }, { key: "name" }, { key: "gstin", label: "GSTIN" }, { key: "msme_flag", label: "MSME" }, { key: "status" }]}
      rowLink={(r) => `/masters/vendors/${r.vendor_id}`} create={{ to: "/masters/vendors/new", label: "New vendor", permission: "vendor.manage" }} />
  </Tabbed>
);
function VendorDetail() {
  const { can, hasModule, scopeVersion } = useSession();
  return (
    <DetailPage path="/parties/vendors/{vendor_id}" idParam="vendor_id" crumbs={[{ label: "Vendors", to: "/masters/vendors" }]}
      title={(r) => `${r.code} · ${r.name}`}
      subtitle={(r) => r.status === "PENDING_APPROVAL" ? "New vendors need approval before RFQs or purchase orders." : undefined}
      actions={[
        editAction("/parties/vendors/{vendor_id}", "vendor.manage"),
        { label: "Submit for approval", method: "POST", path: "/approvals", permission: "vendor.manage", tone: "primary",
          when: (r) => r.status === "PENDING_APPROVAL",
          overrides: (r) => ({ document_type: { hidden: true, default: "vendor" }, document_id: { hidden: true, default: r.vendor_id } }),
          then: (res) => (res.approval_id ? `/approvals/${res.approval_id}` : undefined) },
        ncrAction("SUPPLIER", "vendor_id"),
        { label: "Deactivate", method: "POST", path: "/parties/vendors/{vendor_id}/deactivate", permission: "vendor.manage", tone: "danger",
          when: (r) => r.status !== "INACTIVE" && r.status !== "BLOCKED", confirm: "Deactivate this vendor? Open orders are not affected; no new RFQs or orders can be raised." },
      ]}
      render={(r) => <MasterSections key={`${r.vendor_id}/${scopeVersion}`} sections={{
        Overview: <AutoView data={r} />,
        ...(can("fin.pay") && { "Bank account": (
            <Panel title="Bank account" path="/finance/vendors/{vendor_id}/bank-account" params={{ vendor_id: String(r.vendor_id) }} record={r}
              notFound="No bank account on file." actions={[{ label: "Set bank account", method: "PUT", path: "/finance/vendors/{vendor_id}/bank-account", permission: "fin.pay" }]}
              render={(d) => {
                const { account_holder, account_no_masked, ifsc, bank_name } = d as Schema["BankOut"];
                return <div className="card-body"><Facts data={{ account_holder, account_no_masked, ifsc, bank_name }} /></div>;
              }} />
        ) }),
        ...(hasModule("procurement") && { "Purchase orders": <Panel title="Purchase orders" path="/procurement/purchase-orders"
          query={{ vendor_id: r.vendor_id, limit: 20 }} columns={["po_no", "unit_code", "status", "created_at"]}
          rowLink={(x) => `/procurement/purchase-orders/${x.po_id}`}
          moreTo={`/procurement/purchase-orders?vendor_id=${encodeURIComponent(String(r.vendor_id))}`} /> }),
      }} />} />
  );
}

/* ---------- Reference data ---------- */
const PaymentTerms = () => (
  <Tabbed title="Reference data" tabs={refTabs}>
    <ListPage embedded title="Payment terms" path="/ref/payment-terms"
      columns={[{ key: "code" }, { key: "name" }, { key: "due_days", label: "Due days", num: true }, { key: "edit", label: "", render: inlineEdit("/ref/payment-terms/{term_id}", "refdata.manage", (r) => ({ term_id: String(r.payment_term_id) })) }]}
      actions={<NewInline path="/ref/payment-terms" label="New payment term" />} />
  </Tabbed>
);
const TaxCodes = () => (
  <Tabbed title="Reference data" tabs={refTabs}>
    <ListPage embedded title="Tax codes" path="/ref/tax-codes" filters={[{ name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "description" }, { key: "gst_rate", label: "GST rate" }, active, { key: "edit", label: "", render: inlineEdit("/ref/tax-codes/{tax_code_id}", "refdata.manage") }]}
      actions={<NewInline path="/ref/tax-codes" label="New tax code" />} />
  </Tabbed>
);
const Categories = () => (
  <Tabbed title="Reference data" tabs={refTabs}>
    <ListPage embedded title="Item categories" path="/ref/item-categories"
      columns={[{ key: "code" }, { key: "name" }, { key: "edit", label: "", render: inlineEdit("/ref/item-categories/{category_id}", "refdata.manage") }]}
      actions={<NewInline path="/ref/item-categories" label="New category" />} />
  </Tabbed>
);
const Uom = () => (
  <Tabbed title="Reference data" tabs={refTabs}>
    <ListPage embedded title="Units of measure" path="/ref/uom" columns={[{ key: "code" }, { key: "name" }, { key: "decimal_places", label: "Decimals", num: true }]} empty="No units" />
  </Tabbed>
);

function NewInline({ path, label }: { path: string; label: string }) {
  return <ActionButton action={{ label, method: "POST", path, permission: "refdata.manage", tone: "primary" }} record={{}} />;
}

export function MastersModule() {
  return (
    <Routes>
      <Route path="plants" element={<Plants />} />
      <Route path="plants/new" element={<CreatePage title="New plant" path="/org/units" crumbs={[{ label: "Plants", to: "/masters/plants" }]} then={(r) => `/masters/plants/${r.unit_id}`} />} />
      <Route path="plants/:id" element={<PlantDetail />} />
      <Route path="departments" element={<Departments />} />
      <Route path="departments/new" element={<CreatePage title="New department" path="/org/departments" crumbs={[{ label: "Departments", to: "/masters/departments" }]} then={(r) => `/masters/departments/${r.department_id}`} />} />
      <Route path="departments/:id" element={<DepartmentDetail />} />
      <Route path="stores" element={<Stores />} />
      <Route path="stores/new" element={<CreatePage title="New store" path="/org/stores" crumbs={[{ label: "Stores", to: "/masters/stores" }]} then={(r) => `/masters/stores/${r.store_id}`} />} />
      <Route path="stores/:id" element={<StoreDetail />} />
      <Route path="customers" element={<Customers />} />
      <Route path="customers/new" element={<CreatePage title="New customer" path="/parties/customers" crumbs={[{ label: "Customers", to: "/masters/customers" }]} then={(r) => `/masters/customers/${r.customer_id}`} />} />
      <Route path="customers/:id" element={<CustomerDetail />} />
      <Route path="vendors" element={<Vendors />} />
      <Route path="vendors/new" element={<CreatePage title="New vendor" subtitle="New vendors start as pending approval." path="/parties/vendors" crumbs={[{ label: "Vendors", to: "/masters/vendors" }]} then={(r) => `/masters/vendors/${r.vendor_id}`} />} />
      <Route path="vendors/:id" element={<VendorDetail />} />
      <Route path="reference" element={<PaymentTerms />} />
      <Route path="reference/tax-codes" element={<TaxCodes />} />
      <Route path="reference/categories" element={<Categories />} />
      <Route path="reference/uom" element={<Uom />} />
    </Routes>
  );
}
