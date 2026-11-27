"""Approvals stay inside the plant (FR-ADM-04): see, decide, be told, link and stand in."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from heyyerp_api.notify import senders

from .test_compound_batches import Fresh
from .test_costing import Rules
from .test_kaizen import KZ, idea, kaizen_world, person
from .test_notifications import Fake, quiet_queue, run_jobs, sql  # noqa: F401

pytestmark = pytest.mark.usefixtures("api_database")
A = "/api/v1/approvals"
D = f"{A}/delegations"


def scoped(make_client, api_database, role, unit_id):
    """A new user of the role who sees one plant only; returns (client, user_id)."""
    subject = f"scope-{uuid4().hex[:10]}"
    kw = {"subject": subject, "unit_ids": [unit_id]}
    Fresh(make_client, role, **kw).get("/api/v1/me")
    user_id = sql(api_database, "select user_id from erp.app_user where auth_subject = %s",
                  subject)[0][0]
    return Fresh(make_client, role, **kw), str(user_id)


def two_plants(make_client, api_database, title="Plant test"):
    """A kaizen of plant A waiting for the PROD role, and a second, unrelated plant B."""
    w = kaizen_world(make_client, api_database)
    other = kaizen_world(make_client, api_database)["unit"]["unit_id"]
    made = person(make_client, api_database, w).post(KZ, json=idea(title=f"{title} {uuid4().hex[:6]}"))
    assert made.status_code == 201, made.text
    return w["unit"]["unit_id"], other, made.json()


def listed(client, approval_id, scope="mine"):
    page = client.get(f"{A}?scope={scope}&limit=200").json()
    return any(i["approval_id"] == approval_id for i in page["items"])


def approve(client, approval_id):
    return client.post(f"{A}/{approval_id}/decide", json={"decision": "APPROVE"})


def window():
    now = datetime.now(UTC)
    return {"valid_from": (now - timedelta(hours=1)).isoformat(),
            "valid_to": (now + timedelta(days=2)).isoformat()}


def test_an_approver_of_another_plant_cannot_see_or_decide(make_client, api_database):
    here, there, k = two_plants(make_client, api_database)
    outsider, _ = scoped(make_client, api_database, "PROD", there)
    assert not listed(outsider, k["approval_id"])
    assert outsider.get(f"{A}/{k['approval_id']}").status_code == 404
    assert approve(outsider, k["approval_id"]).status_code == 404
    assert outsider.get(f"{A}/count").json()["pending"] == 0
    insider, _ = scoped(make_client, api_database, "PROD", here)
    assert listed(insider, k["approval_id"])
    assert insider.get(f"{A}/{k['approval_id']}").status_code == 200
    assert approve(insider, k["approval_id"]).status_code == 200


def test_all_pending_is_cut_to_the_viewers_plants(make_client, api_database):
    here, there, k = two_plants(make_client, api_database)
    outsider, _ = scoped(make_client, api_database, "PLANT_HEAD", there)
    assert not listed(outsider, k["approval_id"], "all")
    assert outsider.get(f"{A}/{k['approval_id']}").status_code == 404
    insider, _ = scoped(make_client, api_database, "PLANT_HEAD", here)
    assert listed(insider, k["approval_id"], "all")
    assert listed(Fresh(make_client, "PLANT_HEAD"), k["approval_id"], "all")  # all plants


def test_only_the_plants_approvers_are_told_and_given_a_link(
        make_client, api_database, monkeypatch):
    monkeypatch.setitem(senders.override, "EMAIL", Fake())
    w = kaizen_world(make_client, api_database)
    other = kaizen_world(make_client, api_database)["unit"]["unit_id"]
    insider, inside_id = scoped(make_client, api_database, "PROD", w["unit"]["unit_id"])
    outsider, outside_id = scoped(make_client, api_database, "PROD", other)
    # Fresh() writes a user's scope on every call, so keep both as they are while the job runs.
    with Rules(make_client, approvalByLink=True, approvalLinkMaxAmount="100000"):
        k = person(make_client, api_database, w).post(
            KZ, json=idea(title=f"Told {uuid4().hex[:6]}")).json()
        run_jobs(make_client)

    def told(user_id):
        return sql(api_database, "select count(*) from erp.notification where reference_id = %s "
                   "and recipient_user_id = %s", k["approval_id"], user_id)[0][0]

    def linked(user_id):
        return sql(api_database, "select count(*) from erp.approval_link where approval_id = %s "
                   "and user_id = %s", k["approval_id"], user_id)[0][0]

    assert told(inside_id) >= 1 and linked(inside_id) == 1
    assert told(outside_id) == 0 and linked(outside_id) == 0


def test_a_delegation_never_widens_the_plants(make_client, api_database):
    here, there, k = two_plants(make_client, api_database)
    boss_here, _ = scoped(make_client, api_database, "PROD", here)
    boss_there, _ = scoped(make_client, api_database, "PROD", there)
    qa_here, qa_here_id = scoped(make_client, api_database, "QA", here)
    qa_there, qa_there_id = scoped(make_client, api_database, "QA", there)
    # A stand-in who does not see the plant gets nothing from an approver who does.
    assert boss_here.post(D, json={"to_user_id": qa_there_id, **window()}).status_code == 201
    assert not listed(qa_there, k["approval_id"])
    assert approve(qa_there, k["approval_id"]).status_code == 404
    # Nor does a stand-in of the plant get it from an approver of another plant.
    assert boss_there.post(D, json={"to_user_id": qa_here_id, **window()}).status_code == 201
    assert not listed(qa_here, k["approval_id"])
    assert approve(qa_here, k["approval_id"]).status_code == 403
    # Both of the plant: it works.
    assert boss_here.post(D, json={"to_user_id": qa_here_id, **window()}).status_code == 201
    assert listed(qa_here, k["approval_id"])
    assert approve(qa_here, k["approval_id"]).status_code == 200


def test_an_old_approval_with_no_plant_on_file_is_for_all_plant_users_only(
        make_client, api_database):
    here, _, k = two_plants(make_client, api_database)
    sql(api_database, "update erp.approval_instance set route_snapshot = route_snapshot - "
        "'unit_id' where approval_id = %s", k["approval_id"])
    insider, _ = scoped(make_client, api_database, "PROD", here)
    assert not listed(insider, k["approval_id"])
    assert approve(insider, k["approval_id"]).status_code == 404
    assert listed(Fresh(make_client, "PROD"), k["approval_id"])


def test_a_company_wide_document_is_open_to_the_role_in_any_plant(make_client, api_database):
    _, there, k = two_plants(make_client, api_database)
    sql(api_database, "update erp.approval_instance set route_snapshot = jsonb_set("
        "route_snapshot, '{unit_id}', 'null') where approval_id = %s", k["approval_id"])
    anywhere, _ = scoped(make_client, api_database, "PROD", there)
    assert listed(anywhere, k["approval_id"]) and approve(anywhere, k["approval_id"]).status_code == 200
