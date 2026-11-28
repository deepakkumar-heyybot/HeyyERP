"""Code 39 lot, batch and finished-goods labels, and scanning to issue and count
(BRD FR-INV-09, FR-MFG-03, FR-SAL-05)."""

import io

import pytest
from pypdf import PdfReader

from .test_compound_batches import Fresh, make_compound, stocked, weigh
from .test_costing import Rules
from .test_dispatch_invoice import create, fg_lot, sales_world
from .test_inventory_issue import receive, set_lot
from .test_inventory_receipt import INV, code, world

pytestmark = pytest.mark.usefixtures("api_database")
LABELS = "/api/v1/labels"
SCAN = f"{INV}/scan"


def label(make_client, kind, ref, fmt="zpl", role="STORES", **query):
    return Fresh(make_client, role).get(f"{LABELS}/{kind}/{ref}", params={"format": fmt, **query})


def pdf_text(response):
    reader = PdfReader(io.BytesIO(response.content))
    return len(reader.pages), " ".join(page.extract_text() for page in reader.pages), reader


def scan(make_client, text, role="STORES", **query):
    got = Fresh(make_client, role).get(SCAN, params={"code": text, **query})
    assert got.status_code == 200, got.text
    return got.json()


def two_lots(make_client, api_database):
    """Two lots of one item; the first expires sooner, so FEFO takes it first."""
    w = world(make_client, qty="300")
    soon = receive(make_client, w, "100")
    later = receive(make_client, w, "100")
    set_lot(api_database, soon["lot_id"], expiry_at="2031-01-01")
    set_lot(api_database, later["lot_id"], expiry_at="2032-01-01")
    return w, soon, later


def test_a_received_lot_prints_a_code39_label_for_a_zebra_printer(make_client, api_database):
    w, soon, _ = two_lots(make_client, api_database)
    got = label(make_client, "lot", soon["lot_id"], copies=3)
    assert got.status_code == 200 and "attachment" in got.headers["content-disposition"]
    zpl = got.text
    assert zpl.startswith("^XA") and zpl.rstrip().endswith("^XZ")
    assert "^B3N" in zpl and f"^FD{soon['lot_no'].upper()}^FS" in zpl  # Code 39 of the lot number
    assert "^PQ3" in zpl and "^PW799" in zpl  # three copies, 100 mm at 203 dpi
    for piece in (w["item"]["code"], "Natural rubber", "100", "01-01-2031"):
        assert piece in zpl, piece
    with Rules(make_client, labelWidthMm=75, labelDpi=300):
        assert "^PW886" in label(make_client, "lot", soon["lot_id"]).text


def test_the_same_label_comes_as_a_pdf_of_the_label_size(make_client, api_database):
    w, soon, _ = two_lots(make_client, api_database)
    got = label(make_client, "lot", soon["lot_id"], "pdf", copies=2)
    assert got.status_code == 200 and got.headers["content-type"] == "application/pdf"
    pages, text, reader = pdf_text(got)
    assert pages == 2 and soon["lot_no"] in text and w["item"]["code"] in text
    box = reader.pages[0].mediabox
    assert round(float(box.width) * 25.4 / 72) == 100
    assert round(float(box.height) * 25.4 / 72) == 50


def test_label_text_cannot_inject_printer_commands(make_client, api_database):
    w = world(make_client)
    line = receive(make_client, w, "10")
    Fresh(make_client, "ADMIN").patch(f"/api/v1/product/items/{w['item']['item_id']}",
                                      json={"name": "Rubber ^XZ ~JA end"})
    zpl = label(make_client, "lot", line["lot_id"]).text
    assert zpl.count("^XZ") == 1 and "~" not in zpl


def test_a_batch_label_says_from_when_and_until_when_it_may_be_used(make_client, api_database):
    w = stocked(make_client)
    compound = make_compound(make_client, w)
    batch = weigh(make_client, w, compound, "100").json()
    waiting = label(make_client, "batch", batch["batch_id"], role="PROD").text
    assert batch["batch_no"] in waiting and compound["code"] in waiting
    assert "24 h after mixing" in waiting and "120 h after mixing" in waiting
    for step in ("start-mixing", "mixed"):
        Fresh(make_client, "PROD").post(f"/api/v1/manufacturing/batches/{batch['batch_id']}/{step}")
    mixed = label(make_client, "batch", batch["batch_id"], role="PROD").text
    assert "USABLE FROM" in mixed and "USE BEFORE" in mixed and "after mixing" not in mixed


def test_a_dispatch_prints_one_finished_goods_label_per_lot_shipped(make_client, api_database):
    w = sales_world(make_client, api_database)
    first = fg_lot(api_database, w, w["store"], "30", days_old=9)
    second = fg_lot(api_database, w, w["store"], "80", days_old=1)
    made = create(make_client, w, "50")
    assert made.status_code == 201, made.text
    got = label(make_client, "dispatch", made.json()["dispatch_id"], "pdf", role="SALES")
    pages, text, _ = pdf_text(got)
    assert pages == 2 and first["lot_no"] in text and second["lot_no"] in text
    assert made.json()["dispatch_no"] in text and w["item"]["code"] in text


def test_labels_follow_the_role_the_plant_and_the_limits(make_client, api_database):
    w, soon, _ = two_lots(make_client, api_database)
    assert label(make_client, "lot", soon["lot_id"], role="HR").status_code == 403
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "STORES", subject="stores-away", unit_ids=[other["unit_id"]])
    assert away.get(f"{LABELS}/lot/{soon['lot_id']}").status_code == 404
    assert label(make_client, "lot", w["unit"]["unit_id"]).status_code == 404
    assert label(make_client, "lot", soon["lot_id"], copies=500).status_code == 422
    assert label(make_client, "pallet", soon["lot_id"]).status_code == 422


def test_a_scan_finds_the_lot_in_the_users_plants(make_client, api_database):
    w, soon, _ = two_lots(make_client, api_database)
    (found,) = scan(make_client, f"  {soon['lot_no'].lower()} ")  # a scanner adds noise
    assert found["kind"] == "LOT" and found["id"] == soon["lot_id"]
    assert found["item_code"] == w["item"]["code"] and float(found["available"]) == 100
    assert found["store_id"] == w["store"]["store_id"]
    assert scan(make_client, "NOTHING-1") == []
    assert scan(make_client, soon["lot_no"], store_id=w["unit"]["unit_id"]) == []
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Away"}).json()
    away = Fresh(make_client, "STORES", subject="stores-away", unit_ids=[other["unit_id"]])
    assert away.get(SCAN, params={"code": soon["lot_no"]}).json() == []
    assert Fresh(make_client, "HR").get(SCAN, params={"code": soon["lot_no"]}).status_code == 403


def test_a_scan_also_finds_a_compound_batch(make_client, api_database):
    w = stocked(make_client)
    batch = weigh(make_client, w, make_compound(make_client, w), "100").json()
    kinds = {m["kind"]: m for m in scan(make_client, batch["batch_no"])}
    assert kinds["BATCH"]["id"] == batch["batch_id"]


def issue(make_client, w, *lines):
    return Fresh(make_client, "STORES").post(f"{INV}/issues", json={
        "store_id": w["store"]["store_id"], "purpose": "Scanned at the store",
        "lines": [{"item_id": w["item"]["item_id"], "lot_id": lot["lot_id"], "quantity": q}
                  for lot, q in lines]})


def test_a_scanned_lot_is_issued_but_not_out_of_expiry_order(make_client, api_database):
    w, soon, later = two_lots(make_client, api_database)
    jumped = issue(make_client, w, (later, "10"))
    assert jumped.status_code == 409 and soon["lot_no"] in jumped.json()["detail"]
    took = issue(make_client, w, (soon, "40"))
    assert took.status_code == 201, took.text
    assert [(ln["lot_no"], float(ln["quantity"])) for ln in took.json()["lines"]] == [
        (soon["lot_no"], 40)]
    both = issue(make_client, w, (later, "5"), (soon, "60"))  # in any order: the sooner one first
    assert both.status_code == 201, both.text
    more = issue(make_client, w, (later, "1000"))
    assert more.status_code == 409 and "95" in more.json()["detail"]
    assert issue(make_client, w, (later, "1"), (later, "1")).status_code == 422


def test_the_company_may_let_the_storekeeper_choose_the_lot(make_client, api_database):
    w, _, later = two_lots(make_client, api_database)
    with Rules(make_client, scanIssueOrder="ANY"):
        assert issue(make_client, w, (later, "10")).status_code == 201
    set_lot(api_database, later["lot_id"], status="BLOCKED")
    with Rules(make_client, scanIssueOrder="ANY"):
        held = issue(make_client, w, (later, "1"))
        assert held.status_code == 409 and "blocked" in held.json()["detail"].lower()


def test_a_count_is_entered_by_scanning_the_label(make_client, api_database):
    w, soon, later = two_lots(make_client, api_database)
    started = Fresh(make_client, "STORES").post(f"{INV}/counts",
                                                json={"store_id": w["store"]["store_id"]})
    assert started.status_code == 201, started.text
    url = f"{INV}/counts/{started.json()['count_id']}/scan"
    done = Fresh(make_client, "STORES").post(url, json={"code": soon["lot_no"].lower(),
                                                        "counted_qty": "98"})
    assert done.status_code == 200, done.text
    counted = {ln["lot_no"]: ln["counted_qty"] for ln in done.json()["lines"]}
    assert float(counted[soon["lot_no"]]) == 98 and counted[later["lot_no"]] is None
    unknown = Fresh(make_client, "STORES").post(url, json={"code": "NOPE", "counted_qty": "1"})
    assert unknown.status_code == 404
    assert Fresh(make_client, "SALES").post(url, json={"code": soon["lot_no"], "counted_qty": "1"}
                                            ).status_code == 403
