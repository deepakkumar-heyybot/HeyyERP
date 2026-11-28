"""Vouchers for the company's accounting package (BRD FR-FIN-08, "daily voucher export").

If V-Rub keeps another package as its books of record, the accountant downloads a plant's vouchers
for a day or a period and loads them there: CSV (opens in Excel, fits any importer) or the XML that
Tally imports. Only posted journals go, and a reversed journal goes together with the journal that
reversed it, so the other books net to zero. Ledger names are the account names (name the accounts
here as they are named there); a line that belongs to a customer or vendor goes to a ledger with
the party's name unless `party_ledgers=false`. Each Tally voucher carries the journal's id as its
remote id. Reading only: nothing is marked or changed, and every download is audited.
"""

import re
import xml.etree.ElementTree as ET
from datetime import date
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response

from heyyerp_api.masters.common import Ctx, audit, require_in_scope, requires, rows
from heyyerp_api.reports.export import to_csv
from heyyerp_api.reports.registry import Column

router = APIRouter(prefix="/finance/export", tags=["finance"])
manage = requires("fin.voucher")
MAX_LINES = 50_000
MAX_DAYS = 366
NOT_XML = re.compile("[^\u0009\u000a\u000d -퟿-�]")
COLUMNS = (
    Column("journal_date", "Date", "date"), Column("journal_no", "Voucher No"),
    Column("source_type", "Source"), Column("narration", "Narration"),
    Column("account_code", "Account Code"), Column("account_name", "Account Name"),
    Column("party", "Party"), Column("debit", "Debit", "money"),
    Column("credit", "Credit", "money"),
)
SQL = (
    "SELECT j.journal_id, j.journal_date, j.journal_no, j.source_type, j.narration, "
    "a.code AS account_code, a.name AS account_name, COALESCE(v.name, c.name) AS party, "
    "l.debit, l.credit FROM erp.journal j JOIN erp.journal_line l ON l.journal_id = j.journal_id "
    "JOIN erp.account a ON a.account_id = l.account_id "
    "LEFT JOIN erp.vendor v ON l.party_type = 'VENDOR' AND v.vendor_id = l.party_id "
    "LEFT JOIN erp.customer c ON l.party_type = 'CUSTOMER' AND c.customer_id = l.party_id "
    "WHERE j.unit_id = :u AND j.status IN ('POSTED', 'REVERSED') "
    "AND j.journal_date BETWEEN :f AND :t "
    "ORDER BY j.journal_date, j.journal_no, l.line_no LIMIT :n"
)


def text_of(value: Any) -> str:
    return NOT_XML.sub("", str(value if value is not None else ""))


def tally_xml(data: list[dict[str, Any]], party_ledgers: bool) -> bytes:
    envelope = ET.Element("ENVELOPE")
    ET.SubElement(ET.SubElement(envelope, "HEADER"), "TALLYREQUEST").text = "Import Data"
    request = ET.SubElement(ET.SubElement(envelope, "BODY"), "IMPORTDATA")
    description = ET.SubElement(request, "REQUESTDESC")
    ET.SubElement(description, "REPORTNAME").text = "Vouchers"
    messages = ET.SubElement(request, "REQUESTDATA")
    voucher: ET.Element | None = None
    current = None
    for line in data:
        if line["journal_id"] != current:
            current = line["journal_id"]
            message = ET.SubElement(messages, "TALLYMESSAGE")
            voucher = ET.SubElement(message, "VOUCHER", {
                "REMOTEID": str(current), "VCHTYPE": "Journal", "ACTION": "Create"})
            ET.SubElement(voucher, "DATE").text = f"{line['journal_date']:%Y%m%d}"
            ET.SubElement(voucher, "VOUCHERTYPENAME").text = "Journal"
            ET.SubElement(voucher, "VOUCHERNUMBER").text = text_of(line["journal_no"])
            ET.SubElement(voucher, "NARRATION").text = text_of(line["narration"])
        assert voucher is not None
        entry = ET.SubElement(voucher, "ALLLEDGERENTRIES.LIST")
        ledger = line["party"] if party_ledgers and line["party"] else line["account_name"]
        ET.SubElement(entry, "LEDGERNAME").text = text_of(ledger)
        debit = line["debit"] > 0
        # Tally's convention: a debit is "deemed positive" and carries a negative amount.
        ET.SubElement(entry, "ISDEEMEDPOSITIVE").text = "Yes" if debit else "No"
        ET.SubElement(entry, "AMOUNT").text = (
            f"-{line['debit']:.2f}" if debit else f"{line['credit']:.2f}")
    return bytes(ET.tostring(envelope, encoding="utf-8", xml_declaration=True))


@router.get("/vouchers")
async def vouchers(
    unit_id: UUID, date_from: date, date_to: date,
    format_: Literal["csv", "tally"] = Query("csv", alias="format"),
    party_ledgers: bool = True, ctx: Ctx = Depends(manage),
) -> Response:
    require_in_scope(ctx, unit_id)
    if date_to < date_from:
        raise HTTPException(422, "date_to is before date_from")
    if (date_to - date_from).days > MAX_DAYS:
        raise HTTPException(422, "Export at most one year at a time")
    data = await rows(ctx, SQL, {"u": unit_id, "f": date_from, "t": date_to, "n": MAX_LINES + 1})
    if len(data) > MAX_LINES:
        raise HTTPException(422, f"More than {MAX_LINES} lines; export a shorter period")
    count = len({d["journal_id"] for d in data})
    await audit(ctx, "finance.export", "unit", unit_id, {
        "format": format_, "from": date_from.isoformat(), "to": date_to.isoformat(),
        "vouchers": count, "lines": len(data)})
    name = f"vouchers-{date_from:%Y%m%d}-{date_to:%Y%m%d}"
    if format_ == "tally":
        body, media, name = tally_xml(data, party_ledgers), "application/xml", name + ".xml"
    else:
        body, media, name = to_csv(COLUMNS, data), "text/csv; charset=utf-8", name + ".csv"
    return Response(body, media_type=media, headers={
        "Content-Disposition": f'attachment; filename="{name}"'})
