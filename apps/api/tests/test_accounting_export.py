"""Posted vouchers go out to the accounting package as CSV or Tally XML, balanced and complete."""

import csv
import io
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

import pytest

from .test_compound_batches import Fresh
from .test_finance_core import TODAY, F, draft, finance_world, posted
from .test_inventory_receipt import code
from .test_notifications import sql

pytestmark = pytest.mark.usefixtures("api_database")
E = f"{F}/export/vouchers"


def export(make_client, w, fmt="csv", role="ACCOUNTS", **query):
    params = {"unit_id": w["unit"]["unit_id"], "date_from": TODAY.isoformat(),
              "date_to": TODAY.isoformat(), "format": fmt, **query}
    return Fresh(make_client, role).get(E, params=params)


def lines(response):
    return list(csv.DictReader(io.StringIO(response.content.decode("utf-8-sig"))))


def vouchers(response):
    root = ET.fromstring(response.content)
    assert root.tag == "ENVELOPE"
    assert root.findtext("HEADER/TALLYREQUEST") == "Import Data"
    return root.findall(".//VOUCHER")


def test_only_posted_vouchers_leave_and_every_one_balances(make_client, api_database):
    w = finance_world(make_client)
    first = posted(make_client, w, amount="1000")
    posted(make_client, w, amount="250.50", debit="1000", credit="1010")
    draft(make_client, w, amount="999")  # not posted: stays here
    got = export(make_client, w)
    assert got.status_code == 200 and "attachment" in got.headers["content-disposition"]
    rows = lines(got)
    assert len(rows) == 4 and {r["Voucher No"] for r in rows} >= {first["journal_no"]}
    assert sum(Decimal(r["Debit"] or 0) for r in rows) == Decimal("1250.50")
    assert sum(Decimal(r["Credit"] or 0) for r in rows) == Decimal("1250.50")
    assert not any(r["Debit"] == "999.00" for r in rows)
    assert {r["Account Code"] for r in rows} == {"1010", "4000", "1000"}
    audited = sql(api_database, "select details->>'vouchers' from erp.audit_log where action = "
                  "'finance.export' and entity_id = %s order by audit_id desc limit 1",
                  w["unit"]["unit_id"])
    assert audited[0][0] == "2"


def test_a_reversed_voucher_goes_with_its_reversal_so_the_package_nets_to_zero(
        make_client, api_database):
    w = finance_world(make_client)
    original = posted(make_client, w, amount="400")
    done = Fresh(make_client, "ACCOUNTS").post(
        f"{F}/journals/{original['journal_id']}/reverse", json={"reason": "wrong entry"})
    assert done.status_code == 201, done.text
    rows = lines(export(make_client, w))
    assert len(rows) == 4
    net = defaultdict(Decimal)
    for r in rows:
        net[r["Account Code"]] += Decimal(r["Debit"] or 0) - Decimal(r["Credit"] or 0)
    assert set(net.values()) == {Decimal(0)}


def test_the_tally_file_carries_each_voucher_with_signed_ledger_entries(make_client):
    w = finance_world(make_client)
    made = posted(make_client, w, amount="1500")
    got = export(make_client, w, "tally")
    assert got.status_code == 200 and got.headers["content-type"].startswith("application/xml")
    (voucher,) = vouchers(got)
    assert voucher.get("VCHTYPE") == "Journal" and voucher.get("ACTION") == "Create"
    assert voucher.get("REMOTEID") == made["journal_id"]
    assert voucher.findtext("DATE") == f"{TODAY:%Y%m%d}"
    assert voucher.findtext("VOUCHERNUMBER") == made["journal_no"]
    entries = voucher.findall("ALLLEDGERENTRIES.LIST")
    assert sorted((e.findtext("ISDEEMEDPOSITIVE"), e.findtext("AMOUNT")) for e in entries) == [
        ("No", "1500.00"), ("Yes", "-1500.00")]
    assert sum(Decimal(e.findtext("AMOUNT")) for e in entries) == 0


def test_awkward_text_cannot_break_either_file(make_client, api_database):
    w = finance_world(make_client)
    rent = Fresh(make_client, "ACCOUNTS").post(f"{F}/accounts", json={
        "unit_id": w["unit"]["unit_id"], "code": "6100", "name": "=Rent & <Rates>",
        "account_type": "EXPENSE"}).json()
    w["acc"]["6100"] = rent["account_id"]
    posted(make_client, w, amount="10", debit="6100", credit="1010")
    sheet = lines(export(make_client, w))
    assert any(r["Account Name"] == "'=Rent & <Rates>" for r in sheet)  # no formula runs in Excel
    names = [e.findtext("LEDGERNAME") for v in vouchers(export(make_client, w, "tally"))
             for e in v.findall("ALLLEDGERENTRIES.LIST")]
    assert "=Rent & <Rates>" in names  # XML is escaped, not altered


def test_dates_plants_and_permissions_are_enforced(make_client):
    w = finance_world(make_client)
    posted(make_client, w)
    earlier = (TODAY - timedelta(days=40)).isoformat()
    assert lines(export(make_client, w, date_from=earlier, date_to=earlier)) == []
    assert export(make_client, w, date_from=TODAY.isoformat(), date_to=earlier).status_code == 422
    assert export(make_client, w, date_from="2000-01-01").status_code == 422  # over a year
    assert export(make_client, w, "pdf").status_code == 422
    for role in ("SALES", "PURCHASE", "PLANT_HEAD", "HR"):
        assert export(make_client, w, role=role).status_code == 403, role
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Other"}).json()
    away = Fresh(make_client, "ACCOUNTS", subject="u-export-out", unit_ids=[other["unit_id"]])
    refused = away.get(E, params={"unit_id": w["unit"]["unit_id"], "date_from": TODAY.isoformat(),
                                  "date_to": TODAY.isoformat()})
    assert refused.status_code == 403


def test_a_line_with_a_party_uses_the_partys_name_as_the_ledger_when_asked(
        make_client, api_database):
    from .test_receivables import invoice, receipt, receivables_world  # noqa: PLC0415

    w = receivables_world(make_client, api_database)
    inv = invoice(make_client, w, "10")
    assert receipt(make_client, w, "100", allocations=[(inv["invoice_id"], "100")]
                   ).status_code == 201
    rows = lines(export(make_client, w))
    parties = {r["Party"] for r in rows if r["Party"]}
    assert w["customer"]["name"] in parties

    def ledgers(**query):
        return {e.findtext("LEDGERNAME") for v in vouchers(export(make_client, w, "tally", **query))
                for e in v.findall("ALLLEDGERENTRIES.LIST")}

    assert w["customer"]["name"] in ledgers()
    assert w["customer"]["name"] not in ledgers(party_ledgers="false")
