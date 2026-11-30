import { useMemo, useState } from "react";
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "../api/schema";
import { useDraftConfirmation } from "../app/drafts";
import { useCanOpen, useSession } from "../app/session";
import { Badge, Card, EmptyState, ErrorAlert, Field, Notice, PageHeader, Spinner, StatusBadge, useToast } from "../components/ui";
import { AutoTable } from "../kit/AutoView";
import { call, rowsOf } from "../kit/http";
import { ActionButton, CreatePage, DetailPage, ListPage, QueryView, ScopeNote, useOpenAfterSave, useRecord, type ActionDef } from "../kit/Resource";
import { RefPicker, SchemaForm } from "../kit/SchemaForm";
import { useGuardedReturn } from "../lib/listOrigin";
import { dateTime, humanize, qty } from "../lib/format";
import { decimalUnits } from "./finance-decimals";
import { LotCostSection } from "./engineering-costing";
import { TraceView } from "./inventory";
import { LinesCard, Panel, Summary, Tabbed, editAction, holdAction, isStatus, ncrAction } from "./common";
import { MissingShiftEntries, NewShiftLink, ShiftEntry, ShiftHistoryCreate, shiftListPath } from "./manufacturing-shift-entry";

type Row = Record<string, unknown>;
const tabs = [
  { to: "/manufacturing/board", label: "Stage board" },
  { to: "/manufacturing/lots", label: "Lots", end: true },
  { to: "/manufacturing/work-orders", label: "Work orders" },
  { to: "/manufacturing/batches", label: "Compound batches" },
  { to: "/manufacturing/shift-entries", label: "Shift entries" },
  { to: "/manufacturing/compounds", label: "Compounds" },
  { to: "/manufacturing/machines", label: "Machines" },
  { to: "/manufacturing/moulds", label: "Moulds" },
  { to: "/manufacturing/reports", label: "OEE & WIP" },
];
const T = ({ children }: { children: React.ReactNode }) => <Tabbed title="Manufacturing" tabs={tabs}>{children}</Tabbed>;

/* ---------------- Stage board ---------------- */

/** Read every page of a list (up to `cap` rows), so a filter applied afterwards sees all of it. */
export async function fetchAllPages(path: string, query: Record<string, unknown>, cap = boardStatusLimit, signal?: AbortSignal): Promise<{ rows: Row[]; truncated: boolean }> {
  const rows: Row[] = [];
  let offset = 0;
  for (;;) {
    signal?.throwIfAborted();
    const { rows: page, total } = rowsOf<Row>(await call("GET", path, { query: { ...query, limit: Math.min(200, cap - offset), offset }, signal }));
    rows.push(...page);
    offset += page.length;
    if (total === null || offset >= total) return { rows, truncated: false };
    if (!page.length || rows.length >= cap) return { rows, truncated: true };
  }
}

/** Board statuses: lots still on the floor. The list filters by status and stage, not plant (FE-P1-016). */
const OPEN_LOT_STATUSES = ["IN_PROCESS", "HOLD", "READY"];
const boardStatusLimit = 2000;

/** The same rules on the board and the lot page (FE-P1-015): the API checks route.move, or qa.approve at a QA gate. */
export function lotActions(lot: Row): ActionDef[] {
  const atPacking = lot.stage_code === "PACKING";
  return [
    { label: lot.is_qa_gate ? "QA release → next stage" : "Move to next stage", method: "POST", path: "/manufacturing/lots/{prod_lot_id}/move",
      tone: "primary", permission: lot.is_qa_gate ? "qa.approve" : "route.move", when: (r) => r.status === "IN_PROCESS" && !r.is_end && !atPacking },
    { label: "Pack into FG store", method: "POST", path: "/manufacturing/lots/{prod_lot_id}/pack", tone: "primary", permission: "route.move",
      when: (r) => r.status === "IN_PROCESS" && atPacking, overrides: { fg_store_id: { lookupQuery: { unit_id: lot.unit_id, store_type: "FINISHED_GOODS" } } } },
  ];
}

function StageBoard() {
  const { plantId, scopeVersion, can } = useSession();
  const canOpen = useCanOpen();
  const [choice, setChoice] = useState<{ route: string; scope: number }>({ route: "", scope: scopeVersion });
  const route = choice.scope === scopeVersion ? choice.route : ""; // a plant change resets the route
  const lots = useQuery({
    queryKey: ["list", "/manufacturing/lots", "board"],
    queryFn: async ({ signal }) => {
      const parts = await Promise.all(OPEN_LOT_STATUSES.map(async (status) => ({
        status, ...await fetchAllPages("/manufacturing/lots", { status }, boardStatusLimit, signal),
      })));
      return { rows: parts.flatMap((part) => part.rows), incomplete: parts.filter((part) => part.truncated).map((part) => part.status) };
    },
    refetchInterval: 30_000,
  });
  const visibleByRoute = useMemo(() => {
    const grouped = new Map<string, Row[]>();
    for (const lot of lots.data?.rows ?? []) {
      if (plantId && lot.unit_id !== plantId) continue;
      const code = String(lot.route_code);
      const group = grouped.get(code);
      if (group) group.push(lot);
      else grouped.set(code, [lot]);
    }
    return grouped;
  }, [lots.data, plantId]);
  const routeCodes = [...visibleByRoute.keys()].sort();
  const current = routeCodes.includes(route) ? route : routeCodes[0] ?? "";
  const activeRoute = useQuery({
    queryKey: ["record", "/product/routes/by-code/{code}", current.toUpperCase()],
    queryFn: ({ signal }) => call<components["schemas"]["RouteOut"]>("GET", "/product/routes/by-code/{code}", { params: { code: current }, signal }),
    enabled: !!current,
  });
  const routeDef = activeRoute.data;
  const { stages, columns } = useMemo(() => {
    const stages = routeDef?.stages ?? [];
    const columns = new Map(stages.map((stage) => [stage.stage_code, {
      code: stage.stage_code, name: stage.stage_name, gate: stage.is_qa_gate, end: stage.is_end, lots: [] as Row[],
    }]));
    for (const lot of visibleByRoute.get(current) ?? []) {
      const code = String(lot.stage_code);
      const column = columns.get(code);
      if (column) {
        column.lots.push(lot);
        column.gate ||= lot.is_qa_gate === true;
      } else {
        const name = String(lot.stage_name ?? code);
        columns.set(code, { code, name: routeDef ? `${name} (older revision)` : name,
          gate: lot.is_qa_gate === true, end: lot.is_end === true, lots: [lot] });
      }
    }
    return { stages, columns: [...columns.values()] };
  }, [current, routeDef, visibleByRoute]);
  const incomplete = lots.data?.incomplete ?? [];

  return (
    <T>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div role="group" aria-label="Route" className="row">
          {routeCodes.map((c) => (
            <button key={c} type="button" className={`btn btn-sm${c === current ? " btn-primary" : ""}`} aria-pressed={c === current} onClick={() => setChoice({ route: c, scope: scopeVersion })}>{c}</button>
          ))}
          {routeDef && <span className="small muted">{String(routeDef.name)} · revision {String(routeDef.version)} · {stages.length} stages</span>}
        </div>
        <div className="row">
          <NewShiftLink label="Shift entry" primary={false} />
          {can("route.move") && <Link to="/manufacturing/lots/new" className="btn btn-primary">Start a lot</Link>}
        </div>
      </div>
      {incomplete.length > 0 && <Notice tone="warn">
        The board loads up to 2,000 lots per status across accessible plants before applying the selected plant.
        {" "}Incomplete results for {incomplete.map(humanize).join(", ")}.
        {canOpen("/manufacturing/lots") && <> <Link to={`/manufacturing/lots?status=${incomplete[0]}`}>Open the paginated Lots list</Link>.</>}
      </Notice>}
      {lots.error && <ErrorAlert error={lots.error} title={lots.data ? "Could not refresh board. Showing last loaded lots." : undefined} onRetry={() => void lots.refetch()} />}
      {!!current && activeRoute.error && <Notice tone="warn">Route sequence unavailable. Showing stages from the loaded lots.</Notice>}
      {lots.isPending ? <Spinner /> : !lots.data ? null : !visibleByRoute.size ? (
        <Card><EmptyState title={incomplete.length || lots.error
          ? plantId ? "No lots from this plant in the loaded results" : "No lots in the loaded results"
          : plantId ? "No lots in production at this plant" : "No lots in production"}
          action={can("route.move") ? <Link to="/manufacturing/lots/new" className="btn btn-primary">Start a lot</Link> : undefined} /></Card>
      ) : (
        <div className="table-wrap" style={{ paddingBottom: 4 }} tabIndex={0} role="region" aria-label="Stages">
          <div style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(columns.length, 1)}, minmax(250px, 1fr))`, gap: 14, minWidth: columns.length * 264 }}>
            {columns.map(({ code, name, lots: here, gate, end }) => {
              return (
                <section key={code} aria-label={name} style={{ background: gate ? "var(--warn-bg)" : "var(--surface-2)", borderRadius: 12, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
                  <h2 style={{ fontSize: 14, display: "flex", justifyContent: "space-between", gap: 8, padding: "2px 4px" }}>
                    <span className="row" style={{ gap: 6 }}>{name}{gate && <Badge tone="warn">QA gate</Badge>}{end && <Badge>End stage</Badge>}</span>
                    <span className="muted" style={{ fontWeight: 500 }}>{here.length}</span>
                  </h2>
                  {here.map((l) => <LotCard key={String(l.prod_lot_id)} lot={l} />)}
                </section>
              );
            })}
          </div>
        </div>
      )}
    </T>
  );
}

function LotCard({ lot }: { lot: Row }) {
  return (
    <article className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 6, borderColor: lot.status === "HOLD" ? "var(--bad-line)" : undefined }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <Link to={`/manufacturing/lots/${lot.prod_lot_id}`} className="mono">{String(lot.lot_no)}</Link>
        {lot.status !== "IN_PROCESS" && <StatusBadge status={String(lot.status)} />}
      </div>
      <div className="strong">{String(lot.item_code)}</div>
      <div className="small muted">{String(lot.work_order_no)} · {qty(lot.quantity as string)} · since {dateTime(lot.created_at as string)}</div>
      {lotActions(lot).map((a) => <ActionButton key={a.label} action={a} record={lot} />)}
    </article>
  );
}

/* ---------------- Work orders & lots ---------------- */
function Lots() {
  const { plants } = useSession();
  return <T>
    <p className="small muted" role="status">Lots from all plants you can access.</p>
    <ListPage embedded mobileCards title="Production lots" path="/manufacturing/lots" plantParam={false}
      filters={["work_order_id", "status", { name: "stage", label: "Stage code" }]}
      columns={[{ key: "lot_no", label: "Lot" }, { key: "item_code", label: "Item" },
        { key: "unit_id", label: "Plant", render: (r) => plants.find((p) => p.unit_id === r.unit_id)?.code ?? String(r.unit_id) },
        { key: "work_order_no", label: "Work order" }, { key: "route_code", label: "Route" },
        { key: "stage_name", label: "Stage" }, { key: "quantity", num: true, render: (r) => qty(r.quantity as string) },
        { key: "status" }, { key: "created_at", label: "Started" }]}
      rowLink={(r) => `/manufacturing/lots/${r.prod_lot_id}`}
      create={{ to: "/manufacturing/lots/new", label: "Start a lot", permission: "route.move" }} />
  </T>;
}

const WorkOrders = () => (
  <T>
    <ListPage embedded mobileCards title="Work orders" path="/manufacturing/work-orders" plantParam="unit_id" filters={["status", "item_id"]}
      columns={[{ key: "work_order_no", label: "Work order" }, { key: "item_code", label: "Item" }, { key: "route_code", label: "Route" }, { key: "planned_qty", num: true }, { key: "started_qty", num: true }, { key: "packed_qty", num: true }, { key: "status" }, { key: "planned_start" }, { key: "planned_finish" }]}
      rowLink={(r) => `/manufacturing/work-orders/${r.work_order_id}`} create={{ to: "/manufacturing/work-orders/new", label: "New work order", permission: "mfg.plan" }} />
  </T>
);
function WorkOrderDetail() {
  const canOpen = useCanOpen();
  return <DetailPage path="/manufacturing/work-orders/{work_order_id}" idParam="work_order_id" crumbs={[{ label: "Work orders", to: "/manufacturing/work-orders" }]}
    title={(r) => String(r.work_order_no)} subtitle={(r) => `${r.item_code} · ${r.item_name} · route ${r.route_code} · BOM v${r.bom_version}`}
    actions={[
      { label: "Release", method: "POST", path: "/manufacturing/work-orders/{work_order_id}/release", permission: "mfg.plan", tone: "primary", when: isStatus("PLANNED"), confirm: "Release to the shop floor?" },
      { label: "Start a lot", method: "POST", path: "/manufacturing/lots", permission: "route.move", tone: "primary", when: isStatus("RELEASED", "IN_PROGRESS"),
        overrides: (r) => ({ work_order_id: { hidden: true, default: r.work_order_id }, store_id: { lookupQuery: { unit_id: r.unit_id } } }),
        then: (res) => `/manufacturing/lots/${res.prod_lot_id}` },
      { label: "Complete", method: "POST", path: "/manufacturing/work-orders/{work_order_id}/complete", permission: "mfg.plan", when: isStatus("IN_PROGRESS"), confirm: "Mark this work order complete?" },
      { label: "Cancel", method: "POST", path: "/manufacturing/work-orders/{work_order_id}/cancel", permission: "mfg.plan", tone: "danger", when: isStatus("PLANNED", "RELEASED"), confirm: "Cancel this work order?" },
    ]}
    render={(r) => (
      <>
        <Summary data={r} omit={["route_code", "bom_version"]} />
        <div className="row" aria-label="Production specification">
          {r.bom_id && canOpen(`/engineering/boms/${r.bom_id}`) ?
            <Link className="btn" to={`/engineering/boms/${r.bom_id}`}>BOM v{String(r.bom_version)}</Link> : <span>BOM v{String(r.bom_version)}</span>}
          {r.route_id && canOpen(`/engineering/routes/${r.route_id}`) ?
            <Link className="btn" to={`/engineering/routes/${r.route_id}`}>Route {String(r.route_code)}</Link> : <span>Route {String(r.route_code)}</span>}
        </div>
        <LinesCard title="Materials" rows={(r.materials as Row[]) ?? []} columns={["component_code", "component_name", "kind", "quantity_per", "scrap_factor", "required_qty"]} />
        <Panel title="Lots" path="/manufacturing/lots" query={{ work_order_id: r.work_order_id, limit: 100 }} columns={["lot_no", "stage_name", "quantity", "status", "created_at"]} rowLink={(x) => `/manufacturing/lots/${x.prod_lot_id}`}
          moreTo={`/manufacturing/lots?work_order_id=${encodeURIComponent(String(r.work_order_id))}`} notFound="No lots started." />
        <Panel title="Material variance" path="/manufacturing/work-orders/{work_order_id}/material-variance" params={{ work_order_id: String(r.work_order_id) }}
          render={(data) => <div className="card-body stack">
            <p className="small muted" style={{ margin: 0 }}>Net used minus required for the quantity started.</p>
            <AutoTable label="Material variance" rows={data as components["schemas"]["Variance"][]}
              columns={["component_code", "required", "consumed", "returned", "variance"]} empty="No material variance rows." />
          </div>} />
      </>
    )} />;
}
const LotDetail = () => {
  const { id } = useParams();
  const lot = useRecord("/manufacturing/lots/{prod_lot_id}", "prod_lot_id", id).data;
  return (
    <DetailPage path="/manufacturing/lots/{prod_lot_id}" idParam="prod_lot_id" crumbs={[{ label: "Stage board", to: "/manufacturing/board" }, { label: "Lots", to: "/manufacturing/lots" }]}
      title={(r) => String(r.lot_no)} subtitle={(r) => `${r.item_code} · ${r.work_order_no} · at ${r.stage_name}`}
      actions={[
        ...(lot ? lotActions(lot) : []),
        { label: "Record rework", method: "POST", path: "/manufacturing/lots/{prod_lot_id}/rework", permission: "route.move", when: (r) => r.status === "IN_PROCESS" },
        { label: "Return unused material", method: "POST", path: "/manufacturing/lots/{prod_lot_id}/return-material", permission: "route.move" },
        holdAction("PROD_LOT", "prod_lot_id", (r) => r.status === "IN_PROCESS"),
        ncrAction("PROD_LOT", "prod_lot_id"),
      ]}
      render={(r) => (
        <>
          <Summary data={r} omit={["moves", "sources", "packing"]} />
          <LinesCard title="Stage history" rows={(r.moves as Row[]) ?? []}
            columns={["moved_at", "from_stage", "to_stage", "quantity_in", "quantity_out", "rejects", "actor", "notes"]} />
          <LinesCard title="Material consumed" rows={(r.sources as Row[]) ?? []}
            columns={["consumed_at", "consumption_type", "source", "item_code", "quantity"]} />
          {r.packing && typeof r.packing === "object" && <LinesCard title="Packing" rows={[r.packing as Row]}
            columns={["label_code", "fg_lot_no", "packed_qty", "packed_at"]} />}
          <Panel title="Trace back to raw material" path="/manufacturing/lots/{prod_lot_id}/trace" params={{ prod_lot_id: String(r.prod_lot_id) }} render={(d) => <TraceView data={d as Row} />} />
          <LotCostSection lotId={String(r.prod_lot_id)} />
        </>
      )} />
  );
};

/* ---------------- Compound batches ---------------- */
const Batches = () => (
  <T>
    <ListPage embedded mobileCards title="Compound batches" path="/manufacturing/batches" filters={["compound_id", "status"]}
      columns={[{ key: "batch_no", label: "Batch" }, { key: "compound_code", label: "Compound" }, { key: "status" }, { key: "total_kg", label: "Total kg", num: true }, { key: "remaining_kg", label: "Remaining kg", num: true },
        { key: "age_hours", label: "Age (h)", num: true }, { key: "hardness" }, { key: "weighed_at", label: "Weighed" }]}
      rowLink={(r) => `/manufacturing/batches/${r.batch_id}`} create={{ to: "/manufacturing/batches/new", label: "Weigh a batch", permission: "route.move" }} />
  </T>
);
const BatchDetail = () => (
  <DetailPage path="/manufacturing/batches/{batch_id}" idParam="batch_id" crumbs={[{ label: "Compound batches", to: "/manufacturing/batches" }]}
    title={(r) => String(r.batch_no)} subtitle={(r) => `${r.compound_code} · ${r.compound_name} · status worked out from time and QA`}
    actions={[
      { label: "Start mixing", method: "POST", path: "/manufacturing/batches/{batch_id}/start-mixing", permission: "route.move", tone: "primary", when: isStatus("WEIGHED") },
      { label: "Mark mixed", method: "POST", path: "/manufacturing/batches/{batch_id}/mixed", permission: "route.move", tone: "primary", when: isStatus("MIXING"), confirm: "Mixing finished? Maturation time starts now." },
      { label: "QA result", method: "POST", path: "/manufacturing/batches/{batch_id}/qa", permission: "qa.approve", tone: "primary", when: isStatus("AWAITING_QA") },
      holdAction("COMPOUND_BATCH", "batch_id", isStatus("READY", "AWAITING_QA", "MATURING")),
      ncrAction("COMPOUND_BATCH", "batch_id"),
    ]}
    render={(r) => (
      <>
        <Summary data={r} omit={["weighing"]} />
        <LinesCard title="Weighing" rows={(r.weighing as Row[]) ?? []}
          columns={["item_code", "item_name", "lot_no", "target_qty", "actual_qty", "variance"]} />
        <Panel title="Used in production lots" path="/manufacturing/batches/{batch_id}/used-in" params={{ batch_id: String(r.batch_id) }} notFound="Not used yet." rowLink={(x) => x.prod_lot_id ? `/manufacturing/lots/${x.prod_lot_id}` : null} />
      </>
    )} />
);

function WeighBatch() {
  const confirmDiscard = useDraftConfirmation();
  const returnPath = useGuardedReturn("/manufacturing/batches");
  const [compoundId, setCompoundId] = useState("");
  const navigate = useNavigate();
  const openAfterSave = useOpenAfterSave();
  const canOpen = useCanOpen();
  const toast = useToast();
  const qc = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const compound = useQuery({
    queryKey: ["record", "/manufacturing/compounds/{compound_id}", compoundId],
    queryFn: () => call<Row>("GET", "/manufacturing/compounds/{compound_id}", { params: { compound_id: compoundId } }),
    enabled: !!compoundId,
  });
  const recipe = useMemo(() => ((compound.data?.recipe as Row[]) ?? []), [compound.data]);
  return (
    <>
      <PageHeader crumbs={[...(canOpen("/manufacturing/batches") ? [{ label: "Compound batches", to: "/manufacturing/batches" }] : []), { label: "Weigh a batch" }]} title="Weigh a batch"
        subtitle="Raw material is issued first-expiry-first. Enter what was actually weighed for each recipe line." />
      <Card>
        <div className="stack">
          <Field label="Compound"><RefPicker name="compound_id" value={compoundId} onChange={(id) => { if (confirmDiscard()) setCompoundId(id); }} disabled={busy} required /></Field>
          {compound.isFetching && <Spinner />}
          {compound.data && (
            <SchemaForm key={compoundId} method="POST" path="/manufacturing/batches" busy={busy} error={error} submitLabel="Record weighing"
              overrides={{ compound_id: { hidden: true, default: compoundId }, recipe_line_id: { label: "Recipe line", options: recipe.map((l) => ({ value: String(l.recipe_line_id), label: `${l.line_no}. ${l.item_code} · ${l.item_name} (${l.phr} phr)` })) } }}
              initial={{ compound_id: compoundId, lines: recipe.map((l) => ({ recipe_line_id: l.recipe_line_id })) }}
              onCancel={() => navigate(returnPath)}
              onSubmit={async (body) => {
                setBusy(true); setError(null);
                try {
                  const res = await call<Row>("POST", "/manufacturing/batches", { body });
                  return () => {
                    toast("Batch weighed");
                    void qc.invalidateQueries();
                    openAfterSave(`/manufacturing/batches/${res.batch_id}`);
                  };
                } catch (e) {
                  setError(e);
                  throw e;
                } finally { setBusy(false); }
              }} />
          )}
        </div>
      </Card>
    </>
  );
}

/* ---------------- Compounds, machines, moulds ---------------- */
const Compounds = () => (
  <T>
    <ListPage embedded title="Compounds" path="/manufacturing/compounds" filters={["lane", { name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "lane" }, { key: "maturation_min_hours", label: "Min maturation (h)", num: true }, { key: "maximum_age_hours", label: "Max age (h)", num: true }, { key: "hardness_min" }, { key: "hardness_max" },
        { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> }]}
      rowLink={(r) => `/manufacturing/compounds/${r.compound_id}`} create={{ to: "/manufacturing/compounds/new", label: "New compound", permission: "mfg.plan" }} />
  </T>
);
function CompoundDetail() {
  const { plantId, plants } = useSession();
  const canOpen = useCanOpen();
  const plant = plants.find((p) => p.unit_id === plantId);
  return <DetailPage path="/manufacturing/compounds/{compound_id}" idParam="compound_id" crumbs={[{ label: "Compounds", to: "/manufacturing/compounds" }]}
    title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")}
    actions={[editAction("/manufacturing/compounds/{compound_id}", "mfg.plan")]}
    render={(r) => (
      <>
        <Summary data={r} />
        <LinesCard title="Recipe (phr)" rows={(r.recipe as Row[]) ?? []} columns={["line_no", "item_code", "item_name", "phr"]} />
        <Panel title={plant ? `Ready stock for ${plant.code}` : "Ready stock across accessible plants"} path="/manufacturing/compounds/{compound_id}/available"
          query={plantId ? { unit_id: plantId } : undefined} params={{ compound_id: String(r.compound_id) }}
          render={(d) => <div className="card-body stack">
            <div><span className="muted">Ready quantity </span><b>{qty((d as Row).ready_kg as string, "kg")}</b></div>
            <AutoTable label="Ready batches" rows={((d as Row).batches as Row[]) ?? []}
              columns={["batch_no", "status", "remaining_kg", "age_hours", "hardness"]} empty="No batches ready to draw."
              rowLink={(row) => {
                const to = `/manufacturing/batches/${row.batch_id}`;
                return !!row.batch_id && canOpen(to) ? to : null;
              }} />
          </div>} />
      </>
    )} />;
}
const Machines = () => (
  <T>
    <ListPage embedded mobileCards title="Machines" path="/manufacturing/machines" plantParam="unit_id" filters={[{ name: "active", kind: "bool" }]}
      columns={[{ key: "code" }, { key: "name" }, { key: "machine_type", label: "Type" }, { key: "hourly_rate" }, { key: "labour_per_hour" }, { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> }]}
      rowLink={(r) => `/manufacturing/machines/${r.machine_id}`} create={{ to: "/manufacturing/machines/new", label: "New machine", permission: "mfg.plan" }} />
  </T>
);
const Moulds = () => (
  <T>
    <ListPage embedded mobileCards title="Moulds" path="/manufacturing/moulds" plantParam="unit_id" filters={[{ name: "active", kind: "bool" }]}
      columns={[{ key: "code", label: "Mould" }, { key: "part_code", label: "Part" }, { key: "shots_limit", num: true },
        { key: "active", label: "Status", render: (r) => <StatusBadge status={r.active ? "ACTIVE" : "INACTIVE"} /> }]}
      rowLink={(r) => `/manufacturing/moulds/${r.mould_id}`}
      actions={<ActionButton action={{ label: "New mould", method: "POST", path: "/manufacturing/moulds", permission: "mfg.plan",
        tone: "primary", then: (r) => `/manufacturing/moulds/${r.mould_id}` }} record={{}} />} />
  </T>
);
function MachineDetail() {
  const canOpen = useCanOpen();
  const { plantId } = useSession();
  return <DetailPage path="/manufacturing/machines/{machine_id}" idParam="machine_id" crumbs={[{ label: "Machines", to: "/manufacturing/machines" }]}
    title={(r) => `${r.code} · ${r.name}`} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")} actions={[editAction("/manufacturing/machines/{machine_id}", "mfg.plan")]}
    render={(r) => <>
      <Summary data={r} />
      <div className="row">
        {canOpen("/manufacturing/shift-entries") && <Link className="btn" to={`/manufacturing/shift-entries?machine_id=${encodeURIComponent(String(r.machine_id))}`}>Shift entries for {String(r.code)}</Link>}
        {r.active === true && (!plantId || plantId === r.unit_id) &&
          <NewShiftLink label="Record shift entry" prefill={{ machine_id: String(r.machine_id), unit_id: String(r.unit_id) }} />}
      </div>
      <Panel title="Recent shift entries" path="/manufacturing/shift-entries" query={{ machine_id: r.machine_id, limit: 20 }}
        columns={["work_date", "shift_code", "work_order_no", "good_qty", "reject_qty", "downtime_minutes"]} />
    </>} />;
}
const MouldDetail = () => {
  const { hasModule } = useSession();
  return (
    <DetailPage path="/manufacturing/moulds/{mould_id}" idParam="mould_id" crumbs={[{ label: "Moulds", to: "/manufacturing/moulds" }]}
      title={(r) => String(r.code)} status={(r) => (r.active ? "ACTIVE" : "INACTIVE")} subtitle={(r) => `Part ${r.part_code ?? "—"}`}
      actions={[editAction("/manufacturing/moulds/{mould_id}", "mfg.plan"), { label: "Record shots", method: "POST", path: "/maintenance/moulds/{mould_id}/shots", permission: "mfg.entry" }]}
      render={(r) => (
        <>
          <Summary data={r} />
          {hasModule("maintenance") && <Panel title="Mould life" path="/maintenance/moulds/{mould_id}/life" params={{ mould_id: String(r.mould_id) }} />}
        </>
      )} />
  );
};

/* ---------------- Shift entries & reports ---------------- */
const ShiftEntries = () => (
  <T>
    <ListPage embedded mobileCards title="Shift entries" path={shiftListPath} plantParam={false} filters={["work_order_id", "machine_id", { name: "date_from", kind: "date" }, { name: "date_to", kind: "date" }]}
      columns={[{ key: "work_date" }, { key: "shift_code", label: "Shift" }, { key: "machine_code", label: "Machine" }, { key: "work_order_no", label: "Work order" }, { key: "good_qty", num: true }, { key: "reject_qty", num: true }, { key: "downtime_minutes", label: "Downtime (min)", num: true }, { key: "operator" }]}
      actions={<ShiftHistoryCreate />} />
    <MissingShiftEntries />
  </T>
);
const productionReports = [
  { id: "oee", label: "OEE" },
  { id: "wip", label: "Work in progress" },
  { id: "missing", label: "Missing shifts" },
  { id: "reconciliation", label: "Reconciliation" },
] as const;

/** Availability and quality arrive as ratios with four decimal places. */
function oeePercent(ratio: string | null): string | null {
  if (ratio == null) return null;
  const hundredths = decimalUnits(ratio, 4);
  if (hundredths === null) return ratio;
  const digits = (hundredths < 0n ? -hundredths : hundredths).toString().padStart(3, "0");
  return `${hundredths < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}%`;
}

function Reports() {
  const { can, plantId } = useSession();
  const canOpen = useCanOpen();
  const [params] = useSearchParams();
  const available = productionReports.filter((r) => r.id !== "reconciliation" || can("mfg.plan") || can("qa.approve"));
  const report = available.find((r) => r.id === params.get("report"))?.id ?? "oee";
  const scope = plantId ? { unit_id: plantId } : undefined;
  return <T>
    <div className="stack">
      <nav className="tabs" aria-label="Manufacturing reports">
        {available.map((r) => <Link key={r.id} to={`?report=${r.id}`} className={`tab${r.id === report ? " active" : ""}`}
          aria-current={r.id === report ? "page" : undefined}>{r.label}</Link>)}
      </nav>
      {report !== "missing" && <ScopeNote param="unit_id" />}
      {report === "missing" && <MissingShiftEntries />}
      {report === "oee" && <>
        <p className="small muted" style={{ margin: 0 }}>Availability and quality from shift entries. Performance requires recorded ideal cycle times.</p>
        <QueryView embedded title="OEE" path="/manufacturing/oee" plantParam="unit_id"
          inputs={[{ name: "date_from" }, { name: "date_to" }]} empty="No shift entries in this period."
          columns={["machine_code", "shifts", "planned_minutes", "downtime_minutes", "availability", "good_qty", "reject_qty", "quality", "performance"]}
          transform={(d) => (d as components["schemas"]["OeeRow"][]).map((r) => ({
            ...r, availability: oeePercent(r.availability), quality: oeePercent(r.quality), performance: oeePercent(r.performance),
          }))} />
      </>}
      {report === "wip" && <Panel title="Work in progress by stage" path="/manufacturing/wip" query={scope}
        columns={["route_code", "stage_code", "stage_name", "item_code", "lots", "quantity"]} notFound="No work in progress." />}
      {report === "reconciliation" && <Panel title="Lot and material reconciliation" path="/manufacturing/reconciliation" query={scope}
        render={(d) => {
          const result = d as components["schemas"]["LotReconciliation"];
          return <div className="card-body stack">
            <Notice tone={result.ok ? "ok" : "warn"}>{result.ok ? "Production quantities reconcile." : "Production quantities differ."} {result.lots_checked} lots checked.</Notice>
            {!!result.problems.length && <AutoTable rows={result.problems.map(({ prod_lot_id, ...problem }) => ({ ...problem, linked_lot_id: prod_lot_id }))}
              columns={["lot_no", "started", "accounted"]} label="Lot discrepancies"
              rowLink={(r) => {
                const to = `/manufacturing/lots/${r.linked_lot_id}`;
                return canOpen(to) ? to : null;
              }} />}
          </div>;
        }} />}
    </div>
  </T>;
}

export function ManufacturingModule() {
  return (
    <Routes>
      <Route index element={<StageBoard />} />
      <Route path="board" element={<StageBoard />} />
      <Route path="work-orders" element={<WorkOrders />} />
      <Route path="work-orders/new" element={<CreatePage title="New work order" subtitle="Takes the BOM in force today and the item's production route." path="/manufacturing/work-orders" crumbs={[{ label: "Work orders", to: "/manufacturing/work-orders" }]} then={(r) => `/manufacturing/work-orders/${r.work_order_id}`} />} />
      <Route path="work-orders/:id" element={<WorkOrderDetail />} />
      <Route path="lots" element={<Lots />} />
      <Route path="lots/new" element={<CreatePage title="Start a production lot" subtitle="Consumes compound (ready batches, oldest first), inserts and raw material from the BOM; all or nothing." path="/manufacturing/lots" crumbs={[{ label: "Stage board", to: "/manufacturing/board" }]} then={(r) => `/manufacturing/lots/${r.prod_lot_id}`}
        overrides={{ work_order_id: { lookupQuery: { status: "RELEASED" } } }} />} />
      <Route path="lots/:id" element={<LotDetail />} />
      <Route path="batches" element={<Batches />} />
      <Route path="batches/new" element={<WeighBatch />} />
      <Route path="batches/:id" element={<BatchDetail />} />
      <Route path="compounds" element={<Compounds />} />
      <Route path="compounds/new" element={<CreatePage title="New compound" path="/manufacturing/compounds" crumbs={[{ label: "Compounds", to: "/manufacturing/compounds" }]} then={(r) => `/manufacturing/compounds/${r.compound_id}`} />} />
      <Route path="compounds/:id" element={<CompoundDetail />} />
      <Route path="machines" element={<Machines />} />
      <Route path="machines/new" element={<CreatePage title="New machine" path="/manufacturing/machines" crumbs={[{ label: "Machines", to: "/manufacturing/machines" }]} then={(r) => `/manufacturing/machines/${r.machine_id}`} />} />
      <Route path="machines/:id" element={<MachineDetail />} />
      <Route path="moulds" element={<Moulds />} />
      <Route path="moulds/:id" element={<MouldDetail />} />
      <Route path="shift-entries" element={<ShiftEntries />} />
      <Route path="shift-entries/new" element={<ShiftEntry />} />
      <Route path="reports" element={<Reports />} />
    </Routes>
  );
}
