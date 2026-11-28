"""Customer schedules sent to the sales mailbox become previews waiting for a person
(BRD FR-SAL-04)."""

from datetime import timedelta
from email.message import EmailMessage
from uuid import uuid4

import pytest

from heyyerp_api.sales import mailbox

from .test_compound_batches import Fresh
from .test_notifications import run_jobs, sql
from .test_sales_orders import TODAY, S, order, setup_sales

pytestmark = pytest.mark.usefixtures("api_database")
BOX = f"{S}/mailbox"


class FakeBox:
    def __init__(self):
        self.messages, self.fail, self.reads = [], None, 0

    def fetch(self, since):
        self.reads += 1
        if self.fail:
            raise self.fail
        return list(self.messages)


@pytest.fixture
def box(monkeypatch):
    fake = FakeBox()
    monkeypatch.setitem(mailbox.override, "mailbox", fake)
    return fake


def customer_world(make_client):
    w = setup_sales(make_client)
    w["po"] = "PO-" + uuid4().hex[:8]
    made = order(make_client, w, customer_po_no=w["po"])
    assert made.status_code == 201, made.text
    w["sender"] = f"planning-{uuid4().hex[:6]}@customer.example"
    done = Fresh(make_client, "SALES").put(f"{BOX}/senders", json={
        "address": f"  {w['sender'].upper()} ", "customer_id": w["customer"]["customer_id"]})
    assert done.status_code == 200, done.text
    return w


def csv_for(w, qty="25"):
    due = (TODAY + timedelta(days=12)).isoformat()
    return f"po,part number,delivery date,qty\n{w['po']},CP-1,{due},{qty}\n"


def mail(sender, subject="Schedule", attachment=None, name="schedule.csv", body="See attached",
         message_id=None):
    message = EmailMessage()
    message["From"] = f"Planning Team <{sender}>"
    message["To"] = "sales@company.example"
    message["Subject"] = subject
    message["Message-ID"] = message_id or f"<{uuid4().hex}@customer.example>"
    message.set_content(body)
    if attachment is not None:
        message.add_attachment(attachment.encode(), maintype="application",
                               subtype="octet-stream", filename=name)
    return message.as_bytes()


def check(make_client):
    done = Fresh(make_client, "SALES").post(f"{BOX}/check")
    assert done.status_code == 200, done.text
    return done.json()


def seen(make_client, w):
    got = Fresh(make_client, "SALES").get(f"{BOX}/messages?limit=200").json()["items"]
    return [m for m in got if m["sender"] == w["sender"]]


def test_a_mailed_attachment_waits_as_a_preview_and_is_read_once(make_client, api_database, box):
    w = customer_world(make_client)
    box.messages = [mail(w["sender"], attachment=csv_for(w))]
    assert check(make_client)["previews"] == 1
    assert check(make_client)["previews"] == 0  # the same message again changes nothing
    (message,) = seen(make_client, w)
    assert message["outcome"] == "PREVIEW" and message["import_id"]
    preview = Fresh(make_client, "SALES").get(
        f"{S}/schedule-imports/{message['import_id']}").json()
    assert preview["status"] == "PREVIEW" and preview["source_type"] == "EMAIL"
    assert preview["rows_ok"] == 1, [r["error"] for r in preview["rows"]]
    assert sql(api_database, "select count(*) from erp.so_schedule where import_id = %s",
               message["import_id"])[0][0] == 0  # nothing changes until a person applies it
    inbox = Fresh(make_client, "SALES").get("/api/v1/notifications").json()
    assert any(w["customer"]["name"] in (n["body"] or "") for n in inbox)


def test_a_schedule_pasted_in_the_text_is_read_when_there_is_no_file(make_client, box):
    w = customer_world(make_client)
    box.messages = [mail(w["sender"], body=csv_for(w, "10"))]
    assert check(make_client)["previews"] == 1
    assert seen(make_client, w)[0]["outcome"] == "PREVIEW"


def test_unknown_senders_are_left_alone_and_unreadable_mail_is_listed(make_client, box):
    w = customer_world(make_client)
    stranger = f"someone-{uuid4().hex[:6]}@elsewhere.example"
    box.messages = [mail(stranger, attachment=csv_for(w)),
                    mail(w["sender"], attachment="not,a\nschedule,at all\n"),
                    mail(w["sender"], body="Hello, see you on Monday."),
                    mail(w["sender"], attachment="x" * 6_000_000)]
    got = check(make_client)
    assert got["previews"] == 0 and got["unreadable"] == 3 and got["ignored"] == 1
    mine = seen(make_client, w)
    assert {m["outcome"] for m in mine} == {"UNREADABLE"} and all(m["error"] for m in mine)
    listed = Fresh(make_client, "SALES").get(f"{BOX}/messages?limit=200").json()["items"]
    assert stranger not in [m["sender"] for m in listed]  # mail from strangers is not stored


def test_the_job_reads_the_mailbox_and_a_broken_mailbox_breaks_nothing(make_client, box):
    w = customer_world(make_client)
    box.messages = [mail(w["sender"], attachment=csv_for(w))]
    assert run_jobs(make_client)["mail_previews"] == 1
    box.fail = OSError("connection refused")
    assert run_jobs(make_client)["mail_errors"] == 1
    failed = Fresh(make_client, "SALES").post(f"{BOX}/check")
    assert failed.status_code == 502 and "connection refused" not in failed.text


def test_without_a_mailbox_it_says_so_and_only_sales_manages_it(make_client, monkeypatch):
    monkeypatch.delitem(mailbox.override, "mailbox", raising=False)
    assert Fresh(make_client, "SALES").post(f"{BOX}/check").status_code == 503
    assert run_jobs(make_client)["mail_previews"] == 0
    w = customer_world(make_client)
    for role in ("PURCHASE", "HR", "OPERATOR"):
        assert Fresh(make_client, role).put(f"{BOX}/senders", json={
            "address": "a@b.example", "customer_id": w["customer"]["customer_id"]}
        ).status_code == 403, role
    assert Fresh(make_client, "SALES").put(f"{BOX}/senders", json={
        "address": "not-an-address", "customer_id": w["customer"]["customer_id"]}
    ).status_code == 422
    listed = Fresh(make_client, "SALES").get(f"{BOX}/senders").json()
    assert w["sender"] in [s["address"] for s in listed]
    gone = Fresh(make_client, "SALES").delete(f"{BOX}/senders?address={w['sender']}")
    assert gone.status_code == 204
    assert w["sender"] not in [s["address"] for s in Fresh(make_client, "SALES").get(
        f"{BOX}/senders").json()]
