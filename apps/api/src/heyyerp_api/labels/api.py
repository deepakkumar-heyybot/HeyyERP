"""Code 39 labels and scanning them (BRD FR-INV-09, FR-MFG-03, FR-SAL-05).

A label is printed for a stock lot (a goods receipt or packed finished goods), a compound batch
(with "usable from" and "use before"), a production lot, or every lot of a dispatch. `zpl` is sent
to a Zebra printer as it is; `pdf` prints from any computer, one label to a page. The label size and
printer resolution are the company rules `labelWidthMm`, `labelHeightMm` and `labelDpi`. The barcode
holds the lot or batch number; `/inventory/scan` turns it back into the record, within the user's
plants, and its answer is what the issue, transfer and count screens use.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fpdf import FPDF
from pydantic import BaseModel

from heyyerp_api.business_rules import service as rules
from heyyerp_api.masters.common import (
    Ctx,
    audit,
    not_found,
    one,
    read_ctx,
    requires_module,
    rows,
)
from heyyerp_api.reports.pdf import FONTS, clean

router = APIRouter(tags=["labels"])
scanner = requires_module("inventory")
IST = timezone(timedelta(hours=5, minutes=30))
Kind = Literal["lot", "batch", "prod_lot", "dispatch"]
MODULE = {"lot": "inventory", "batch": "manufacturing", "prod_lot": "manufacturing",
          "dispatch": "sales"}
CODE39 = set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%")


@dataclass
class Label:
    code: str  # what the barcode holds
    title: str
    lines: list[str]


def day(value: datetime | None) -> str:
    return value.astimezone(IST).strftime("%d-%m-%Y") if value else "-"


def moment(value: datetime) -> str:
    return value.astimezone(IST).strftime("%d-%m-%Y %H:%M")


def number(value: Decimal) -> str:
    return f"{value:f}".rstrip("0").rstrip(".") if "." in f"{value:f}" else f"{value:f}"


def seen(ctx: Ctx, row: dict[str, Any] | None, what: str) -> dict[str, Any]:
    if row is None or not ctx.principal.may_see_unit(row["unit_id"]):
        raise not_found(what)
    return row


async def lot_label(ctx: Ctx, lot_id: UUID) -> list[Label]:
    r = seen(ctx, await one(
        ctx, "SELECT t.unit_id, t.lot_no, t.supplier_lot_no, t.received_at, t.expiry_at, "
        "t.status, i.code, i.name, m.code AS uom, s.code AS store, COALESCE((SELECT "
        "sum(b.quantity_on_hand) FROM erp.stock_balance b WHERE b.lot_id = t.lot_id), 0) AS qty "
        "FROM erp.lot t JOIN erp.item i ON i.item_id = t.item_id JOIN erp.uom m ON "
        "m.uom_id = i.uom_id JOIN erp.store s ON s.store_id = t.store_id WHERE t.lot_id = :id",
        {"id": lot_id}), "Lot")
    lines = [r["name"], f"QTY {number(r['qty'])} {r['uom']}   STORE {r['store']}",
             f"RECEIVED {day(r['received_at'])}   USE BEFORE {day(r['expiry_at'])}",
             f"STATUS {r['status']}"]
    if r["supplier_lot_no"]:
        lines.append(f"SUPPLIER LOT {r['supplier_lot_no']}")
    return [Label(r["lot_no"], r["code"], lines)]


async def batch_label(ctx: Ctx, batch_id: UUID) -> list[Label]:
    r = seen(ctx, await one(
        ctx, "SELECT b.unit_id, b.batch_no, b.total_kg, b.weighed_at, b.mixed_at, b.qa_status, "
        "c.code, c.name, c.maturation_min_hours AS early, c.maximum_age_hours AS late FROM "
        "erp.compound_batch b JOIN erp.compound c ON c.compound_id = b.compound_id WHERE "
        "b.batch_id = :id", {"id": batch_id}), "Batch")
    if r["mixed_at"] is None:
        window = [f"USABLE FROM {number(r['early'])} h after mixing",
                  f"USE BEFORE {number(r['late'])} h after mixing"]
    else:
        window = [f"USABLE FROM {moment(r['mixed_at'] + timedelta(hours=float(r['early'])))}",
                  f"USE BEFORE {moment(r['mixed_at'] + timedelta(hours=float(r['late'])))}"]
    return [Label(r["batch_no"], r["code"], [
        r["name"], f"BATCH {number(r['total_kg'])} KG   WEIGHED {day(r['weighed_at'])}", *window,
        f"QA {r['qa_status']}"])]


async def prod_lot_label(ctx: Ctx, prod_lot_id: UUID) -> list[Label]:
    r = seen(ctx, await one(
        ctx, "SELECT p.unit_id, p.lot_no, p.quantity, p.created_at, i.code, i.name, "
        "o.code AS route, s.name AS stage FROM erp.prod_lot p JOIN erp.item i ON "
        "i.item_id = p.item_id JOIN erp.route o ON o.route_id = p.route_id JOIN "
        "erp.route_stage s ON s.stage_id = p.current_stage_id WHERE p.prod_lot_id = :id",
        {"id": prod_lot_id}), "Production lot")
    return [Label(r["lot_no"], r["code"], [
        r["name"], f"QTY {number(r['quantity'])}   CREATED {day(r['created_at'])}",
        f"ROUTE {r['route']}", f"STAGE {r['stage']}"])]


async def dispatch_labels(ctx: Ctx, dispatch_id: UUID) -> list[Label]:
    seen(ctx, await one(ctx, "SELECT unit_id FROM erp.dispatch WHERE dispatch_id = :id",
                        {"id": dispatch_id}), "Dispatch")
    found = await rows(
        ctx, "SELECT d.dispatch_no, so.so_no, so.customer_po_no, c.name AS customer, i.code, "
        "i.name, m.code AS uom, x.customer_part_no, t.lot_no, t.expiry_at, p.packed_at, "
        "t.received_at, l.quantity FROM erp.dispatch_line l JOIN erp.dispatch d ON "
        "d.dispatch_id = l.dispatch_id JOIN erp.so_line o ON o.so_line_id = l.so_line_id JOIN "
        "erp.sales_order so ON so.so_id = o.so_id JOIN erp.customer c ON "
        "c.customer_id = so.customer_id JOIN erp.item i ON i.item_id = o.item_id JOIN erp.uom m "
        "ON m.uom_id = i.uom_id JOIN erp.lot t ON t.lot_id = l.lot_id LEFT JOIN "
        "erp.customer_part_xref x ON x.customer_id = so.customer_id AND x.item_id = o.item_id "
        "LEFT JOIN erp.packing p ON p.fg_lot_id = l.lot_id WHERE l.dispatch_id = :id "
        "ORDER BY o.line_no, t.lot_no", {"id": dispatch_id})
    return [Label(r["lot_no"], r["code"], [
        r["name"] + (f"   PART {r['customer_part_no']}" if r["customer_part_no"] else ""),
        f"QTY {number(r['quantity'])} {r['uom']}   "
        f"PACKED {day(r['packed_at'] or r['received_at'])}",
        f"CUSTOMER {r['customer']}",
        f"{r['dispatch_no']}   {r['so_no']}"
        + (f"   PO {r['customer_po_no']}" if r["customer_po_no"] else "")]) for r in found]


BUILD = {"lot": lot_label, "batch": batch_label, "prod_lot": prod_lot_label,
         "dispatch": dispatch_labels}


def printer_safe(text: str) -> str:
    """^ and ~ start printer commands, so they never reach the label."""
    return clean(text).replace("^", " ").replace("~", " ")


def barcode_text(label: Label) -> str:
    code = label.code.upper()
    if not code or set(code) - CODE39:
        raise HTTPException(422, f"'{label.code}' has characters a Code 39 barcode cannot hold")
    return code


def to_zpl(labels: list[Label], width_mm: int, height_mm: int, dpi: int, copies: int) -> str:
    def dots(mm: float) -> int:
        return round(mm * dpi / 25.4)

    out = []
    for label in labels:
        code = barcode_text(label)
        # a Code 39 character is 16 narrow bars wide at 3:1, with a start and a stop character
        narrow = max(1, min(4, dots(width_mm - 6) // ((len(code) + 2) * 16)))
        text = [f"^FO{dots(3)},{dots(3)}^A0N,{dots(5)},{dots(4)}^FD{printer_safe(label.title)}^FS"]
        text += [f"^FO{dots(3)},{dots(10 + 4.2 * n)}^A0N,{dots(3.2)},{dots(2.8)}"
                 f"^FD{printer_safe(line)}^FS" for n, line in enumerate(label.lines)]
        bar_top = height_mm - 17
        out.append("\n".join([
            "^XA", "^CI28", f"^PW{dots(width_mm)}", f"^LL{dots(height_mm)}", *text,
            f"^FO{dots(3)},{dots(bar_top)}^BY{narrow},3,{dots(10)}^B3N,N,{dots(10)},Y,N"
            f"^FD{code}^FS", f"^PQ{copies}", "^XZ"]))
    return "\n".join(out) + "\n"


def to_pdf(labels: list[Label], width_mm: int, height_mm: int, copies: int) -> bytes:
    pdf = FPDF(orientation="P", unit="mm", format=(width_mm, height_mm))
    pdf.set_auto_page_break(False)
    pdf.set_margins(3, 3, 3)
    for style, suffix in (("", "Regular"), ("B", "Bold")):
        pdf.add_font("NotoSans", style, str(FONTS / f"NotoSans-{suffix}.ttf"))
        pdf.add_font("NotoDeva", style, str(FONTS / f"NotoSansDevanagari-{suffix}.ttf"))
    pdf.set_fallback_fonts(["NotoDeva"])
    pdf.set_text_shaping(True)
    for label in labels:
        code = barcode_text(label)
        # fpdf's `w` is the wide bar; a character and its gap take 16/3 of it. As wide as fits,
        # with a 4 mm quiet zone each side and thin bars no wider than 0.33 mm.
        wide = min(1.0, (width_mm - 8) * 3 / ((len(code) + 2) * 16))
        for _ in range(copies):
            pdf.add_page()
            pdf.set_font("NotoSans", "B", 12)
            pdf.set_xy(3, 2)
            pdf.cell(width_mm - 6, 5, clean(label.title))
            pdf.set_font("NotoSans", "", 7.5)
            for n, line in enumerate(label.lines):
                pdf.set_xy(3, 8 + 3.6 * n)
                pdf.cell(width_mm - 6, 3.6, clean(line)[:90])
            pdf.code39(f"*{code}*", x=4, y=height_mm - 15, w=wide, h=9)
            pdf.set_xy(3, height_mm - 5.5)
            pdf.cell(width_mm - 6, 4, label.code)
    return bytes(pdf.output())


@router.get("/labels/{kind}/{subject_id}")
async def print_label(
    kind: Kind, subject_id: UUID,
    format_: Literal["pdf", "zpl"] = Query("pdf", alias="format"),
    copies: int = Query(1, ge=1, le=50), ctx: Ctx = Depends(read_ctx),
) -> Response:
    if MODULE[kind] not in ctx.principal.profile.modules:
        raise HTTPException(403, f"Your role has no access to {MODULE[kind]}")
    labels = await BUILD[kind](ctx, subject_id)
    if not labels:
        raise HTTPException(409, "There is nothing to label")
    width = int(await rules.get_value(ctx, "labelWidthMm"))
    height = int(await rules.get_value(ctx, "labelHeightMm"))
    name = f"label-{kind}-{labels[0].code}".replace("/", "-")
    if format_ == "zpl":
        dpi = int(await rules.get_value(ctx, "labelDpi"))
        body: str | bytes = to_zpl(labels, width, height, dpi, copies)
        media, name = "text/plain; charset=utf-8", name + ".zpl"
    else:
        body, media, name = to_pdf(labels, width, height, copies), "application/pdf", name + ".pdf"
    await audit(ctx, "label.print", kind, subject_id, {"format": format_, "copies": copies})
    safe = name.encode("ascii", "replace").decode().replace('"', "")
    return Response(body, media_type=media,
                    headers={"Content-Disposition": f'attachment; filename="{safe}"'})


class ScanMatch(BaseModel):
    kind: Literal["LOT", "BATCH", "PROD_LOT"]
    id: UUID
    code: str
    unit_id: UUID
    item_id: UUID | None
    item_code: str
    item_name: str
    store_id: UUID | None
    store_code: str | None
    status: str
    expiry_at: datetime | None
    on_hand: Decimal | None
    available: Decimal | None


# A lot is also found by the packing label printed on the finished goods (packing.label_code).
LOTS = (
    "SELECT 'LOT' AS kind, t.lot_id AS id, t.lot_no AS code, t.unit_id, i.item_id, "
    "i.code AS item_code, i.name AS item_name, s.store_id, s.code AS store_code, t.status, "
    "t.expiry_at, COALESCE(b.on_hand, 0) AS on_hand, COALESCE(b.available, 0) AS available "
    "FROM erp.lot t JOIN erp.item i ON i.item_id = t.item_id JOIN erp.store s ON "
    "s.store_id = t.store_id LEFT JOIN (SELECT lot_id, store_id, sum(quantity_on_hand) AS "
    "on_hand, sum(quantity_on_hand - quantity_reserved) AS available FROM erp.stock_balance "
    "GROUP BY lot_id, store_id) b ON b.lot_id = t.lot_id AND b.store_id = t.store_id WHERE "
    "(upper(t.lot_no) = :c OR t.lot_id IN (SELECT fg_lot_id FROM erp.packing WHERE "
    "upper(label_code) = :c)) AND (CAST(:s AS uuid) IS NULL OR t.store_id = :s) "
    "ORDER BY on_hand DESC, s.code LIMIT 50"
)
BATCHES = (
    "SELECT 'BATCH' AS kind, b.batch_id AS id, b.batch_no AS code, b.unit_id, "
    "b.output_item_id AS item_id, b.compound_code AS item_code, b.compound_name AS item_name, "
    "NULL::uuid AS store_id, NULL AS store_code, b.status, NULL::timestamptz AS expiry_at, "
    "b.remaining_kg AS on_hand, NULL::numeric AS available FROM (SELECT v.*, c.output_item_id "
    "FROM erp.v_compound_batch_status v JOIN erp.compound c ON c.compound_id = v.compound_id) b "
    "WHERE upper(b.batch_no) = :c"
)
PROD_LOTS = (
    "SELECT 'PROD_LOT' AS kind, p.prod_lot_id AS id, p.lot_no AS code, p.unit_id, i.item_id, "
    "i.code AS item_code, i.name AS item_name, NULL::uuid AS store_id, NULL AS store_code, "
    "p.status, NULL::timestamptz AS expiry_at, p.quantity AS on_hand, NULL::numeric AS "
    "available FROM erp.prod_lot p JOIN erp.item i ON i.item_id = p.item_id WHERE "
    "upper(p.lot_no) = :c"
)


@router.get("/inventory/scan", response_model=list[ScanMatch])
async def scan(
    code: str = Query(min_length=1, max_length=80), store_id: UUID | None = None,
    ctx: Ctx = Depends(scanner),
) -> list[ScanMatch]:
    """What a scanned barcode is. A lot number moved between stores matches once for each store;
    with `store_id` only that store's lot is returned."""
    wanted = code.strip().strip("*").strip().upper()
    found = await rows(ctx, LOTS, {"c": wanted, "s": store_id})
    if store_id is None:
        found += await rows(ctx, BATCHES, {"c": wanted}) + await rows(ctx, PROD_LOTS, {"c": wanted})
    return [ScanMatch(**r) for r in found if ctx.principal.may_see_unit(r["unit_id"])]
