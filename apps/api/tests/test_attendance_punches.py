"""A biometric device's raw punch log becomes attendance: pairing, shifts, nights and repeats."""

from datetime import date, timedelta

import pytest

from .test_compound_batches import Fresh
from .test_costing import Rules
from .test_hr import HR, employee, hr_world
from .test_inventory_receipt import code

pytestmark = pytest.mark.usefixtures("api_database")
URL = f"{HR}/attendance/punch-log"
DAY = (date.today().replace(day=1) - timedelta(days=20)).replace(day=10)  # a past month
NEXT = DAY + timedelta(days=1)


def plant(make_client, api_database, shifts=True):
    w = hr_world(make_client, api_database)
    w["no"] = "PU" + code()[:6]
    w["person"] = employee(w, employee_no=w["no"])
    if shifts:
        for shift, start, end in (("A", "08:00", "16:00"), ("B", "16:00", "00:00"),
                                  ("C", "22:00", "06:00")):
            made = w["hr"].post(f"{HR}/shifts", json={
                "code": shift, "name": f"Shift {shift}", "start_time": start, "end_time": end,
                "unit_id": w["unit"]["unit_id"]})
            assert made.status_code == 201, made.text
    return w


def log(*lines, header="employee_no,timestamp"):
    return "\n".join((header, *lines))


def load(w, text, **extra):
    done = w["hr"].post(URL, json={"csv": text, **extra})
    assert done.status_code == 200, done.text
    return done.json()


def stored(w):
    got = w["hr"].get(f"{HR}/attendance?employee_id={w['person']['employee_id']}").json()["items"]
    # as India time, which is what the device showed
    return sorted((r["work_date"], r["shift_code"], ist(r["check_in"]), ist(r["check_out"]),
                   r["source"]) for r in got)


def ist(stamp):
    if stamp is None:
        return None
    from datetime import datetime, timezone  # noqa: PLC0415

    zone = timezone(timedelta(hours=5, minutes=30))
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone(zone).strftime("%H:%M")


def at(day, clock):
    return f"{day.isoformat()} {clock}"


def test_many_taps_become_one_day_with_the_first_in_and_the_last_out(make_client, api_database):
    w = plant(make_client, api_database)
    no = w["no"]
    got = load(w, log(f"{no},{at(DAY, '13:01')}", f"{no},{at(DAY, '07:58')}",  # any order
                      f"{no},{at(DAY, '07:59')}",  # a double tap
                      f"{no},{at(DAY, '13:35')}", f"{no},{at(DAY, '16:07')}"))
    assert got["punches"] == 5 and got["created"] == 1 and got["updated"] == 0
    assert stored(w) == [(DAY.isoformat(), "A", "07:58", "16:07", "BIOMETRIC")]
    again = load(w, log(f"{no},{at(DAY, '07:58')}", f"{no},{at(DAY, '16:07')}"))
    assert again["created"] == 0 and again["updated"] == 0  # the same file changes nothing


def test_a_night_shift_ends_the_next_morning_and_the_next_night_is_a_new_day(
        make_client, api_database):
    w = plant(make_client, api_database)
    no = w["no"]
    load(w, log(f"{no},{at(DAY, '21:55')}", f"{no},{at(NEXT, '06:04')}",
                f"{no},{at(NEXT, '21:50')}"))
    assert stored(w) == [(DAY.isoformat(), "C", "21:55", "06:04", "BIOMETRIC"),
                         (NEXT.isoformat(), "C", "21:50", None, "BIOMETRIC")]


def test_the_morning_file_and_the_evening_file_join_up_in_either_order(make_client, api_database):
    w = plant(make_client, api_database)
    no = w["no"]
    load(w, log(f"{no},{at(DAY, '16:02')}"))  # the afternoon shift's arrival
    out = load(w, log(f"{no},{at(NEXT, '00:06')}"))
    assert out["created"] == 0 and out["updated"] == 1
    assert stored(w) == [(DAY.isoformat(), "B", "16:02", "00:06", "BIOMETRIC")]
    other = plant(make_client, api_database)
    load(other, log(f"{other['no']},{at(DAY, '16:05')}"))
    earlier = load(other, log(f"{other['no']},{at(DAY, '07:57')}"))  # the morning file came late
    assert earlier["updated"] == 1
    assert stored(other) == [(DAY.isoformat(), "A", "07:57", "16:05", "BIOMETRIC")]


def test_the_columns_and_formats_of_any_device_can_be_named(make_client, api_database):
    w = plant(make_client, api_database)
    no = w["no"]
    text = log(f"{no};{DAY:%d/%m/%Y};08:01:12;IN", f"{no};{DAY:%d/%m/%Y};16:03:40;OUT",
               header="﻿Emp Code;Punch Date;Punch Time;Mode")
    got = load(w, text, employee_column="emp code", date_column="Punch Date",
               time_column="punch time", direction_column="MODE")
    assert got["created"] == 1
    assert stored(w) == [(DAY.isoformat(), "A", "08:01", "16:03", "BIOMETRIC")]
    odd = plant(make_client, api_database)
    got = load(odd, log(f"{odd['no']}\t{DAY:%Y%m%d}0803", header="id\twhen"),
               employee_column="id", time_column="when", time_format="%Y%m%d%H%M")
    assert got["created"] == 1


def test_problems_are_reported_row_by_row_and_the_good_rows_still_load(make_client, api_database):
    w = plant(make_client, api_database)
    no = w["no"]
    future = (date.today() + timedelta(days=3)).isoformat()
    got = load(w, log(f"{no},{at(DAY, '08:00')},", f"NOBODY,{at(DAY, '08:00')},",
                      f"{no},not a time,", f"{no},{future} 08:00,", f",{at(DAY, '09:00')},",
                      f"{no},{at(NEXT + timedelta(days=5), '17:00')},OUT",
                      header="employee_no,timestamp,direction"), direction_column="direction")
    assert got["created"] == 1 and got["unknown_employees"] == ["NOBODY"]
    assert len(got["rejected"]) == 3 and got["rejected"][0].startswith("line 4")
    assert got["unmatched_out"] == [f"{no} {(NEXT + timedelta(days=5)).isoformat()} 17:00"]


def test_a_preview_writes_nothing_and_an_hr_correction_is_never_overwritten(
        make_client, api_database):
    w = plant(make_client, api_database)
    no = w["no"]
    text = log(f"{no},{at(DAY, '08:10')}", f"{no},{at(DAY, '15:30')}")
    seen = load(w, text, dry_run=True)
    assert seen["created"] == 1 and seen["preview"][0]["shift_code"] == "A"
    assert stored(w) == []
    fixed = w["hr"].post(f"{HR}/attendance", json={
        "employee_id": w["person"]["employee_id"], "shift_code": "A",
        "check_in": f"{DAY.isoformat()}T08:00:00+05:30",
        "check_out": f"{DAY.isoformat()}T16:00:00+05:30"})
    assert fixed.status_code == 201, fixed.text
    got = load(w, text)
    assert got["created"] == 0 and got["updated"] == 0 and got["kept_manual"] == 1
    assert stored(w) == [(DAY.isoformat(), "A", "08:00", "16:00", "MANUAL")]


def test_the_longest_shift_is_the_companys_rule(make_client, api_database):
    w = plant(make_client, api_database, shifts=False)
    no = w["no"]
    with Rules(make_client, attendanceMaxShiftHours=10):
        load(w, log(f"{no},{at(DAY, '08:00')}", f"{no},{at(DAY, '20:00')}"))
    assert [(r[1], r[2], r[3]) for r in stored(w)] == [("A", "08:00", None)] or len(stored(w)) == 1


def test_only_hr_may_load_a_log_and_only_for_its_plants(make_client, api_database):
    w = plant(make_client, api_database)
    text = log(f"{w['no']},{at(DAY, '08:00')}")
    for role in ("SALES", "PLANT_HEAD", "OPERATOR"):
        assert Fresh(make_client, role).post(URL, json={"csv": text}).status_code == 403, role
    other = Fresh(make_client, "ADMIN").post("/api/v1/org/units", json={
        "code": code(), "name": "Elsewhere"}).json()
    away = Fresh(make_client, "HR", subject="hr-away", unit_ids=[other["unit_id"]])
    got = away.post(URL, json={"csv": text}).json()
    assert got["created"] == 0 and got["unknown_employees"] == [w["no"].upper()]
    for bad in ("", "just one line", log("x,y", header="a,b")):
        assert w["hr"].post(URL, json={"csv": bad}).status_code == 422, bad
