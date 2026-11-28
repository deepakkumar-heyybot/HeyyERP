"""A transfer between two GSTINs is invoiced with GST, goes to the returns and the books, and gets
its e-invoice and e-way bill through the GST provider (BRD FR-SAL-06, FR-INV-07)."""

from decimal import Decimal
from uuid import uuid4

import pytest

from .test_challans_scrap_interunit import inter_plant_transfer
from .test_compound_batches import Fresh
from .test_costing import Rules
from .test_finance_core import TODAY, F
from .test_gsp import KARNATAKA, MAHARASHTRA, gsp, gstin, sql  # noqa: F401 - gsp is a fixture
from .test_sales_orders import S

pytestmark = pytest.mark.usefixtures("api_database")
IU = f"{S}/inter-unit-invoices"
TRUCK = {"vehicle_no": "MH12AB1234", "distance_km": 120}


def world_of(make_client, api_database, buyer=KARNATAKA, address=True, charts=False):
    """A dispatched transfer of 30 units between two plants that have GSTINs."""
    w, plant2, moved = inter_plant_transfer(make_client, api_database, dispatch=False)
    w.update(plant2=plant2, transfer=moved, seller=gstin(MAHARASHTRA), buyer=gstin(buyer))
    for unit, number in ((w["unit"], w["seller"]), (plant2, w["buyer"])):
        sql(api_database, "update erp.unit set gstin = %s, state_code = %s where unit_id = %s",
            number, number[:2], unit["unit_id"])
        if address:
            done = Fresh(make_client, "ADMIN").put(
                f"/api/v1/org/units/{unit['unit_id']}/address",
                json={"address_line": "Plot 4, MIDC", "city": "Pune", "pincode": "411019"})
            assert done.status_code == 200, done.text
        if charts:
            seeded = Fresh(make_client, "ACCOUNTS").post(
                f"{F}/accounts/seed-default", json={"unit_id": unit["unit_id"]})
            assert seeded.status_code == 200, seeded.text
    sql(api_database, "update erp.item set hsn_code = '40012200' where item_id in (select "
        "item_id from erp.stock_transfer_line where transfer_id = %s)", moved["transfer_id"])
    sent = Fresh(make_client, "STORES").post(
        f"/api/v1/inventory/transfers/{moved['transfer_id']}/dispatch")
    assert sent.status_code == 200, sent.text
    w["tax"] = Fresh(make_client, "ADMIN").post("/api/v1/ref/tax-codes", json={
        "code": "T" + uuid4().hex[:8], "description": "GST 18%", "gst_rate": "18"}).json()
    return w


def raise_(make_client, w, **extra):
    return Fresh(make_client, "ACCOUNTS").post(
        IU, json={"transfer_id": w["transfer"]["transfer_id"], **extra})


def invoiced(make_client, w):
    made = raise_(make_client, w, tax_code_id=w["tax"]["tax_code_id"])
    assert made.status_code == 201, made.text
    return made.json()


def books(make_client, unit_id):
    got = Fresh(make_client, "ACCOUNTS").get(
        f"{F}/trial-balance", params={"unit_id": unit_id})
    assert got.status_code == 200, got.text
    return {r["code"]: Decimal(r["closing"]) for r in got.json()["rows"]}


def test_two_gstins_need_a_tax_code_and_the_invoice_carries_the_gst(make_client, api_database):
    w = world_of(make_client, api_database)
    bare = raise_(make_client, w)
    assert bare.status_code == 422 and "tax code" in bare.json()["detail"]
    assert raise_(make_client, w, tax_code_id=w["unit"]["unit_id"]).status_code == 422
    inv = invoiced(make_client, w)
    value = Decimal(inv["taxable_amount"])
    assert value > 0 and Decimal(inv["tax_amount"]) == (value * 18 / 100).quantize(Decimal("0.01"))
    (line,) = inv["lines"]
    assert Decimal(line["gst_rate"]) == 18 and Decimal(line["taxable_amount"]) == value


def test_each_item_may_have_its_own_rate(make_client, api_database):
    w = world_of(make_client, api_database)
    item = sql(api_database, "select item_id from erp.stock_transfer_line where transfer_id = %s",
               w["transfer"]["transfer_id"])[0][0]
    low = Fresh(make_client, "ADMIN").post("/api/v1/ref/tax-codes", json={
        "code": "T" + uuid4().hex[:8], "description": "GST 5%", "gst_rate": "5"}).json()
    made = raise_(make_client, w, tax_code_id=w["tax"]["tax_code_id"], item_tax_codes=[
        {"item_id": str(item), "tax_code_id": low["tax_code_id"]}])
    assert made.status_code == 201, made.text
    assert Decimal(made.json()["lines"][0]["gst_rate"]) == 5


def test_the_gst_is_booked_in_both_plants_and_a_cancelled_invoice_takes_it_back(
        make_client, api_database):
    w = world_of(make_client, api_database, charts=True)
    inv = invoiced(make_client, w)
    tax = Decimal(inv["tax_amount"])
    sender, receiver = (books(make_client, w["unit"]["unit_id"]),
                        books(make_client, w["plant2"]["unit_id"]))
    assert sender["2100"] == -tax and receiver["1300"] == tax  # output owed, input to claim
    cancelled = Fresh(make_client, "ACCOUNTS").post(
        f"{IU}/{inv['inter_unit_invoice_id']}/cancel")
    assert cancelled.status_code == 200, cancelled.text
    assert books(make_client, w["unit"]["unit_id"]).get("2100", 0) == 0
    assert books(make_client, w["plant2"]["unit_id"]).get("1300", 0) == 0


def test_the_invoice_is_outward_for_one_gstin_and_input_credit_for_the_other(
        make_client, api_database):
    w = world_of(make_client, api_database)
    inv = invoiced(make_client, w)

    def report(kind, unit):
        got = Fresh(make_client, "ACCOUNTS").post("/api/v1/gst/returns", json={
            "unit_id": unit["unit_id"], "month": TODAY.replace(day=1).isoformat(),
            "return_type": kind})
        assert got.status_code == 200, got.text
        return got.json()["payload"]

    out = report("GSTR1", w["unit"])
    (row,) = [i for i in out["b2b"] if i["invoice_no"] == inv["invoice_no"]]
    assert row["customer_gstin"] == w["buyer"] and Decimal(row["igst"]) == Decimal(
        inv["tax_amount"])
    credit = report("GSTR3B", w["plant2"])["input_credit"]
    assert Decimal(credit["igst"]) == Decimal(inv["tax_amount"])


def test_the_e_invoice_and_e_way_bill_go_through_the_provider(
        make_client, api_database, gsp):  # noqa: F811
    w = world_of(make_client, api_database)
    inv = invoiced(make_client, w)
    url = f"{IU}/{inv['inter_unit_invoice_id']}"
    acct = Fresh(make_client, "ACCOUNTS")
    assert acct.post(f"{url}/irn").status_code == 409  # e-invoicing is off
    with Rules(make_client, eInvoice="MANUAL"):
        assert Fresh(make_client, "STORES").post(f"{url}/irn").status_code == 403
        made = acct.post(f"{url}/irn")
        assert made.status_code == 200, made.text
        assert made.json()["irn_status"] == "GENERATED" and made.json()["irn"]
        assert acct.post(f"{url}/irn").status_code == 409
        sent = gsp.irn_requests[-1]
        assert sent["SellerDtls"]["Gstin"] == w["seller"]
        assert sent["BuyerDtls"]["Gstin"] == w["buyer"]
        assert sent["DocDtls"]["No"] == inv["invoice_no"]
        assert sent["ValDtls"]["IgstVal"] == float(inv["tax_amount"])
        assert sent["ItemList"][0]["HsnCd"] == "40012200"
        bill = acct.post(f"{url}/ewb", json=TRUCK)
        assert bill.status_code == 200 and bill.json()["ewb_no"], bill.text
        assert gsp.ewb_requests[-1]["toGstin"] == w["buyer"]
        moved = acct.post(f"{url}/ewb/vehicle", json={
            "vehicle_no": "MH14CD5678", "reason": "1", "remark": "Truck broke down"})
        assert moved.status_code == 200 and moved.json()["ewb_vehicle_no"] == "MH14CD5678"
        refused = acct.post(f"{url}/cancel")
        assert refused.status_code == 409  # the portal's documents come first
        got = acct.get(f"{url}/einvoice").json()
        assert got["irn_status"] == "GENERATED" and got["ewb_no"]
        stop = {"reason": "3", "remark": "Transfer called off"}
        assert acct.post(f"{url}/ewb/cancel", json=stop).status_code == 200
        assert acct.post(f"{url}/irn/cancel", json=stop).json()["irn_status"] == "CANCELLED"
    assert acct.post(f"{url}/cancel").status_code == 200


def test_missing_details_are_listed_and_the_failed_job_is_named(
        make_client, api_database, gsp):  # noqa: F811
    w = world_of(make_client, api_database, address=False)
    inv = invoiced(make_client, w)
    url = f"{IU}/{inv['inter_unit_invoice_id']}"
    with Rules(make_client, eInvoice="MANUAL"):
        got = Fresh(make_client, "ACCOUNTS").post(f"{url}/irn").json()
        assert got["irn_status"] == "FAILED" and "pincode" in got["gsp_error"]
        jobs = Fresh(make_client, "ADMIN").get("/api/v1/admin/gsp-jobs").json()
        assert inv["invoice_no"] in [j["invoice_no"] for j in jobs]
    assert gsp.irn_requests == []


def test_automatic_e_invoicing_queues_the_inter_unit_invoice(make_client, api_database, gsp):  # noqa: F811
    w = world_of(make_client, api_database)
    with Rules(make_client, eInvoice="AUTO"):
        inv = invoiced(make_client, w)
    jobs = sql(api_database, "select operation, status from erp.integration_job where "
               "reference_id = %s", inv["inter_unit_invoice_id"])
    assert jobs == [("IRN_GENERATE", "QUEUED")]
    sql(api_database, "delete from erp.integration_job where reference_id = %s",
        inv["inter_unit_invoice_id"])  # or the next test's worker would pick it up


def test_a_plant_without_a_gstin_needs_no_tax_and_gets_no_e_invoice(make_client, api_database):
    w = world_of(make_client, api_database)
    other = w["plant2"]["unit_id"]
    sql(api_database, "update erp.unit set gstin = null where unit_id = %s", other)
    made = raise_(make_client, w)
    assert made.status_code == 201 and Decimal(made.json()["tax_amount"]) == 0
    url = f"{IU}/{made.json()['inter_unit_invoice_id']}"
    with Rules(make_client, eInvoice="MANUAL"):
        refused = Fresh(make_client, "ACCOUNTS").post(f"{url}/irn")
        assert refused.status_code == 422 and "different GSTINs" in refused.json()["detail"]
        # the GSTIN entered later: the nil-tax invoice still must not reach the portal
        sql(api_database, "update erp.unit set gstin = %s where unit_id = %s", w["buyer"], other)
        late = Fresh(make_client, "ACCOUNTS").post(f"{url}/irn")
        assert late.status_code == 409 and "no GST" in late.json()["detail"]
        assert Fresh(make_client, "ACCOUNTS").post(f"{url}/ewb", json=TRUCK).status_code == 409
