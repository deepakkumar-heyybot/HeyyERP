"""Cash purchases (BRD FR-PRC-09): small things bought against a shop bill and paid in cash.

An entry takes a voucher number. The per-bill limit is the company rule `cashLimit`; it is empty,
so not enforced, until V-Rub decides. The same shop's bill number is not accepted twice. In a plant
with a chart of accounts the expense account is required and the entry is booked (expense against
cash); cancelling it reverses the journal. It records money, not stock: goods that must be held in
stock come in through a purchase order and receipt. Needs cash.purchase; cancelling needs
fin.voucher.
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from heyyerp_api.business_rules import service as rules
from heyyerp_api.finance.accounts import role_account
from heyyerp_api.finance.autopost import finance_enabled
from heyyerp_api.finance.journals import LineIn, ReverseIn, post_entry, reverse_journal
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
from heyyerp_api.procurement.numbering import next_number

router = APIRouter(prefix="/procurement/cash-purchases", tags=["procurement"])
buyer = requires("cash.purchase")
accounts = requires("fin.voucher")
read = requires_module("procurement")


class CashIn(Strict):
    unit_id: UUID
    supplier_name: str = Field(min_length=2, max_length=200)
    bill_no: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=3, max_length=300)
    amount: Decimal = Field(gt=0, le=Decimal(100_000_000), max_digits=18, decimal_places=2)
    purchased_on: date | None = None
    store_id: UUID | None = None  # where the thing is kept, if anywhere
    expense_account_id: UUID | None = None


class CancelIn(Strict):
    reason: str = Field(min_length=3, max_length=200)


class CashOut(BaseModel):
    cash_purchase_id: UUID
    voucher_no: str
    unit_id: UUID
    store_id: UUID | None
    supplier_name: str | None
    bill_no: str | None
    description: str
    amount: Decimal
    purchased_at: datetime
    status: str
    journal_id: UUID | None
    cancel_reason: str | None
    created_by_name: str | None


SELECT = ("SELECT c.cash_purchase_id, c.voucher_no, c.unit_id, c.store_id, c.supplier_name, "
          "c.bill_no, c.description, c.amount, c.purchased_at, c.status, c.journal_id, "
          "c.cancel_reason, u.display_name AS created_by_name FROM erp.cash_purchase c JOIN "
          "erp.app_user u ON u.user_id = c.created_by")


async def load(ctx: Ctx, purchase_id: UUID) -> CashOut:
    row = await one(ctx, f"{SELECT} WHERE c.cash_purchase_id = :id", {"id": purchase_id})
    if row is None or not ctx.principal.may_see_unit(row["unit_id"]):
        raise not_found("Cash purchase")
    return CashOut(**row)


@router.post("", response_model=CashOut, status_code=status.HTTP_201_CREATED)
async def record(body: CashIn, ctx: Ctx = Depends(buyer)) -> CashOut:
    require_in_scope(ctx, body.unit_id)
    unit = await one(ctx, "SELECT active FROM erp.unit WHERE unit_id = :id", {"id": body.unit_id})
    if unit is None or not unit["active"]:
        raise HTTPException(422, "The plant does not exist or is inactive")
    day = body.purchased_on or date.today()
    if day > date.today():
        raise HTTPException(422, "The purchase date is in the future")
    if body.store_id is not None and await one(
            ctx, "SELECT 1 AS x FROM erp.store WHERE store_id = :s AND unit_id = :u",
            {"s": body.store_id, "u": body.unit_id}) is None:
        raise HTTPException(422, "The store is not a store of this plant")
    limit = await rules.get_value(ctx, "cashLimit")
    if limit is not None and body.amount > Decimal(str(limit)):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"A cash bill may not be more than {limit}; raise a purchase order")
    supplier, bill = body.supplier_name.strip(), body.bill_no.strip()
    if await one(ctx, "SELECT 1 AS x FROM erp.cash_purchase WHERE lower(supplier_name) = "
                 "lower(:s) AND lower(bill_no) = lower(:b) AND status = 'RECORDED'",
                 {"s": supplier, "b": bill}):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"Bill {bill} of {supplier} is already entered")
    purchase_id, number = uuid4(), await next_number(ctx, "cash_purchase", day)
    journal_id = None
    if await finance_enabled(ctx, body.unit_id):
        account = await one(
            ctx, "SELECT 1 AS x FROM erp.account WHERE account_id = :a AND unit_id = :u AND "
            "account_type = 'EXPENSE' AND active", {"a": body.expense_account_id,
                                                    "u": body.unit_id})
        if body.expense_account_id is None or account is None:
            raise HTTPException(422, "Choose an expense account of this plant")
        narration = f"Cash purchase {number}: {supplier} bill {bill}"
        journal_id = await post_entry(
            ctx, unit_id=body.unit_id, journal_date=day, source_type="CASH_PURCHASE",
            source_id=purchase_id, narration=narration,
            lines=[LineIn(account_id=body.expense_account_id, debit=body.amount,
                          description=body.description[:200]),
                   LineIn(account_id=await role_account(ctx, body.unit_id, "CASH"),
                          credit=body.amount)])
    with db_errors("This bill is already entered"):
        await rows(
            ctx, "INSERT INTO erp.cash_purchase(cash_purchase_id, tenant_id, unit_id, store_id, "
            "voucher_no, supplier_name, bill_no, description, amount, purchased_at, created_by, "
            "status, expense_account_id, journal_id) VALUES (:id, erp.current_tenant_id(), :u, "
            ":s, :n, :sup, :bill, :d, :a, CAST(:day AS date), :me, 'RECORDED', :acc, :j) "
            "RETURNING cash_purchase_id",
            {"id": purchase_id, "u": body.unit_id, "s": body.store_id, "n": number,
             "sup": supplier, "bill": bill, "d": body.description.strip(), "a": body.amount,
             "day": day, "me": ctx.principal.profile.app_user_id,
             "acc": body.expense_account_id if journal_id else None, "j": journal_id})
    await audit(ctx, "cash_purchase.record", "cash_purchase", purchase_id,
                {"voucher_no": number, "amount": body.amount, "supplier": supplier,
                 "bill_no": bill})
    return await load(ctx, purchase_id)


@router.post("/{purchase_id}/cancel", response_model=CashOut)
async def cancel(purchase_id: UUID, body: CancelIn, ctx: Ctx = Depends(accounts)) -> CashOut:
    await rows(ctx, "SELECT cash_purchase_id FROM erp.cash_purchase WHERE cash_purchase_id = :id "
               "FOR UPDATE", {"id": purchase_id})
    found = await load(ctx, purchase_id)
    if found.status != "RECORDED":
        raise HTTPException(status.HTTP_409_CONFLICT, "The entry is already cancelled")
    if found.journal_id is not None:
        await reverse_journal(found.journal_id, ReverseIn(
            reason=f"Cash purchase {found.voucher_no} cancelled"), ctx)
    await rows(ctx, "UPDATE erp.cash_purchase SET status = 'CANCELLED', cancel_reason = :r WHERE "
               "cash_purchase_id = :id RETURNING cash_purchase_id",
               {"r": body.reason.strip(), "id": purchase_id})
    await audit(ctx, "cash_purchase.cancel", "cash_purchase", purchase_id,
                {"voucher_no": found.voucher_no, "reason": body.reason})
    return await load(ctx, purchase_id)


@router.get("", response_model=Page[CashOut])
async def listing(
    paging: Paging = Depends(), unit_id: UUID | None = None,
    state: str | None = Query(None, alias="status"), ctx: Ctx = Depends(read),
) -> Page[CashOut]:
    clause, params = scope_clause(ctx, "c.unit_id")
    where = [clause] if clause else []
    extra: dict[str, Any] = {}
    if unit_id is not None:
        where.append("c.unit_id = :unit")
        extra["unit"] = unit_id
    if state is not None:
        where.append("c.status = :state")
        extra["state"] = state.upper()
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    params = {**params, **extra}
    total = await count(ctx, f"SELECT count(*) FROM erp.cash_purchase c{condition}", params)
    found = await rows(
        ctx, f"{SELECT}{condition} ORDER BY c.purchased_at DESC, c.voucher_no DESC LIMIT :limit "
        "OFFSET :offset", {**params, "limit": paging.limit, "offset": paging.offset})
    return Page(items=[CashOut(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.get("/{purchase_id}", response_model=CashOut)
async def get_one(purchase_id: UUID, ctx: Ctx = Depends(read)) -> CashOut:
    return await load(ctx, purchase_id)
