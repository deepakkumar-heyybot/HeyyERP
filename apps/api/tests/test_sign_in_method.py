"""A shop-floor PIN or a company-account session is never a second factor, and the administrator
registers the shop-floor terminals (BRD FR-ADM-06, FR-ADM-07, 9.4)."""

from uuid import uuid4

import pytest

from heyyerp_api.admin import auth_service
from heyyerp_api.config import get_settings

from .test_compound_batches import Fresh
from .test_notifications import sql

pytestmark = pytest.mark.usefixtures("api_database")
ITEMS = "/api/v1/product/items?limit=1"
TERMINALS = "/api/v1/admin/terminals"


@pytest.mark.parametrize("method", ["pin", "otp", "sso"])
@pytest.mark.parametrize("role", ["ADMIN", "MD", "ACCOUNTS"])
def test_a_role_with_a_second_factor_refuses_pin_and_sso_sessions(make_client, role, method):
    got = make_client(role, method=method).get(ITEMS)
    assert got.status_code == 403 and "password and the second factor" in got.json()["detail"]


def test_shop_floor_roles_work_with_a_pin_and_everyone_with_a_password(make_client):
    assert make_client("OPERATOR", two_factor=False, method="pin").get(ITEMS).status_code == 200
    assert make_client("STORES", two_factor=False, method="sso").get(ITEMS).status_code == 200
    assert make_client("ADMIN").get(ITEMS).status_code == 200


def test_sso_counts_as_the_second_factor_only_if_the_company_says_so(make_client, monkeypatch):
    monkeypatch.setenv("SSO_SATISFIES_MFA", "true")
    get_settings.cache_clear()
    assert make_client("ACCOUNTS", two_factor=False, method="sso").get(ITEMS).status_code == 200
    assert make_client("ACCOUNTS", method="pin").get(ITEMS).status_code == 403  # never a PIN


@pytest.fixture
def auth_calls(monkeypatch):
    calls = []

    async def call(path, body):
        calls.append((path, body))
        if path == "/terminals":
            return {"terminal_id": "t-1", "name": body["name"], "key": "k" * 32}
        if path == "/terminals/list":
            return {"terminals": [{"terminal_id": "t-1", "name": "Press shop", "active": True,
                                   "created_at": "2026-11-28T10:00:00Z"}]}
        return {"disabled": True}

    monkeypatch.setitem(auth_service.override, "call", call)
    return calls


def test_only_the_administrator_registers_and_disables_terminals(
        make_client, api_database, auth_calls):
    for role in ("PLANT_HEAD", "HR", "OPERATOR"):
        assert Fresh(make_client, role).post(TERMINALS, json={"name": "Press shop"}
                                             ).status_code == 403, role
    assert auth_calls == []
    made = Fresh(make_client, "ADMIN").post(TERMINALS, json={"name": "Press shop"})
    assert made.status_code == 201 and made.json()["key"] == "k" * 32, made.text
    listed = Fresh(make_client, "ADMIN").get(TERMINALS).json()
    assert listed[0]["name"] == "Press shop" and "key" not in listed[0]
    assert Fresh(make_client, "ADMIN").post(f"{TERMINALS}/t-1/disable").status_code == 200
    assert Fresh(make_client, "ADMIN").post(f"{TERMINALS}/..%2Fusers/disable").status_code in (
        404, 422)
    assert [c[0] for c in auth_calls] == ["/terminals", "/terminals/list", "/terminals/t-1/disable"]
    logged = sql(api_database, "select action, details::text from erp.audit_log where action like "
                 "'terminal.%%' order by audit_id desc limit 2")
    assert {r[0] for r in logged} == {"terminal.register", "terminal.disable"}
    assert all("k" * 32 not in r[1] for r in logged)  # the key is never written down


def test_the_administrator_adds_a_worker_without_email(make_client, api_database, monkeypatch):
    calls = []

    async def call(path, body):
        calls.append((path, body))
        return {"user_id": "phone-worker-" + body["phone"][-6:], "phone": "+91" + body["phone"]}

    monkeypatch.setitem(auth_service.override, "call", call)
    url = "/api/v1/admin/users/shop-floor"
    number = "9" + str(uuid4().int)[:9]
    body = {"display_name": "Press Operator", "phone": number, "role_code": "OPERATOR",
            "all_plants": True}
    for role in ("PLANT_HEAD", "HR", "OPERATOR"):
        assert Fresh(make_client, role).post(url, json=body).status_code == 403, role
    for boss in ("ADMIN", "MD", "ACCOUNTS"):
        refused = Fresh(make_client, "ADMIN").post(url, json={**body, "role_code": boss})
        assert refused.status_code == 422 and "second factor" in refused.json()["detail"], boss
    assert calls == []
    assert Fresh(make_client, "ADMIN").post(url, json={**body, "phone": "12345"}
                                            ).status_code == 422
    made = Fresh(make_client, "ADMIN").post(url, json=body)
    assert made.status_code == 201, made.text
    assert made.json()["email"] is None and made.json()["role"] == "OPERATOR"
    logged = sql(api_database, "select details::text from erp.audit_log where action = "
                 "'user.create' order by audit_id desc limit 1")[0][0]
    assert number not in logged and number[-4:] in logged
