import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Route, Routes } from "react-router-dom";
import type { components } from "../api/schema";
import { useCanOpen, useSession } from "../app/session";
import { Card, ErrorAlert, Field, Spinner, StatusBadge } from "../components/ui";
import { AutoTable, AutoView } from "../kit/AutoView";
import { ApiError } from "../api/client";
import { call } from "../kit/http";
import { CreatePage, DetailPage, ListPage } from "../kit/Resource";
import { businessDate } from "../lib/format";
import { Panel, Tabbed, editAction } from "./common";
import { StandardCostSection } from "./engineering-costing";
import { BomComponents, useEngineeringPhone } from "./engineering-bom";

type Row = Record<string, unknown>;
const tabs = [
  { to: "/engineering/items", label: "Items" },
  { to: "/engineering/boms", label: "Bills of material" },
  { to: "/engineering/routes", label: "Production routes" },
];
// The operational (IST) date, not the UTC one (FE-P2-015).
const today = () => businessDate();

const Items = () => (
  <Tabbed title="Items, BOMs, routes" tabs={tabs}>
    <ListPage embedded mobileCards title="Items" path="/product/items" filters={["q", "item_type", "category_id", { name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "item_type", label: "Type" }, { key: "uom_code", label: "UoM" }, { key: "hsn_code", label: "HSN" }, { key: "route_code", label: "Route" },
        { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> }]}
      rowLink={(r) => `/engineering/items/${r.item_id}`} create={{ to: "/engineering/items/new", label: "New item", permission: "item.manage" }} />
  </Tabbed>
);

function ItemDetail() {
  const { scopeVersion } = useSession();
  return (
    <DetailPage path="/product/items/{item_id}" idParam="item_id" crumbs={[{ label: "Items", to: "/engineering/items" }]}
      title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
      subtitle={(r) => `${String(r.item_type).replace(/_/g, " ")} · ${r.uom_code}`}
      actions={[editAction("/product/items/{item_id}", "item.manage")]}
      render={(r) => <ItemSections key={`${r.item_id}/${scopeVersion}`} item={r} />} />
  );
}

function ItemSections({ item: r }: { item: Row }) {
  const { can, hasModule } = useSession();
  const [section, setSection] = useState("Overview");
  const p = { item_id: String(r.item_id) };
  const sections = ["Overview", "Plant policies", "Specifications", "Engineering"];
  if (["WIP", "FG"].includes(String(r.item_type))) sections.push("Customer parts");
  if (hasModule("quality")) sections.push("Inspection plans");
  const current = sections.includes(section) ? section : "Overview";
  return <>
    <div className="row" role="group" aria-label="Item details">
      {sections.map((label) => <button key={label} type="button" className={`btn btn-sm${current === label ? " btn-primary" : ""}`}
        aria-pressed={current === label} onClick={() => setSection(label)}>{label}</button>)}
    </div>
    {current === "Overview" && <AutoView data={r} />}
    {current === "Plant policies" && <Panel title="Plant policies" path="/product/items/{item_id}/policies" params={p} record={r} notFound="Not set up at any plant yet."
      actions={[{ label: "Set plant policy", method: "PUT", path: "/product/items/{item_id}/policies/{unit_id}", permission: "item.manage", pathInputs: [{ name: "unit_id", label: "Plant" }] }]}
      rowActions={can("item.manage") ? [{ label: "Remove", method: "DELETE", path: "/product/items/{item_id}/policies/{unit_id}", permission: "item.manage", tone: "danger",
        confirm: (x) => `Remove the policy at ${x.unit_code ?? "this plant"}? The item stops being applicable at this plant.` }] : undefined} />}
    {current === "Specifications" && <Panel title="Specifications" path="/product/items/{item_id}/specs" params={p} record={r} notFound="No specifications."
      actions={[{ label: "Add or update spec", method: "PUT", path: "/product/items/{item_id}/specs/{name}", permission: "item.manage", pathInputs: [{ name: "name", label: "Specification name (e.g. Hardness)" }] }]}
      rowActions={can("item.manage") ? [{ label: "Remove", method: "DELETE", path: "/product/items/{item_id}/specs/{name}", permission: "item.manage", tone: "danger",
        confirm: (x) => `Remove the specification "${x.name}"?` }] : undefined} />}
    {current === "Customer parts" && (
      <Panel title="Customer part numbers" path="/product/items/{item_id}/customer-parts" params={p} record={r} notFound="No customer part numbers."
        actions={[{ label: "Add customer part", method: "POST", path: "/product/items/{item_id}/customer-parts", permission: "customer.manage" }]}
        rowActions={can("customer.manage") ? [{ label: "Remove", method: "DELETE", path: "/product/customer-parts/{xref_id}", permission: "customer.manage", tone: "danger",
          confirm: (x) => `Remove customer part ${x.customer_part_no ?? ""}${x.customer_code ? ` for ${x.customer_code}` : ""}?` }] : undefined} />
    )}
    {current === "Engineering" && <>
      <Panel title={`BOM in force today (${today()})`} path="/product/items/{item_id}/effective-bom" params={p} query={{ on: today() }}
        notFound="No approved BOM is in force today." />
      <Panel title="Where used" path="/product/items/{item_id}/where-used" params={p} notFound="Not a component of any BOM." rowLink={(x) => x.bom_id ? `/engineering/boms/${x.bom_id}` : null} />
      <Panel title="Engineering changes" path="/product/items/{item_id}/engineering-changes" params={p} notFound="No engineering changes." />
    </>}
    {current === "Inspection plans" && <Panel title="Inspection plans" path="/quality/plans" query={{ item_id: r.item_id }}
      rowLink={(plan) => `/quality/plans/${plan.plan_id}`} notFound="No inspection plans." />}
    {can("fin.voucher") && <StandardCostSection itemId={p.item_id} itemCode={String(r.code)} />}
  </>;
}

const Boms = () => (
  <Tabbed title="Items, BOMs, routes" tabs={tabs}>
    <ListPage embedded mobileCards title="BOMs" path="/product/boms" filters={["item_id", "status"]}
      columns={[{ key: "item_code", label: "Item" }, { key: "item_name", label: "Name" }, { key: "version", num: true }, { key: "status" }, { key: "valid_from" }, { key: "valid_to" }]}
      rowLink={(r) => `/engineering/boms/${r.bom_id}`} create={{ to: "/engineering/boms/new", label: "New BOM", permission: "bom.manage" }} />
  </Tabbed>
);
function BomDetail() {
  const { scopeVersion } = useSession();
  return <DetailPage path="/product/boms/{bom_id}" idParam="bom_id" crumbs={[{ label: "BOMs", to: "/engineering/boms" }]}
    title={(r) => `${r.item_code} · version ${r.version}`} subtitle={(r) => String(r.item_name ?? "")}
    actions={[
      { label: "Submit for approval", method: "POST", path: "/product/boms/{bom_id}/submit", permission: "bom.manage", tone: "primary", when: (r) => r.status === "DRAFT" },
      { label: "Revise", method: "POST", path: "/product/boms/{bom_id}/revise", permission: "bom.manage", when: (r) => ["APPROVED", "SUPERSEDED"].includes(String(r.status)),
        confirm: "Start a new draft version from this BOM?", then: (res) => `/engineering/boms/${res.bom_id}` },
    ]}
    render={(r) => <BomComponents key={`${r.bom_id}/${r.status}/${scopeVersion}`} bom={r as components["schemas"]["BomOut"]} />} />;
}

const RoutesList = () => (
  <Tabbed title="Items, BOMs, routes" tabs={tabs}>
    <RouteCodeLookup />
    <ListPage embedded mobileCards title="Routes" path="/product/routes" filters={[{ name: "active", label: "Revision status", emptyLabel: "Active revisions (default)", options: [{ value: "true", label: "Active" }, { value: "false", label: "Inactive" }] }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "version", num: true }, { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> }]}
      rowLink={(r) => `/engineering/routes/${r.route_id}`} create={{ to: "/engineering/routes/new", label: "New route", permission: "route.manage" }} />
  </Tabbed>
);
function RouteCodeLookup() {
  const [input, setInput] = useState("");
  const [code, setCode] = useState("");
  const canOpen = useCanOpen();
  const result = useQuery({
    queryKey: ["active-route-by-code", code],
    queryFn: () => call<components["schemas"]["RouteOut"]>("GET", "/product/routes/by-code/{code}", { params: { code } }),
    enabled: !!code,
    retry: false,
  });
  const lookup = (event: FormEvent) => {
    event.preventDefault();
    const value = input.trim();
    if (value && value === code) void result.refetch();
    else setCode(value);
  };
  const route = result.data;
  const to = route ? `/engineering/routes/${route.route_id}` : "";
  const missing = result.error instanceof ApiError && result.error.status === 404;
  return <Card title="Active route lookup">
    <form onSubmit={lookup} role="search" aria-label="Active route lookup" className="row" style={{ alignItems: "end" }}>
      <Field label="Route code"><input className="input" value={input} onChange={(e) => { setInput(e.target.value); setCode(""); }} /></Field>
      <button type="submit" className="btn" disabled={!input.trim() || (!!code && result.isFetching)}>Find active route</button>
    </form>
    {!!code && (result.isPending ? <Spinner label="Finding active route" />
      : missing ? <p role="status">No active route with code {code}.</p>
      : result.error ? <ErrorAlert error={result.error} onRetry={() => void result.refetch()} />
      : route ? <p role="status">
        {canOpen(to) ? <Link to={to}>{route.code} · {route.name}</Link> : <span>{route.code} · {route.name}</span>}
        {" · Revision "}{route.version}
      </p> : null)}
  </Card>;
}
const RouteDetail = () => (
  <DetailPage path="/product/routes/{route_id}" idParam="route_id" crumbs={[{ label: "Routes", to: "/engineering/routes" }]}
    title={(r) => `${r.code} · ${r.name}`} subtitle={(r) => `Version ${r.version}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
    actions={[
      { label: "Revise", method: "POST", path: "/product/routes/{route_id}/revise", permission: "route.manage", when: (r) => !!r.active, initial: (r) => ({ name: r.name, stages: r.stages }), then: (res) => `/engineering/routes/${res.route_id}` },
      { label: "Retire", method: "POST", path: "/product/routes/{route_id}/retire", permission: "route.manage", tone: "danger", when: (r) => !!r.active, confirm: "Retire this route version? Items still using it will block this." },
    ]}
    render={(r) => <RouteStages stages={(r.stages as components["schemas"]["RouteOut"]["stages"]) ?? []} />} />
);

function RouteStages({ stages }: { stages: components["schemas"]["RouteOut"]["stages"] }) {
  const phone = useEngineeringPhone();
  return <Card title="Stages" bodyless>
    {phone && stages.length ? <ol className="card-body stack" aria-label="Route stages"
      style={{ margin: 0, paddingInlineStart: 40, overflowWrap: "anywhere" }}>
      {stages.map((stage) => <li key={stage.sequence_no} value={stage.sequence_no}>
        <div className="strong">{stage.stage_name}</div>
        <div className="row small muted">
          <span className="mono">{stage.stage_code}</span>
          {stage.is_qa_gate && <span>QA gate</span>}
          {stage.is_end && <span>End stage</span>}
        </div>
      </li>)}
    </ol>
      : <AutoTable rows={stages} columns={["sequence_no", "stage_code", "stage_name", "is_qa_gate", "is_end"]} />}
  </Card>;
}

export function EngineeringModule() {
  return (
    <Routes>
      <Route path="items" element={<Items />} />
      <Route path="items/new" element={<CreatePage title="New item" path="/product/items" crumbs={[{ label: "Items", to: "/engineering/items" }]} then={(r) => `/engineering/items/${r.item_id}`} />} />
      <Route path="items/:id" element={<ItemDetail />} />
      <Route path="boms" element={<Boms />} />
      <Route path="boms/new" element={<CreatePage title="New BOM" subtitle="Creates a draft version; add lines, then submit it for approval." path="/product/boms" crumbs={[{ label: "BOMs", to: "/engineering/boms" }]} then={(r) => `/engineering/boms/${r.bom_id}`} />} />
      <Route path="boms/:id" element={<BomDetail />} />
      <Route path="routes" element={<RoutesList />} />
      <Route path="routes/new" element={<CreatePage title="New production route" subtitle="Exactly one stage must be the end stage." path="/product/routes" crumbs={[{ label: "Routes", to: "/engineering/routes" }]} then={(r) => `/engineering/routes/${r.route_id}`} />} />
      <Route path="routes/:id" element={<RouteDetail />} />
    </Routes>
  );
}
