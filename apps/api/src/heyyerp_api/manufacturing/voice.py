"""Production entry by voice, in English (BRD FR-MFG-12).

The screen turns speech into text; this reads the sentence into a draft shift entry: machine, work
order, shift, good pieces, rejects and downtime with their reasons, today or "yesterday". It is a
fixed set of word rules, so nothing is sent anywhere and the same words give the same draft. The
machine and the work order are matched only among this plant's; what is not clearly said is listed
as missing, never guessed. It saves nothing: the operator checks the draft and enters it.
"""

import re
from datetime import date, timedelta
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from heyyerp_api.masters.common import Ctx, Strict, require_in_scope, requires, rows

router = APIRouter(prefix="/manufacturing", tags=["manufacturing"])
enter = requires("mfg.entry")
UNITS = {word: n for n, word in enumerate(
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
    "fifteen sixteen seventeen eighteen nineteen".split())}
TENS = {word: n * 10 for n, word in enumerate(
    "twenty thirty forty fifty sixty seventy eighty ninety".split(), start=2)}
SCALES = {"hundred": 100, "thousand": 1000}
# the words that start a new part of the sentence
KEYS = re.compile(
    r"\b(work order|order|machine|press|shift|good|rejects?|rejected|rejection|"
    r"down ?time|stopped|breakdown|today|yesterday)\b")


def numbers(text: str) -> str:
    """Number words as digits: "five hundred and fifty" -> "550". Single digits said one after
    another stay apart, as they are in a code."""
    words = re.sub(r"(?<=[a-z])-(?=[a-z])", " ", text.lower()).split()
    out: list[str] = []
    total = current = 0
    open_ = False
    last = ""  # kind of the number word before: unit, ten, scale

    def close() -> None:
        nonlocal total, current, open_, last
        if open_:
            out.append(str(total + current))
        total = current = 0
        open_, last = False, ""

    for position, word in enumerate(words):
        bare = word.strip(",.")
        tail = word[len(word.rstrip(",.")):]
        if bare in UNITS or bare in TENS:
            kind = "ten" if bare in TENS else "unit"
            joins = last == "scale" or (last == "ten" and kind == "unit" and UNITS[bare] < 10
                                        and UNITS[bare] > 0)
            if open_ and not joins:
                close()
            current += TENS.get(bare, UNITS.get(bare, 0))
            open_, last = True, kind
        elif bare in SCALES and open_:
            if SCALES[bare] == 1000:
                total, current = total + max(current, 1) * 1000, 0
            else:
                current = max(current, 1) * 100
            last = "scale"
        elif (bare == "and" and last == "scale" and position + 1 < len(words)
              and words[position + 1].strip(",.") in UNITS | TENS):
            continue
        else:
            close()
            out.append(word)
            continue
        if tail:
            close()
            out[-1] += tail
    close()
    return " ".join(out)


def items(part: str, minutes: bool) -> list[dict[str, Any]]:
    """The (reason, amount) pairs of a rejects or downtime phrase."""
    out = []
    for piece in re.split(r",| and | also ", part):
        found = re.search(r"\d+(?:\.\d+)?", piece)
        if not found:
            continue
        amount = float(found.group())
        rest = piece[:found.start()] + " " + piece[found.end():]
        if minutes and re.search(r"\bhours?\b", rest):
            amount *= 60
        rest = re.sub(r"\b(minutes?|mins?|hours?|pieces?|pcs|numbers?|nos|for|of|due to|because|"
                      r"is|was|are|were)\b", " ", rest)
        reason = " ".join(re.sub(r"[^a-z ]", " ", rest).split())
        value: Any = int(amount) if amount == int(amount) else amount
        out.append({"reason": reason or "not said",
                    "minutes" if minutes else "quantity": value})
    return out


def parse_entry(text: str) -> dict[str, Any]:
    said = numbers(re.sub(r"\s+", " ", text.lower().replace(" dash ", "-")))
    got: dict[str, Any] = {
        "machine_said": None, "order_said": None, "shift_code": None, "good_qty": None,
        "rejects": [], "downtime": [], "day_offset": 0, "heard": said}
    if re.search(r"\byesterday\b", said):
        got["day_offset"] = -1
    shift = re.search(r"\bshift\s+([abc])\b", said)
    if shift:
        got["shift_code"] = shift.group(1).upper()
    # "200 good pieces": the count said before the word
    before = re.search(r"(\d+(?:\.\d+)?)\s+good\b", said)
    starts = list(KEYS.finditer(said))
    for index, key in enumerate(starts):
        end = starts[index + 1].start() if index + 1 < len(starts) else len(said)
        part = said[key.end():end].strip(" ,.")
        word = key.group(1)
        if word in ("machine", "press"):
            got["machine_said"] = part or None
        elif word in ("work order", "order"):
            got["order_said"] = part or None
        elif word == "good":
            after = re.match(r"(?:pieces?|pcs|quantity|qty|is|are)?\s*(\d+(?:\.\d+)?)", part)
            number = before.group(1) if before else after.group(1) if after else None
            if number is not None:
                got["good_qty"] = float(number) if "." in number else int(number)
        elif word.startswith("reject"):
            lead = re.search(r"(\d+(?:\.\d+)?)\s*$", said[:key.start()].rstrip(" ,"))
            if lead and word == "rejected":  # "4 rejected for flash"
                part = f"{lead.group(1)} {part}"
            got["rejects"] += items(part, minutes=False)
        elif word.replace(" ", "") in ("downtime", "stopped", "breakdown"):
            got["downtime"] += items(part, minutes=True)
    return got


def squeeze(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.lower())


def match(said: str | None, choices: list[tuple[UUID, str]]) -> UUID | None:
    """The one record whose number or code was said; None if none or more than one fits."""
    if not said:
        return None
    heard = squeeze(said)
    full = [key for key, name in choices if squeeze(name) and heard.startswith(squeeze(name))]
    if full:  # the longest code that was said wins over a shorter one inside it
        longest = max(len(squeeze(n)) for k, n in choices if k in full)
        full = [k for k, n in choices if k in full and len(squeeze(n)) == longest]
        return full[0] if len(full) == 1 else None
    digits = re.sub(r"\D", "", said)
    if len(digits) < 4:
        return None
    ending = [key for key, name in choices if re.sub(r"\D", "", name).endswith(digits)]
    return ending[0] if len(ending) == 1 else None


class VoiceIn(Strict):
    unit_id: UUID
    text: str = Field(min_length=3, max_length=1000)


class RejectDraft(BaseModel):
    reason: str
    quantity: float


class DowntimeDraft(BaseModel):
    reason: str
    minutes: int


class VoiceDraft(BaseModel):
    heard: str
    work_order_id: UUID | None
    machine_id: UUID | None
    work_date: date
    shift_code: str | None
    good_qty: float | None
    rejects: list[RejectDraft]
    downtime: list[DowntimeDraft]
    missing: list[str]  # what the operator still has to pick or say


@router.post("/shift-entries/voice", response_model=VoiceDraft)
async def from_voice(body: VoiceIn, ctx: Ctx = Depends(enter)) -> VoiceDraft:
    require_in_scope(ctx, body.unit_id)
    got = parse_entry(body.text)
    machines = [(r["machine_id"], r["code"]) for r in await rows(
        ctx, "SELECT machine_id, code FROM erp.machine WHERE unit_id = :u AND active",
        {"u": body.unit_id})]
    orders = [(r["work_order_id"], r["work_order_no"]) for r in await rows(
        ctx, "SELECT work_order_id, work_order_no FROM erp.work_order WHERE unit_id = :u AND "
        "status IN ('RELEASED', 'IN_PROGRESS', 'COMPLETED')", {"u": body.unit_id})]
    machine_id = match(got["machine_said"], machines)
    order_id = match(got["order_said"], orders)
    missing = [name for name, value in (
        ("machine", machine_id), ("work order", order_id), ("shift", got["shift_code"]),
        ("good pieces", got["good_qty"])) if value is None]
    return VoiceDraft(
        heard=got["heard"], work_order_id=order_id, machine_id=machine_id,
        work_date=date.today() + timedelta(days=got["day_offset"]),
        shift_code=got["shift_code"], good_qty=got["good_qty"],
        rejects=got["rejects"], downtime=got["downtime"], missing=missing)
