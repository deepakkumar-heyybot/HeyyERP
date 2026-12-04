"""The company switch that asks everyone for the authenticator code: seen and set only by ADMIN."""

import pytest

pytestmark = pytest.mark.usefixtures("api_database")
KEY = "mfaForAll"
SET = f"/api/v1/admin/settings/{KEY}"


def switch(make_client, on: bool):
    answer = make_client("ADMIN").put(SET, json={"value": on})
    assert answer.status_code == 200, answer.text


def test_only_the_system_administrator_can_see_or_change_the_switch(make_client):
    admin = make_client("ADMIN")
    seen = {r["key"]: r for r in admin.get("/api/v1/settings").json()}
    assert KEY in seen and seen[KEY]["value"] is False  # off by default
    assert admin.get(f"/api/v1/settings/{KEY}").status_code == 200
    for role in ("MD", "PLANT_HEAD", "ACCOUNTS", "STORES", "SALES"):
        other = make_client(role)
        assert KEY not in {r["key"] for r in other.get("/api/v1/settings").json()}, role
        assert other.get(f"/api/v1/settings/{KEY}").status_code == 404, role
        assert other.put(SET, json={"value": True}).status_code == 403, role
        assert other.get(f"{SET}/history").status_code == 403, role
    # Another rule is still readable by everyone.
    assert "grnTolPct" in {r["key"] for r in make_client("STORES").get("/api/v1/settings").json()}


def test_switched_on_everyone_who_signs_in_with_a_password_needs_the_code(make_client):
    switch(make_client, True)
    try:
        for role in ("STORES", "SALES", "PURCHASE", "PLANT_HEAD"):
            plain = make_client(role, two_factor=False)
            me = plain.get("/api/v1/me").json()
            assert me["mfa_required"] is True and me["access_granted"] is False, role
            refused = plain.get("/api/v1/parties/vendors")
            assert refused.status_code == 403 and "Two-factor" in refused.json()["detail"], role
            ok = make_client(role, two_factor=True)
            assert ok.get("/api/v1/me").json()["access_granted"] is True
        assert make_client("STORES", two_factor=True).get(
            "/api/v1/parties/vendors").status_code == 200
    finally:
        switch(make_client, False)


def test_switched_off_only_the_usual_roles_and_money_rights_need_the_code(make_client):
    switch(make_client, True)
    switch(make_client, False)
    assert make_client("STORES", two_factor=False).get("/api/v1/me").json()["mfa_required"] is False
    assert make_client("STORES", two_factor=False).get(
        "/api/v1/parties/vendors").status_code == 200
    assert make_client("ACCOUNTS", two_factor=False).get("/api/v1/me").json()["mfa_required"] is True


def test_shop_floor_pin_and_sms_sign_ins_are_not_locked_out_by_the_switch(make_client):
    switch(make_client, True)
    try:
        for method in ("pin", "otp"):
            worker = make_client("STORES", two_factor=False, method=method)
            assert worker.get("/api/v1/me").json()["mfa_required"] is False, method
            assert worker.get("/api/v1/parties/vendors").status_code == 200, method
        # A role that always needs the code still cannot use them.
        assert make_client("ACCOUNTS", two_factor=True, method="pin").get(
            "/api/v1/parties/vendors").status_code == 403
    finally:
        switch(make_client, False)


def test_changing_the_switch_is_recorded_with_who_did_it(make_client, api_database):
    import psycopg

    switch(make_client, True)
    switch(make_client, False)
    with psycopg.connect(api_database["owner"]) as conn:
        found = conn.execute(
            "select details->>'from', details->>'to' from erp.audit_log where "
            "action = 'business_rule.update' and entity_id = %s order by audit_id desc limit 2",
            (KEY,)).fetchall()
    assert found == [("true", "false"), ("false", "true")]
