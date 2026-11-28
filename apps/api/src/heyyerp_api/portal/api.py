"""The customer portal: a customer's own schedules, dispatches and invoices (BRD FR-SAL-10).

A portal login is a sign-in that is neither a member of the company's organization nor an ERP user,
so every ERP endpoint refuses it. It is linked to one customer by the administrator. These routes
are the only ones it can use; they only read, and every query is cut to that customer. Costs, lots,
other customers and shipments not yet sent are never shown. Staff accounts, unverified addresses and
shop-floor (PIN or SMS) sessions are refused. Invoice downloads are audited.
"""

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from heyyerp_api import db, security
from heyyerp_api.masters.common import Ctx, Page, Paging, count, not_found, one, rows
from heyyerp_api.sales.invoice_print import render_invoice

router = APIRouter(prefix="/portal", tags=["customer portal"])


@dataclass
class Portal:
    """What a portal request may touch: one customer, through a tenant-scoped transaction."""

    session: AsyncSession
    portal_user_id: UUID
    customer_id: UUID
    name: str

    @property
    def ctx(self) -> Ctx:
        # helpers that only need the session; a portal request has no ERP principal
        return Ctx(self.session, None)  # type: ignore[arg-type]


async def portal_user(
    auth: dict[str, Any] | None = Depends(security.current_auth_session),
) -> AsyncIterator[Portal]:
    if auth is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    refused = HTTPException(status.HTTP_403_FORBIDDEN, "This account has no portal access")
    method = str((auth.get("session") or {}).get("method") or "password")
    if not auth["user"].get("emailVerified") or method in ("pin", "otp"):
        raise refused
    tenant = security.mapped_tenant()
    async with db.SessionFactory() as session, session.begin():
        await session.execute(text("SELECT set_config('app.tenant_id', :t, true)"),
                              {"t": str(tenant)})
        found = (await session.execute(text(
            "SELECT p.portal_user_id, p.customer_id, p.name FROM erp.portal_user p JOIN "
            "erp.customer c ON c.customer_id = p.customer_id WHERE p.auth_subject = :s AND "
            "p.active AND c.active AND NOT EXISTS (SELECT 1 FROM erp.app_user u WHERE "
            "u.auth_subject = p.auth_subject)"), {"s": auth["user"]["id"]})).mappings().first()
        if found is None:
            raise refused
        yield Portal(session, found["portal_user_id"], found["customer_id"], found["name"])


class Me(BaseModel):
    name: str
    customer_code: str
    customer_name: str


class ScheduleRow(BaseModel):
    so_no: str
    customer_po_no: str | None
    item_code: str
    item_name: str
    customer_part_no: str | None
    due_date: date
    scheduled_qty: Decimal
    delivered_qty: Decimal
    pending_qty: Decimal


class ShippedLine(BaseModel):
    item_code: str
    item_name: str
    customer_part_no: str | None
    quantity: Decimal


class Shipment(BaseModel):
    dispatch_id: UUID
    dispatch_no: str
    status: str
    dispatched_at: datetime | None
    vehicle_no: str | None
    transporter: str | None
    so_no: str
    customer_po_no: str | None
    lines: list[ShippedLine]


class Bill(BaseModel):
    invoice_id: UUID
    invoice_no: str
    issue_date: date
    due_date: date | None
    taxable_amount: Decimal
    tax_amount: Decimal
    total_amount: Decimal
    outstanding: Decimal
    irn: str | None
    ewb_no: str | None


PART = ("LEFT JOIN erp.customer_part_xref x ON x.customer_id = o.customer_id AND "
        "x.item_id = l.item_id")


@router.get("/me", response_model=Me)
async def me(portal: Portal = Depends(portal_user)) -> Me:
    row = await one(portal.ctx, "SELECT code, name FROM erp.customer WHERE customer_id = :c",
                    {"c": portal.customer_id})
    assert row is not None
    return Me(name=portal.name, customer_code=row["code"], customer_name=row["name"])


@router.get("/schedules", response_model=Page[ScheduleRow])
async def schedules(
    paging: Paging = Depends(), include_delivered: bool = False,
    portal: Portal = Depends(portal_user),
) -> Page[ScheduleRow]:
    """Delivery dates on the customer's open orders, soonest first."""
    base = ("FROM erp.so_schedule s JOIN erp.so_line l ON l.so_line_id = s.so_line_id JOIN "
            "erp.sales_order o ON o.so_id = l.so_id JOIN erp.item i ON i.item_id = l.item_id "
            f"{PART} WHERE o.customer_id = :c AND o.status <> 'CANCELLED'"
            + ("" if include_delivered else " AND s.scheduled_qty > s.fulfilled_qty"))
    params: dict[str, Any] = {"c": portal.customer_id}
    total = await count(portal.ctx, f"SELECT count(*) {base}", params)
    found = await rows(
        portal.ctx, "SELECT o.so_no, o.customer_po_no, i.code AS item_code, i.name AS item_name, "
        "x.customer_part_no, s.due_date, s.scheduled_qty, s.fulfilled_qty AS delivered_qty, "
        f"s.scheduled_qty - s.fulfilled_qty AS pending_qty {base} ORDER BY s.due_date, o.so_no, "
        "i.code LIMIT :limit OFFSET :offset",
        {**params, "limit": paging.limit, "offset": paging.offset})
    return Page(items=[ScheduleRow(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.get("/dispatches", response_model=Page[Shipment])
async def shipments(paging: Paging = Depends(), portal: Portal = Depends(portal_user)
                    ) -> Page[Shipment]:
    """Goods that have left for the customer."""
    base = ("FROM erp.dispatch d JOIN erp.sales_order o ON o.so_id = d.so_id WHERE "
            "o.customer_id = :c AND d.status NOT IN ('DRAFT', 'CANCELLED')")
    params: dict[str, Any] = {"c": portal.customer_id}
    total = await count(portal.ctx, f"SELECT count(*) {base}", params)
    heads = await rows(
        portal.ctx, "SELECT d.dispatch_id, d.dispatch_no, d.status, d.dispatched_at, "
        f"d.vehicle_no, d.transporter, o.so_no, o.customer_po_no {base} ORDER BY "
        "d.dispatched_at DESC NULLS LAST, d.dispatch_no DESC LIMIT :limit OFFSET :offset",
        {**params, "limit": paging.limit, "offset": paging.offset})
    lines = await rows(
        portal.ctx, "SELECT dl.dispatch_id, i.code AS item_code, i.name AS item_name, "
        "x.customer_part_no, sum(dl.quantity) AS quantity FROM erp.dispatch_line dl JOIN "
        "erp.so_line l ON l.so_line_id = dl.so_line_id JOIN erp.sales_order o ON "
        f"o.so_id = l.so_id JOIN erp.item i ON i.item_id = l.item_id {PART} WHERE "
        "dl.dispatch_id = ANY(CAST(:ids AS uuid[])) AND o.customer_id = :c GROUP BY "
        "dl.dispatch_id, i.code, i.name, x.customer_part_no ORDER BY i.code",
        {**params, "ids": [h["dispatch_id"] for h in heads]})
    return Page(items=[Shipment(**h, lines=[
        ShippedLine(**{k: v for k, v in ln.items() if k != "dispatch_id"})
        for ln in lines if ln["dispatch_id"] == h["dispatch_id"]]) for h in heads],
        total=total, limit=paging.limit, offset=paging.offset)


@router.get("/invoices", response_model=Page[Bill])
async def invoices(paging: Paging = Depends(), portal: Portal = Depends(portal_user)
                   ) -> Page[Bill]:
    base = "FROM erp.customer_invoice v WHERE v.customer_id = :c AND v.status = 'ISSUED'"
    params: dict[str, Any] = {"c": portal.customer_id}
    total = await count(portal.ctx, f"SELECT count(*) {base}", params)
    found = await rows(
        portal.ctx, "SELECT v.invoice_id, v.invoice_no, v.issue_date, v.due_date, "
        "v.taxable_amount, v.tax_amount, v.taxable_amount + v.tax_amount AS total_amount, "
        "v.taxable_amount + v.tax_amount - v.paid_amount AS outstanding, v.irn, v.ewb_no "
        f"{base} ORDER BY v.issue_date DESC, v.invoice_no DESC LIMIT :limit OFFSET :offset",
        {**params, "limit": paging.limit, "offset": paging.offset})
    return Page(items=[Bill(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.get("/invoices/{invoice_id}/pdf")
async def invoice_pdf(invoice_id: UUID, portal: Portal = Depends(portal_user)) -> Response:
    mine = await one(
        portal.ctx, "SELECT 1 AS x FROM erp.customer_invoice WHERE invoice_id = :id AND "
        "customer_id = :c AND status = 'ISSUED'", {"id": invoice_id, "c": portal.customer_id})
    if mine is None:
        raise not_found("Invoice")
    content, number = await render_invoice(portal.ctx, invoice_id)
    await rows(
        portal.ctx, "INSERT INTO erp.audit_log(tenant_id, action, entity_type, entity_id, "
        "details) VALUES (erp.current_tenant_id(), 'portal.invoice_pdf', 'invoice', :id, "
        "CAST(:d AS jsonb)) RETURNING audit_id",
        {"id": str(invoice_id), "d": json.dumps(
            {"invoice_no": number, "portal_user": str(portal.portal_user_id)})})
    return Response(content, media_type="application/pdf", headers={
        "Content-Disposition": f'attachment; filename="{number}.pdf"',
        "Cache-Control": "private, no-store"})
