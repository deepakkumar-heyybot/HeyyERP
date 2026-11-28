"""Four Must requirements: spares from the Spares Store (FR-MNT-03), t90 and specific gravity in
batch QA (FR-QA-03), the debit note for rejected goods (FR-PRC-08) and approval before an old
asset is sold (FR-SAL-08)."""

from decimal import Decimal

import pytest

from .test_compound_batches import Fresh, M, make_compound, stocked, to_awaiting_qa, weigh
from .test_costing import Rules
from .test_finance_core import F
from .test_fixed_assets import asset, first_of
from .test_fixed_assets import plant as asset_plant
from .test_inventory_issue import receive
from .test_inventory_receipt import INV, code
from .test_maintenance import MT, make_machine, on_hand, spare_stock
from .test_maintenance import plant as spares_plant
from .test_notifications import sql
from .test_payables import balances, enter, payables_world

pytestmark = pytest.mark.usefixtures("api_database")
RETURNS = f"{INV}/purchase-returns"


# ------------------------------------------------------------------ FR-MNT-03
def test_spares_come_only_from_a_spares_store(make_client, api_database):
    w = spares_plant(make_client)
    machine = make_machine(make_client, w)
    spare = spare_stock(make_client, api_database, w)
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/stores", json={
        "unit_id": w["unit"]["unit_id"], "code": "GEN" + code()[:4], "name": "General",
        "store_type": "OTHER"}).json()
    broken = Fresh(make_client, "OPERATOR").post(f"{MT}/breakdowns", json={
        "machine_id": machine["machine_id"], "description": "Pump seized"}).json()
    url = f"{MT}/breakdowns/{broken['breakdown_id']}/spares"
    lines = [{"item_id": spare["item_id"], "quantity": "1"}]
    wrong = Fresh(make_client, "MAINT").post(url, json={"store_id": other["store_id"],
                                                        "lines": lines})
    assert wrong.status_code == 422 and "Spares Store" in wrong.json()["detail"]
    done = Fresh(make_client, "MAINT").post(url, json={"store_id": w["store"]["store_id"],
                                                       "lines": lines})
    assert done.status_code == 200 and on_hand(make_client, w, spare) == 9


# ------------------------------------------------------------------ FR-QA-03
def decide(make_client, batch_id, result="PASSED", **values):
    return Fresh(make_client, "QA").post(f"{M}/batches/{batch_id}/qa", json={
        "result": result, "hardness": "60", **values})


def matured(make_client, api_database, w, compound):
    batch = weigh(make_client, w, compound, "100").json()["batch_id"]
    to_awaiting_qa(make_client, api_database, batch)
    return batch


def test_t90_and_gravity_are_recorded_and_held_to_the_compounds_spec(make_client, api_database):
    w = stocked(make_client)
    compound = make_compound(make_client, w, t90_min="4", t90_max="6", sg_min="1.10",
                             sg_max="1.20")
    assert Decimal(compound["t90_max"]) == 6 and Decimal(compound["sg_min"]) == Decimal("1.1")
    b = matured(make_client, api_database, w, compound)
    for values, word in (({}, "t90"), ({"t90_minutes": "5"}, "specific gravity"),
                         ({"t90_minutes": "7", "specific_gravity": "1.15"}, "t90"),
                         ({"t90_minutes": "5", "specific_gravity": "1.25"}, "specific gravity")):
        refused = decide(make_client, b, **values)
        assert refused.status_code == 422 and word in refused.json()["detail"], values
    done = decide(make_client, b, t90_minutes="5.25", specific_gravity="1.152")
    assert done.status_code == 200, done.text
    assert Decimal(done.json()["t90_minutes"]) == Decimal("5.25")
    assert Decimal(done.json()["specific_gravity"]) == Decimal("1.152")
    failed = matured(make_client, api_database, w, compound)
    assert decide(make_client, failed, "FAILED", t90_minutes="9",
                  note="Cures too slowly").status_code == 200


def test_without_a_spec_the_values_are_optional_but_kept(make_client, api_database):
    w = stocked(make_client)
    compound = make_compound(make_client, w)
    assert decide(make_client, matured(make_client, api_database, w, compound)).status_code == 200
    kept = decide(make_client, matured(make_client, api_database, w, compound),
                  specific_gravity="0.98")
    assert Decimal(kept.json()["specific_gravity"]) == Decimal("0.98")
    bad = Fresh(make_client, "PROD").patch(f"{M}/compounds/{compound['compound_id']}", json={
        "t90_min": "9", "t90_max": "3"})
    assert bad.status_code == 422, bad.text
    set_ = Fresh(make_client, "PROD").patch(f"{M}/compounds/{compound['compound_id']}", json={
        "sg_min": "1.0", "sg_max": "1.3"})
    assert set_.status_code == 200 and Decimal(set_.json()["sg_max"]) == Decimal("1.3")


# ------------------------------------------------------------------ FR-PRC-08
def rejected_receipt(make_client, accepted="90"):
    """100 received at 50 each with 18% GST; QA accepts `accepted` and rejects the rest."""
    w = payables_world(make_client, qty=None)
    w["grn"] = receive(make_client, w, "100", accept=accepted)
    found = Fresh(make_client, "ACCOUNTS").get(
        f"{RETURNS}?vendor_id={w['vendor']['vendor_id']}").json()
    assert found["total"] == 1, found
    w["return"] = Fresh(make_client, "ACCOUNTS").get(
        f"{RETURNS}/{found['items'][0]['return_id']}").json()
    return w


def test_a_rejection_makes_a_return_with_its_lines_and_a_debit_note(make_client, api_database):
    w = rejected_receipt(make_client)
    back = w["return"]
    assert back["status"] == "DRAFT" and back["debit_note_no"] is None
    (line,) = back["lines"]
    assert Decimal(line["quantity"]) == 10 and Decimal(line["unit_price"]) == 50
    assert (back["taxable_amount"], back["tax_amount"]) == ("500.00", "90.00")
    url = f"{RETURNS}/{back['return_id']}/debit-note"
    for role in ("QA", "STORES", "PURCHASE"):
        assert Fresh(make_client, role).post(url).status_code == 403, role
    issued = Fresh(make_client, "ACCOUNTS").post(url)
    assert issued.status_code == 200, issued.text
    assert issued.json()["status"] == "DEBIT_NOTED"
    assert issued.json()["debit_note_no"].startswith("DBN-")
    assert Fresh(make_client, "ACCOUNTS").post(url).status_code == 409
    assert sql(api_database, "select count(*) from erp.audit_log where action = "
               "'purchase_return.debit_note' and entity_id = %s", back["return_id"])[0][0] == 1


def debit_noted(make_client, billed):
    w = rejected_receipt(make_client)
    bill = enter(make_client, w, qty=billed).json()
    if bill["status"] == "EXCEPTION":
        bill = Fresh(make_client, "ACCOUNTS").post(f"{F}/bills/{bill['bill_id']}/submit").json()
        decided = Fresh(make_client, "ACCOUNTS", subject="second-accounts").post(
            f"/api/v1/approvals/{bill['approval_id']}/decide", json={"decision": "APPROVE"})
        assert decided.status_code == 200, decided.text
    booked = Fresh(make_client, "ACCOUNTS").post(f"{F}/bills/{bill['bill_id']}/book")
    assert booked.status_code == 200, booked.text
    note = Fresh(make_client, "ACCOUNTS").post(
        f"{RETURNS}/{w['return']['return_id']}/debit-note")
    assert note.status_code == 200, note.text
    return w, bill["bill_id"]


def test_a_debit_note_comes_off_a_bill_that_charged_for_the_rejected_goods(make_client):
    w, bill_id = debit_noted(make_client, "100")
    before = balances(make_client, w)
    url = f"{RETURNS}/{w['return']['return_id']}/apply"
    done = Fresh(make_client, "ACCOUNTS").post(url, json={"bill_id": bill_id})
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "CLOSED" and done.json()["applied_bill_id"] == bill_id
    after = balances(make_client, w)
    moved = {k: Decimal(after.get(k, 0)) - Decimal(before.get(k, 0)) for k in {*after, *before}}
    assert sorted(abs(v) for v in moved.values() if v) == [90, 500, 590]
    bill = Fresh(make_client, "ACCOUNTS").get(f"{F}/bills/{bill_id}").json()
    assert Decimal(bill["outstanding"]) == Decimal("5310.00")  # 5900 less the 590
    assert bill["status"] == "PARTIALLY_PAID"
    assert Fresh(make_client, "ACCOUNTS").post(url, json={"bill_id": bill_id}).status_code == 409


def test_a_bill_for_only_the_good_goods_takes_no_debit_note(make_client):
    w, bill_id = debit_noted(make_client, "90")
    refused = Fresh(make_client, "ACCOUNTS").post(
        f"{RETURNS}/{w['return']['return_id']}/apply", json={"bill_id": bill_id})
    assert refused.status_code == 409 and "did not charge" in refused.json()["detail"]
    bill = Fresh(make_client, "ACCOUNTS").get(f"{F}/bills/{bill_id}").json()
    assert Decimal(bill["outstanding"]) == Decimal("5310.00") and bill["status"] == "BOOKED"


# ------------------------------------------------------------------ FR-SAL-08
def sale(day, value="90000"):
    return {"disposed_on": day.isoformat(), "disposal_value": value}


def approve_all(make_client, approval_id):
    for role, who in (("PLANT_HEAD", "asset-head"), ("ACCOUNTS", "asset-accounts")):
        done = Fresh(make_client, role, subject=who).post(
            f"/api/v1/approvals/{approval_id}/decide", json={"decision": "APPROVE"})
        assert done.status_code == 200, done.text


def test_an_old_asset_is_sold_only_after_plant_head_and_accounts_approve(
        make_client, api_database):
    u = asset_plant(make_client, chart=False)
    a = asset(make_client, u, first_of(3))
    acct = Fresh(make_client, "ACCOUNTS")
    day = first_of(2).replace(day=15)
    url = f"{F}/assets/{a['asset_id']}"
    refused = acct.post(f"{url}/dispose", json=sale(day))
    assert refused.status_code == 409 and "approv" in refused.json()["detail"]
    sent = acct.post(f"{url}/sale-approval", json={"sale_value": "90000",
                                                   "reason": "Replaced by a new press"})
    assert sent.status_code == 200, sent.text
    assert sent.json()["sale_approval_status"] == "PENDING"
    assert acct.post(f"{url}/dispose", json=sale(day)).status_code == 409  # still waiting
    approve_all(make_client, sent.json()["sale_approval_id"])
    other = Fresh(make_client, "ACCOUNTS").post(f"{url}/dispose", json=sale(day, "80000"))
    assert other.status_code == 409 and "90000" in other.json()["detail"]  # not that price
    done = Fresh(make_client, "ACCOUNTS").post(f"{url}/dispose", json=sale(day))
    assert done.status_code == 200 and done.json()["status"] == "DISPOSED", done.text
    assert Fresh(make_client, "ACCOUNTS").post(f"{url}/sale-approval", json={
        "sale_value": "5", "reason": "Too late"}).status_code == 409


def test_a_new_price_needs_a_new_approval_and_the_company_sets_the_rule(
        make_client, api_database):
    u = asset_plant(make_client, chart=False)  # with a chart, a closed month refuses the booking
    day = first_of(3).replace(day=15)
    a = asset(make_client, u, first_of(3))
    url = f"{F}/assets/{a['asset_id']}"
    first = Fresh(make_client, "ACCOUNTS").post(f"{url}/sale-approval", json={
        "sale_value": "90000", "reason": "First offer"}).json()
    assert Fresh(make_client, "ACCOUNTS").post(f"{url}/sale-approval", json={
        "sale_value": "95000", "reason": "Better offer"}).status_code == 409  # one at a time
    approve_all(make_client, first["sale_approval_id"])
    again = Fresh(make_client, "ACCOUNTS").post(f"{url}/sale-approval", json={
        "sale_value": "70000", "reason": "The buyer lowered the offer"})
    assert again.status_code == 200 and again.json()["sale_approval_status"] == "PENDING"
    # scrapping for nothing needs no approval under the default rule, but does under ALL
    b = asset(make_client, u, first_of(3))
    with Rules(make_client, assetDisposalApproval="ALL"):
        assert Fresh(make_client, "ACCOUNTS").post(
            f"{F}/assets/{b['asset_id']}/dispose", json=sale(day, "0")).status_code == 409
    scrapped = Fresh(make_client, "ACCOUNTS").post(
        f"{F}/assets/{b['asset_id']}/dispose", json=sale(day, "0"))
    assert scrapped.status_code == 200, scrapped.text
    c = asset(make_client, u, first_of(3))
    with Rules(make_client, assetDisposalApproval="OFF"):
        assert Fresh(make_client, "ACCOUNTS").post(
            f"{F}/assets/{c['asset_id']}/dispose", json=sale(day)).status_code == 200
