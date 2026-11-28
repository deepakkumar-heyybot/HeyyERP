"""Adding people and resetting passwords, sealed PANs, and the browser protections (BRD 9.4)."""

import logging
from uuid import uuid4

import psycopg
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from heyyerp_api import observability
from heyyerp_api.admin import auth_service
from heyyerp_api.cli import encrypt_pans
from heyyerp_api.main import app

from .conftest import TENANT_A
from .test_admin_users import account
from .test_compound_batches import Fresh
from .test_notifications import sql

pytestmark = pytest.mark.usefixtures("api_database")
U = "/api/v1/admin/users"
V = "/api/v1/parties/vendors"


@pytest.fixture
def auth_calls(monkeypatch, api_database):
    """Stands in for the auth service: it makes the account the real one would make."""
    calls: list[tuple[str, dict]] = []

    async def call(path, body):
        calls.append((path, body))
        if path == "/users":
            email = body["email"].lower()
            if not sql(api_database, 'select 1 from auth."user" where email = %s', email):
                uid = f"auth-{uuid4().hex[:10]}"
                sql(api_database, 'insert into auth."user"(id, name, email, "emailVerified") '
                    "values (%s, %s, %s, false)", uid, body["name"], email)
                sql(api_database, 'insert into auth.member(id, "organizationId", "userId", role) '
                    "values (%s, 'org-1', %s, 'member')", f"m-{uid}", uid)
        return {}

    monkeypatch.setitem(auth_service.override, "call", call)
    return calls


def email() -> str:
    return f"{uuid4().hex[:8]}@vrub.example"


def invite(make_client, **extra):
    body = {"email": email(), "display_name": "New Hire", "role_code": "STORES",
            "all_plants": True, **extra}
    return Fresh(make_client, "ADMIN").post(f"{U}/invite", json=body), body


def test_the_admin_adds_a_person_in_one_step(make_client, auth_calls):
    made, body = invite(make_client)
    assert made.status_code == 201, made.text
    assert made.json()["role"] == "STORES" and made.json()["email"] == body["email"]
    assert auth_calls == [("/users", {"email": body["email"], "name": "New Hire"})]
    assert "password" not in str(auth_calls)  # nobody picks a password for them
    again, _ = invite(make_client, email=body["email"])
    assert again.status_code == 409  # they already have a profile


def test_nothing_is_created_for_a_bad_request_and_only_the_admin_may(make_client, auth_calls):
    assert invite(make_client, role_code="NOPE")[0].status_code == 422
    assert invite(make_client, all_plants=False, unit_ids=[str(uuid4())])[0].status_code == 422
    assert invite(make_client, display_name=None)[0].status_code == 422
    assert auth_calls == []
    for role in ("PLANT_HEAD", "MD", "HR"):
        refused = Fresh(make_client, role).post(f"{U}/invite", json={
            "email": email(), "display_name": "x y", "role_code": "STORES", "all_plants": True})
        assert refused.status_code == 403, role
    assert auth_calls == []


def test_password_reset_and_deactivation_reach_the_auth_service(
        make_client, api_database, auth_calls):
    made, _ = invite(make_client)
    user_id = made.json()["user_id"]
    subject = sql(api_database, "select auth_subject from erp.app_user where user_id = %s",
                  user_id)[0][0]
    auth_calls.clear()
    sent = Fresh(make_client, "ADMIN").post(f"{U}/{user_id}/reset-password")
    assert sent.status_code == 200 and sent.json() == {"sent": True}
    assert auth_calls == [(f"/users/{subject}/reset-password", {})]
    assert Fresh(make_client, "PLANT_HEAD").post(
        f"{U}/{user_id}/reset-password").status_code == 403
    assert Fresh(make_client, "ADMIN").post(f"{U}/{uuid4()}/reset-password").status_code == 404
    auth_calls.clear()
    off = Fresh(make_client, "ADMIN").patch(f"{U}/{user_id}", json={"status": "DEACTIVATED"})
    assert off.status_code == 200
    assert auth_calls == [(f"/users/{subject}/revoke-sessions", {})]
    audited = sql(api_database, "select details->>'sessions_ended' from erp.audit_log where "
                  "action = 'user.update' and entity_id = %s order by audit_id desc limit 1",
                  user_id)
    assert audited[0][0] == "true"


def test_deactivation_still_works_when_the_auth_service_is_away(
        make_client, api_database, monkeypatch):
    _, mail = account(api_database)
    admin = Fresh(make_client, "ADMIN")
    user_id = admin.post(U, json={"email": mail, "role_code": "STORES",
                                  "all_plants": True}).json()["user_id"]

    async def down(path, body):
        raise HTTPException(503, "Authentication service unavailable")

    monkeypatch.setitem(auth_service.override, "call", down)
    off = Fresh(make_client, "ADMIN").patch(f"{U}/{user_id}", json={"status": "DEACTIVATED"})
    assert off.status_code == 200 and off.json()["status"] == "DEACTIVATED"
    assert Fresh(make_client, "ADMIN").post(f"{U}/{user_id}/reset-password").status_code == 503


def test_without_the_shared_secret_accounts_cannot_be_managed(make_client):
    made, _ = invite(make_client)
    assert made.status_code == 503 and "AUTH_INTERNAL_TOKEN" in made.text


def pan() -> str:
    letters = uuid4().hex.translate(str.maketrans("0123456789", "ABCDEFGHIJ")).upper()
    return f"{letters[:5]}{uuid4().int % 10000:04d}{letters[5]}"


def test_a_vendor_pan_is_sealed_in_the_database_and_hidden_in_the_audit_log(
        make_client, api_database):
    number = pan()
    made = Fresh(make_client, "PURCHASE").post(V, json={
        "code": "P" + uuid4().hex[:6], "name": "Rubber Co", "pan": number})
    assert made.status_code == 201, made.text
    vendor_id = made.json()["vendor_id"]
    assert made.json()["pan"] == number  # the application still shows it
    stored = sql(api_database, "select pan from erp.vendor where vendor_id = %s", vendor_id)[0][0]
    assert stored.startswith("v1:") and number not in stored
    other = pan()
    changed = Fresh(make_client, "PURCHASE").patch(f"{V}/{vendor_id}", json={"pan": other})
    assert changed.status_code == 200 and changed.json()["pan"] == other
    untouched = Fresh(make_client, "PURCHASE").patch(f"{V}/{vendor_id}", json={"name": "Co 2"})
    assert untouched.json()["pan"] == other
    listed = Fresh(make_client, "PURCHASE").get(f"{V}?q=Co 2").json()["items"]
    assert [v["pan"] for v in listed if v["vendor_id"] == vendor_id] == [other]
    trail = str(sql(api_database, "select details from erp.audit_log where entity_id = %s",
                    vendor_id))
    assert number not in trail and other not in trail and other[-4:] in trail
    cleared = Fresh(make_client, "PURCHASE").patch(f"{V}/{vendor_id}", json={"pan": None})
    assert cleared.json()["pan"] is None


def test_pans_stored_earlier_still_read_and_the_command_seals_them(make_client, api_database):
    made = Fresh(make_client, "PURCHASE").post(V, json={
        "code": "O" + uuid4().hex[:6], "name": "Old Co"})
    vendor_id, number = made.json()["vendor_id"], pan()
    sql(api_database, "update erp.vendor set pan = %s where vendor_id = %s", number, vendor_id)
    assert Fresh(make_client, "PURCHASE").get(f"{V}/{vendor_id}").json()["pan"] == number
    with psycopg.connect(api_database["owner"]) as conn:
        assert encrypt_pans(conn, TENANT_A) >= 1
    with psycopg.connect(api_database["owner"]) as conn:
        assert encrypt_pans(conn, TENANT_A) == 0  # running it again changes nothing
    stored = sql(api_database, "select pan from erp.vendor where vendor_id = %s", vendor_id)[0][0]
    assert stored.startswith("v1:")
    assert Fresh(make_client, "PURCHASE").get(f"{V}/{vendor_id}").json()["pan"] == number


def test_a_change_from_another_website_is_refused():
    client = TestClient(app)
    path = "/api/v1/admin/users"
    evil = client.post(path, json={}, headers={"Origin": "https://evil.example"})
    assert evil.status_code == 403 and "another website" in evil.json()["detail"]
    assert client.post(path, json={}, headers={"Origin": "null"}).status_code == 403
    # Our own web application, the API's own docs page and programs get on to the sign-in check.
    for headers in ({"Origin": "http://localhost:5173"}, {"Origin": "http://testserver"}, {}):
        assert client.post(path, json={}, headers=headers).status_code == 401, headers
    # Reading is not a change.
    assert client.get("/api/v1/health/live",
                      headers={"Origin": "https://evil.example"}).status_code == 200


def test_responses_carry_a_content_security_policy_except_the_docs():
    client = TestClient(app)
    answer = client.get("/api/v1/health/live")
    assert answer.headers["content-security-policy"].startswith("default-src 'none'")
    assert "content-security-policy" not in client.get("/api/v1/docs").headers


def test_the_secret_in_an_approval_link_is_not_logged(caplog):
    small = FastAPI()
    observability.install(small)

    @small.get("/api/v1/public/approval-links/{token}")
    async def look(token: str) -> dict[str, str]:
        return {}

    with caplog.at_level(logging.INFO, logger="heyyerp.request"):
        TestClient(small).get("/api/v1/public/approval-links/very-secret-token-123")
    text = "\n".join(r.getMessage() for r in caplog.records if r.name == "heyyerp.request")
    assert "very-secret-token-123" not in text and "approval-links/***" in text
