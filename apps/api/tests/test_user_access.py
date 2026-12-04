"""A person's access beyond their role (FR-ADM-02), suspension, and who gets in by default."""

from uuid import uuid4

import pytest
from fastapi import HTTPException

from heyyerp_api.admin import auth_service

from .test_admin_users import account
from .test_notifications import sql

pytestmark = pytest.mark.usefixtures("api_database")
U = "/api/v1/admin/users"


@pytest.fixture
def auth_calls(monkeypatch, api_database):
    """Stands in for the auth service, and records what it was asked."""
    class Calls(list):
        def __init__(self) -> None:
            super().__init__()
            self.state: dict = {"mail": True, "fail": set(), "invited": set()}

    calls = Calls()
    state = calls.state

    async def call(path, body):
        calls.append(path)
        if any(path.endswith(tail) for tail in state["fail"]):
            raise HTTPException(503, "Authentication service unavailable")
        if path == "/users":
            email = body["email"].lower()
            if not sql(api_database, 'select 1 from auth."user" where email = %s', email):
                uid = f"auth-{uuid4().hex[:10]}"
                sql(api_database, 'insert into auth."user"(id, name, email, "emailVerified") '
                    "values (%s, %s, %s, false)", uid, body["name"], email)
                sql(api_database, 'insert into auth.member(id, "organizationId", "userId", role) '
                    "values (%s, 'org-1', %s, 'member')", f"m-{uid}", uid)
            if not state["mail"]:
                return {"email_sent": False, "email_error": "No mail service is set up"}
            return {"email_sent": True}
        if path == "/users/activation":
            return {"activated": [i for i in body["ids"] if i not in state["invited"]]}
        if path.endswith("/reset-password"):
            return {"sent": state["mail"]}
        return {}

    monkeypatch.setitem(auth_service.override, "call", call)
    return calls


def person(make_client, api_database, role="STORES"):
    uid, mail = account(api_database)
    made = make_client("ADMIN").post(U, json={"email": mail, "role_code": role, "all_plants": True})
    assert made.status_code == 201, made.text
    return uid, made.json()["user_id"]


def me(make_client, uid):
    return make_client("STORES", subject=uid, provision=False).get("/api/v1/me").json()


def test_a_person_who_signs_up_alone_has_no_access_until_an_administrator_decides(
        make_client, api_database):
    # No membership of the company: refused outright.
    uid, _ = account(api_database, member=False)
    outsider = make_client("STORES", subject=uid, provision=False)
    assert outsider.get("/api/v1/me").status_code == 403
    assert outsider.get("/api/v1/parties/vendors").status_code == 403
    # A member of the company with no ERP profile yet: still nothing.
    uid, _ = account(api_database)
    waiting = make_client("STORES", subject=uid, provision=False)
    refused = waiting.get("/api/v1/me")
    assert refused.status_code == 403 and "No ERP profile" in refused.json()["detail"]
    assert waiting.get("/api/v1/parties/vendors").status_code == 403


def test_access_starts_as_the_roles_and_can_be_topped_up_and_trimmed(make_client, api_database):
    uid, user_id = person(make_client, api_database)
    start = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    assert start["role"] == "STORES" and start["editable"] is True
    assert start["permissions"] == start["role_permissions"] and start["extra_permissions"] == []
    assert "grn.post" in start["permissions"] and "vendor.manage" not in start["permissions"]
    assert "finance" not in start["modules"]

    wanted = [p for p in start["permissions"] if p != "grn.post"] + ["vendor.manage"]
    saved = make_client("ADMIN").put(f"{U}/{user_id}/access", json={
        "permissions": wanted, "modules": start["modules"] + ["finance"]})
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert body["extra_permissions"] == ["vendor.manage"]
    assert body["removed_permissions"] == ["grn.post"]
    assert body["extra_modules"] == ["finance"] and body["removed_modules"] == []
    assert body["role"] == "STORES"  # the role itself is untouched
    # Applies on the person's very next request.
    now = me(make_client, uid)
    assert "vendor.manage" in now["permissions"] and "grn.post" not in now["permissions"]
    assert "inv.issue" in now["permissions"]  # the rest of the role stays
    assert make_client("STORES", subject=uid, provision=False).get(
        "/api/v1/parties/vendors").status_code == 200
    # Ticking everything back to the role's defaults clears the differences.
    reset = make_client("ADMIN").put(f"{U}/{user_id}/access", json={
        "permissions": start["role_permissions"], "modules": start["role_modules"]}).json()
    assert reset["extra_permissions"] == reset["removed_permissions"] == []
    assert "vendor.manage" not in me(make_client, uid)["permissions"]


def test_extra_access_is_checked_and_never_reaches_administration(make_client, api_database):
    _, user_id = person(make_client, api_database)
    start = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    put = lambda **b: make_client("ADMIN").put(  # noqa: E731
        f"{U}/{user_id}/access",
        json={"permissions": start["permissions"], "modules": start["modules"], **b})
    assert put(permissions=start["permissions"] + ["admin"]).status_code == 422
    assert put(permissions=start["permissions"] + ["approval.override"]).status_code == 422
    assert put(modules=start["modules"] + ["admin"]).status_code == 422
    assert put(permissions=start["permissions"] + ["wizardry"]).status_code == 422
    assert put(modules=start["modules"] + ["nowhere"]).status_code == 422
    assert make_client("STORES").put(
        f"{U}/{user_id}/access", json={"permissions": [], "modules": []}).status_code == 403
    assert make_client("ADMIN").get(f"{U}/{uuid4()}/access").status_code == 404


def test_a_role_that_may_open_administration_keeps_it_when_ticks_are_saved(
        make_client, api_database):
    _, user_id = person(make_client, api_database, role="PLANT_HEAD")
    start = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    assert "admin" in start["modules"]
    saved = make_client("ADMIN").put(f"{U}/{user_id}/access", json={
        "permissions": start["permissions"], "modules": start["modules"]})
    assert saved.status_code == 200 and saved.json()["extra_modules"] == []


def test_the_administrators_own_access_cannot_be_changed(make_client, api_database):
    _, user_id = person(make_client, api_database, role="ADMIN")
    got = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    assert got["editable"] is False
    refused = make_client("ADMIN").put(f"{U}/{user_id}/access", json={
        "permissions": [], "modules": []})
    assert refused.status_code == 409


def test_extra_access_follows_the_person_through_a_role_change(make_client, api_database):
    uid, user_id = person(make_client, api_database)
    start = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    make_client("ADMIN").put(f"{U}/{user_id}/access", json={
        "permissions": start["permissions"] + ["vendor.manage"], "modules": start["modules"]})
    changed = make_client("ADMIN").patch(f"{U}/{user_id}", json={"role_code": "PURCHASE"})
    assert changed.status_code == 200
    after = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    assert after["role"] == "PURCHASE" and "vendor.manage" in after["permissions"]
    assert me(make_client, uid)["role"] == "PURCHASE"


def test_an_invitation_can_carry_the_access_and_says_whether_the_mail_left(
        make_client, api_database, auth_calls):
    mail = f"{uuid4().hex[:8]}@vrub.example"
    role = make_client("ADMIN").get("/api/v1/admin/roles").json()
    stores = next(r for r in role if r["code"] == "STORES")
    sent = make_client("ADMIN").post(f"{U}/invite", json={
        "email": mail, "display_name": "Invited Person", "role_code": "STORES",
        "all_plants": True, "permissions": stores["permissions"] + ["vendor.manage"],
        "modules": stores["modules"]})
    assert sent.status_code == 201, sent.text
    assert sent.json()["email_sent"] is True and sent.json()["email_note"] is None
    access = make_client("ADMIN").get(f"{U}/{sent.json()['user_id']}/access").json()
    assert access["extra_permissions"] == ["vendor.manage"]
    # Only one of the two lists: refused before anything is made.
    only = make_client("ADMIN").post(f"{U}/invite", json={
        "email": f"{uuid4().hex[:8]}@vrub.example", "display_name": "X", "role_code": "STORES",
        "all_plants": True, "permissions": []})
    assert only.status_code == 422
    # The mail service is down: the person is made, and the answer says so.
    auth_calls.state["mail"] = False
    down = make_client("ADMIN").post(f"{U}/invite", json={
        "email": f"{uuid4().hex[:8]}@vrub.example", "display_name": "Second Person",
        "role_code": "STORES", "all_plants": True})
    assert down.status_code == 201
    assert down.json()["email_sent"] is False and "mail" in down.json()["email_note"].lower()
    sending = make_client("ADMIN").post(f"{U}/{down.json()['user_id']}/reset-password")
    assert sending.json() == {"sent": False}
    auth_calls.state["mail"] = True
    assert make_client("ADMIN").post(
        f"{U}/{down.json()['user_id']}/reset-password").json() == {"sent": True}


def test_a_suspended_person_has_no_access_and_gets_everything_back_when_restored(
        make_client, api_database, auth_calls):
    uid, user_id = person(make_client, api_database)
    start = make_client("ADMIN").get(f"{U}/{user_id}/access").json()
    make_client("ADMIN").put(f"{U}/{user_id}/access", json={
        "permissions": start["permissions"] + ["vendor.manage"], "modules": start["modules"]})
    subject = sql(api_database, "select auth_subject from erp.app_user where user_id = %s",
                  user_id)[0][0]
    auth_calls.clear()
    off = make_client("ADMIN").post(f"{U}/{user_id}/suspend")
    assert off.status_code == 200 and off.json()["status"] == "DEACTIVATED"
    assert f"/users/{subject}/suspend" in auth_calls
    for path in ("/api/v1/me", "/api/v1/parties/vendors"):
        refused = make_client("STORES", subject=uid, provision=False).get(path)
        assert refused.status_code == 403 and "deactivated" in refused.json()["detail"]
    auth_calls.clear()
    on = make_client("ADMIN").post(f"{U}/{user_id}/unsuspend")
    assert on.status_code == 200 and on.json()["status"] == "ACTIVE"
    assert auth_calls[0] == f"/users/{subject}/unsuspend"
    back = me(make_client, uid)
    assert "vendor.manage" in back["permissions"] and back["role"] == "STORES"


def test_restoring_fails_loudly_if_the_sign_in_block_cannot_be_lifted(
        make_client, api_database, auth_calls):
    uid, user_id = person(make_client, api_database)
    assert make_client("ADMIN").post(f"{U}/{user_id}/suspend").status_code == 200
    auth_calls.state["fail"] = {"/unsuspend"}
    failed = make_client("ADMIN").post(f"{U}/{user_id}/unsuspend")
    assert failed.status_code == 503
    assert make_client("ADMIN").get(f"{U}/{user_id}").json()["status"] == "DEACTIVATED"
    assert make_client("STORES", subject=uid, provision=False).get(
        "/api/v1/me").status_code == 403


def test_the_last_administrator_cannot_be_suspended(make_client, api_database, auth_calls):
    me_admin = make_client("ADMIN").get("/api/v1/me").json()
    own = sql(api_database, "select user_id from erp.app_user where auth_subject = %s",
              me_admin["user_id"] if "user_id" in me_admin else "u-ADMIN")
    assert make_client("ADMIN").post(f"{U}/{own[0][0]}/suspend").status_code == 409


def test_a_person_shows_as_invited_until_they_have_set_up_their_sign_in(
        make_client, api_database, auth_calls):
    uid, user_id = person(make_client, api_database)
    auth_calls.state["invited"] = {uid}  # invited, has not opened the e-mail
    listed = make_client("ADMIN").get(U).json()["items"]
    assert next(r for r in listed if r["user_id"] == user_id)["invited"] is True
    assert make_client("ADMIN").get(f"{U}/{user_id}").json()["invited"] is True
    auth_calls.state["invited"] = set()  # set a password
    listed = make_client("ADMIN").get(U).json()["items"]
    assert next(r for r in listed if r["user_id"] == user_id)["invited"] is False
    assert make_client("ADMIN").get(f"{U}/{user_id}").json()["invited"] is False
    # The sign-in service cannot be asked: the list still works and nobody is guessed to be waiting.
    auth_calls.state["invited"] = {uid}
    auth_calls.state["fail"] = {"/activation"}
    answer = make_client("ADMIN").get(U)
    assert answer.status_code == 200
    assert all(r["invited"] is False for r in answer.json()["items"])
