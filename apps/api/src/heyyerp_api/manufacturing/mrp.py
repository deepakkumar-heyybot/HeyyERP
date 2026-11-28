"""Material requirements from sales schedules to indents (BRD FR-MFG-10).

For one plant: the demand is what customers' schedules need within `mrpHorizonDays` (an order line
without a schedule is due now), plus the materials of work orders not yet started. Each item is
netted once, parents before components: from its requirement (and, with `mrpSafetyStock`, its
reorder level) are taken usable stock, goods waiting for QA or in transit to the plant, production
under way or on order, compound batches still usable, open purchase orders and indents. What is
left of a made item is exploded through the bill in force, and of a compound through its recipe, so
nothing is counted twice. What is left of a bought item can be raised as draft indents; because
indents count as incoming, running it again raises nothing new. Quantities only: no lead times or
dated time buckets yet.
"""

from collections import defaultdict
from datetime import date, timedelta
from decimal import ROUND_CEILING, Decimal
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from heyyerp_api.business_rules import service as rules
from heyyerp_api.manufacturing.orders import bom_components, required
from heyyerp_api.masters.common import (
    Ctx,
    Strict,
    audit,
    one,
    require_in_scope,
    requires,
    requires_module,
    rows,
)
from heyyerp_api.procurement.indents import IndentIn, IndentOut, create_indent
from heyyerp_api.procurement.indents import LineIn as IndentLine

router = APIRouter(prefix="/manufacturing", tags=["manufacturing"])
read = requires_module("manufacturing")
raise_indent = requires("indent.raise")
THOUSANDTH = Decimal("0.001")
ZERO = Decimal(0)
INDENT_FOR = {"RM": "BOM", "CONSUMABLE": "CONSUMABLE", "SPARE": "CONSUMABLE",
              "OTHER": "CONSUMABLE"}


class Requirement(BaseModel):
    item_id: UUID
    item_code: str
    item_name: str
    item_type: str
    uom: str
    action: Literal["BUY", "MAKE", "MIX", "NO_BOM"]
    gross: Decimal
    safety: Decimal
    stock: Decimal
    incoming: Decimal
    net: Decimal


class PlanOut(BaseModel):
    unit_id: UUID
    horizon_days: int
    until: date
    items: list[Requirement]
    warnings: list[str]


class IndentRequest(Strict):
    unit_id: UUID
    horizon_days: int | None = None
    department_id: UUID | None = None
    needed_by: date | None = None


async def by_item(ctx: Ctx, query: str, params: dict[str, Any]) -> dict[UUID, Decimal]:
    return {r["item_id"]: r["q"] for r in await rows(ctx, query, params)}


async def recipe_of(ctx: Ctx, item_id: UUID) -> list[tuple[UUID, Decimal]]:
    """(raw material, kilos of it in one kilo of the compound that makes this item)."""
    lines = await rows(
        ctx, "SELECT r.item_id, r.phr FROM erp.compound c JOIN erp.compound_recipe_line r ON "
        "r.compound_id = c.compound_id WHERE c.output_item_id = :i AND c.active ORDER BY "
        "r.line_no", {"i": item_id})
    total = sum((ln["phr"] for ln in lines), ZERO)
    return [(ln["item_id"], ln["phr"] / total) for ln in lines] if total else []


async def calculate(ctx: Ctx, unit_id: UUID, horizon: int) -> PlanOut:
    until = date.today() + timedelta(days=horizon)
    p = {"u": unit_id, "d": until}
    demand = await by_item(
        ctx, "SELECT l.item_id, sum(CASE WHEN EXISTS (SELECT 1 FROM erp.so_schedule s WHERE "
        "s.so_line_id = l.so_line_id) THEN COALESCE((SELECT sum(s.scheduled_qty - "
        "s.fulfilled_qty) FROM erp.so_schedule s WHERE s.so_line_id = l.so_line_id AND "
        "s.due_date <= :d), 0) ELSE l.ordered_qty - l.shipped_qty END) AS q FROM erp.so_line l "
        "JOIN erp.sales_order o ON o.so_id = l.so_id WHERE o.unit_id = :u AND o.status IN "
        "('OPEN', 'PARTIALLY_SHIPPED') GROUP BY l.item_id", p)
    stock = await by_item(
        ctx, "SELECT b.item_id, sum(b.quantity_on_hand - b.quantity_reserved) AS q FROM "
        "erp.stock_balance b JOIN erp.lot t ON t.lot_id = b.lot_id WHERE b.unit_id = :u AND "
        "t.status = 'AVAILABLE' AND (t.expiry_at IS NULL OR t.expiry_at > now()) "
        "GROUP BY b.item_id", {"u": unit_id})
    # stock held for a draft dispatch still meets that part of the schedule
    for item, quantity in (await by_item(
            ctx, "SELECT l.item_id, sum(x.quantity) AS q FROM erp.dispatch_line x JOIN "
            "erp.dispatch d ON d.dispatch_id = x.dispatch_id JOIN erp.so_line l ON "
            "l.so_line_id = x.so_line_id WHERE d.unit_id = :u AND d.status = 'DRAFT' "
            "GROUP BY l.item_id", {"u": unit_id})).items():
        stock[item] = stock.get(item, ZERO) + quantity
    incoming: dict[UUID, Decimal] = defaultdict(lambda: ZERO)
    for query in (
        # received and waiting for QA
        "SELECT b.item_id, sum(b.quantity_on_hand) AS q FROM erp.stock_balance b JOIN erp.lot t "
        "ON t.lot_id = b.lot_id WHERE b.unit_id = :u AND t.status = 'QA_HOLD' GROUP BY b.item_id",
        # sent from another plant and not yet received
        "SELECT x.item_id, sum(x.quantity) AS q FROM erp.stock_transfer_line x JOIN "
        "erp.stock_transfer t ON t.transfer_id = x.transfer_id JOIN erp.store a ON "
        "a.store_id = t.from_store_id JOIN erp.store s ON s.store_id = t.to_store_id WHERE "
        "s.unit_id = :u AND a.unit_id <> :u AND t.status = 'DISPATCHED' GROUP BY x.item_id",
        # on order from vendors
        "SELECT l.item_id, sum(GREATEST(l.ordered_qty - COALESCE((SELECT sum(g.received_qty) "
        "FROM erp.grn_line g WHERE g.po_line_id = l.po_line_id), 0), 0)) AS q FROM erp.po_line "
        "l JOIN erp.purchase_order o ON o.po_id = l.po_id WHERE o.unit_id = :u AND o.status IN "
        "('DRAFT', 'PENDING_APPROVAL', 'OPEN', 'PARTIALLY_RECEIVED') GROUP BY l.item_id",
        # asked for and not yet ordered (an ordered indent is counted through its order)
        "SELECT l.item_id, sum(l.requested_qty) AS q FROM erp.indent_line l JOIN erp.indent n "
        "ON n.indent_id = l.indent_id WHERE n.unit_id = :u AND l.item_id IS NOT NULL AND "
        "n.status IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED') GROUP BY l.item_id",
        # production lots under way or ready to be used
        "SELECT l.item_id, sum(l.quantity) AS q FROM erp.prod_lot l WHERE l.unit_id = :u AND "
        "l.status IN ('IN_PROCESS', 'READY') GROUP BY l.item_id",
        # compound weighed, maturing or ready
        "SELECT c.output_item_id AS item_id, sum(b.remaining_kg) AS q FROM "
        "erp.v_compound_batch_status b JOIN erp.compound c ON c.compound_id = b.compound_id "
        "WHERE b.unit_id = :u AND c.output_item_id IS NOT NULL AND b.status NOT IN "
        "('REJECTED', 'CONSUMED', 'EXPIRED') GROUP BY c.output_item_id",
    ):
        for item, quantity in (await by_item(ctx, query, {"u": unit_id})).items():
            incoming[item] += quantity

    # Work orders not yet started: they supply their item and need their materials.
    dependent: dict[UUID, Decimal] = defaultdict(lambda: ZERO)
    after: dict[UUID, set[UUID]] = defaultdict(set)  # item -> items that need it
    for order in await rows(
            ctx, "SELECT w.item_id, w.bom_id, w.planned_qty - COALESCE((SELECT "
            "sum(m.quantity_out) FROM erp.prod_lot_move m JOIN erp.prod_lot l ON "
            "l.prod_lot_id = m.prod_lot_id WHERE l.work_order_id = w.work_order_id AND "
            "m.from_stage_id IS NULL), 0) AS open FROM erp.work_order w WHERE w.unit_id = :u "
            "AND w.status IN ('PLANNED', 'RELEASED', 'IN_PROGRESS')", {"u": unit_id}):
        if order["open"] <= 0:
            continue
        incoming[order["item_id"]] += order["open"]
        for part in await bom_components(ctx, order["bom_id"]):
            dependent[part["component_item_id"]] += required(part, order["open"])
            after[part["component_item_id"]].add(order["item_id"])

    # The bill or recipe of every item that may be needed.  ponytail: a query per item
    children: dict[UUID, list[tuple[UUID, Any]]] = {}
    action: dict[UUID, str] = {}
    queue = [i for i, q in demand.items() if q > 0] + list(dependent)
    queue += [i for needers in after.values() for i in needers]
    while queue:
        item = queue.pop()
        if item in children:
            continue
        bom = await one(
            ctx, "SELECT bom_id FROM erp.bom WHERE item_id = :i AND status IN ('APPROVED', "
            "'SUPERSEDED') AND valid_from <= CURRENT_DATE AND (valid_to IS NULL OR valid_to >= "
            "CURRENT_DATE) ORDER BY valid_from DESC, version DESC LIMIT 1", {"i": item})
        if bom:
            action[item] = "MAKE"
            children[item] = [(c["component_item_id"], c)
                              for c in await bom_components(ctx, bom["bom_id"])]
        else:
            recipe = await recipe_of(ctx, item)
            if recipe:
                action[item] = "MIX"
            children[item] = list(recipe)
        for child, _ in children[item]:
            after[child].add(item)
            queue.append(child)

    # Parents before components, so that an item's whole requirement is known when it is netted.
    ordered: list[UUID] = []
    placed: set[UUID] = set()
    waiting = set(children) | set(after) | set(dependent)
    while waiting:
        ready = sorted((i for i in waiting if after[i] <= placed), key=str)
        if not ready:
            raise HTTPException(status.HTTP_409_CONFLICT,
                                "The bills of material and work orders form a loop")
        ordered += ready
        placed |= set(ready)
        waiting -= set(ready)

    master = {r["item_id"]: r for r in await rows(
        ctx, "SELECT i.item_id, i.code, i.name, i.item_type, m.code AS uom, COALESCE((SELECT "
        "x.reorder_point FROM erp.item_unit_policy x WHERE x.item_id = i.item_id AND "
        "x.unit_id = :u), 0) AS reorder_point FROM erp.item i JOIN erp.uom m ON "
        "m.uom_id = i.uom_id WHERE i.item_id = ANY(CAST(:ids AS uuid[]))",
        {"u": unit_id, "ids": ordered})}
    keep_safety = bool(await rules.get_value(ctx, "mrpSafetyStock"))
    gross: dict[UUID, Decimal] = defaultdict(lambda: ZERO)
    for item, quantity in demand.items():
        gross[item] += max(quantity, ZERO)
    for item, quantity in dependent.items():
        gross[item] += quantity
    out: list[Requirement] = []
    warnings: list[str] = []
    for item in ordered:
        if gross[item] <= 0 or item not in master:
            continue
        info = master[item]
        safety = info["reorder_point"] if keep_safety else ZERO
        have = max(stock.get(item, ZERO), ZERO)
        coming = incoming[item]
        net = max(gross[item] + safety - have - coming, ZERO).quantize(THOUSANDTH, ROUND_CEILING)
        kind = action.get(item) or ("NO_BOM" if info["item_type"] in ("FG", "WIP") else "BUY")
        if kind == "NO_BOM" and net > 0:
            warnings.append(f"{info['code']} must be made but has no bill of material or recipe")
        out.append(Requirement(
            item_id=item, item_code=info["code"], item_name=info["name"],
            item_type=info["item_type"], uom=info["uom"], action=kind,
            gross=gross[item].quantize(THOUSANDTH, ROUND_CEILING), safety=safety, stock=have,
            incoming=coming, net=net))
        if net <= 0:
            continue
        for child, how in children.get(item, []):
            gross[child] += (required(how, net) if kind == "MAKE"
                             else (net * how).quantize(THOUSANDTH, ROUND_CEILING))
    return PlanOut(unit_id=unit_id, horizon_days=horizon, until=until, items=out,
                   warnings=warnings)


async def horizon_of(ctx: Ctx, asked: int | None) -> int:
    if asked is None:
        return int(await rules.get_value(ctx, "mrpHorizonDays"))
    if not 1 <= asked <= 365:
        raise HTTPException(422, "The horizon is 1 to 365 days")
    return asked


@router.get("/mrp", response_model=PlanOut)
async def get_plan(
    unit_id: UUID, horizon_days: int | None = Query(None), ctx: Ctx = Depends(read)
) -> PlanOut:
    require_in_scope(ctx, unit_id)
    return await calculate(ctx, unit_id, await horizon_of(ctx, horizon_days))


@router.post("/mrp/indents", response_model=list[IndentOut],
             status_code=status.HTTP_201_CREATED)
async def raise_indents(body: IndentRequest, ctx: Ctx = Depends(raise_indent)) -> list[IndentOut]:
    """Draft indents for what must be bought: raw material on a BOM indent, the rest on a
    consumable indent. Capital items are left to a capital indent."""
    require_in_scope(ctx, body.unit_id)
    # two people pressing the button at once must not both raise the same shortage
    await one(ctx, "SELECT pg_advisory_xact_lock(hashtext(:k)) AS locked",
              {"k": f"mrp:{body.unit_id}"})
    result = await calculate(ctx, body.unit_id, await horizon_of(ctx, body.horizon_days))
    groups: dict[str, list[IndentLine]] = defaultdict(list)
    for line in result.items:
        if line.action == "BUY" and line.net > 0 and line.item_type in INDENT_FOR:
            groups[INDENT_FOR[line.item_type]].append(IndentLine(
                item_id=line.item_id, requested_qty=line.net,
                purpose=f"Material plan to {result.until:%d-%m-%Y}"))
    if not groups:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "Nothing needs to be bought: stock, orders and indents cover it")
    made: list[IndentOut] = []
    for kind, lines in sorted(groups.items()):
        for start in range(0, len(lines), 100):  # an indent takes 100 lines
            made.append(await create_indent(IndentIn(
                unit_id=body.unit_id, department_id=body.department_id,
                indent_type=kind,
                needed_by=body.needed_by, lines=lines[start:start + 100]), ctx))
    await audit(ctx, "mrp.indents", "unit", body.unit_id,
                {"indents": [i.indent_no for i in made], "until": result.until.isoformat()})
    return made
