"""Vendor rating on quality, delivery and price, with MSME dues (BRD FR-PRC-05).

Worked out when asked, over the last `ratingWindowDays`, from the plants the caller may see:
quality is the share of inspected goods that QA accepted; delivery is the share of the quantity due
(or already received) that arrived by its schedule date plus `ratingGraceDays`; price compares each
item's average ordered price with the lowest average any vendor was given for it, weighted by order
value. The score weighs them by `ratingQualityWeight`, `ratingDeliveryWeight` and
`ratingPriceWeight`; a part with no data yet is left out instead of counting as zero. The MSME
columns show what an MSME vendor is owed on bills and how much of it is past its due date.
"""

from collections import defaultdict
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from heyyerp_api.business_rules import service as rules
from heyyerp_api.masters.common import Ctx, requires_module, rows, scope_clause

router = APIRouter(prefix="/procurement", tags=["procurement"])
read = requires_module("procurement")
ORDERED = ("OPEN", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED")


class VendorRating(BaseModel):
    vendor_id: UUID
    vendor_code: str
    vendor_name: str
    msme_flag: bool
    score: Decimal | None
    quality_score: Decimal | None
    delivery_score: Decimal | None
    price_score: Decimal | None
    inspected_qty: Decimal
    due_qty: Decimal
    order_value: Decimal
    msme_open_amount: Decimal
    msme_overdue_amount: Decimal


def percent(part: Decimal, whole: Decimal) -> Decimal | None:
    if whole <= 0:
        return None
    return (part * 100 / whole).quantize(Decimal("0.01"), ROUND_HALF_UP)


def on_time(
    schedules: list[tuple[date, Decimal]], receipts: list[tuple[date, Decimal]], grace: int,
    today: date,
) -> tuple[Decimal, Decimal]:
    """(quantity that arrived in time, quantity that counts) for one PO line. Receipts fill the
    schedules oldest first; a balance counts against the vendor only once it is overdue."""
    waiting = sorted(receipts)
    good = counted = Decimal(0)
    for due, quantity in sorted(schedules):
        limit = due + timedelta(days=grace)
        left = quantity
        while left > 0 and waiting:
            day, available = waiting[0]
            take = min(left, available)
            left -= take
            counted += take
            if day <= limit:
                good += take
            if take == available:
                waiting.pop(0)
            else:
                waiting[0] = (day, available - take)
        if left > 0 and limit < today:
            counted += left
    return good, counted


@router.get("/vendor-ratings", response_model=list[VendorRating])
async def vendor_ratings(
    unit_id: UUID | None = None, vendor_id: UUID | None = None,
    days: int | None = Query(None, ge=30, le=1830), ctx: Ctx = Depends(read),
) -> list[VendorRating]:
    window = days or int(await rules.get_value(ctx, "ratingWindowDays"))
    since = date.today() - timedelta(days=window)
    grace = int(await rules.get_value(ctx, "ratingGraceDays"))
    weights = {k: Decimal(int(await rules.get_value(ctx, f"rating{k.title()}Weight")))
               for k in ("quality", "delivery", "price")}

    def where(column: str) -> tuple[str, dict[str, Any]]:
        clause, params = scope_clause(ctx, column)
        parts = [clause] if clause else []
        if unit_id is not None:
            parts.append(f"{column} = :unit")
            params["unit"] = unit_id
        return "".join(f" AND {p}" for p in parts), {**params, "since": since}

    cond, params = where("p.unit_id")
    ordered = await rows(
        ctx, "SELECT p.vendor_id, l.po_line_id, l.item_id, l.ordered_qty, l.unit_price FROM "
        "erp.po_line l JOIN erp.purchase_order p ON p.po_id = l.po_id WHERE p.status = "
        f"ANY(CAST(:st AS text[])) AND p.created_at >= :since{cond}",
        {**params, "st": list(ORDERED)})
    due: dict[UUID, list[tuple[date, Decimal]]] = defaultdict(list)
    for row in await rows(
            ctx, "SELECT s.po_line_id, s.due_date, s.scheduled_qty FROM erp.po_schedule s JOIN "
            "erp.po_line l ON l.po_line_id = s.po_line_id JOIN erp.purchase_order p ON "
            "p.po_id = l.po_id WHERE p.status = ANY(CAST(:st AS text[])) AND "
            f"p.created_at >= :since{cond}", {**params, "st": list(ORDERED)}):
        due[row["po_line_id"]].append((row["due_date"], row["scheduled_qty"]))
    arrived: dict[UUID, list[tuple[date, Decimal]]] = defaultdict(list)
    inspected: dict[UUID, list[Decimal]] = defaultdict(lambda: [Decimal(0), Decimal(0)])
    for row in await rows(
            ctx, "SELECT p.vendor_id, g.po_line_id, g.received_qty, g.accepted_qty, "
            "g.rejected_qty, (h.received_at AT TIME ZONE 'Asia/Kolkata')::date AS day FROM "
            "erp.grn_line g JOIN erp.grn h ON h.grn_id = g.grn_id JOIN erp.po_line l ON "
            "l.po_line_id = g.po_line_id JOIN erp.purchase_order p ON p.po_id = l.po_id WHERE "
            f"p.created_at >= :since AND h.status = 'POSTED'{cond}", params):
        arrived[row["po_line_id"]].append((row["day"], row["received_qty"]))
        totals = inspected[row["vendor_id"]]
        totals[0] += row["accepted_qty"]
        totals[1] += row["accepted_qty"] + row["rejected_qty"]

    paid: dict[tuple[UUID, UUID], list[Decimal]] = defaultdict(lambda: [Decimal(0), Decimal(0)])
    for row in ordered:  # [quantity, value] of each item with each vendor
        totals = paid[(row["vendor_id"], row["item_id"])]
        totals[0] += row["ordered_qty"]
        totals[1] += row["ordered_qty"] * row["unit_price"]
    lowest: dict[UUID, Decimal] = {}
    for (_, item), (quantity, value) in paid.items():
        average = value / quantity
        lowest[item] = min(lowest.get(item, average), average)

    delivery: dict[UUID, list[Decimal]] = defaultdict(lambda: [Decimal(0), Decimal(0)])
    today = date.today()
    for row in ordered:
        good, counted = on_time(due[row["po_line_id"]], arrived[row["po_line_id"]], grace, today)
        delivery[row["vendor_id"]][0] += good
        delivery[row["vendor_id"]][1] += counted

    bills_cond, bills_params = where("b.unit_id")
    bills_params.pop("since")
    dues = {r["vendor_id"]: r for r in await rows(
        ctx, "SELECT b.vendor_id, sum(b.taxable_amount + b.tax_amount - b.paid_amount) AS open, "
        "COALESCE(sum(b.taxable_amount + b.tax_amount - b.paid_amount) FILTER (WHERE "
        "b.due_date < CURRENT_DATE), 0) AS late FROM erp.supplier_bill b WHERE b.status IN "
        f"('BOOKED', 'PARTIALLY_PAID'){bills_cond} GROUP BY b.vendor_id", bills_params)}

    seen = {r["vendor_id"] for r in ordered} | set(dues)
    if vendor_id is not None:
        seen &= {vendor_id}
    if not seen:
        return []
    vendors = await rows(
        ctx, "SELECT vendor_id, code, name, msme_flag FROM erp.vendor WHERE vendor_id = "
        "ANY(CAST(:ids AS uuid[]))", {"ids": list(seen)})
    out = []
    for vendor in vendors:
        key = vendor["vendor_id"]
        mine = [(item, t) for (v, item), t in paid.items() if v == key]
        value = sum((t[1] for _, t in mine), Decimal(0))
        cheap = sum((lowest[item] * t[0] for item, t in mine), Decimal(0))
        parts = {"quality": percent(*inspected[key]), "delivery": percent(*delivery[key]),
                 "price": percent(cheap, value)}
        known = {k: v for k, v in parts.items() if v is not None and weights[k] > 0}
        total = sum((weights[k] for k in known), Decimal(0))
        score = None if total == 0 else (sum(
            (v * weights[k] for k, v in known.items()), Decimal(0)) / total
        ).quantize(Decimal("0.01"), ROUND_HALF_UP)
        owed = dues.get(key) if vendor["msme_flag"] else None
        out.append(VendorRating(
            vendor_id=key, vendor_code=vendor["code"], vendor_name=vendor["name"],
            msme_flag=vendor["msme_flag"], score=score, quality_score=parts["quality"],
            delivery_score=parts["delivery"], price_score=parts["price"],
            inspected_qty=inspected[key][1], due_qty=delivery[key][1], order_value=value,
            msme_open_amount=owed["open"] if owed else Decimal(0),
            msme_overdue_amount=owed["late"] if owed else Decimal(0)))
    return sorted(out, key=lambda r: (r.score is None, -(r.score or 0), r.vendor_code))
