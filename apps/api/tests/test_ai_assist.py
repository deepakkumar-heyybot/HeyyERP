"""The copilot and the document reader (FR-AI-01, FR-AI-02): off until the company allows them,
inside the caller's own rights, and never writing anything. The real SDK runs against a stand-in
for the network, so nothing leaves the machine."""

import base64
import json

import httpx2
import pytest

from heyyerp_api.ai import client as ai_client

from .test_compound_batches import Fresh
from .test_costing import Rules
from .test_inventory_receipt import code, world
from .test_notifications import sql

pytestmark = pytest.mark.usefixtures("api_database")
ASK = "/api/v1/ai/ask"
EXTRACT = "/api/v1/ai/extract"
PDF = base64.b64encode(b"%PDF-1.4 a test document").decode()


class FakeClaude:
    """Answers the SDK's requests from a script and keeps what was sent."""

    def __init__(self):
        self.script, self.requests = [], []

    def handler(self, request):
        self.requests.append({"url": str(request.url), "headers": dict(request.headers),
                              "body": json.loads(request.content)})
        reply = self.script.pop(0)
        if isinstance(reply, int):
            return httpx2.Response(reply, json={"type": "error", "error": {
                "type": "api_error", "message": "secret-internal-detail"}})
        content, stop = reply
        return httpx2.Response(200, json={
            "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-opus-5-5",
            "content": content, "stop_reason": stop, "stop_sequence": None,
            "usage": {"input_tokens": 10, "output_tokens": 10}})

    def says(self, text):
        self.script.append(([{"type": "text", "text": text}], "end_turn"))

    def calls(self, name, **arguments):
        self.script.append(([{"type": "tool_use", "id": f"tu_{len(self.script)}", "name": name,
                              "input": arguments}], "tool_use"))


@pytest.fixture
def claude(monkeypatch):
    fake = FakeClaude()
    monkeypatch.setitem(ai_client.override, "transport", httpx2.MockTransport(fake.handler))
    return fake


def ask(make_client, question="Which batches expire soon?", role="PLANT_HEAD", **kw):
    return Fresh(make_client, role, **kw).post(ASK, json={"question": question})


def test_nothing_is_sent_until_the_company_switches_the_assistant_on(make_client, claude):
    off = ask(make_client)
    assert off.status_code == 409 and "switched off" in off.json()["detail"]
    got = Fresh(make_client, "SALES").post(EXTRACT, json={
        "kind": "customer_po", "media_type": "application/pdf", "content_base64": PDF})
    assert got.status_code == 409
    assert claude.requests == []


def test_without_a_key_on_the_server_it_says_so(make_client, monkeypatch):
    monkeypatch.delitem(ai_client.override, "transport", raising=False)
    with Rules(make_client, aiAssistant=True):
        assert ask(make_client).status_code == 503


def test_the_copilot_reads_through_the_reports_the_caller_may_run(
        make_client, api_database, claude):
    w = world(make_client)
    claude.calls("run_report", report="stock_valuation",
                 filters=[{"name": "unit_id", "value": w["unit"]["unit_id"]}])
    claude.says("There is no stock in that plant yet.")
    with Rules(make_client, aiAssistant=True):
        got = ask(make_client, "What is the stock value? Mail me at boss@vrub.example, "
                  "9876543210, GSTIN 27AAPFU0939F1ZV")
    assert got.status_code == 200, got.text
    assert got.json()["answer"] == "There is no stock in that plant yet."
    assert got.json()["used"] == ["stock_valuation"]
    first, second = claude.requests
    assert first["body"]["model"] == "claude-opus-5-5"
    assert first["body"]["fallbacks"] == "default"
    assert "server-side-fallback-2026-07-01" in first["headers"]["anthropic-beta"]
    assert {t["name"] for t in first["body"]["tools"]} == {"run_report"}
    assert all(t["strict"] for t in first["body"]["tools"])
    assert "temperature" not in first["body"] and "thinking" not in first["body"]
    # the assistant's turn goes back unchanged, then one message with every result
    assert [m["role"] for m in second["body"]["messages"]] == ["user", "assistant", "user"]
    assert second["body"]["messages"][2]["content"][0]["type"] == "tool_result"
    logged = sql(api_database, "select details::text from erp.audit_log where action = "
                 "'ai.ask' order by audit_id desc limit 1")[0][0]
    assert "stock_valuation" in logged
    for secret in ("boss@vrub.example", "9876543210", "27AAPFU0939F1ZV"):
        assert secret not in logged


def test_a_report_outside_the_callers_modules_is_neither_offered_nor_run(make_client, claude):
    claude.calls("run_report", report="purchase_register", filters=[])
    claude.says("I cannot see purchase bills for you.")
    with Rules(make_client, aiAssistant=True):
        assert ask(make_client, role="PURCHASE").status_code == 200
    system = claude.requests[0]["body"]["system"]
    assert "purchase_register" not in system  # finance reports are not named to a buyer
    result = claude.requests[1]["body"]["messages"][2]["content"][0]
    assert result["is_error"] is True and "not available" in result["content"]


def test_bad_tool_input_refusals_loops_and_outages_are_handled(make_client, claude):
    with Rules(make_client, aiAssistant=True):
        claude.calls("run_report", report="stock_valuation",
                     filters=[{"name": "unit_id", "value": "'; drop table x"}])
        claude.says("That plant is not valid.")
        assert ask(make_client).status_code == 200
        assert claude.requests[-1]["body"]["messages"][2]["content"][0]["is_error"] is True
        claude.script.append(([], "refusal"))
        assert "cannot help" in ask(make_client).json()["answer"]
        for _ in range(8):
            claude.calls("run_report", report="stock_valuation", filters=[])
        stuck = ask(make_client)
        assert stuck.status_code == 200 and "narrower" in stuck.json()["answer"]
        claude.script.clear()
        claude.script.extend([500, 500, 500])
        down = ask(make_client)
        assert down.status_code == 502 and "secret-internal-detail" not in down.text


def test_who_may_ask_and_how_often(make_client, claude):
    with Rules(make_client, aiAssistant=True, aiDailyQuestions=1):
        assert ask(make_client, role="OPERATOR").status_code == 403
        claude.says("ok")
        who = "ai-head-" + code()
        assert ask(make_client, subject=who).status_code == 200
        limit = ask(make_client, subject=who)
        assert limit.status_code == 429 and "today" in limit.json()["detail"]


def bill_reply(**changes):
    data = {"supplier_name": "Acme Polymers", "supplier_gstin": "27AAPFU0939F1ZV",
            "document_number": "AP/77", "document_date": "2026-11-20", "po_number": None,
            "lines": [{"description": "NBR", "hsn_code": "4002", "quantity": 10,
                       "unit_price": 100, "amount": 1000}],
            "taxable_amount": 1000, "tax_amount": 180, "total_amount": 1180}
    return json.dumps({**data, **changes})


def extract(make_client, kind="bill", role="ACCOUNTS", media="application/pdf", data=PDF):
    return Fresh(make_client, role).post(EXTRACT, json={
        "kind": kind, "media_type": media, "content_base64": data})


def test_a_supplier_bill_is_read_into_a_draft_and_nothing_is_saved(
        make_client, api_database, claude):
    claude.says(bill_reply())
    before = sql(api_database, "select count(*) from erp.supplier_bill")[0][0]
    with Rules(make_client, aiAssistant=True):
        got = extract(make_client)
    assert got.status_code == 200, got.text
    assert got.json()["data"]["document_number"] == "AP/77" and got.json()["warnings"] == []
    sent = claude.requests[0]["body"]
    block = sent["messages"][0]["content"][0]
    assert block["type"] == "document" and block["source"]["data"] == PDF
    assert sent["output_config"]["format"]["type"] == "json_schema"
    assert sql(api_database, "select count(*) from erp.supplier_bill")[0][0] == before


def test_sums_that_do_not_add_up_are_flagged(make_client, claude):
    claude.says(bill_reply(total_amount=1500, taxable_amount=900))
    with Rules(make_client, aiAssistant=True):
        warnings = " ".join(extract(make_client).json()["warnings"])
    assert "lines add up" in warnings and "total" in warnings


def test_files_and_roles_are_checked_before_anything_is_sent(make_client, claude):
    with Rules(make_client, aiAssistant=True):
        assert extract(make_client, role="SALES").status_code == 403
        assert extract(make_client, kind="customer_po", role="ACCOUNTS").status_code == 403
        assert extract(make_client, media="image/png").status_code == 422  # a PDF called PNG
        assert extract(make_client, data="not base64 !!").status_code == 422
        big = base64.b64encode(b"%PDF-" + b"0" * 11_000_000).decode()
        assert extract(make_client, data=big).status_code in (413, 422)
    assert claude.requests == []
