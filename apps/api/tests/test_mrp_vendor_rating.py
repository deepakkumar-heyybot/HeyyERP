"""Material requirements from sales schedules to indents (BRD FR-MFG-10) and vendor rating on
quality, delivery and price (BRD FR-PRC-05)."""

from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from .test_bom import item as make_item
from .test_compound_batches import Fresh, make_compound, stocked
from .test_costing import Rules
from .test_inventory_issue import receive
from .test_inventory_receipt import PO, code, world
from .test_notifications import sql
from .test_rfq import make_vendors
from .test_work_orders import approved_bom, work_order

pytestmark = pytest.mark.usefixtures("api_database")
MRP = "/api/v1/manufacturing/mrp"
RATING = "/api/v1/procurement/vendor-ratings"
TODAY = date.today()


# ------------------------------------------------------------------ MRP
def factory(make_client, api_database):
    """FG = 2 inserts + 0.5 kg compound + 1 carton. Compound = rubber 100 phr + black 50 phr.
    Insert = 1 kg steel. Nothing is in stock except what a test puts there."""
    w = stocked(make_client, qtys=("1", "1"))
    # the helper's order still has most of its quantity to come, which a plan rightly counts
    sql(api_database, "update erp.purchase_order set status = 'CLOSED' where po_id = %s "
        "returning 1", w["po"]["po_id"])
    rubber, black = w["items"]
    cmpd = make_item(make_client("ADMIN"), "WIP", "KG")
    make_compound(make_client, w, output_item_id=cmpd["item_id"])
    steel = make_item(make_client("ADMIN"), "RM", "KG")
    carton = make_item(make_client("ADMIN"), "CONSUMABLE", "NOS")
    insert = make_item(make_client("ADMIN"), "WIP", "NOS", route_code="METAL")
    approved_bom(make_client, insert, [(steel, "1", "0")])
    fg = make_item(make_client("ADMIN"), "FG", "NOS", route_code="MOULD")
    approved_bom(make_client, fg, [(cmpd, "0.5", "0"), (insert, "2", "0.1"), (carton, "1", "0")])
    customer = Fresh(make_client, "SALES").post("/api/v1/parties/customers", json={
        "code": "C" + code()[:6], "name": "Maruti"}).json()
    w.update(rubber=rubber, black=black, cmpd=cmpd, steel=steel, carton=carton, insert=insert,
             fg=fg, customer=customer)
    return w


def sell(make_client, w, qty, due_in=10, schedule=True):
    line = {"item_id": w["fg"]["item_id"], "ordered_qty": qty, "unit_price": "100"}
    if schedule:
        line["schedule"] = [{"due_date": (TODAY + timedelta(days=due_in)).isoformat(),
                             "quantity": qty}]
    made = Fresh(make_client, "SALES").post("/api/v1/sales/orders", json={
        "unit_id": w["unit"]["unit_id"], "customer_id": w["customer"]["customer_id"],
        "lines": [line]})
    assert made.status_code == 201, made.text
    return made.json()


def plan(make_client, w, **query):
    got = Fresh(make_client, "PROD").get(MRP, params={"unit_id": w["unit"]["unit_id"], **query})
    assert got.status_code == 200, got.text
    body = got.json()
    return body, {r["item_id"]: r for r in body["items"]}


def need(rows, item, field="net"):
    return Decimal(rows[item["item_id"]][field])


def test_a_schedule_is_exploded_through_the_bill_the_insert_and_the_compound(
        make_client, api_database):
    w = factory(make_client, api_database)
    sell(make_client, w, "100")
    with Rules(make_client, mrpSafetyStock=False):
        _, rows = plan(make_client, w)
    assert need(rows, w["fg"]) == 100 and rows[w["fg"]["item_id"]]["action"] == "MAKE"
    assert need(rows, w["insert"]) == 220  # 2 each with 10% scrap
    assert need(rows, w["steel"]) == 220 and rows[w["steel"]["item_id"]]["action"] == "BUY"
    assert need(rows, w["cmpd"]) == 50 and rows[w["cmpd"]["item_id"]]["action"] == "MIX"
    assert need(rows, w["carton"]) == 100
    # 50 kg of compound at 100:50 is 33.333 rubber and 16.667 black, less the 1 kg of each in stock
    assert need(rows, w["rubber"], "gross") == Decimal("33.334")
    assert need(rows, w["rubber"]) == Decimal("32.334")
    assert need(rows, w["black"]) == Decimal("15.667")


def test_only_demand_inside_the_horizon_counts_and_unscheduled_orders_are_due_now(
        make_client, api_database):
    w = factory(make_client, api_database)
    sell(make_client, w, "40", due_in=5)
    sell(make_client, w, "60", due_in=90)
    sell(make_client, w, "7", schedule=False)
    _, rows = plan(make_client, w)
    assert need(rows, w["fg"], "gross") == 47
    _, far = plan(make_client, w, horizon_days=120)
    assert need(far, w["fg"], "gross") == 107


def test_open_work_orders_supply_the_part_and_demand_their_materials(make_client, api_database):
    w = factory(make_client, api_database)
    sell(make_client, w, "100")
    work_order(make_client, w, w["fg"], "80")  # nothing started yet
    with Rules(make_client, mrpSafetyStock=False):
        _, rows = plan(make_client, w)
    assert need(rows, w["fg"], "incoming") == 80 and need(rows, w["fg"]) == 20
    # materials for the 80 on order and the 20 still to be planned: not counted twice
    assert need(rows, w["carton"], "gross") == 100
    assert need(rows, w["insert"], "gross") == 220


def test_stock_purchase_orders_and_safety_stock_are_netted(make_client, api_database):
    w = factory(make_client, api_database)
    sell(make_client, w, "100")
    (vendor,) = make_vendors(make_client, 1)
    po = Fresh(make_client, "PURCHASE").post(PO, json={
        "unit_id": w["unit"]["unit_id"], "vendor_id": vendor["vendor_id"],
        "lines": [{"item_id": w["steel"]["item_id"], "ordered_qty": "150", "unit_price": "10",
                   "due_date": (TODAY + timedelta(days=3)).isoformat()}]})
    assert po.status_code == 201, po.text
    _, rows = plan(make_client, w)
    assert need(rows, w["steel"], "incoming") == 150 and need(rows, w["steel"]) == 70
    policy = Fresh(make_client, "ADMIN").put(
        f"/api/v1/product/items/{w['carton']['item_id']}/policies/{w['unit']['unit_id']}",
        json={"reorder_point": "25", "reorder_qty": "0"})
    assert policy.status_code == 200, policy.text
    _, kept = plan(make_client, w)
    assert need(kept, w["carton"], "safety") == 25 and need(kept, w["carton"]) == 125
    with Rules(make_client, mrpSafetyStock=False):
        assert need(plan(make_client, w)[1], w["carton"]) == 100


def test_indents_are_raised_for_what_must_be_bought_once(make_client, api_database):
    w = factory(make_client, api_database)
    sell(make_client, w, "100")
    body = {"unit_id": w["unit"]["unit_id"]}
    assert Fresh(make_client, "SALES").post(f"{MRP}/indents", json=body).status_code == 403
    made = Fresh(make_client, "PROD").post(f"{MRP}/indents", json=body)
    assert made.status_code == 201, made.text
    indents = {i["indent_type"]: i for i in made.json()}
    assert set(indents) == {"BOM", "CONSUMABLE"}
    assert {ln["item_id"] for ln in indents["BOM"]["lines"]} == {
        w["steel"]["item_id"], w["rubber"]["item_id"], w["black"]["item_id"]}
    assert [ln["item_id"] for ln in indents["CONSUMABLE"]["lines"]] == [w["carton"]["item_id"]]
    assert all(i["status"] == "DRAFT" for i in made.json())
    _, rows = plan(make_client, w)
    assert need(rows, w["steel"]) == 0  # what is on an indent is on its way
    again = Fresh(make_client, "PROD").post(f"{MRP}/indents", json=body)
    assert again.status_code == 409 and "Nothing" in again.json()["detail"]
    assert sql(api_database, "select count(*) from erp.audit_log where action = 'mrp.indents' "
               "and entity_id = %s", w["unit"]["unit_id"])[0][0] == 1


def test_a_made_item_without_a_bill_is_flagged_and_other_plants_are_refused(
        make_client, api_database):
    w = factory(make_client, api_database)
    orphan = make_item(make_client("ADMIN"), "FG", "NOS")
    w["fg"] = orphan
    sell(make_client, w, "5")
    body, rows = plan(make_client, w)
    assert rows[orphan["item_id"]]["action"] == "NO_BOM"
    assert any(orphan["code"] in warning for warning in body["warnings"])
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "PROD", subject="prod-away", unit_ids=[other["unit_id"]])
    assert away.get(MRP, params={"unit_id": w["unit"]["unit_id"]}).status_code == 403
    assert Fresh(make_client, "HR").get(MRP, params={"unit_id": w["unit"]["unit_id"]}
                                        ).status_code == 403


# ------------------------------------------------------------------ late suppliers
def test_overdue_supplies_are_listed_by_vendor_with_a_reminder_to_send(make_client, api_database):
    w = supplied(make_client, api_database, due_in=-4, accept="100")  # all of it arrived
    short = world(make_client, qty="200", price="20")
    receive(make_client, short, "50")
    sql(api_database, "update erp.po_schedule set due_date = current_date - 6 where po_line_id "
        "= %s returning 1", short["po"]["lines"][0]["po_line_id"])
    got = Fresh(make_client, "PURCHASE").get("/api/v1/procurement/late-supplies")
    assert got.status_code == 200, got.text
    found = {v["vendor_id"]: v for v in got.json()}
    assert w["vendor"]["vendor_id"] not in found
    late = found[short["vendor"]["vendor_id"]]
    (line,) = late["lines"]
    assert Decimal(line["pending_qty"]) == 150 and line["days_late"] == 6
    assert line["po_no"] in late["draft_message"] and "150" in late["draft_message"]
    assert short["item"]["code"] in late["draft_message"]
    calm = Fresh(make_client, "PURCHASE").get(
        "/api/v1/procurement/late-supplies?min_days_late=10").json()
    assert short["vendor"]["vendor_id"] not in [v["vendor_id"] for v in calm]
    assert Fresh(make_client, "HR").get("/api/v1/procurement/late-supplies").status_code == 403


# ------------------------------------------------------------------ vendor rating
def supplied(make_client, api_database, price="50", due_in=10, accept="90"):
    w = world(make_client, qty="100", price=price)
    receive(make_client, w, "100", accept=accept)
    sql(api_database, "update erp.po_schedule set due_date = current_date + %s where po_line_id "
        "= %s returning 1", due_in, w["po"]["lines"][0]["po_line_id"])
    return w


def rating(make_client, w, **query):
    got = Fresh(make_client, "PURCHASE").get(RATING, params={
        "unit_id": w["unit"]["unit_id"], **query})
    assert got.status_code == 200, got.text
    return {r["vendor_id"]: r for r in got.json()}


def test_quality_delivery_and_price_make_one_weighted_score(make_client, api_database):
    w = supplied(make_client, api_database, due_in=10, accept="90")  # on time, 10% rejected
    mine = rating(make_client, w)[w["vendor"]["vendor_id"]]
    assert Decimal(mine["quality_score"]) == 90 and Decimal(mine["delivery_score"]) == 100
    assert Decimal(mine["price_score"]) == 100  # nobody sold it cheaper
    assert Decimal(mine["score"]) == Decimal("96.00")  # 40:40:20
    with Rules(make_client, ratingQualityWeight=100, ratingDeliveryWeight=0, ratingPriceWeight=0):
        only = rating(make_client, w)[w["vendor"]["vendor_id"]]
        assert Decimal(only["score"]) == 90


def test_late_goods_and_overdue_balances_lower_delivery(make_client, api_database):
    w = supplied(make_client, api_database, due_in=-3, accept="100")  # arrived after the due date
    assert Decimal(rating(make_client, w)[w["vendor"]["vendor_id"]]["delivery_score"]) == 0
    with Rules(make_client, ratingGraceDays=5):
        assert Decimal(rating(make_client, w)[w["vendor"]["vendor_id"]]["delivery_score"]) == 100
    short = world(make_client, qty="200", price="20")
    receive(make_client, short, "100")
    sql(api_database, "update erp.po_schedule set due_date = current_date where po_line_id = %s "
        "returning 1", short["po"]["lines"][0]["po_line_id"])
    assert Decimal(rating(make_client, short)[short["vendor"]["vendor_id"]]["delivery_score"]
                   ) == 100  # not overdue until the due date has passed
    sql(api_database, "update erp.po_schedule set due_date = current_date - 1 where po_line_id = "
        "%s returning 1", short["po"]["lines"][0]["po_line_id"])
    assert Decimal(rating(make_client, short)[short["vendor"]["vendor_id"]]["delivery_score"]) == 0


def test_a_dearer_vendor_scores_lower_on_price_and_missing_data_is_not_scored(
        make_client, api_database):
    w = supplied(make_client, api_database, price="50", accept="100")
    (dear,) = make_vendors(make_client, 1)
    po = Fresh(make_client, "PURCHASE").post(PO, json={
        "unit_id": w["unit"]["unit_id"], "vendor_id": dear["vendor_id"],
        "lines": [{"item_id": w["item"]["item_id"], "ordered_qty": "10", "unit_price": "80",
                   "tax_code_id": w["po"]["lines"][0]["tax_code_id"],
                   "due_date": (TODAY + timedelta(days=9)).isoformat()}]}).json()
    assert "po_id" in po, po
    sent = Fresh(make_client, "PURCHASE").post(f"{PO}/{po['po_id']}/submit").json()
    assert sent.get("status") == "OPEN", sent
    found = rating(make_client, w)
    theirs = found[dear["vendor_id"]]
    assert Decimal(theirs["price_score"]) == Decimal("62.50")  # 50 / 80
    assert theirs["quality_score"] is None and theirs["delivery_score"] is None
    assert Decimal(theirs["score"]) == Decimal("62.50")  # only what is known is weighed
    assert list(found)[0] == w["vendor"]["vendor_id"]  # best first


def test_the_rating_shows_msme_money_overdue_and_respects_roles_and_plants(
        make_client, api_database):
    w = supplied(make_client, api_database)
    mine = rating(make_client, w)[w["vendor"]["vendor_id"]]
    assert mine["msme_flag"] is False and Decimal(mine["msme_overdue_amount"]) == 0
    assert Fresh(make_client, "HR").get(RATING).status_code == 403
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "PURCHASE", subject=f"buyer-{uuid4().hex[:6]}",
                 unit_ids=[other["unit_id"]])
    assert w["vendor"]["vendor_id"] not in [r["vendor_id"] for r in away.get(RATING).json()]
