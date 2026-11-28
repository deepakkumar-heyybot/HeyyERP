"""SPC charts on key characteristics (BRD FR-QA-06).

A key characteristic of a part has specification limits and a subgroup size. Readings are entered a
subgroup at a time. The chart is X-bar and R for subgroups of 2 to 10, or individuals and moving
range for single readings, with the standard control-chart constants. Cp and Cpk use the within-
subgroup spread (range / d2), Pp and Ppk the spread of all readings; each needs the specification
limit it is worked from. Signals: a point outside the control limits, seven in a row on one side of
the centre, or seven steadily rising or falling. A reading known to be wrong is excluded with a
reason, never deleted. Limits worked from fewer than 25 subgroups are provisional.
"""

import json
from datetime import datetime
from decimal import Decimal
from statistics import mean, stdev
from typing import Any, Self
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field, model_validator

from heyyerp_api.masters.common import (
    Ctx,
    Page,
    Paging,
    Strict,
    audit,
    count,
    db_errors,
    not_found,
    one,
    require_in_scope,
    requires,
    requires_module,
    rows,
    scope_clause,
)

router = APIRouter(prefix="/quality/spc", tags=["quality"])
manage = requires("qa.approve")
read = requires_module("quality")
# subgroup size: (A2, D3, D4, d2)
CONSTANTS = {
    2: (1.880, 0.0, 3.267, 1.128), 3: (1.023, 0.0, 2.574, 1.693),
    4: (0.729, 0.0, 2.282, 2.059), 5: (0.577, 0.0, 2.114, 2.326),
    6: (0.483, 0.0, 2.004, 2.534), 7: (0.419, 0.076, 1.924, 2.704),
    8: (0.373, 0.136, 1.864, 2.847), 9: (0.337, 0.184, 1.816, 2.970),
    10: (0.308, 0.223, 1.777, 3.078),
}
RUN = 7
ENOUGH = 25


def signals(points: list[float], centre: float, low: float, high: float) -> list[dict[str, Any]]:
    out = [{"rule": "BEYOND_LIMITS", "point": n}
           for n, v in enumerate(points, start=1) if v > high + 1e-12 or v < low - 1e-12]
    for end in range(RUN, len(points) + 1):
        window = points[end - RUN:end]
        if all(v > centre for v in window) or all(v < centre for v in window):
            out.append({"rule": "RUN_OF_SEVEN", "point": end})
        steps = [b - a for a, b in zip(window, window[1:], strict=False)]
        if all(s > 0 for s in steps) or all(s < 0 for s in steps):
            out.append({"rule": "TREND_OF_SEVEN", "point": end})
    return out


def capability(
    centre: float, sigma: float, lsl: float | None, usl: float | None
) -> tuple[float | None, float | None]:
    if sigma <= 0 or (lsl is None and usl is None):
        return None, None
    sides = [(usl - centre) / (3 * sigma)] if usl is not None else []
    if lsl is not None:
        sides.append((centre - lsl) / (3 * sigma))
    both = (usl - lsl) / (6 * sigma) if usl is not None and lsl is not None else None
    return (None if both is None else round(both, 3)), round(min(sides), 3)


def analyse(
    groups: list[list[float]], lsl: float | None = None, usl: float | None = None
) -> dict[str, Any]:
    """Chart points, limits, capability and signals of at least two subgroups of one size."""
    size = len(groups[0])
    everything = [v for g in groups for v in g]
    if size == 1:
        points = everything
        spreads = [abs(b - a) for a, b in zip(points, points[1:], strict=False)]
        centre, spread = mean(points), mean(spreads)
        half, low_factor, high_factor, d2 = 2.66, 0.0, 3.267, 1.128
    else:
        points = [mean(g) for g in groups]
        spreads = [max(g) - min(g) for g in groups]
        centre, spread = mean(points), mean(spreads)
        half, low_factor, high_factor, d2 = CONSTANTS[size]
    ucl, lcl = centre + half * spread, centre - half * spread
    cp, cpk = capability(centre, spread / d2, lsl, usl)
    pp, ppk = capability(centre, stdev(everything), lsl, usl)
    return {
        "chart": "I_MR" if size == 1 else "XBAR_R",
        "points": [round(v, 6) for v in points], "spreads": [round(v, 6) for v in spreads],
        "centre": centre, "ucl": ucl, "lcl": lcl, "spread_centre": spread,
        "spread_ucl": high_factor * spread, "spread_lcl": low_factor * spread,
        "cp": cp, "cpk": cpk, "pp": pp, "ppk": ppk,
        "signals": signals(points, centre, lcl, ucl),
    }


class CharacteristicIn(Strict):
    unit_id: UUID
    item_id: UUID
    name: str = Field(min_length=2, max_length=120)
    uom: str = Field(min_length=1, max_length=20)
    nominal: Decimal | None = None
    lsl: Decimal | None = None
    usl: Decimal | None = None
    subgroup_size: int = Field(default=5, ge=1, le=10)

    @model_validator(mode="after")
    def _limits(self) -> Self:
        if self.lsl is not None and self.usl is not None and self.usl <= self.lsl:
            raise ValueError("The upper limit must be above the lower limit")
        return self


class CharacteristicOut(CharacteristicIn):
    characteristic_id: UUID
    item_code: str
    active: bool


class ReadingsIn(Strict):
    values: list[Decimal] = Field(min_length=1, max_length=10)
    lot_no: str | None = Field(default=None, max_length=80)
    note: str | None = Field(default=None, max_length=200)


class ExcludeIn(Strict):
    reason: str = Field(min_length=3, max_length=200)


class Subgroup(BaseModel):
    subgroup_id: UUID
    taken_at: datetime
    values: list[Decimal]
    lot_no: str | None
    note: str | None
    entered_by_name: str | None


class ChartOut(BaseModel):
    characteristic: CharacteristicOut
    subgroups: list[Subgroup]
    analysis: dict[str, Any] | None  # null until there are two subgroups
    note: str | None


SELECT = ("SELECT c.characteristic_id, c.unit_id, c.item_id, i.code AS item_code, c.name, c.uom, "
          "c.nominal, c.lsl, c.usl, c.subgroup_size, c.active FROM erp.spc_characteristic c JOIN "
          "erp.item i ON i.item_id = c.item_id")


async def characteristic(ctx: Ctx, characteristic_id: UUID) -> CharacteristicOut:
    row = await one(ctx, f"{SELECT} WHERE c.characteristic_id = :id", {"id": characteristic_id})
    if row is None or not ctx.principal.may_see_unit(row["unit_id"]):
        raise not_found("Characteristic")
    return CharacteristicOut(**row)


@router.post("/characteristics", response_model=CharacteristicOut,
             status_code=status.HTTP_201_CREATED)
async def create_characteristic(
    body: CharacteristicIn, ctx: Ctx = Depends(manage)
) -> CharacteristicOut:
    require_in_scope(ctx, body.unit_id)
    if await one(ctx, "SELECT 1 AS x FROM erp.item WHERE item_id = :i AND active",
                 {"i": body.item_id}) is None:
        raise HTTPException(422, "The part does not exist or is inactive")
    with db_errors("This plant already tracks that characteristic of the part"):
        made = await one(
            ctx, "INSERT INTO erp.spc_characteristic(tenant_id, unit_id, item_id, name, uom, "
            "nominal, lsl, usl, subgroup_size) VALUES (erp.current_tenant_id(), :unit_id, "
            ":item_id, :name, :uom, :nominal, :lsl, :usl, :subgroup_size) RETURNING "
            "characteristic_id", body.model_dump())
    assert made is not None
    await audit(ctx, "spc.characteristic", "spc_characteristic", made["characteristic_id"],
                {"name": body.name, "lsl": body.lsl, "usl": body.usl})
    return await characteristic(ctx, made["characteristic_id"])


@router.get("/characteristics", response_model=Page[CharacteristicOut])
async def list_characteristics(
    paging: Paging = Depends(), item_id: UUID | None = None, ctx: Ctx = Depends(read)
) -> Page[CharacteristicOut]:
    clause, params = scope_clause(ctx, "c.unit_id")
    where = [clause] if clause else []
    if item_id is not None:
        where.append("c.item_id = :item")
        params["item"] = item_id
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    total = await count(ctx, f"SELECT count(*) FROM erp.spc_characteristic c{condition}", params)
    found = await rows(ctx, f"{SELECT}{condition} ORDER BY i.code, c.name LIMIT :limit OFFSET "
                       ":offset", {**params, "limit": paging.limit, "offset": paging.offset})
    return Page(items=[CharacteristicOut(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.post("/characteristics/{characteristic_id}/readings",
             status_code=status.HTTP_201_CREATED, response_model=dict[str, UUID])
async def add_readings(
    characteristic_id: UUID, body: ReadingsIn, ctx: Ctx = Depends(manage)
) -> dict[str, UUID]:
    found = await characteristic(ctx, characteristic_id)
    require_in_scope(ctx, found.unit_id)
    if len(body.values) != found.subgroup_size:
        raise HTTPException(422, f"A subgroup of this characteristic has {found.subgroup_size} "
                                 "reading(s)")
    made = await one(
        ctx, "INSERT INTO erp.spc_subgroup(tenant_id, characteristic_id, readings, lot_no, note, "
        "entered_by) VALUES (erp.current_tenant_id(), :c, CAST(:v AS jsonb), :l, :n, :me) "
        "RETURNING subgroup_id",
        {"c": characteristic_id, "v": json.dumps([str(v) for v in body.values]),
         "l": body.lot_no, "n": body.note, "me": ctx.principal.profile.app_user_id})
    assert made is not None
    return {"subgroup_id": made["subgroup_id"]}


@router.post("/readings/{subgroup_id}/exclude", response_model=dict[str, bool])
async def exclude(subgroup_id: UUID, body: ExcludeIn, ctx: Ctx = Depends(manage)
                  ) -> dict[str, bool]:
    row = await one(
        ctx, "SELECT c.unit_id, s.characteristic_id FROM erp.spc_subgroup s JOIN "
        "erp.spc_characteristic c ON c.characteristic_id = s.characteristic_id WHERE "
        "s.subgroup_id = :id AND s.excluded_reason IS NULL", {"id": subgroup_id})
    if row is None or not ctx.principal.may_see_unit(row["unit_id"]):
        raise not_found("Reading")
    await rows(ctx, "UPDATE erp.spc_subgroup SET excluded_reason = :r WHERE subgroup_id = :id "
               "RETURNING subgroup_id", {"r": body.reason.strip(), "id": subgroup_id})
    await audit(ctx, "spc.exclude", "spc_characteristic", row["characteristic_id"],
                {"subgroup_id": subgroup_id, "reason": body.reason})
    return {"excluded": True}


@router.get("/characteristics/{characteristic_id}/chart", response_model=ChartOut)
async def chart(
    characteristic_id: UUID, last: int = Query(100, ge=2, le=500), ctx: Ctx = Depends(read)
) -> ChartOut:
    found = await characteristic(ctx, characteristic_id)
    latest = await rows(
        ctx, "SELECT s.subgroup_id, s.taken_at, s.readings, s.lot_no, s.note, u.display_name AS "
        "entered_by_name FROM erp.spc_subgroup s LEFT JOIN erp.app_user u ON u.user_id = "
        "s.entered_by WHERE s.characteristic_id = :c AND s.excluded_reason IS NULL ORDER BY "
        "s.seq DESC LIMIT :n", {"c": characteristic_id, "n": last})
    groups = [Subgroup(**{k: v for k, v in r.items() if k != "readings"},
                       values=r["readings"]) for r in reversed(latest)]
    analysis = None
    note = None
    if len(groups) >= 2:
        analysis = analyse(
            [[float(v) for v in g.values] for g in groups],
            None if found.lsl is None else float(found.lsl),
            None if found.usl is None else float(found.usl))
        if len(groups) < ENOUGH:
            note = f"Provisional: limits from fewer than {ENOUGH} subgroups"
    return ChartOut(characteristic=found, subgroups=groups, analysis=analysis, note=note)
