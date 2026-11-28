"""A shop-floor PIN or a company-account session is never a second factor, and the administrator
registers the shop-floor terminals (BRD FR-ADM-06, FR-ADM-07, 9.4)."""

import pytest

from heyyerp_api.admin import auth_service
from heyyerp_api.config import get_settings

from .test_compound_batches import Fresh
from .test_notifications import sql

pytestmark = pytest.mark.usefixtures("api_database")
ITEMS = "/api/v1/product/items?limit=1"
TERMINALS = "/api/v1/admin/terminals"


@pytest.mark.parametrize("method", ["pin", "sso"])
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
