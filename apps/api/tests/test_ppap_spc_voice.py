"""PPAP document tracking, SPC charts (BRD FR-QA-06) and production entry by voice (FR-MFG-12)."""

import base64
from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest

from heyyerp_api.manufacturing.voice import numbers, parse_entry
from heyyerp_api.quality.spc import analyse

from .test_compound_batches import Fresh, M
from .test_inventory_receipt import code
from .test_sales_orders import setup_sales
from .test_shop_floor import machine, shop, work_order

pytestmark = pytest.mark.usefixtures("api_database")
PPAP = "/api/v1/quality/ppap"
SPC = "/api/v1/quality/spc"
VOICE = f"{M}/shift-entries/voice"


# ------------------------------------------------------------------ SPC arithmetic
def test_xbar_and_r_limits_match_the_textbook_constants():
    groups = [[10, 12, 11, 13, 14], [11, 11, 12, 13, 13], [12, 14, 13, 13, 13]]
    got = analyse(groups, lsl=8, usl=18)
    # means 12, 12, 13 -> 12.3333; ranges 4, 2, 2 -> 2.6667; n = 5: A2 .577, D4 2.114, d2 2.326
    assert got["chart"] == "XBAR_R"
    assert got["centre"] == pytest.approx(12.3333, abs=1e-3)
    assert got["spread_centre"] == pytest.approx(2.6667, abs=1e-3)
    assert got["ucl"] == pytest.approx(12.3333 + 0.577 * 2.6667, abs=1e-3)
    assert got["lcl"] == pytest.approx(12.3333 - 0.577 * 2.6667, abs=1e-3)
    assert got["spread_ucl"] == pytest.approx(2.114 * 2.6667, abs=1e-3)
    assert got["spread_lcl"] == 0
    sigma = 2.6667 / 2.326
    assert got["cp"] == pytest.approx(10 / (6 * sigma), abs=1e-2)
    # the nearer limit decides: the lower side (1.26) is worse than the upper (1.65)
    assert got["cpk"] == pytest.approx((12.3333 - 8) / (3 * sigma), abs=1e-2)
    assert got["pp"] is not None and got["ppk"] <= got["pp"]


def test_single_readings_use_the_moving_range():
    got = analyse([[10], [12], [11], [13]])
    # mean 11.5; moving ranges 2, 1, 2 -> 1.6667; limits mean +/- 2.66 MR, sigma MR / 1.128
    assert got["chart"] == "I_MR"
    assert got["ucl"] == pytest.approx(11.5 + 2.66 * 1.6667, abs=1e-3)
    assert got["spread_ucl"] == pytest.approx(3.267 * 1.6667, abs=1e-3)
    assert got["cp"] is None and got["cpk"] is None  # no specification limits


def test_one_sided_limits_and_signals():
    steady = [[10.0, 10.2], [10.1, 9.9]] * 4
    only_upper = analyse(steady, usl=11)
    assert only_upper["cp"] is None and only_upper["cpk"] > 0
    jumped = analyse(steady + [[13.0, 13.1]])
    assert any(s["rule"] == "BEYOND_LIMITS" and s["point"] == 9 for s in jumped["signals"])
    run = analyse([[10, 10.4]] * 7 + [[9, 9.4]] * 7)
    assert {"RUN_OF_SEVEN"} <= {s["rule"] for s in run["signals"]}
    rising = analyse([[v, v + 0.4] for v in (1, 2, 3, 4, 5, 6, 7)])
    assert "TREND_OF_SEVEN" in {s["rule"] for s in rising["signals"]}
    flat = analyse([[5, 5], [5, 5]], lsl=4, usl=6)
    assert flat["cp"] is None  # no variation: capability cannot be worked out


def spc_world(make_client, size=3, **extra):
    admin = Fresh(make_client, "ADMIN")
    w = {"unit": admin.post("/api/v1/org/units", json={"code": code(), "name": "P"}).json()}
    sales = setup_sales(make_client)
    made = Fresh(make_client, "QA").post(f"{SPC}/characteristics", json={
        "unit_id": w["unit"]["unit_id"], "item_id": sales["item"]["item_id"],
        "name": "Outer diameter " + code()[:5], "uom": "mm", "lsl": "9", "usl": "11",
        "subgroup_size": size, **extra})
    assert made.status_code == 201, made.text
    w["char"] = made.json()
    return w


def test_readings_are_recorded_and_charted(make_client):
    w = spc_world(make_client)
    url = f"{SPC}/characteristics/{w['char']['characteristic_id']}"
    qa = Fresh(make_client, "QA")
    empty = qa.get(f"{url}/chart").json()
    assert empty["subgroups"] == [] and empty["analysis"] is None
    for values in (["10.0", "10.1", "9.9"], ["10.2", "10.0", "10.1"]):
        done = Fresh(make_client, "QA").post(f"{url}/readings", json={"values": values})
        assert done.status_code == 201, done.text
    assert Fresh(make_client, "QA").post(f"{url}/readings", json={"values": ["10"]}
                                         ).status_code == 422  # three readings a subgroup
    chart = Fresh(make_client, "QA").get(f"{url}/chart").json()
    assert len(chart["subgroups"]) == 2 and chart["analysis"]["chart"] == "XBAR_R"
    assert "25" in chart["note"]  # limits from few subgroups are provisional
    first = chart["subgroups"][0]["subgroup_id"]
    assert Fresh(make_client, "QA").post(f"{SPC}/readings/{first}/exclude", json={
        "reason": "Gauge was not zeroed"}).status_code == 200
    assert len(Fresh(make_client, "QA").get(f"{url}/chart").json()["subgroups"]) == 1


def test_spc_is_checked_scoped_and_for_quality(make_client):
    w = spc_world(make_client, size=1)
    assert Fresh(make_client, "SALES").post(f"{SPC}/characteristics", json={}).status_code in (
        403, 422)
    url = f"{SPC}/characteristics/{w['char']['characteristic_id']}"
    assert Fresh(make_client, "SALES").post(f"{url}/readings", json={"values": ["1"]}
                                            ).status_code == 403
    bad = Fresh(make_client, "QA").post(f"{SPC}/characteristics", json={
        **{k: w["char"][k] for k in ("unit_id", "item_id")}, "name": "X2", "uom": "mm",
        "lsl": "11", "usl": "9", "subgroup_size": 1})
    assert bad.status_code == 422
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "QA", subject="qa-away", unit_ids=[other["unit_id"]])
    assert away.get(f"{url}/chart").status_code == 404


# ------------------------------------------------------------------ PPAP
def ppap_world(make_client, **extra):
    w = setup_sales(make_client)
    made = Fresh(make_client, "QA").post(PPAP, json={
        "customer_id": w["customer"]["customer_id"], "item_id": w["item"]["item_id"],
        "level": 3, "revision": "A", "reason": "New part", **extra})
    assert made.status_code == 201, made.text
    w["ppap"] = made.json()
    w["url"] = f"{PPAP}/{made.json()['ppap_id']}"
    return w


def mark(make_client, w, number, status="READY", note=None):
    return Fresh(make_client, "QA").post(f"{w['url']}/elements/{number}", json={
        "status": status, "note": note})


def test_a_ppap_lists_the_eighteen_elements_and_is_submitted_when_all_are_settled(make_client):
    w = ppap_world(make_client, due_date=(date.today() - timedelta(days=1)).isoformat())
    elements = w["ppap"]["elements"]
    assert len(elements) == 18 and elements[0]["name"] == "Design records"
    assert elements[17]["name"] == "Part submission warrant (PSW)"
    assert w["ppap"]["status"] == "OPEN" and w["ppap"]["overdue"] is True
    early = Fresh(make_client, "QA").post(f"{w['url']}/submit")
    assert early.status_code == 409 and "18" in early.json()["detail"]
    for number in range(1, 18):
        assert mark(make_client, w, number).status_code == 200
    assert mark(make_client, w, 18, "NOT_APPLICABLE").status_code == 422  # a reason is needed
    assert mark(make_client, w, 18, "NOT_APPLICABLE", "no").status_code == 422
    psw = Fresh(make_client, "QA").post(f"{w['url']}/submit")
    assert psw.status_code == 409 and "warrant" in psw.json()["detail"].lower()
    assert mark(make_client, w, 18).json()["ready"] == 18
    sent = Fresh(make_client, "QA").post(f"{w['url']}/submit")
    assert sent.status_code == 200 and sent.json()["status"] == "SUBMITTED"
    assert mark(make_client, w, 1, "PENDING").status_code == 409  # frozen once sent


def test_the_customers_answer_is_recorded_and_a_rejection_reopens_it(make_client):
    w = ppap_world(make_client)
    answer = lambda body: Fresh(make_client, "QA").post(f"{w['url']}/decision", json=body)  # noqa: E731
    assert answer({"decision": "APPROVED"}).status_code == 409  # not submitted
    for number in range(1, 19):
        mark(make_client, w, number)
    Fresh(make_client, "QA").post(f"{w['url']}/submit")
    assert answer({"decision": "REJECTED"}).status_code == 422  # say why
    back = answer({"decision": "REJECTED", "remarks": "Cpk below 1.67"})
    assert back.json()["status"] == "REJECTED"
    assert mark(make_client, w, 11, "PENDING").status_code == 200
    mark(make_client, w, 11)
    Fresh(make_client, "QA").post(f"{w['url']}/submit")
    done = answer({"decision": "APPROVED"})
    assert done.json()["status"] == "APPROVED" and done.json()["decided_on"]
    assert mark(make_client, w, 1, "PENDING").status_code == 409


def test_one_ppap_for_a_part_revision_with_documents_attached(make_client):
    w = ppap_world(make_client)
    again = Fresh(make_client, "QA").post(PPAP, json={
        "customer_id": w["customer"]["customer_id"], "item_id": w["item"]["item_id"],
        "level": 3, "revision": "a", "reason": "Twice"})
    assert again.status_code == 409
    element = w["ppap"]["elements"][6]["element_id"]
    pdf = base64.b64encode(b"%PDF-1.4 control plan").decode()
    put = Fresh(make_client, "QA").post("/api/v1/attachments", json={
        "entity_type": "ppap_element", "entity_id": element, "file_name": "control-plan.pdf",
        "content_type": "application/pdf", "content_base64": pdf})
    assert put.status_code == 201, put.text
    shown = Fresh(make_client, "QA").get(w["url"]).json()
    assert shown["elements"][6]["files"] == 1
    assert Fresh(make_client, "SALES").post("/api/v1/attachments", json={
        "entity_type": "ppap_element", "entity_id": element, "file_name": "x.pdf",
        "content_type": "application/pdf", "content_base64": pdf}).status_code == 403
    listed = Fresh(make_client, "QA").get(
        f"{PPAP}?customer_id={w['customer']['customer_id']}").json()
    assert listed["total"] == 1
    assert Fresh(make_client, "HR").get(PPAP).status_code == 403
    assert Fresh(make_client, "SALES").post(f"{w['url']}/submit").status_code == 403
    assert Fresh(make_client, "QA").get(f"{PPAP}/{uuid4()}").status_code == 404


# ------------------------------------------------------------------ voice entry
def test_spoken_numbers_become_digits():
    assert numbers("good five hundred and fifty") == "good 550"
    assert numbers("one thousand two hundred pieces") == "1200 pieces"
    assert numbers("rejects twenty one flash and three burrs") == "rejects 21 flash and 3 burrs"
    assert numbers("order twenty six zero zero one two") == "order 26 0 0 1 2"
    assert numbers("press one") == "press 1"


def test_a_spoken_sentence_is_split_into_the_fields_of_a_shift_entry():
    got = parse_entry("Machine PR dash four, work order 26 0003, shift B, good five hundred, "
                      "rejects ten flash and five short fill, downtime thirty minutes change over "
                      "and one hour power cut yesterday")
    assert got["shift_code"] == "B" and got["good_qty"] == 500
    assert got["rejects"] == [{"reason": "flash", "quantity": 10},
                              {"reason": "short fill", "quantity": 5}]
    assert got["downtime"] == [{"reason": "change over", "minutes": 30},
                               {"reason": "power cut", "minutes": 60}]
    assert got["day_offset"] == -1
    assert "pr" in got["machine_said"] and "26" in got["order_said"]
    other = parse_entry("shift a 200 good pieces 4 rejected for flash")
    assert other["good_qty"] == 200 and other["rejects"] == [{"reason": "flash", "quantity": 4}]
    assert parse_entry("hello there")["good_qty"] is None


def test_voice_gives_a_draft_for_this_plant_and_saves_nothing(make_client, api_database):
    w = shop(make_client, api_database, compound_kg=None, inserts=None)
    wo = work_order(make_client, w, w["fg"], "500")
    mc = machine(make_client, w)
    spoken = (f"machine {mc['code']} work order {wo['work_order_no']} shift A good 120 "
              "rejects 3 flash downtime 15 minutes warm up")
    got = Fresh(make_client, "OPERATOR").post(VOICE, json={
        "unit_id": w["unit"]["unit_id"], "text": spoken})
    assert got.status_code == 200, got.text
    draft = got.json()
    assert draft["machine_id"] == mc["machine_id"]
    assert draft["work_order_id"] == wo["work_order_id"] and draft["missing"] == []
    assert Decimal(draft["good_qty"]) == 120 and draft["work_date"] == date.today().isoformat()
    assert Fresh(make_client, "PROD").get(
        f"{M}/shift-entries?work_order_id={wo['work_order_id']}").json()["total"] == 0
    # what the draft says can be entered as it is
    saved = Fresh(make_client, "OPERATOR").post(f"{M}/shift-entries", json={
        k: draft[k] for k in ("work_order_id", "machine_id", "work_date", "shift_code",
                              "good_qty", "rejects", "downtime")})
    assert saved.status_code == 201, saved.text
    vague = Fresh(make_client, "OPERATOR").post(VOICE, json={
        "unit_id": w["unit"]["unit_id"], "text": "good 50 on machine nobody"}).json()
    assert {"machine", "work order", "shift"} <= set(vague["missing"])
    assert vague["machine_id"] is None
    assert Fresh(make_client, "SALES").post(VOICE, json={
        "unit_id": w["unit"]["unit_id"], "text": "good 1"}).status_code == 403
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "OPERATOR", subject="op-away", unit_ids=[other["unit_id"]])
    assert away.post(VOICE, json={"unit_id": w["unit"]["unit_id"], "text": "good 1"}
                     ).status_code == 403
