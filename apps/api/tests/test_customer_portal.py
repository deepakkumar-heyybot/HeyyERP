"""The customer portal (BRD FR-SAL-10): a customer's own schedules, dispatches and invoices, and
nothing else of the company's."""

from uuid import uuid4

import pytest

from heyyerp_api import security
from heyyerp_api.admin import auth_service
from heyyerp_api.main import app

from .test_compound_batches import Fresh
from .test_dispatch_invoice import create, fg_lot, sales_world
from .test_notifications import sql
from .test_sales_orders import S

pytestmark = pytest.mark.usefixtures("api_database")
ADMIN = "/api/v1/admin/portal-users"
PORTAL = "/api/v1/portal"


@pytest.fixture
def auth_calls(monkeypatch):
    calls = []

    async def call(path, body):
        calls.append((path, body))
        if path == "/portal-users":
            return {"user_id": "portal-" + body["email"].split("@")[0], "created": True}
        return {"revoked": True}

    monkeypatch.setitem(auth_service.override, "call", call)
    return calls


def buyer(make_client, subject, verified=True, method="password"):
    """A client signed in at the auth service only: no company membership, no ERP user."""
    client = make_client("ADMIN")
    user = {"id": subject, "email": f"{subject}@buyer.example", "emailVerified": verified,
            "twoFactorEnabled": False}
    app.dependency_overrides[security.current_auth_session] = lambda: {
        "user": user, "session": {"method": method}}
    app.dependency_overrides[security.current_membership] = lambda: None
    return client


def shipped(make_client, api_database):
    """An order with a schedule, one shipped dispatch with its invoice and one draft dispatch."""
    w = sales_world(make_client, api_database)
    fg_lot(api_database, w, w["store"], "100")
    sent = create(make_client, w, "50")
    assert sent.status_code == 201, sent.text
    done = Fresh(make_client, "SALES").post(
        f"{S}/dispatches/{sent.json()['dispatch_id']}/dispatch", json={})
    assert done.status_code == 200, done.text
    invoice = Fresh(make_client, "SALES").post(
        f"{S}/dispatches/{sent.json()['dispatch_id']}/invoice")
    assert invoice.status_code == 201, invoice.text
    draft = create(make_client, w, "10")
    assert draft.status_code == 201, draft.text
    w.update(dispatch=sent.json(), invoice=invoice.json(), draft=draft.json())
    return w


def let_in(make_client, w):
    email = f"u{uuid4().hex[:10]}@buyer.example"
    made = Fresh(make_client, "ADMIN").post(ADMIN, json={
        "customer_id": w["customer"]["customer_id"], "email": email, "name": "Buyer Person"})
    assert made.status_code == 201, made.text
    w["portal_user"] = made.json()
    return "portal-" + email.split("@")[0]


def test_a_customer_sees_its_schedules_shipments_and_invoices_only(
        make_client, api_database, auth_calls):
    w, other = shipped(make_client, api_database), shipped(make_client, api_database)
    me = let_in(make_client, w)
    assert auth_calls[0][0] == "/portal-users"
    who = buyer(make_client, me).get(f"{PORTAL}/me")
    assert who.status_code == 200, who.text
    assert who.json()["customer_name"] == w["customer"]["name"]
    plan = buyer(make_client, me).get(f"{PORTAL}/schedules").json()
    assert {r["so_no"] for r in plan["items"]} == {w["so"]["so_no"]}
    assert sorted(float(r["pending_qty"]) for r in plan["items"]) == [10, 40]
    trucks = buyer(make_client, me).get(f"{PORTAL}/dispatches").json()["items"]
    assert [t["dispatch_no"] for t in trucks] == [w["dispatch"]["dispatch_no"]]  # no drafts
    assert float(trucks[0]["lines"][0]["quantity"]) == 50
    assert trucks[0]["lines"][0]["customer_part_no"] == "CP-1"
    bills = buyer(make_client, me).get(f"{PORTAL}/invoices").json()["items"]
    assert [b["invoice_no"] for b in bills] == [w["invoice"]["invoice_no"]]
    for page in (plan, {"items": trucks}, {"items": bills}):
        text = str(page).lower()
        assert "cost" not in text and "lot_no" not in text
        assert other["so"]["so_no"] not in str(page) or other["so"]["so_no"] == w["so"]["so_no"]
    pdf = buyer(make_client, me).get(f"{PORTAL}/invoices/{w['invoice']['invoice_id']}/pdf")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    theirs = buyer(make_client, me).get(
        f"{PORTAL}/invoices/{other['invoice']['invoice_id']}/pdf")
    assert theirs.status_code == 404
    logged = sql(api_database, "select actor_user_id, details->>'portal_user' from erp.audit_log "
                 "where action = 'portal.invoice_pdf' order by audit_id desc limit 1")
    assert logged[0][0] is None and logged[0][1] == w["portal_user"]["portal_user_id"]


def test_a_portal_login_opens_nothing_of_the_erp(make_client, api_database, auth_calls):
    w = shipped(make_client, api_database)
    me = let_in(make_client, w)
    for path in ("/api/v1/me", "/api/v1/product/items", "/api/v1/parties/customers",
                 "/api/v1/parties/vendors", "/api/v1/org/units", "/api/v1/approvals",
                 f"/api/v1/sales/invoices/{w['invoice']['invoice_id']}", "/api/v1/reports",
                 ADMIN):
        assert buyer(make_client, me).get(path).status_code == 403, path
    for method in ("post", "put", "patch", "delete"):  # the portal only reads
        got = getattr(buyer(make_client, me), method)(f"{PORTAL}/invoices")
        assert got.status_code == 405, method


def test_who_gets_through_the_portal_door(make_client, api_database, auth_calls):
    w = shipped(make_client, api_database)
    me = let_in(make_client, w)
    assert buyer(make_client, "somebody-else").get(f"{PORTAL}/me").status_code == 403
    assert buyer(make_client, me, verified=False).get(f"{PORTAL}/me").status_code == 403
    for method in ("pin", "otp"):  # a shop-floor session is not a customer's
        assert buyer(make_client, me, method=method).get(f"{PORTAL}/me").status_code == 403
    assert Fresh(make_client, "SALES").get(f"{PORTAL}/me").status_code == 403  # staff
    off = Fresh(make_client, "ADMIN").post(
        f"{ADMIN}/{w['portal_user']['portal_user_id']}/deactivate")
    assert off.status_code == 200 and off.json()["active"] is False
    assert auth_calls[-1][0] == f"/users/{me}/revoke-sessions"
    assert buyer(make_client, me).get(f"{PORTAL}/me").status_code == 403


def test_only_the_administrator_opens_the_portal_and_never_for_staff(
        make_client, api_database, auth_calls):
    w = shipped(make_client, api_database)
    body = {"customer_id": w["customer"]["customer_id"], "email": "x@buyer.example",
            "name": "X Person"}
    for role in ("SALES", "PLANT_HEAD", "MD"):
        assert Fresh(make_client, role).post(ADMIN, json=body).status_code == 403, role
    Fresh(make_client, "SALES").get("/api/v1/me")
    staff = Fresh(make_client, "ADMIN").post(ADMIN, json={**body, "email": "t@vrub.example"})
    assert staff.status_code == 409 and "staff" in staff.json()["detail"]
    first = let_in(make_client, w)
    again = Fresh(make_client, "ADMIN").post(ADMIN, json={
        **body, "email": f"{first.removeprefix('portal-')}@buyer.example"})
    assert again.status_code == 409
    listed = Fresh(make_client, "ADMIN").get(
        f"{ADMIN}?customer_id={w['customer']['customer_id']}").json()
    assert len(listed) == 1
