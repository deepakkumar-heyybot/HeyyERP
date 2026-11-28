"""Purchase returns and their debit notes (BRD FR-PRC-08).

A rejection at incoming QA adds the rejected quantity to the receipt's open (DRAFT) return. Accounts
issues the debit note: it takes a number, is valued at the PO price plus the PO line's GST, and no
longer changes; a later rejection on the same receipt opens a new return. The books only carry what
was accepted, so the note is posted only when the vendor's booked bill also charged for the rejected
goods: applying it to that bill debits the vendor, credits goods-received-not-billed and GST input,
and settles that much of the bill (status DRAFT, DEBIT_NOTED, then CLOSED once applied).
"""

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from heyyerp_api.finance.accounts import role_account
from heyyerp_api.finance.autopost import finance_enabled
from heyyerp_api.finance.journals import LineIn, post_entry
from heyyerp_api.finance.tds import settle
from heyyerp_api.inventory.ledger import money
from heyyerp_api.masters.common import (
    Ctx,
    Page,
    Paging,
    Strict,
    audit,
    count,
    not_found,
    one,
    require_in_scope,
    requires,
    requires_module,
    rows,
    scope_clause,
)
from heyyerp_api.procurement.numbering import next_number

router = APIRouter(prefix="/inventory/purchase-returns", tags=["inventory"])
manage = requires("fin.bill")
read = requires_module("inventory")


class ReturnLineOut(BaseModel):
    grn_line_id: UUID
    item_code: str
    item_name: str
    lot_no: str
    quantity: Decimal
    reason: str
    unit_price: Decimal
    gst_rate: Decimal
    taxable_amount: Decimal
    tax_amount: Decimal


class ReturnSummary(BaseModel):
    return_id: UUID
    return_no: str
    grn_id: UUID
    grn_no: str
    unit_id: UUID
    vendor_id: UUID
    vendor_code: str
    status: str
    debit_note_no: str | None
    issued_at: datetime | None
    applied_bill_id: UUID | None
    created_at: datetime


class ReturnOut(ReturnSummary):
    taxable_amount: Decimal  # fixed once the debit note is issued
    tax_amount: Decimal
    lines: list[ReturnLineOut]


class ApplyIn(Strict):
    bill_id: UUID


SELECT = (
    "SELECT r.return_id, r.return_no, r.grn_id, g.grn_no, g.unit_id, r.vendor_id, v.code AS "
    "vendor_code, r.status, r.debit_note_no, r.issued_at, r.applied_bill_id, r.created_at")
FROM = (" FROM erp.purchase_return r JOIN erp.grn g ON g.grn_id = r.grn_id JOIN erp.vendor v ON "
        "v.vendor_id = r.vendor_id")


async def lines_of(ctx: Ctx, return_id: UUID) -> list[ReturnLineOut]:
    found = await rows(
        ctx, "SELECT x.grn_line_id, i.code AS item_code, i.name AS item_name, t.lot_no, "
        "x.quantity, x.reason, p.unit_price, COALESCE(c.gst_rate, 0) AS gst_rate FROM "
        "erp.purchase_return_line x JOIN erp.grn_line l ON l.grn_line_id = x.grn_line_id JOIN "
        "erp.po_line p ON p.po_line_id = l.po_line_id JOIN erp.item i ON i.item_id = l.item_id "
        "JOIN erp.lot t ON t.lot_id = x.lot_id LEFT JOIN erp.tax_code c ON c.tax_code_id = "
        "p.tax_code_id WHERE x.return_id = :id ORDER BY t.lot_no", {"id": return_id})
    out = []
    for row in found:
        net = money(row["quantity"] * row["unit_price"])
        out.append(ReturnLineOut(**row, taxable_amount=net,
                                 tax_amount=money(net * row["gst_rate"] / 100)))
    return out


async def load(ctx: Ctx, return_id: UUID) -> ReturnOut:
    head = await one(ctx, f"{SELECT}, r.taxable_amount, r.tax_amount{FROM} WHERE "
                     "r.return_id = :id", {"id": return_id})
    if head is None or not ctx.principal.may_see_unit(head["unit_id"]):
        raise not_found("Purchase return")
    lines = await lines_of(ctx, return_id)
    if head["taxable_amount"] is None:  # a draft: valued from its lines as they stand
        head["taxable_amount"] = sum((ln.taxable_amount for ln in lines), Decimal("0.00"))
        head["tax_amount"] = sum((ln.tax_amount for ln in lines), Decimal("0.00"))
    return ReturnOut(**head, lines=lines)


async def lock(ctx: Ctx, return_id: UUID, needed: str) -> ReturnOut:
    await rows(ctx, "SELECT return_id FROM erp.purchase_return WHERE return_id = :id FOR UPDATE",
               {"id": return_id})
    found = await load(ctx, return_id)
    require_in_scope(ctx, found.unit_id)
    if found.status != needed:
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"The return is {found.status.lower().replace('_', ' ')}")
    return found


@router.get("", response_model=Page[ReturnSummary])
async def list_returns(
    paging: Paging = Depends(), vendor_id: UUID | None = None,
    state: str | None = Query(None, alias="status"), ctx: Ctx = Depends(read),
) -> Page[ReturnSummary]:
    clause, params = scope_clause(ctx, "g.unit_id")
    where = [clause] if clause else []
    if vendor_id is not None:
        where.append("r.vendor_id = :vendor")
        params["vendor"] = vendor_id
    if state is not None:
        where.append("r.status = :state")
        params["state"] = state
    condition = f" WHERE {' AND '.join(where)}" if where else ""
    total = await count(ctx, f"SELECT count(*){FROM}{condition}", params)
    found = await rows(
        ctx, f"{SELECT}{FROM}{condition} ORDER BY r.created_at DESC LIMIT :limit OFFSET :offset",
        {**params, "limit": paging.limit, "offset": paging.offset})
    return Page(items=[ReturnSummary(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.get("/{return_id}", response_model=ReturnOut)
async def get_return(return_id: UUID, ctx: Ctx = Depends(read)) -> ReturnOut:
    return await load(ctx, return_id)


@router.post("/{return_id}/debit-note", response_model=ReturnOut)
async def issue_debit_note(return_id: UUID, ctx: Ctx = Depends(manage)) -> ReturnOut:
    found = await lock(ctx, return_id, "DRAFT")
    if not found.lines:
        raise HTTPException(status.HTTP_409_CONFLICT, "The return has no rejected goods")
    number = await next_number(ctx, "debit_note")
    await rows(
        ctx, "UPDATE erp.purchase_return SET status = 'DEBIT_NOTED', debit_note_no = :n, "
        "taxable_amount = :t, tax_amount = :g, issued_at = now(), issued_by = :me WHERE "
        "return_id = :id RETURNING return_id",
        {"n": number, "t": found.taxable_amount, "g": found.tax_amount,
         "me": ctx.principal.profile.app_user_id, "id": return_id})
    await audit(ctx, "purchase_return.debit_note", "purchase_return", return_id,
                {"debit_note_no": number, "taxable": found.taxable_amount,
                 "tax": found.tax_amount})
    return await load(ctx, return_id)


async def overbilled(ctx: Ctx, bill_id: UUID, lines: list[ReturnLineOut]) -> bool:
    """Did this bill, with the others on the same receipt lines, charge for the returned goods?"""
    for line in lines:
        row: dict[str, Any] | None = await one(
            ctx, "SELECT l.accepted_qty, COALESCE(sum(m.billed_qty), 0) AS billed, "
            "bool_or(s.bill_id = :b) AS on_this FROM erp.grn_line l JOIN erp.bill_match m ON "
            "m.grn_line_id = l.grn_line_id JOIN erp.supplier_bill_line s ON s.bill_line_id = "
            "m.bill_line_id JOIN erp.supplier_bill h ON h.bill_id = s.bill_id WHERE "
            "l.grn_line_id = :g AND h.status NOT IN ('CANCELLED', 'REJECTED') "
            "GROUP BY l.accepted_qty", {"g": line.grn_line_id, "b": bill_id})
        if row is None or not row["on_this"] or (
                row["billed"] - row["accepted_qty"] < line.quantity):
            return False
    return True


@router.post("/{return_id}/apply", response_model=ReturnOut)
async def apply_debit_note(return_id: UUID, body: ApplyIn, ctx: Ctx = Depends(manage)) -> ReturnOut:
    """Take the debit note off the booked bill that charged for the rejected goods."""
    found = await lock(ctx, return_id, "DEBIT_NOTED")
    bill = await one(
        ctx, "SELECT unit_id, vendor_id, supplier_invoice_no, status, taxable_amount + "
        "tax_amount - paid_amount AS owed FROM erp.supplier_bill WHERE bill_id = :id FOR UPDATE",
        {"id": body.bill_id})
    if bill is None or bill["unit_id"] != found.unit_id or bill["vendor_id"] != found.vendor_id:
        raise HTTPException(422, "The bill must be of the same vendor and plant")
    if bill["status"] not in ("BOOKED", "PARTIALLY_PAID"):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "A debit note comes off a booked bill that is not fully settled")
    if not await finance_enabled(ctx, found.unit_id):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "Set up the plant's chart of accounts first")
    if not await overbilled(ctx, body.bill_id, found.lines):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "That bill did not charge for the rejected goods, so nothing comes off it")
    total = found.taxable_amount + found.tax_amount
    if total > bill["owed"]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Only {bill['owed']} of this bill is left to settle, less than {total}")
    unit = found.unit_id
    narration = f"Debit note {found.debit_note_no} on {bill['supplier_invoice_no']}"
    entries = [LineIn(account_id=await role_account(ctx, unit, "PAYABLE"), debit=total,
                      party_type="VENDOR", party_id=found.vendor_id, description=narration),
               LineIn(account_id=await role_account(ctx, unit, "GRN_CLEARING"),
                      credit=found.taxable_amount)]
    if found.tax_amount:
        entries.append(LineIn(account_id=await role_account(ctx, unit, "GST_INPUT"),
                              credit=found.tax_amount))
    journal_id = await post_entry(
        ctx, unit_id=unit, journal_date=date.today(), source_type="DEBIT_NOTE",
        source_id=return_id, narration=narration, lines=entries)
    await settle(ctx, body.bill_id, total)
    await rows(
        ctx, "UPDATE erp.purchase_return SET status = 'CLOSED', applied_bill_id = :b, "
        "applied_journal_id = :j, applied_at = now() WHERE return_id = :id RETURNING return_id",
        {"b": body.bill_id, "j": journal_id, "id": return_id})
    await audit(ctx, "purchase_return.apply", "purchase_return", return_id,
                {"bill_id": body.bill_id, "amount": total, "journal_id": journal_id})
    return await load(ctx, return_id)
