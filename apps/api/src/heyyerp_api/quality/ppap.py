"""PPAP document tracker per part and customer (BRD FR-QA-06).

One tracker for a part, a customer and a drawing revision, with the eighteen standard PPAP
elements. Each is PENDING, READY or NOT_APPLICABLE (with the reason), and documents are attached to
it. It can be submitted once no element is pending and the part submission warrant is ready; the
customer's answer is then recorded (APPROVED, INTERIM or REJECTED). A rejection or an interim
approval reopens it for changes and another submission; an approved one is closed. Needs
qa.approve to change; reading needs the quality module. PPAPs belong to the company, not a plant.
"""

from datetime import date
from typing import Any, Literal, Self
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
    requires,
    requires_module,
    rows,
)

router = APIRouter(prefix="/quality/ppap", tags=["quality"])
manage = requires("qa.approve")
read = requires_module("quality")
ELEMENTS = (
    "Design records", "Authorised engineering change documents",
    "Customer engineering approval", "Design FMEA", "Process flow diagram", "Process FMEA",
    "Control plan", "Measurement system analysis", "Dimensional results",
    "Material and performance test results", "Initial process studies",
    "Qualified laboratory documentation", "Appearance approval report",
    "Sample production parts", "Master sample", "Checking aids",
    "Customer-specific requirements", "Part submission warrant (PSW)",
)
WARRANT = len(ELEMENTS)
EDITABLE = ("OPEN", "REJECTED", "INTERIM")


class PpapIn(Strict):
    customer_id: UUID
    item_id: UUID
    level: int = Field(default=3, ge=1, le=5)
    revision: str = Field(min_length=1, max_length=20)
    reason: str = Field(min_length=3, max_length=200)
    due_date: date | None = None


class ElementIn(Strict):
    status: Literal["PENDING", "READY", "NOT_APPLICABLE"]
    note: str | None = Field(default=None, max_length=300)

    @model_validator(mode="after")
    def _reason(self) -> Self:
        if self.status == "NOT_APPLICABLE" and len((self.note or "").strip()) < 3:
            raise ValueError("Say why the element does not apply")
        return self


class DecisionIn(Strict):
    decision: Literal["APPROVED", "INTERIM", "REJECTED"]
    remarks: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _why(self) -> Self:
        if self.decision != "APPROVED" and len((self.remarks or "").strip()) < 3:
            raise ValueError("Record what the customer said")
        return self


class ElementOut(BaseModel):
    element_id: UUID
    element_no: int
    name: str
    status: str
    note: str | None
    files: int


class PpapSummary(BaseModel):
    ppap_id: UUID
    customer_id: UUID
    customer_name: str
    item_id: UUID
    item_code: str
    level: int
    revision: str
    reason: str
    status: str
    due_date: date | None
    submitted_on: date | None
    decided_on: date | None
    remarks: str | None
    ready: int  # elements ready or not applicable, of 18
    overdue: bool


class PpapOut(PpapSummary):
    elements: list[ElementOut]


SELECT = (
    "SELECT p.ppap_id, p.customer_id, c.name AS customer_name, p.item_id, i.code AS item_code, "
    "p.level, p.revision, p.reason, p.status, p.due_date, p.submitted_on, p.decided_on, "
    "p.remarks, (SELECT count(*) FROM erp.ppap_element e WHERE e.ppap_id = p.ppap_id AND "
    "e.status <> 'PENDING') AS ready, COALESCE(p.due_date < current_date AND p.status IN "
    "('OPEN', 'REJECTED'), false) AS overdue FROM erp.ppap p JOIN erp.customer c ON "
    "c.customer_id = p.customer_id JOIN erp.item i ON i.item_id = p.item_id")


async def load(ctx: Ctx, ppap_id: UUID) -> PpapOut:
    head = await one(ctx, f"{SELECT} WHERE p.ppap_id = :id", {"id": ppap_id})
    if head is None:
        raise not_found("PPAP")
    elements = await rows(
        ctx, "SELECT e.element_id, e.element_no, e.status, e.note, (SELECT count(*) FROM "
        "erp.attachment a WHERE a.entity_type = 'ppap_element' AND a.entity_id = e.element_id "
        "AND a.active) AS files FROM erp.ppap_element e WHERE e.ppap_id = :id ORDER BY "
        "e.element_no", {"id": ppap_id})
    return PpapOut(**head, elements=[
        ElementOut(**e, name=ELEMENTS[e["element_no"] - 1]) for e in elements])


async def lock(ctx: Ctx, ppap_id: UUID, allowed: tuple[str, ...]) -> PpapOut:
    await rows(ctx, "SELECT ppap_id FROM erp.ppap WHERE ppap_id = :id FOR UPDATE",
               {"id": ppap_id})
    found = await load(ctx, ppap_id)
    if found.status not in allowed:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"The PPAP is {found.status.lower()}")
    return found


@router.post("", response_model=PpapOut, status_code=status.HTTP_201_CREATED)
async def create(body: PpapIn, ctx: Ctx = Depends(manage)) -> PpapOut:
    for table, key, value, what in (("customer", "customer_id", body.customer_id, "customer"),
                                    ("item", "item_id", body.item_id, "part")):
        if await one(ctx, f"SELECT 1 AS x FROM erp.{table} WHERE {key} = :v AND active",
                     {"v": value}) is None:
            raise HTTPException(422, f"The {what} does not exist or is inactive")
    with db_errors("There is already a PPAP for this part, customer and revision"):
        made = await one(
            ctx, "INSERT INTO erp.ppap(tenant_id, customer_id, item_id, level, revision, reason, "
            "due_date, created_by) VALUES (erp.current_tenant_id(), :c, :i, :l, :r, :why, :d, "
            ":me) RETURNING ppap_id",
            {"c": body.customer_id, "i": body.item_id, "l": body.level,
             "r": body.revision.strip().upper(), "why": body.reason.strip(), "d": body.due_date,
             "me": ctx.principal.profile.app_user_id})
    assert made is not None
    await rows(
        ctx, "INSERT INTO erp.ppap_element(tenant_id, ppap_id, element_no) SELECT "
        "erp.current_tenant_id(), :p, n FROM generate_series(1, CAST(:last AS int)) AS n "
        "RETURNING element_id", {"p": made["ppap_id"], "last": WARRANT})
    await audit(ctx, "ppap.create", "ppap", made["ppap_id"],
                {"revision": body.revision, "level": body.level})
    return await load(ctx, made["ppap_id"])


@router.get("", response_model=Page[PpapSummary])
async def listing(
    paging: Paging = Depends(), customer_id: UUID | None = None, item_id: UUID | None = None,
    state: str | None = Query(None, alias="status"), ctx: Ctx = Depends(read),
) -> Page[PpapSummary]:
    where: list[str] = []
    params: dict[str, Any] = {}
    for column, key, value in (("p.customer_id", "c", customer_id), ("p.item_id", "i", item_id),
                               ("p.status", "s", state.upper() if state else None)):
        if value is not None:
            where.append(f"{column} = :{key}")
            params[key] = value
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    total = await count(ctx, f"SELECT count(*) FROM erp.ppap p{condition}", params)
    found = await rows(ctx, f"{SELECT}{condition} ORDER BY p.due_date NULLS LAST, c.name, i.code "
                       "LIMIT :limit OFFSET :offset",
                       {**params, "limit": paging.limit, "offset": paging.offset})
    return Page(items=[PpapSummary(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.get("/{ppap_id}", response_model=PpapOut)
async def get_one(ppap_id: UUID, ctx: Ctx = Depends(read)) -> PpapOut:
    return await load(ctx, ppap_id)


@router.post("/{ppap_id}/elements/{element_no}", response_model=PpapOut)
async def set_element(
    ppap_id: UUID, element_no: int, body: ElementIn, ctx: Ctx = Depends(manage)
) -> PpapOut:
    await lock(ctx, ppap_id, EDITABLE)
    done = await rows(
        ctx, "UPDATE erp.ppap_element SET status = :s, note = :n, updated_by = :me, updated_at = "
        "now() WHERE ppap_id = :p AND element_no = :e RETURNING element_id",
        {"s": body.status, "n": body.note, "me": ctx.principal.profile.app_user_id,
         "p": ppap_id, "e": element_no})
    if not done:
        raise not_found("PPAP element")
    await audit(ctx, "ppap.element", "ppap", ppap_id,
                {"element": element_no, "status": body.status})
    return await load(ctx, ppap_id)


@router.post("/{ppap_id}/submit", response_model=PpapOut)
async def submit(ppap_id: UUID, ctx: Ctx = Depends(manage)) -> PpapOut:
    found = await lock(ctx, ppap_id, EDITABLE)
    pending = [e for e in found.elements if e.status == "PENDING"]
    if pending:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"{len(pending)} element(s) are still pending, such as "
                            f"{pending[0].element_no} {pending[0].name}")
    if found.elements[WARRANT - 1].status != "READY":
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "The part submission warrant must be ready")
    await rows(ctx, "UPDATE erp.ppap SET status = 'SUBMITTED', submitted_on = current_date, "
               "decided_on = NULL WHERE ppap_id = :id RETURNING ppap_id", {"id": ppap_id})
    await audit(ctx, "ppap.submit", "ppap", ppap_id, {})
    return await load(ctx, ppap_id)


@router.post("/{ppap_id}/decision", response_model=PpapOut)
async def decision(ppap_id: UUID, body: DecisionIn, ctx: Ctx = Depends(manage)) -> PpapOut:
    await lock(ctx, ppap_id, ("SUBMITTED",))
    await rows(ctx, "UPDATE erp.ppap SET status = :s, decided_on = current_date, remarks = :r "
               "WHERE ppap_id = :id RETURNING ppap_id",
               {"s": body.decision, "r": body.remarks, "id": ppap_id})
    await audit(ctx, "ppap.decision", "ppap", ppap_id,
                {"decision": body.decision, "remarks": body.remarks})
    return await load(ctx, ppap_id)
