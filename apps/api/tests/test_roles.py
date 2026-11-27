"""Roles are data the administrator edits: clone, change, retire, and what can never be granted."""

from uuid import uuid4

import psycopg
import pytest

from heyyerp_api.rbac.seed import seed_roles

from .conftest import TENANT_A
from .test_admin_users import account
from .test_compound_batches import Fresh

pytestmark = pytest.mark.usefixtures("api_database")
R = "/api/v1/admin/roles"
U = "/api/v1/admin/users"


def new_code() -> str:
    return "T_" + uuid4().hex[:8].upper()


def admin(make_client):
    return Fresh(make_client, "ADMIN")


def role(make_client, code):
    return next(r for r in admin(make_client).get(R).json() if r["code"] == code)


def clone(make_client, source="STORES", **extra):
    made = admin(make_client).post(
        R, json={"code": new_code(), "name": "Test role", "clone_from": source, **extra})
    assert made.status_code == 201, made.text
    return made.json()


def person(make_client, api_database, role_code):
    """A new sign-in given this role; returns (client, user_id, subject)."""
    subject, email = account(api_database)
    made = admin(make_client).post(U, json={
        "email": email, "role_code": role_code, "all_plants": True})
    assert made.status_code == 201, made.text
    return (Fresh(make_client, role_code, subject=subject, provision=False),
            made.json()["user_id"], subject)


def test_the_admin_sees_what_can_be_granted(make_client):
    perms = {p["code"]: p for p in admin(make_client).get("/api/v1/admin/permissions").json()}
    assert perms["grn.post"]["grantable"] and perms["grn.post"]["description"]
    assert not perms["admin"]["grantable"] and not perms["approval.override"]["grantable"]
    modules = admin(make_client).get("/api/v1/admin/modules").json()
    assert "inventory" in modules and "admin" in modules
    for path in (R, "/api/v1/admin/permissions", "/api/v1/admin/modules"):
        for who in ("PLANT_HEAD", "MD", "STORES"):
            assert Fresh(make_client, who).get(path).status_code == 403, (who, path)


def test_a_cloned_role_starts_like_its_source_and_works_for_its_users(make_client, api_database):
    made = clone(make_client, "STORES")
    source = role(make_client, "STORES")
    assert made["permissions"] == source["permissions"] and made["modules"] == source["modules"]
    assert made["is_system"] is False and made["active"] and made["editable"]
    client, _, _ = person(make_client, api_database, made["code"])
    me = client.get("/api/v1/me").json()
    assert me["role"] == made["code"] and "grn.post" in me["permissions"]


def test_editing_a_role_changes_what_its_users_can_do_on_their_next_request(
        make_client, api_database):
    made = clone(make_client, "STORES")
    client, _, _ = person(make_client, api_database, made["code"])
    assert "grn.post" in client.get("/api/v1/me").json()["permissions"]
    changed = admin(make_client).patch(f"{R}/{made['role_id']}", json={
        "name": "Stores without GRN",
        "permissions": [p for p in made["permissions"] if p != "grn.post"],
        "modules": ["inventory", "home"]})
    assert changed.status_code == 200, changed.text
    assert changed.json()["name"] == "Stores without GRN"
    me = client.get("/api/v1/me").json()
    assert "grn.post" not in me["permissions"] and me["modules"] == ["home", "inventory"]
    refused = client.post("/api/v1/inventory/grns", json={
        "po_id": str(uuid4()), "supplier_dc_no": "X", "lines": []})
    assert refused.status_code == 403
    with psycopg.connect(api_database["owner"]) as conn:
        details = conn.execute(
            "select details from erp.audit_log where action = 'role.update' and entity_id = %s",
            (made["role_id"],)).fetchone()[0]
    assert "grn.post" in details["permissions_removed"]


def test_the_administrator_role_and_the_reserved_permissions_are_protected(make_client):
    top = role(make_client, "ADMIN")
    assert top["editable"] is False
    locked = admin(make_client).patch(f"{R}/{top['role_id']}", json={"permissions": ["admin"]})
    assert locked.status_code == 409
    made = clone(make_client, "PLANT_HEAD")
    for reserved in ("admin", "approval.override"):
        refused = admin(make_client).patch(f"{R}/{made['role_id']}", json={
            "permissions": [*made["permissions"], reserved]})
        assert refused.status_code == 422 and reserved in refused.text
        at_birth = admin(make_client).post(R, json={
            "code": new_code(), "name": "x role", "clone_from": "STORES",
            "permissions": [reserved]})
        assert at_birth.status_code == 422
    assert admin(make_client).post(R, json={
        "code": new_code(), "name": "x role", "clone_from": "ADMIN"}).status_code == 422
    md = clone(make_client, "MD")
    assert "admin" not in md["permissions"] and "approval.override" not in md["permissions"]


def test_bad_input_is_refused(make_client):
    made = clone(make_client)
    post = lambda **b: admin(make_client).post(R, json={  # noqa: E731
        "name": "A role", "clone_from": "STORES", **b}).status_code
    assert post(code=made["code"]) == 409
    assert post(code="bad code!") == 422
    assert post(code=new_code(), clone_from="NOPE") == 422
    url = f"{R}/{made['role_id']}"
    for body in ({"permissions": ["no.such"]}, {"modules": ["no-such"]}, {"name": ""}):
        assert admin(make_client).patch(url, json=body).status_code == 422, body
    assert admin(make_client).patch(f"{R}/{uuid4()}", json={"name": "ab"}).status_code == 404


def test_money_permissions_bring_the_second_factor_with_them(make_client, api_database):
    made = clone(make_client, "STORES")
    assert made["mfa_required"] is False
    _, _, subject = person(make_client, api_database, made["code"])
    me = lambda: make_client(  # noqa: E731
        made["code"], subject=subject, provision=False, two_factor=False
    ).get("/api/v1/me").json()
    assert me()["access_granted"] is True
    paying = admin(make_client).patch(f"{R}/{made['role_id']}", json={
        "permissions": [*made["permissions"], "fin.pay"]}).json()
    assert paying["mfa_required"] is True
    after = me()
    assert after["mfa_required"] is True and after["access_granted"] is False
    blocked = make_client(made["code"], subject=subject, provision=False,
                          two_factor=False).get("/api/v1/inventory/stock")
    assert blocked.status_code == 403 and "Two-factor" in blocked.text
    assert clone(make_client, "ACCOUNTS")["mfa_required"] is True
    for code, expected in (("ADMIN", True), ("MD", True), ("ACCOUNTS", True), ("PLANT_HEAD", False)):
        assert role(make_client, code)["mfa_required"] is expected, code


def test_a_role_in_use_cannot_be_retired_and_a_retired_one_cannot_be_given(
        make_client, api_database):
    made = clone(make_client)
    url = f"{R}/{made['role_id']}"
    _, user_id, _ = person(make_client, api_database, made["code"])
    busy = admin(make_client).patch(url, json={"active": False})
    assert busy.status_code == 409 and "user" in busy.text
    assert admin(make_client).patch(
        f"{U}/{user_id}", json={"status": "DEACTIVATED"}).status_code == 200
    unit = admin(make_client).post(
        "/api/v1/org/units", json={"code": new_code()[:10], "name": "Plant"}).json()
    dept = admin(make_client).post("/api/v1/org/departments", json={
        "unit_id": unit["unit_id"], "code": new_code()[:10], "name": "Dept",
        "head_role_code": made["code"]}).json()
    headed = admin(make_client).patch(url, json={"active": False})
    assert headed.status_code == 409 and "department" in headed.text
    assert admin(make_client).patch(f"/api/v1/org/departments/{dept['department_id']}",
                                    json={"head_role_code": "STORES"}).status_code == 200
    retired = admin(make_client).patch(url, json={"active": False})
    assert retired.status_code == 200 and retired.json()["active"] is False
    # Not to a new person, not to the person who comes back, not as a department head.
    _, email = account(api_database)
    assert admin(make_client).post(U, json={
        "email": email, "role_code": made["code"], "all_plants": True}).status_code == 422
    back = admin(make_client).patch(f"{U}/{user_id}", json={"status": "ACTIVE"})
    assert back.status_code == 422
    assert admin(make_client).patch(f"/api/v1/org/departments/{dept['department_id']}",
                                    json={"head_role_code": made["code"]}).status_code == 422
    stores = role(make_client, "STORES")
    assert admin(make_client).patch(
        f"{R}/{stores['role_id']}", json={"active": False}).status_code == 409


def test_seeding_again_does_not_undo_what_the_administrator_changed(make_client, api_database):
    maint = role(make_client, "MAINT")
    url = f"{R}/{maint['role_id']}"
    fewer = [p for p in maint["permissions"] if p != "indent.raise"]
    assert admin(make_client).patch(url, json={"permissions": fewer}).status_code == 200
    try:
        with psycopg.connect(api_database["owner"], autocommit=True) as conn:
            seed_roles(conn, TENANT_A)
        assert role(make_client, "MAINT")["permissions"] == fewer
    finally:  # other tests use the standard role
        admin(make_client).patch(url, json={"permissions": maint["permissions"]})
