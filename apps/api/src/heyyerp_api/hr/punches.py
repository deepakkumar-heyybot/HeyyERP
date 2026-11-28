"""A biometric device's raw punch log turned into attendance (BRD FR-HR-03).

Every attendance device can export its punches as a delimited text file; the columns differ, so
they are named in the request (an employee number, a time or a date and a time, and optionally an
in/out column). Per person the punches are put in time order: the first opens a day, every later
one within the company's longest shift (`attendanceMaxShiftHours`) moves its check-out, so a break
in the middle or a double tap changes nothing, and a night shift ends the next morning. The shift is
the company's shift whose start is nearest the check-in. Files may overlap, arrive in any order or
be loaded twice. A day HR entered or corrected by hand is never overwritten. Times without a zone
are India time. `dry_run` shows what would happen and writes nothing.
"""

import csv
import io
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from heyyerp_api.business_rules import service as rules
from heyyerp_api.hr.attendance import IST
from heyyerp_api.hr.calendar import shifts_for
from heyyerp_api.hr.employees import manage
from heyyerp_api.masters.common import Ctx, Strict, audit, rows

router = APIRouter(prefix="/hr", tags=["hr"])
FORMATS = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M",
           "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M")
IN_WORDS = {"IN", "I", "CHECKIN", "CHECK-IN", "C/IN", "ENTRY"}
OUT_WORDS = {"OUT", "O", "CHECKOUT", "CHECK-OUT", "C/OUT", "EXIT"}
REPEAT = timedelta(minutes=2)  # ponytail: a second tap this soon is the same arrival
MAX_PUNCHES = 20_000


class PunchLogIn(Strict):
    csv: str = Field(min_length=3, max_length=3_000_000)
    employee_column: str = "employee_no"
    time_column: str = "timestamp"
    date_column: str | None = None  # when the device gives date and time separately
    direction_column: str | None = None
    time_format: str | None = Field(default=None, max_length=40)  # Python strptime
    source: Literal["BIOMETRIC", "IMPORT"] = "BIOMETRIC"
    dry_run: bool = False


class DayOut(BaseModel):
    employee_no: str
    work_date: date
    shift_code: str
    check_in: datetime
    check_out: datetime | None
    change: Literal["NEW", "UPDATE"]


class PunchResult(BaseModel):
    punches: int
    created: int
    updated: int
    kept_manual: int
    unknown_employees: list[str]
    rejected: list[str]
    unmatched_out: list[str]
    preview: list[DayOut]


@dataclass
class Day:
    check_in: datetime
    check_out: datetime | None
    shift_code: str = "A"
    attendance_id: UUID | None = None
    manual: bool = False
    changed: bool = False
    moved: bool = False  # the check-in changed, so the shift is looked up again


def parse_time(text: str, given: str | None) -> datetime | None:
    text = text.strip()
    found = None
    for pattern in (given,) if given else FORMATS:
        try:
            found = datetime.strptime(text, str(pattern))
            break
        except ValueError:
            continue
    if found is None and not given:
        try:
            found = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return None
    if found is None:
        return None
    return found if found.tzinfo else found.replace(tzinfo=IST)


def read_log(body: PunchLogIn) -> tuple[list[tuple[str, datetime, str | None]], list[str]]:
    """The punches (employee number, time, IN / OUT / unknown) and the rows left unread."""
    text = body.csv.lstrip("﻿")
    head = text.split("\n", 1)[0]
    delimiter = max((",", ";", "\t", "|"), key=head.count)
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    names = {str(n).strip().lower(): n for n in (reader.fieldnames or [])}
    wanted = {"employee": body.employee_column, "time": body.time_column,
              "date": body.date_column, "direction": body.direction_column}
    missing = [v for v in wanted.values() if v and v.strip().lower() not in names]
    if missing:
        raise HTTPException(422, f"Column(s) not found: {', '.join(missing)}. The file has: "
                                 f"{', '.join(str(n) for n in names.values()) or 'no header row'}")
    column = {k: names[v.strip().lower()] for k, v in wanted.items() if v}
    punches: list[tuple[str, datetime, str | None]] = []
    rejected: list[str] = []
    latest = datetime.now(IST) + timedelta(minutes=10)
    for line, row in enumerate(reader, start=2):
        if line - 1 > MAX_PUNCHES:
            raise HTTPException(422, f"At most {MAX_PUNCHES} punches in one file")
        number = str(row.get(column["employee"]) or "").strip().upper()
        stamp = str(row.get(column["time"]) or "").strip()
        if "date" in column:
            stamp = f"{str(row.get(column['date']) or '').strip()} {stamp}"
        when = parse_time(stamp, body.time_format)
        if not number or when is None:
            rejected.append(f"line {line}: no employee number or unreadable time '{stamp[:30]}'")
        elif when > latest:
            rejected.append(f"line {line}: the time is in the future")
        else:
            word = str(row.get(column.get("direction", "")) or "").strip().upper()
            punches.append((number, when, "IN" if word in IN_WORDS else
                            "OUT" if word in OUT_WORDS else None))
    if not punches and not rejected:
        raise HTTPException(422, "The file has no punches under its header row")
    return punches, rejected


def place(days: list[Day], when: datetime, direction: str | None, longest: timedelta) -> bool:
    """Fit one punch into a person's days; False for an OUT that belongs to no arrival."""
    holding = [d for d in days if d.check_in <= when <= d.check_in + longest]
    if holding:
        day = max(holding, key=lambda d: d.check_in)
        if when - day.check_in >= REPEAT and (day.check_out is None or when > day.check_out):
            if not day.manual:
                day.check_out, day.changed = when, True
        return True
    for day in days:  # an earlier punch that arrived in a later file
        end = day.check_out or day.check_in
        if direction != "OUT" and when < day.check_in and end - when <= longest:
            if not day.manual and day.check_in - when >= REPEAT:
                if day.check_out is None:
                    day.check_out = day.check_in
                day.check_in, day.changed, day.moved = when, True, True
            return True
    if direction == "OUT":
        return False
    days.append(Day(check_in=when, check_out=None, changed=True))
    return True


def shift_for(check_in: datetime, shifts: dict[str, dict[str, Any]]) -> str:
    local = check_in.astimezone(IST)
    minutes = local.hour * 60 + local.minute

    def away(code: str) -> int:
        start = shifts[code]["start_time"]
        gap = abs(minutes - (start.hour * 60 + start.minute))
        return int(min(gap, 24 * 60 - gap))

    return str(min(sorted(shifts), key=away)) if shifts else "A"


@router.post("/attendance/punch-log", response_model=PunchResult)
async def load_punch_log(body: PunchLogIn, ctx: Ctx = Depends(manage)) -> PunchResult:
    punches, rejected = read_log(body)
    longest = timedelta(hours=int(await rules.get_value(ctx, "attendanceMaxShiftHours")))
    numbers = sorted({p[0] for p in punches})
    people = {e["employee_no"].upper(): e for e in await rows(
        ctx, "SELECT employee_id, employee_no, unit_id FROM erp.employee WHERE "
        "upper(employee_no) = ANY(CAST(:n AS text[]))", {"n": numbers})
        if ctx.principal.may_see_unit(e["unit_id"])}
    result = PunchResult(punches=len(punches), created=0, updated=0, kept_manual=0,
                         unknown_employees=[n for n in numbers if n not in people],
                         rejected=rejected[:200], unmatched_out=[], preview=[])
    plant_shifts: dict[UUID, dict[str, dict[str, Any]]] = {}
    for number, person in sorted(people.items()):
        mine = sorted((p for p in punches if p[0] == number), key=lambda p: p[1])
        found = await rows(
            ctx, "SELECT attendance_id, shift_code, check_in, check_out, source FROM "
            "erp.attendance WHERE employee_id = :e AND check_in BETWEEN :f AND :t "
            "ORDER BY check_in FOR UPDATE",
            {"e": person["employee_id"], "f": mine[0][1] - timedelta(days=2),
             "t": mine[-1][1] + timedelta(days=2)})
        days = [Day(check_in=r["check_in"], check_out=r["check_out"], shift_code=r["shift_code"],
                    attendance_id=r["attendance_id"], manual=r["source"] == "MANUAL")
                for r in found]
        for _, when, direction in mine:
            if not place(days, when, direction, longest):
                result.unmatched_out.append(f"{number} {when.astimezone(IST):%Y-%m-%d %H:%M}")
        result.kept_manual += sum(
            1 for d in days if d.manual and any(
                d.check_in - longest <= p[1] <= d.check_in + longest for p in mine))
        unit = person["unit_id"]
        if unit not in plant_shifts:
            plant_shifts[unit] = await shifts_for(ctx, unit)
        for day in (d for d in days if d.changed):
            if day.attendance_id is None:
                day.shift_code = shift_for(day.check_in, plant_shifts[unit])
            work_date = day.check_in.astimezone(IST).date()
            if day.attendance_id is not None and day.moved:
                better = shift_for(day.check_in, plant_shifts[unit])
                if not any(d is not day and d.shift_code == better and
                           d.check_in.astimezone(IST).date() == work_date for d in days):
                    day.shift_code = better
            result.created += day.attendance_id is None
            result.updated += day.attendance_id is not None
            if len(result.preview) < 200:
                result.preview.append(DayOut(
                    employee_no=person["employee_no"], work_date=work_date,
                    shift_code=day.shift_code, check_in=day.check_in, check_out=day.check_out,
                    change="NEW" if day.attendance_id is None else "UPDATE"))
            if body.dry_run:
                continue
            values = {"i": day.check_in, "o": day.check_out, "w": work_date, "src": body.source}
            if day.attendance_id is None:
                # A clash means HR already has that day and shift under other times: leave it.
                done = await rows(
                    ctx, "INSERT INTO erp.attendance(tenant_id, employee_id, work_date, "
                    "shift_code, check_in, check_out, source) VALUES (erp.current_tenant_id(), "
                    ":e, :w, :s, :i, :o, :src) ON CONFLICT (employee_id, work_date, shift_code) "
                    "DO NOTHING RETURNING attendance_id",
                    {**values, "e": person["employee_id"], "s": day.shift_code})
                if not done:
                    result.created -= 1
                    result.kept_manual += 1
            else:
                await rows(
                    ctx, "UPDATE erp.attendance SET check_in = :i, check_out = :o, work_date = :w, "
                    "shift_code = :s, source = :src WHERE attendance_id = :id "
                    "RETURNING attendance_id",
                    {**values, "s": day.shift_code, "id": day.attendance_id})
    if not body.dry_run:
        await audit(ctx, "attendance.punch_log", "attendance", "batch", {
            "source": body.source, "punches": result.punches, "created": result.created,
            "updated": result.updated, "unknown": len(result.unknown_employees),
            "rejected": len(rejected)})
    return result
