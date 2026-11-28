"""Inter-unit invoices for stock moved between plants (BRD FR-INV-07, FR-SAL-06).

Goods that move between two plants (two GSTINs) need an invoice and an e-way bill. This raises
the invoice from a transfer between different plants that has been dispatched or received, valued
at the cost that left the sending plant; one live invoice per transfer. `pending` lists the
transfers still waiting for one. When the two plants have different GSTINs the invoice carries GST:
one tax code for all of it, or one per item. The GST is booked (output in the sending plant, input
credit in the receiving one) and goes into both plants' returns. The e-invoice and e-way bill are
raised through the GST provider like a customer invoice's (gsp/api.py); numbers obtained outside
the system can still be recorded. Needs the `gst` permission; reading needs the sales module.
"""

import json
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field

from heyyerp_api.business_rules import service as rules
from heyyerp_api.finance.autopost import book, book_transfer
from heyyerp_api.finance.journals import ReverseIn, reverse_journal
from heyyerp_api.gsp import service as gsp_service
from heyyerp_api.masters.common import (
    Ctx,
    Page,
    Paging,
    Strict,
    audit,
    count,
    not_found,
    one,
    requires,
    requires_module,
    rows,
    scope_clause,
)
from heyyerp_api.procurement.numbering import next_number
from heyyerp_api.sales.orders import money

router = APIRouter(prefix="/sales", tags=["sales"])
manage = requires("gst")
read = requires_module("sales")


class ItemTax(Strict):
    item_id: UUID
    tax_code_id: UUID


class InterUnitIn(Strict):
    transfer_id: UUID
    tax_code_id: UUID | None = None  # the rate for every item not named below
    item_tax_codes: list[ItemTax] = Field(default_factory=list, max_length=200)


class InvoiceLine(BaseModel):
    item_id: UUID
    item_code: str
    quantity: Decimal
    taxable_amount: Decimal
    gst_rate: Decimal
    tax_amount: Decimal


class GstIn(Strict):
    irn: str | None = Field(default=None, min_length=10, max_length=100)
    irn_ack_no: str | None = Field(default=None, min_length=3, max_length=40)
    ewb_no: str | None = Field(default=None, min_length=8, max_length=20)


class InterUnitOut(BaseModel):
    inter_unit_invoice_id: UUID
    invoice_no: str
    from_unit_id: UUID
    to_unit_id: UUID
    transfer_id: UUID
    transfer_no: str
    issue_date: date | None
    taxable_amount: Decimal
    tax_amount: Decimal
    status: str
    irn: str | None
    ewb_no: str | None
    irn_status: str
    handoff_status: str
    lines: list[InvoiceLine]


class PendingTransfer(BaseModel):
    transfer_id: UUID
    transfer_no: str
    status: str
    from_unit_id: UUID
    to_unit_id: UUID
    dispatched_at: datetime | None
    value: Decimal


IU_SQL = (
    "SELECT v.inter_unit_invoice_id, v.invoice_no, v.from_unit_id, v.to_unit_id, v.transfer_id, "
    "t.transfer_no, v.issue_date, v.taxable_amount, v.tax_amount, v.status, v.irn, v.ewb_no, "
    "v.irn_status, COALESCE(v.lines, '[]'::jsonb) AS lines, "
    "CASE WHEN v.status = 'CANCELLED' THEN 'CANCELLED' WHEN v.irn IS NULL THEN 'PENDING' ELSE "
    "'DONE' END AS handoff_status FROM erp.inter_unit_invoice v JOIN erp.stock_transfer t ON "
    "t.transfer_id = v.transfer_id"
)


def visible(ctx: Ctx, row: dict[str, Any]) -> bool:
    see = ctx.principal.may_see_unit
    return bool(see(row["from_unit_id"]) or see(row["to_unit_id"]))


async def gst_lines(
    ctx: Ctx, body: InterUnitIn, from_unit: UUID, to_unit: UUID
) -> list[InvoiceLine]:
    """The transfer by item, at the cost that left, with GST when the two GSTINs differ."""
    found = await rows(
        ctx, "SELECT l.item_id, i.code AS item_code, sum(l.quantity) AS quantity, "
        "sum(l.quantity * l.unit_cost) AS value FROM erp.stock_transfer_line l JOIN erp.item i "
        "ON i.item_id = l.item_id WHERE l.transfer_id = :id GROUP BY l.item_id, i.code "
        "ORDER BY i.code", {"id": body.transfer_id})
    gstins = {r["unit_id"]: (r["gstin"] or "").strip().upper() for r in await rows(
        ctx, "SELECT unit_id, gstin FROM erp.unit WHERE unit_id IN (:a, :b)",
        {"a": from_unit, "b": to_unit})}
    taxable = bool(gstins[from_unit] and gstins[to_unit]
                   and gstins[from_unit] != gstins[to_unit])
    named = {t.item_id: t.tax_code_id for t in body.item_tax_codes}
    if set(named) - {f["item_id"] for f in found}:
        raise HTTPException(422, "A tax code names an item that is not in the transfer")
    codes = {c for c in (body.tax_code_id, *named.values()) if c is not None}
    rates = {r["tax_code_id"]: r["gst_rate"] for r in await rows(
        ctx, "SELECT tax_code_id, gst_rate FROM erp.tax_code WHERE tax_code_id = "
        "ANY(CAST(:ids AS uuid[]))", {"ids": list(codes)})}
    if codes - set(rates):
        raise HTTPException(422, "A tax code does not exist")
    out = []
    for line in found:
        code = named.get(line["item_id"], body.tax_code_id)
        if taxable and code is None:
            raise HTTPException(
                422, "The two plants have different GSTINs: choose the tax code for "
                f"{line['item_code']} (one for the whole invoice, or one per item)")
        rate = rates[code] if code is not None else Decimal(0)
        net = money(line["value"])
        out.append(InvoiceLine(
            item_id=line["item_id"], item_code=line["item_code"], quantity=line["quantity"],
            taxable_amount=net, gst_rate=rate, tax_amount=money(net * rate / 100)))
    return out


async def book_gst(
    ctx: Ctx, invoice_id: UUID, number: str, from_unit: UUID, to_unit: UUID, tax: Decimal
) -> tuple[UUID | None, UUID | None]:
    """Output GST owed by the sender and input credit of the receiver, against the inter-unit
    balances, in each plant that has a chart of accounts."""
    zero = Decimal(0)
    narration = f"GST on inter-unit invoice {number}"
    sent = await book(
        ctx, unit_id=from_unit, source_type="INTERUNIT_GST_OUT", source_id=invoice_id,
        narration=narration,
        amounts=[("INTER_UNIT_RECEIVABLE", tax, zero), ("GST_OUTPUT", zero, tax)])
    got = await book(
        ctx, unit_id=to_unit, source_type="INTERUNIT_GST_IN", source_id=invoice_id,
        narration=narration,
        amounts=[("GST_INPUT", tax, zero), ("INTER_UNIT_PAYABLE", zero, tax)])
    return sent, got


async def load(ctx: Ctx, invoice_id: UUID) -> InterUnitOut | None:
    row = await one(ctx, f"{IU_SQL} WHERE v.inter_unit_invoice_id = :id", {"id": invoice_id})
    return InterUnitOut(**row) if row and visible(ctx, row) else None


async def transfer_value(ctx: Ctx, transfer_id: UUID) -> Decimal:
    total = await one(ctx, "SELECT COALESCE(sum(quantity * unit_cost), 0) AS v FROM "
                      "erp.stock_transfer_line WHERE transfer_id = :id", {"id": transfer_id})
    assert total is not None
    return money(total["v"])


@router.post("/inter-unit-invoices", response_model=InterUnitOut,
             status_code=status.HTTP_201_CREATED)
async def raise_invoice(body: InterUnitIn, ctx: Ctx = Depends(manage)) -> InterUnitOut:
    transfer = await one(
        ctx, "SELECT t.transfer_id, t.transfer_no, t.status, f.unit_id AS from_unit_id, d.unit_id "
        "AS to_unit_id FROM erp.stock_transfer t JOIN erp.store f ON f.store_id = t.from_store_id "
        "JOIN erp.store d ON d.store_id = t.to_store_id WHERE t.transfer_id = :id FOR UPDATE OF t",
        {"id": body.transfer_id})
    if transfer is None or not visible(ctx, transfer):
        raise not_found("Transfer")
    if transfer["from_unit_id"] == transfer["to_unit_id"]:
        raise HTTPException(422, "Both stores are in the same plant; no invoice is needed")
    if transfer["status"] not in ("DISPATCHED", "RECEIVED"):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "The transfer has not been dispatched yet")
    if await one(ctx, "SELECT 1 AS x FROM erp.inter_unit_invoice WHERE transfer_id = :id AND "
                 "status <> 'CANCELLED'", {"id": body.transfer_id}):
        raise HTTPException(status.HTTP_409_CONFLICT, "This transfer already has an invoice")
    lines = await gst_lines(ctx, body, transfer["from_unit_id"], transfer["to_unit_id"])
    tax = sum((ln.tax_amount for ln in lines), Decimal("0.00"))
    number = await next_number(ctx, "inter_unit")
    created = await one(
        ctx, "INSERT INTO erp.inter_unit_invoice(tenant_id, from_unit_id, to_unit_id, "
        "transfer_id, invoice_no, status, issue_date, taxable_amount, tax_amount, lines, "
        "created_by) VALUES (erp.current_tenant_id(), :f, :t, :tr, :n, 'ISSUED', CURRENT_DATE, "
        ":v, :g, CAST(:lines AS jsonb), :me) RETURNING inter_unit_invoice_id",
        {"f": transfer["from_unit_id"], "t": transfer["to_unit_id"], "tr": body.transfer_id,
         "n": number, "v": sum((ln.taxable_amount for ln in lines), Decimal("0.00")), "g": tax,
         "lines": json.dumps([ln.model_dump(mode="json") for ln in lines]),
         "me": ctx.principal.profile.app_user_id})
    assert created is not None
    invoice_id: UUID = created["inter_unit_invoice_id"]
    tax_sent, tax_got = await book_gst(
        ctx, invoice_id, number, transfer["from_unit_id"], transfer["to_unit_id"], tax)
    await rows(ctx, "UPDATE erp.inter_unit_invoice SET from_tax_journal_id = :f, "
               "to_tax_journal_id = :t WHERE inter_unit_invoice_id = :id RETURNING "
               "inter_unit_invoice_id", {"f": tax_sent, "t": tax_got, "id": invoice_id})
    if tax > 0 and await rules.get_value(ctx, "eInvoice") == "AUTO":
        await gsp_service.enqueue(ctx, gsp_service.IRN_GENERATE, invoice_id,
                                  reference_type="inter_unit")
    sent, got = await book_transfer(
        ctx, body.transfer_id, str(await rules.get_value(ctx, "transferScheme")),
        f"invoice {number}")
    await rows(ctx, "UPDATE erp.inter_unit_invoice SET from_journal_id = :f, to_journal_id = :t "
               "WHERE inter_unit_invoice_id = :id RETURNING inter_unit_invoice_id",
               {"f": sent, "t": got, "id": created["inter_unit_invoice_id"]})
    await audit(ctx, "inter_unit.raise", "inter_unit_invoice", created["inter_unit_invoice_id"],
                {"invoice_no": number, "transfer_no": transfer["transfer_no"]})
    result = await load(ctx, created["inter_unit_invoice_id"])
    assert result is not None
    return result


@router.get("/inter-unit-invoices/pending", response_model=list[PendingTransfer])
async def pending_transfers(ctx: Ctx = Depends(read)) -> list[PendingTransfer]:
    """Dispatched or received transfers between plants that have no live invoice yet."""
    found = await rows(
        ctx, "SELECT t.transfer_id, t.transfer_no, t.status, f.unit_id AS from_unit_id, d.unit_id "
        "AS to_unit_id, t.dispatched_at FROM erp.stock_transfer t JOIN erp.store f ON "
        "f.store_id = t.from_store_id JOIN erp.store d ON d.store_id = t.to_store_id WHERE "
        "t.status IN ('DISPATCHED', 'RECEIVED') AND f.unit_id <> d.unit_id AND NOT EXISTS "
        "(SELECT 1 FROM erp.inter_unit_invoice v WHERE v.transfer_id = t.transfer_id AND "
        "v.status <> 'CANCELLED') ORDER BY t.transfer_no")
    return [PendingTransfer(**r, value=await transfer_value(ctx, r["transfer_id"]))
            for r in found if visible(ctx, r)]


@router.get("/inter-unit-invoices", response_model=Page[InterUnitOut])
async def list_invoices(
    iu_status: str | None = Query(None, alias="status"), page: Paging = Depends(),
    ctx: Ctx = Depends(read),
) -> Page[InterUnitOut]:
    conditions: list[str] = []
    params: dict[str, Any] = {}
    clause_from, scope_params = scope_clause(ctx, "v.from_unit_id")
    if clause_from:
        clause_to, _ = scope_clause(ctx, "v.to_unit_id")
        conditions.append(f"({clause_from} OR {clause_to})")
        params.update(scope_params)
    if iu_status:
        conditions.append("v.status = :st")
        params["st"] = iu_status.upper()
    where = (" WHERE " + " AND ".join(conditions)) if conditions else ""
    items = await rows(ctx, f"{IU_SQL}{where} ORDER BY v.invoice_no DESC LIMIT :limit OFFSET "
                       ":offset", {**params, "limit": page.limit, "offset": page.offset})
    total = await count(ctx, f"SELECT count(*) FROM erp.inter_unit_invoice v{where}", params)
    return Page(items=[InterUnitOut(**i) for i in items], total=total, limit=page.limit,
                offset=page.offset)


@router.get("/inter-unit-invoices/{invoice_id}", response_model=InterUnitOut)
async def get_invoice(invoice_id: UUID, ctx: Ctx = Depends(read)) -> InterUnitOut:
    found = await load(ctx, invoice_id)
    if found is None:
        raise not_found("Inter-unit invoice")
    return found


async def require_issued(ctx: Ctx, invoice_id: UUID) -> dict[str, Any]:
    row = await one(
        ctx, "SELECT inter_unit_invoice_id, invoice_no, status, irn, irn_status, ewb_no, "
        "from_unit_id, to_unit_id FROM erp.inter_unit_invoice WHERE "
        "inter_unit_invoice_id = :id FOR UPDATE",
        {"id": invoice_id})
    if row is None or not visible(ctx, row):
        raise not_found("Inter-unit invoice")
    if row["status"] != "ISSUED":
        raise HTTPException(status.HTTP_409_CONFLICT,
                            f"The invoice is {str(row['status']).lower()}")
    return row


@router.post("/inter-unit-invoices/{invoice_id}/cancel", response_model=InterUnitOut)
async def cancel_invoice(invoice_id: UUID, ctx: Ctx = Depends(manage)) -> InterUnitOut:
    row = await require_issued(ctx, invoice_id)
    if (row["irn"] and row["irn_status"] != "CANCELLED") or row["ewb_no"]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "An e-invoice or e-way bill is recorded; cancel it with the GST portal first")
    for journal in await rows(
            ctx, "SELECT x.j FROM erp.inter_unit_invoice v CROSS JOIN LATERAL (VALUES "
            "(v.from_journal_id), (v.to_journal_id), (v.from_tax_journal_id), "
            "(v.to_tax_journal_id)) AS x(j) WHERE v.inter_unit_invoice_id = :id",
            {"id": invoice_id}):
        if journal["j"] is not None:
            await reverse_journal(journal["j"], ReverseIn(
                reason=f"Inter-unit invoice {row['invoice_no']} cancelled"), ctx)
    await rows(ctx, "UPDATE erp.inter_unit_invoice SET status = 'CANCELLED' WHERE "
               "inter_unit_invoice_id = :id RETURNING inter_unit_invoice_id", {"id": invoice_id})
    await audit(ctx, "inter_unit.cancel", "inter_unit_invoice", invoice_id,
                {"invoice_no": row["invoice_no"]})
    result = await load(ctx, invoice_id)
    assert result is not None
    return result


@router.post("/inter-unit-invoices/{invoice_id}/gst-reference", response_model=InterUnitOut)
async def record_gst_reference(
    invoice_id: UUID, body: GstIn, ctx: Ctx = Depends(manage)
) -> InterUnitOut:
    row = await require_issued(ctx, invoice_id)
    if body.irn is None and body.irn_ack_no is None and body.ewb_no is None:
        raise HTTPException(422, "Give the IRN, the acknowledgement number or the e-way bill")
    if (body.irn and row["irn"]) or (body.ewb_no and row["ewb_no"]):
        raise HTTPException(status.HTTP_409_CONFLICT,
                            "That reference is already recorded and cannot be changed")
    await rows(
        ctx, "UPDATE erp.inter_unit_invoice SET irn = COALESCE(irn, :irn), irn_ack_no = "
        "COALESCE(:ack, irn_ack_no), ewb_no = COALESCE(ewb_no, :ewb) WHERE inter_unit_invoice_id "
        "= :id RETURNING inter_unit_invoice_id",
        {"irn": body.irn, "ack": body.irn_ack_no, "ewb": body.ewb_no, "id": invoice_id})
    await audit(ctx, "inter_unit.gst_reference", "inter_unit_invoice", invoice_id,
                {"invoice_no": row["invoice_no"]})
    result = await load(ctx, invoice_id)
    assert result is not None
    return result
