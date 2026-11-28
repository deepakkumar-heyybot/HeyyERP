"""Stock ageing and near-expiry alerts (FR-INV-10), OEE per press (FR-MFG-11), cash purchases
(FR-PRC-09) and bulk approval of small items (FR-APR-02)."""

from datetime import timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from .test_compound_batches import Fresh, M
from .test_costing import Rules
from .test_finance_core import F
from .test_inventory_issue import receive
from .test_inventory_receipt import INV, code, world
from .test_notifications import run_jobs, sql
from .test_shop_floor import TODAY, entry, machine, shop, work_order

pytestmark = pytest.mark.usefixtures("api_database")
CASH = "/api/v1/procurement/cash-purchases"
A = "/api/v1/approvals"


# ------------------------------------------------------------------ ageing and expiry
def aged_stock(make_client, api_database):
    w = world(make_client, qty="300", price="10")
    old = receive(make_client, w, "100")
    new = receive(make_client, w, "60")
    sql(api_database, "update erp.lot set received_at = now() - interval '100 days' where "
        "lot_id = %s returning 1", old["lot_id"])
    return w, old, new


def ageing(make_client, w, **query):
    got = Fresh(make_client, "STORES").get(f"{INV}/ageing", params={
        "unit_id": w["unit"]["unit_id"], **query})
    assert got.status_code == 200, got.text
    return got.json()


def test_stock_is_shown_by_age_in_quantity_and_value(make_client, api_database):
    w, _, _ = aged_stock(make_client, api_database)
    report = ageing(make_client, w)
    assert report["labels"] == ["0-30", "31-60", "61-90", "91-180", "over 180"]
    (row,) = report["items"]
    assert [Decimal(b["quantity"]) for b in row["buckets"]] == [60, 0, 0, 100, 0]
    assert Decimal(row["buckets"][3]["value"]) == 1000 and Decimal(row["value"]) == 1600
    own = ageing(make_client, w, buckets="7,120")
    assert own["labels"] == ["0-7", "8-120", "over 120"]
    assert [Decimal(b["quantity"]) for b in own["items"][0]["buckets"]] == [60, 100, 0]
    for bad in ("0,30", "30,30", "abc", "90,30"):
        assert Fresh(make_client, "STORES").get(f"{INV}/ageing?buckets={bad}").status_code == 422
    assert Fresh(make_client, "HR").get(f"{INV}/ageing").status_code == 403


def expiry_notes(make_client, lot_no):
    inbox = Fresh(make_client, "STORES").get("/api/v1/notifications").json()
    return [n for n in inbox if "expire" in (n["subject"] or "").lower()
            and lot_no in (n["body"] or "")]


def test_stores_are_told_once_a_day_about_lots_that_expire_soon(make_client, api_database):
    _, old, new = aged_stock(make_client, api_database)
    sql(api_database, "update erp.lot set expiry_at = now() - interval '1 day' where "
        "lot_id = %s returning 1", old["lot_id"])  # already expired: not "soon"
    sql(api_database, "update erp.lot set expiry_at = now() + interval '5 days' where "
        "lot_id = %s returning 1", new["lot_id"])
    Fresh(make_client, "STORES").get("/api/v1/notifications/count")
    with Rules(make_client, nearExpiryDays=0):
        run_jobs(make_client)
    assert expiry_notes(make_client, new["lot_no"]) == []
    with Rules(make_client, nearExpiryDays=10):
        assert run_jobs(make_client)["expiry_alerts"] >= 1
        assert run_jobs(make_client)["expiry_alerts"] == 0
    (note,) = expiry_notes(make_client, new["lot_no"])
    assert old["lot_no"] not in note["body"]


# ------------------------------------------------------------------ OEE
def press_world(make_client, api_database):
    w = shop(make_client, api_database, compound_kg=None, inserts=None)
    return w, work_order(make_client, w, w["fg"], "5000"), machine(make_client, w)


def oee_of(make_client, mc):
    got = Fresh(make_client, "PROD").get(f"{M}/oee", params={
        "date_from": (TODAY - timedelta(days=7)).isoformat(), "date_to": TODAY.isoformat()})
    assert got.status_code == 200, got.text
    return next(r for r in got.json() if r["machine_id"] == mc["machine_id"])


def test_oee_uses_the_moulds_cycle_time_and_cavities(make_client, api_database):
    w, wo, mc = press_world(make_client, api_database)
    mould = Fresh(make_client, "PROD").post(f"{M}/moulds", json={
        "unit_id": w["unit"]["unit_id"], "part_item_id": w["fg"]["item_id"],
        "code": "MD" + code()[:5], "cycle_seconds": "120", "cavities": 4})
    assert mould.status_code == 201 and mould.json()["cavities"] == 4, mould.text
    done = entry(make_client, w, wo, mc, good="540", mould_id=mould.json()["mould_id"],
                 shots=150, downtime=[{"reason": "Change over", "minutes": 80}],
                 rejects=[{"reason": "Flash", "quantity": "60"}])
    assert done.status_code == 201, done.text
    row = oee_of(make_client, mc)
    # 600 pieces at 120 s for 4 = 300 ideal minutes in 400 running minutes
    assert Decimal(row["performance"]) == Decimal("0.7500")
    assert Decimal(row["availability"]) == Decimal("0.8333")
    assert Decimal(row["quality"]) == Decimal("0.9000")
    assert Decimal(row["oee"]) == Decimal("0.5625") and row["shifts_with_standard"] == 1


def test_without_a_standard_there_is_no_performance_and_the_machine_standard_is_used(
        make_client, api_database):
    w, wo, mc = press_world(make_client, api_database)
    assert entry(make_client, w, wo, mc, good="100").status_code == 201
    bare = oee_of(make_client, mc)
    assert bare["performance"] is None and bare["oee"] is None
    assert bare["shifts_with_standard"] == 0
    changed = Fresh(make_client, "PROD").patch(f"{M}/machines/{mc['machine_id']}", json={
        "ideal_cycle_seconds": "144"})
    assert changed.status_code == 200, changed.text
    assert Decimal(oee_of(make_client, mc)["performance"]) == Decimal("0.5000")  # 240 of 480 min


# ------------------------------------------------------------------ cash purchases
def cash_world(make_client, chart=True):
    admin = Fresh(make_client, "ADMIN")
    w = {"unit": admin.post("/api/v1/org/units", json={"code": code(), "name": "P"}).json()}
    if chart:
        seeded = Fresh(make_client, "ACCOUNTS").post(
            f"{F}/accounts/seed-default", json={"unit_id": w["unit"]["unit_id"]})
        assert seeded.status_code == 200, seeded.text
        w["acc"] = {a["code"]: a["account_id"] for a in seeded.json()}
    return w


def buy(make_client, w, amount="1500", role="PURCHASE", **extra):
    body = {"unit_id": w["unit"]["unit_id"], "supplier_name": "Local hardware",
            "bill_no": "B-" + uuid4().hex[:6], "description": "Fasteners for the press",
            "amount": amount, **extra}
    if "acc" in w:
        body.setdefault("expense_account_id", w["acc"]["5500"])
    return Fresh(make_client, role).post(CASH, json=body)


def closing(make_client, w, account):
    got = Fresh(make_client, "ACCOUNTS").get(
        f"{F}/trial-balance", params={"unit_id": w["unit"]["unit_id"]}).json()
    return sum((Decimal(r["closing"]) for r in got["rows"] if r["code"] == account), Decimal(0))


def test_a_cash_purchase_is_numbered_booked_and_can_be_cancelled(make_client, api_database):
    w = cash_world(make_client)
    made = buy(make_client, w)
    assert made.status_code == 201, made.text
    purchase = made.json()
    assert purchase["voucher_no"].startswith("CP-") and purchase["status"] == "RECORDED"
    assert closing(make_client, w, "5500") == 1500 and closing(make_client, w, "1000") == -1500
    url = f"{CASH}/{purchase['cash_purchase_id']}/cancel"
    assert Fresh(make_client, "STORES").post(url, json={"reason": "Not ours"}).status_code == 403
    cancelled = Fresh(make_client, "ACCOUNTS").post(url, json={"reason": "Entered twice"})
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "CANCELLED"
    assert closing(make_client, w, "5500") == 0 and closing(make_client, w, "1000") == 0
    assert Fresh(make_client, "ACCOUNTS").post(url, json={"reason": "again"}).status_code == 409


def test_the_limit_applies_only_once_the_company_sets_it(make_client, api_database):
    w = cash_world(make_client, chart=False)
    assert buy(make_client, w, "75000").status_code == 201  # no limit decided yet
    with Rules(make_client, cashLimit="5000"):
        refused = buy(make_client, w, "5000.01")
        assert refused.status_code == 409 and "5000" in refused.json()["detail"]
        assert buy(make_client, w, "5000").status_code == 201


def test_the_same_shop_bill_is_not_entered_twice_and_roles_and_plants_hold(
        make_client, api_database):
    w = cash_world(make_client, chart=False)
    assert buy(make_client, w, bill_no="HW-77").status_code == 201
    again = buy(make_client, w, bill_no=" hw-77 ", supplier_name="LOCAL HARDWARE")
    assert again.status_code == 409 and "already" in again.json()["detail"]
    assert buy(make_client, w, role="SALES").status_code == 403
    assert buy(make_client, w, amount="0").status_code == 422
    charted = cash_world(make_client)
    no_account = buy(make_client, charted, expense_account_id=None)
    assert no_account.status_code == 422 and "expense account" in no_account.json()["detail"]
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "PURCHASE", subject="cash-away", unit_ids=[other["unit_id"]])
    listed = away.get(f"{CASH}?unit_id={w['unit']['unit_id']}").json()
    assert listed["total"] == 0


# ------------------------------------------------------------------ bulk approval
def leave_like_vendor(make_client):
    """A vendor waiting for the Plant Head: an approval without an amount."""
    v = Fresh(make_client, "PURCHASE").post("/api/v1/parties/vendors", json={
        "code": code(), "name": "V"}).json()
    return Fresh(make_client, "PURCHASE").post(A, json={
        "document_type": "vendor", "document_id": v["vendor_id"]}).json()["approval_id"]


def scrap_sale(make_client, w, amount):
    made = Fresh(make_client, "SALES").post("/api/v1/sales/scrap-sales", json={
        "unit_id": w["unit"]["unit_id"], "description": "Scrap steel", "quantity": "1",
        "amount": amount})
    assert made.status_code == 201, made.text
    sent = Fresh(make_client, "SALES").post(
        f"/api/v1/sales/scrap-sales/{made.json()['scrap_sale_id']}/submit")
    assert sent.status_code == 200, sent.text
    return sent.json()


def waiting_for(make_client, role, subject):
    got = Fresh(make_client, role, subject=subject).get(f"{A}?scope=mine&limit=200")
    assert got.status_code == 200, got.text
    return {i["approval_id"]: i for i in got.json()["items"]}


def test_only_my_small_items_are_approved_in_bulk(make_client, api_database):
    w = world(make_client)
    small = scrap_sale(make_client, w, "20000")
    large = scrap_sale(make_client, w, "60000")
    no_amount = leave_like_vendor(make_client)
    mine = waiting_for(make_client, "PLANT_HEAD", "bulk-head")
    ids = [small["approval_id"], large["approval_id"], no_amount, str(uuid4())]
    assert set(ids[:3]) <= set(mine)
    done = Fresh(make_client, "PLANT_HEAD", subject="bulk-head").post(
        f"{A}/bulk-approve", json={"approval_ids": ids})
    assert done.status_code == 200, done.text
    results = {r["approval_id"]: r for r in done.json()}
    assert results[small["approval_id"]]["approved"] is True
    for refused in ids[1:]:
        assert results[refused]["approved"] is False and results[refused]["reason"]
    assert "50000" in results[large["approval_id"]]["reason"]
    after = waiting_for(make_client, "PLANT_HEAD", "bulk-head")
    assert small["approval_id"] not in after and large["approval_id"] in after
    # another step belongs to Accounts, so the Plant Head cannot take it in bulk either
    again = Fresh(make_client, "PLANT_HEAD", subject="bulk-head").post(
        f"{A}/bulk-approve", json={"approval_ids": [small["approval_id"]]}).json()
    assert again[0]["approved"] is False


def test_the_bulk_limit_is_the_companys_and_zero_switches_it_off(make_client, api_database):
    w = world(make_client)
    made = scrap_sale(make_client, w, "20000")
    head = Fresh(make_client, "PLANT_HEAD", subject="bulk-head")
    body = {"approval_ids": [made["approval_id"]]}
    with Rules(make_client, bulkApproveLimit="0"):
        assert head.post(f"{A}/bulk-approve", json=body).status_code == 409
    with Rules(make_client, bulkApproveLimit="10000"):
        assert head.post(f"{A}/bulk-approve", json=body).json()[0]["approved"] is False
    assert head.post(f"{A}/bulk-approve", json={"approval_ids": []}).status_code == 422
    assert head.post(f"{A}/bulk-approve", json=body).json()[0]["approved"] is True
