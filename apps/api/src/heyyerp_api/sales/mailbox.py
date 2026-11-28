"""The sales mailbox watcher (BRD FR-SAL-04).

The background job (and `POST /sales/mailbox/check`) reads the mailbox over IMAP without marking
or moving anything. Only mail from an address that Sales has linked to a customer is touched: its
first readable .xlsx or .csv attachment (or, with none, a table in the text) becomes a schedule
preview for that customer, which a person checks and applies; nothing changes on an order by
itself, because a sender's address can be forged. Mail that cannot be read is listed with the
reason. Each message is handled once. Mail from anybody else is neither read further nor stored.
The mailbox settings are server settings (`MAILBOX_PROVIDER=imap`, `IMAP_*`), never in the
database.
"""

import asyncio
import base64
import hashlib
import imaplib
import logging
from datetime import date, datetime, timedelta
from email import message_from_bytes, policy
from email.message import EmailMessage
from email.utils import parseaddr
from typing import Any, Protocol, cast
from uuid import UUID

from email_validator import EmailNotValidError, validate_email
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field, ValidationError, field_validator

from heyyerp_api.config import get_settings
from heyyerp_api.masters.common import (
    Ctx,
    Page,
    Paging,
    Strict,
    audit,
    count,
    one,
    requires,
    requires_module,
    rows,
)
from heyyerp_api.notify.queue import queue
from heyyerp_api.sales.imports import MAX_BYTES, ImportIn, create_preview

log = logging.getLogger("heyyerp.mailbox")
router = APIRouter(prefix="/sales/mailbox", tags=["sales mailbox"])
manage = requires("sales.order")
read = requires_module("sales")
LOOK_BACK_DAYS = 7
MAX_MESSAGE = 15_000_000
MAX_MESSAGES = 200


class Mailbox(Protocol):
    def fetch(self, since: date) -> list[bytes]: ...


class ImapMailbox:
    def __init__(self, host: str, port: int, user: str, password: str, folder: str) -> None:
        self.host, self.port, self.user, self.password, self.folder = (
            host, port, user, password, folder)

    def fetch(self, since: date) -> list[bytes]:
        """Messages since a day, looked at without marking them read."""
        out: list[bytes] = []
        with imaplib.IMAP4_SSL(self.host, self.port, timeout=30) as server:
            server.login(self.user, self.password)
            server.select(self.folder, readonly=True)
            day = f"{since.day}-{'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split()[since.month - 1]}-{since.year}"  # noqa: E501
            _, found = server.search(None, "SINCE", day)
            for number in found[0].split()[-MAX_MESSAGES:]:
                _, size = server.fetch(number, "(RFC822.SIZE)")
                told = cast(bytes, size[0])
                if int(told.split(b"RFC822.SIZE")[1].strip(b" )")) > MAX_MESSAGE:
                    continue  # ponytail: huge mails are skipped, not listed
                _, data = server.fetch(number, "(BODY.PEEK[])")
                out.append(cast(tuple[bytes, bytes], data[0])[1])
        return out


override: dict[str, Mailbox] = {}  # tests put a fake here


def configured() -> Mailbox | None:
    if "mailbox" in override:
        return override["mailbox"]
    s = get_settings()
    if s.mailbox_provider != "imap" or not (s.imap_host and s.imap_user and s.imap_password):
        return None
    return ImapMailbox(s.imap_host, s.imap_port, s.imap_user, s.imap_password, s.imap_folder)


def sources(message: EmailMessage) -> list[dict[str, Any]]:
    """What could be the schedule: the spreadsheet attachments, otherwise the text."""
    out: list[dict[str, Any]] = []
    for part in list(message.iter_attachments())[:10]:
        name = (part.get_filename() or "").lower()
        content = part.get_payload(decode=True)
        if not name.endswith((".xlsx", ".csv")) or not isinstance(content, bytes):
            continue
        if len(content) > MAX_BYTES:
            raise ValueError("The attachment is larger than 5 MB")
        out.append({"source_type": "XLSX" if name.endswith(".xlsx") else "CSV",
                    "content_base64": base64.b64encode(content).decode()})
    if out:
        return out
    body = message.get_body(preferencelist=("plain",))
    text = body.get_content() if body else ""
    lines = text.splitlines()
    # a pasted table starts at the first line that has a delimiter
    for start, line in enumerate(lines):
        if any(d in line for d in (",", "\t", ";", "|")):
            return [{"source_type": "EMAIL", "text": "\n".join(lines[start:])[:1_000_000]}]
    return []


async def sales_people(ctx: Ctx) -> list[UUID]:
    return [r["user_id"] for r in await rows(
        ctx, "SELECT u.user_id FROM erp.app_user u JOIN erp.role_permission rp ON rp.role_id = "
        "u.role_id JOIN erp.permission p ON p.permission_id = rp.permission_id WHERE u.status = "
        "'ACTIVE' AND p.code = 'sales.order'")]


async def take_in(ctx: Ctx, raw: bytes) -> str:
    """Handle one message: 'previews', 'unreadable', 'ignored' or 'seen'."""
    message = message_from_bytes(raw, policy=policy.default)
    sender = parseaddr(str(message.get("From", "")))[1].strip().lower()
    link = await one(
        ctx, "SELECT s.customer_id, s.created_by, c.name FROM erp.schedule_sender s JOIN "
        "erp.customer c ON c.customer_id = s.customer_id WHERE s.address = :a AND c.active",
        {"a": sender})
    if link is None:
        return "ignored"
    key = str(message.get("Message-ID") or "").strip()[:300] or hashlib.sha256(raw).hexdigest()
    if await one(ctx, "SELECT 1 AS x FROM erp.mail_intake WHERE message_key = :k", {"k": key}):
        return "seen"
    subject = str(message.get("Subject", ""))[:200]
    import_id, problem = None, "No .xlsx or .csv attachment and no table in the text"
    try:
        for source in sources(message):
            try:
                async with ctx.session.begin_nested():
                    import_id = await create_preview(
                        ctx, ImportIn(customer_id=link["customer_id"], **source),
                        link["created_by"], stored_as="EMAIL")
                break
            except HTTPException as exc:
                problem = str(exc.detail)
            except ValidationError:
                problem = "The file could not be read"
    except (ValueError, LookupError, UnicodeError) as exc:  # a badly formed message
        problem = str(exc)[:200] or "The message could not be read"
    done = await rows(
        ctx, "INSERT INTO erp.mail_intake(tenant_id, message_key, sender, subject, outcome, "
        "import_id, error) VALUES (erp.current_tenant_id(), :k, :s, :j, :o, :i, :e) ON CONFLICT "
        "(tenant_id, message_key) DO NOTHING RETURNING intake_id",
        {"k": key, "s": sender, "j": subject, "o": "PREVIEW" if import_id else "UNREADABLE",
         "i": import_id, "e": None if import_id else problem[:300]})
    if not done:
        return "seen"
    what = ("is ready to check and apply" if import_id
            else f"could not be read: {problem[:200]}")
    await queue(ctx, await sales_people(ctx), "SCHEDULE_MAIL", "mail", done[0]["intake_id"],
                {"title": f"Schedule mail from {link['name']}",
                 "text": f"The schedule from {link['name']} ({sender}), \"{subject}\", {what}."})
    return "previews" if import_id else "unreadable"


async def read_box(ctx: Ctx, box: Mailbox) -> dict[str, int]:
    since = date.today() - timedelta(days=LOOK_BACK_DAYS)
    messages = await asyncio.to_thread(box.fetch, since)
    result = {"previews": 0, "unreadable": 0, "ignored": 0, "seen": 0}
    for raw in messages:
        result[await take_in(ctx, raw)] += 1
    return result


async def run(ctx: Ctx) -> dict[str, int]:
    """The background job's part; a mailbox that cannot be reached is logged and tried again."""
    box = configured()
    if box is None:
        return {"mail_previews": 0, "mail_errors": 0}
    try:
        found = await read_box(ctx, box)
    except (OSError, imaplib.IMAP4.error):
        log.exception("the sales mailbox could not be read")
        return {"mail_previews": 0, "mail_errors": 1}
    return {"mail_previews": found["previews"], "mail_errors": 0}


class SenderIn(Strict):
    address: str = Field(min_length=5, max_length=200)
    customer_id: UUID

    @field_validator("address")
    @classmethod
    def an_address(cls, value: str) -> str:
        try:
            return str(validate_email(value.strip(), check_deliverability=False,
                                      test_environment=True).normalized).lower()
        except EmailNotValidError as exc:
            raise ValueError("Give a valid e-mail address") from exc


class SenderOut(BaseModel):
    address: str
    customer_id: UUID
    customer_name: str


class MessageOut(BaseModel):
    intake_id: UUID
    sender: str
    subject: str
    outcome: str
    import_id: UUID | None
    error: str | None
    received_at: datetime


SENDERS = ("SELECT s.address, s.customer_id, c.name AS customer_name FROM erp.schedule_sender s "
           "JOIN erp.customer c ON c.customer_id = s.customer_id")


@router.get("/senders", response_model=list[SenderOut])
async def list_senders(ctx: Ctx = Depends(read)) -> list[SenderOut]:
    return [SenderOut(**r) for r in await rows(ctx, f"{SENDERS} ORDER BY s.address")]


@router.put("/senders", response_model=SenderOut)
async def set_sender(body: SenderIn, ctx: Ctx = Depends(manage)) -> SenderOut:
    customer = await one(ctx, "SELECT active FROM erp.customer WHERE customer_id = :id",
                         {"id": body.customer_id})
    if customer is None or not customer["active"]:
        raise HTTPException(422, "The customer does not exist or is inactive")
    await rows(
        ctx, "INSERT INTO erp.schedule_sender(tenant_id, address, customer_id, created_by) VALUES "
        "(erp.current_tenant_id(), :a, :c, :me) ON CONFLICT (tenant_id, address) DO UPDATE SET "
        "customer_id = EXCLUDED.customer_id, created_by = EXCLUDED.created_by RETURNING address",
        {"a": body.address, "c": body.customer_id, "me": ctx.principal.profile.app_user_id})
    await audit(ctx, "mailbox.sender_set", "customer", body.customer_id,
                {"address": body.address})
    found = await one(ctx, f"{SENDERS} WHERE s.address = :a", {"a": body.address})
    assert found is not None
    return SenderOut(**found)


@router.delete("/senders", status_code=status.HTTP_204_NO_CONTENT)
async def remove_sender(address: str = Query(max_length=200),
                        ctx: Ctx = Depends(manage)) -> Response:
    gone = await rows(ctx, "DELETE FROM erp.schedule_sender WHERE address = :a RETURNING "
                      "customer_id", {"a": address.strip().lower()})
    if gone:
        await audit(ctx, "mailbox.sender_removed", "customer", gone[0]["customer_id"],
                    {"address": address})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/messages", response_model=Page[MessageOut])
async def list_messages(paging: Paging = Depends(), ctx: Ctx = Depends(read)) -> Page[MessageOut]:
    total = await count(ctx, "SELECT count(*) FROM erp.mail_intake", {})
    found = await rows(
        ctx, "SELECT intake_id, sender, subject, outcome, import_id, error, received_at FROM "
        "erp.mail_intake ORDER BY received_at DESC LIMIT :limit OFFSET :offset",
        {"limit": paging.limit, "offset": paging.offset})
    return Page(items=[MessageOut(**r) for r in found], total=total, limit=paging.limit,
                offset=paging.offset)


@router.post("/check", response_model=dict[str, int])
async def check_now(ctx: Ctx = Depends(manage)) -> dict[str, int]:
    box = configured()
    if box is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                            "The sales mailbox is not set up on the server")
    try:
        return await read_box(ctx, box)
    except (OSError, imaplib.IMAP4.error) as exc:
        log.exception("the sales mailbox could not be read")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY,
                            "The sales mailbox could not be read; see the server log") from exc
