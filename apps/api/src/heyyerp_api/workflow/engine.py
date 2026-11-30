"""The approval engine (BRD section 5): one engine for every document type.

Routing: the first active rule for the document type whose amount band holds the amount.
The route is resolved once, at submission, and stored on the instance (route_snapshot), so a
later rule change never alters a document already in flight. A step is held by a role, a
named user, or the requesting department's head role. Leading steps held by the requester's
own role are skipped; if nothing is left the document is approved on the spot.

Deciding locks the instance row, so two people acting at once cannot both decide a step, and
a replayed request with the same Idempotency-Key returns the existing result.
"""

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from fastapi import HTTPException, status

from heyyerp_api.masters.common import Ctx, audit, count, db_errors, not_found, one, rows
from heyyerp_api.notify.queue import approval_data_for, queue
from heyyerp_api.rbac.catalog import ROLES
from heyyerp_api.security import has_permission
from heyyerp_api.workflow import documents  # noqa: F401  (registers the vendor adapter)
from heyyerp_api.workflow.registry import REGISTRY, DocInfo

FALLBACK_HEAD_ROLE = "PLANT_HEAD"
REMINDER_AT = (50, 90)  # percent of the step's SLA (BRD: reminders at 50% and 90%)


def role_label(code: str) -> str:
    return str(ROLES.get(code, {}).get("name", code))


# ------------------------------------------------------------------ routing
async def find_rule(ctx: Ctx, document_type: str, amount: Decimal | None) -> dict[str, Any] | None:
    return await one(
        ctx,
        "SELECT r.rule_id, r.name, r.skip_requester_role, COALESCE(s.hours, 0) AS sla_hours "
        "FROM erp.approval_rule r LEFT JOIN erp.sla_policy s ON s.sla_policy_id = r.sla_policy_id "
        "WHERE r.document_type = :type AND r.active_from <= now() "
        "AND (r.active_to IS NULL OR r.active_to > now()) AND ("
        "  (CAST(:amount AS numeric) IS NULL AND r.amount_min IS NULL AND r.amount_max IS NULL) OR "
        "  (CAST(:amount AS numeric) IS NOT NULL "
        "   AND (r.amount_min IS NULL OR CAST(:amount AS numeric) >= r.amount_min) "
        "   AND (r.amount_max IS NULL OR CAST(:amount AS numeric) <= r.amount_max))) "
        "ORDER BY r.priority, r.version DESC LIMIT 1",
        {"type": document_type, "amount": amount},
    )


async def build_route(
    ctx: Ctx, rule: dict[str, Any], department_id: UUID | None
) -> list[dict[str, Any]]:
    steps = await rows(
        ctx,
        "SELECT s.sequence_no, s.approver_kind, s.user_id, r.code AS role, u.display_name "
        "FROM erp.approval_rule_step s LEFT JOIN erp.role r ON r.role_id = s.role_id "
        "LEFT JOIN erp.app_user u ON u.user_id = s.user_id "
        "WHERE s.rule_id = :rule ORDER BY s.sequence_no",
        {"rule": rule["rule_id"]},
    )
    head_role = FALLBACK_HEAD_ROLE
    if department_id is not None:
        dept = await one(
            ctx,
            "SELECT r.code FROM erp.department d JOIN erp.role r ON r.role_id = d.head_role_id "
            "WHERE d.department_id = :id", {"id": department_id},
        )
        if dept:
            head_role = dept["code"]
    route: list[dict[str, Any]] = []
    for step in steps:
        if step["approver_kind"] == "USER":
            entry = {"kind": "USER", "role": None, "user_id": str(step["user_id"]),
                     "label": step["display_name"]}
        else:
            role = head_role if step["approver_kind"] == "DEPARTMENT_HEAD" else step["role"]
            entry = {"kind": step["approver_kind"], "role": role, "user_id": None,
                     "label": role_label(role)}
        # Consecutive steps held by the same approver collapse into one.
        previous = (route[-1]["role"], route[-1]["user_id"]) if route else None
        if previous == (entry["role"], entry["user_id"]):
            continue
        route.append({**entry, "seq": len(route) + 1, "sla_hours": rule["sla_hours"],
                      "skipped": False})
    return route


def holds_step(step: dict[str, Any], user_id: UUID, role: str) -> bool:
    if step["user_id"] is not None:
        return bool(step["user_id"] == str(user_id))
    return bool(step["role"] == role)


# Plant scope of approvals (FR-ADM-04). A route snapshot names the document's plant in `unit_id`;
# null means company-wide (a vendor, a bill of material) and is open to the role in any plant. A
# snapshot without the key was written before plants were recorded: only all-plant users get those.
def plant_allows(unit_ids: Any, snapshot: dict[str, Any]) -> bool:
    """Whether someone limited to `unit_ids` (empty or None: every plant) may act on it."""
    if not unit_ids:
        return True
    if "unit_id" not in snapshot:
        return False
    unit = snapshot["unit_id"]
    return unit is None or str(unit) in {str(u) for u in unit_ids}


def covers_sql(user: str, known: str, unit: str) -> str:
    """The same rule in SQL, for the user in column `user`."""
    return (
        f"(NOT EXISTS (SELECT 1 FROM erp.user_unit_scope s WHERE s.user_id = {user}) OR "
        f"({known} AND ({unit} IS NULL OR EXISTS (SELECT 1 FROM erp.user_unit_scope s WHERE "
        f"s.user_id = {user} AND CAST(s.unit_id AS text) = {unit}))))"
    )


SNAPSHOT_KNOWN = "jsonb_exists(i.route_snapshot, 'unit_id')"
SNAPSHOT_UNIT = "(i.route_snapshot->>'unit_id')"

# The people a person stands in for right now: those who delegated their role's approvals to them.
DELEGATORS = (
    "SELECT d.from_user_id AS uid, r.code AS role, ARRAY(SELECT s.unit_id FROM "
    "erp.user_unit_scope s WHERE s.user_id = d.from_user_id) AS units "
    "FROM erp.approval_delegation d JOIN "
    "erp.app_user f ON f.user_id = d.from_user_id AND f.status = 'ACTIVE' JOIN erp.role r ON "
    "r.role_id = f.role_id WHERE d.to_user_id = :duid AND d.active AND now() >= d.valid_from AND "
    "now() <= d.valid_to"
)


async def delegators(ctx: Ctx, user_id: UUID) -> list[dict[str, Any]]:
    return await rows(ctx, DELEGATORS, {"duid": user_id})


async def role_holders(ctx: Ctx, role: str, snapshot: dict[str, Any]) -> list[UUID]:
    """Everyone holding the role in the document's plant, and everyone standing in for one of
    them today who may see that plant too."""
    known, unit = "CAST(:known AS boolean)", "CAST(:unit AS text)"
    return [r["user_id"] for r in await rows(
        ctx, "SELECT u.user_id FROM erp.app_user u JOIN erp.role r ON r.role_id = u.role_id WHERE "
        f"r.code = :role AND u.status = 'ACTIVE' AND {covers_sql('u.user_id', known, unit)} "
        "UNION SELECT d.to_user_id FROM "
        "erp.approval_delegation d JOIN erp.app_user f ON f.user_id = d.from_user_id AND "
        "f.status = 'ACTIVE' JOIN erp.role fr ON fr.role_id = f.role_id JOIN erp.app_user t ON "
        "t.user_id = d.to_user_id AND t.status = 'ACTIVE' WHERE fr.code = :role AND d.active AND "
        "now() >= d.valid_from AND now() <= d.valid_to AND "
        f"{covers_sql('f.user_id', known, unit)} AND {covers_sql('t.user_id', known, unit)}",
        {"role": role, "known": "unit_id" in snapshot,
         "unit": str(snapshot["unit_id"]) if snapshot.get("unit_id") else None})]


async def emit(ctx: Ctx, event_type: str, approval_id: UUID, payload: dict[str, Any]) -> None:
    """Outbox row; the Phase 12 relay turns these into notifications and real-time updates."""
    await one(
        ctx,
        "INSERT INTO erp.outbox_event(tenant_id, event_type, aggregate_type, aggregate_id, "
        "payload) VALUES (erp.current_tenant_id(), :type, 'approval', :id, "
        "CAST(:payload AS jsonb)) RETURNING event_id",
        {"type": event_type, "id": approval_id, "payload": json.dumps(payload, default=str)},
    )


# ------------------------------------------------------------------ submit
async def submit(ctx: Ctx, document_type: str, document_id: UUID) -> UUID:
    doc_type = REGISTRY.get(document_type)
    if doc_type is None:
        raise HTTPException(422, f"Approval is not set up for document type {document_type!r}")
    if not has_permission(ctx.principal, doc_type.submit_permission):
        raise HTTPException(403, f"Requires permission {doc_type.submit_permission}")
    info: DocInfo | None = await doc_type.load(ctx, document_id)
    if info is None or not plant_allows(ctx.principal.profile.unit_ids,
                                        {"unit_id": info.unit_id}):
        raise not_found("Document")
    if not info.submittable:
        raise HTTPException(status.HTTP_409_CONFLICT, info.reason or "Document cannot be submitted")
    previous = await one(
        ctx, "SELECT approval_id, status FROM erp.approval_instance WHERE document_type = :t "
        "AND document_id = :id AND is_current FOR UPDATE", {"t": document_type, "id": document_id})
    if previous is not None and previous["status"] in ("PENDING", "APPROVED"):
        raise HTTPException(status.HTTP_409_CONFLICT, "This document has already been submitted")
    if previous is not None:  # rejected or withdrawn: that round stays as history
        await one(ctx, "UPDATE erp.approval_instance SET is_current = false WHERE approval_id = "
                  ":id RETURNING approval_id", {"id": previous["approval_id"]})
    rule = await find_rule(ctx, document_type, info.amount)
    if rule is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"No approval rule covers this {document_type} document"
        )
    route = await build_route(ctx, rule, info.department_id)
    me = ctx.principal.profile
    for step in route:  # BRD: leading steps held by the requester's own role are skipped,
        if not rule["skip_requester_role"]:  # unless the company turned that off for this rule
            break
        if not holds_step(step, me.app_user_id, me.role):
            break
        step["skipped"] = True
    remaining = [s for s in route if not s["skipped"]]
    approval_id = uuid4()
    snapshot = {"title": info.title, "amount": info.amount, "department_id": info.department_id,
                "unit_id": info.unit_id, "rule": rule["name"], "steps": route}
    with db_errors("Approval"):
        await one(
            ctx,
            "INSERT INTO erp.approval_instance(approval_id, tenant_id, rule_id, document_type, "
            "document_id, status, current_step, route_snapshot, submitted_by) VALUES (:id, "
            "erp.current_tenant_id(), :rule, :type, :doc, :status, :step, "
            "CAST(:snapshot AS jsonb), :me) RETURNING approval_id",
            {"id": approval_id, "rule": rule["rule_id"], "type": document_type,
             "doc": document_id, "status": "PENDING" if remaining else "APPROVED",
             "step": remaining[0]["seq"] if remaining else len(route),
             "snapshot": json.dumps(snapshot, default=str), "me": me.app_user_id},
        )
    for step in route:
        if step["skipped"]:
            await one(
                ctx,
                "INSERT INTO erp.approval_action(tenant_id, approval_id, step_no, actor_user_id, "
                "decision, acting_as_role, note, idempotency_key) VALUES "
                "(erp.current_tenant_id(), :id, :step, :me, 'SKIP', :role, "
                "'Skipped - raised by this role', :key) RETURNING approval_action_id",
                {"id": approval_id, "step": step["seq"], "me": me.app_user_id,
                 "role": step["role"], "key": f"skip:{approval_id}:{step['seq']}"},
            )
    if remaining:
        await emit(ctx, "approval.step_pending", approval_id,
                   {"document_type": document_type, "document_id": document_id,
                    "step": remaining[0]["seq"], "role": remaining[0]["role"]})
    else:
        await doc_type.finalize(ctx, document_id, True)
        await emit(ctx, "approval.decided", approval_id,
                   {"document_type": document_type, "document_id": document_id,
                    "status": "APPROVED", "auto": True})
    await audit(ctx, "approval.submit", "approval", approval_id,
                {"document_type": document_type, "document_id": document_id,
                 "rule": rule["name"], "auto_approved": not remaining})
    return approval_id


# ------------------------------------------------------------------ decide
async def decide(
    ctx: Ctx,
    approval_id: UUID,
    decision: str,
    note: str | None,
    idempotency_key: str,
    expected_step: int | None = None,
    via: str = "APP",
) -> None:
    replay = await one(
        ctx, "SELECT approval_id FROM erp.approval_action WHERE idempotency_key = :key",
        {"key": idempotency_key},
    )
    if replay is not None:
        if replay["approval_id"] != approval_id:
            raise HTTPException(status.HTTP_409_CONFLICT, "Idempotency key already used")
        return  # same request again: nothing more to do, the caller re-reads the result
    instance = await one(
        ctx, "SELECT * FROM erp.approval_instance WHERE approval_id = :id FOR UPDATE",
        {"id": approval_id},
    )
    if instance is None:
        raise not_found("Approval")
    if instance["status"] != "PENDING" or (
        expected_step is not None and expected_step != instance["current_step"]
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "Already decided")
    me = ctx.principal.profile
    snapshot = instance["route_snapshot"]
    if not plant_allows(me.unit_ids, snapshot):
        raise not_found("Approval")  # outside the plant it does not exist, as everywhere else
    if instance["submitted_by"] == me.app_user_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You cannot decide your own submission")
    steps = instance["route_snapshot"]["steps"]
    step = steps[instance["current_step"] - 1]
    override = False
    on_behalf: UUID | None = None
    if not holds_step(step, me.app_user_id, me.role):
        for d in await delegators(ctx, me.app_user_id):
            if holds_step(step, d["uid"], d["role"]) and plant_allows(d["units"], snapshot):
                on_behalf = d["uid"]
                break
        if on_behalf is not None:
            if instance["submitted_by"] == on_behalf:
                raise HTTPException(
                    status.HTTP_403_FORBIDDEN,
                    "You cannot decide the submission of the person you stand in for")
        elif not has_permission(ctx.principal, "approval.override"):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You are not the approver for this step")
        else:
            override = True
    approve = decision == "APPROVE"
    recorded = ("OVERRIDE_" if override else "") + ("APPROVE" if approve else "REJECT")
    with db_errors("Approval step"):
        await one(
            ctx,
            "INSERT INTO erp.approval_action(tenant_id, approval_id, step_no, actor_user_id, "
            "decision, acting_as_role, note, idempotency_key, via, on_behalf_of) "
            "VALUES (erp.current_tenant_id(), :id, :step, :me, :decision, :role, :note, :key, "
            ":via, :behalf) RETURNING approval_action_id",
            {"id": approval_id, "step": step["seq"], "me": me.app_user_id,
             "decision": recorded, "role": step["role"], "note": note, "key": idempotency_key,
             "via": via, "behalf": on_behalf},
        )
    last = instance["current_step"] >= len(steps)
    new_status = "PENDING" if approve and not last else ("APPROVED" if approve else "REJECTED")
    await one(
        ctx,
        "UPDATE erp.approval_instance SET status = :status, current_step = :step, "
        "version = version + 1 WHERE approval_id = :id RETURNING approval_id",
        {"status": new_status, "id": approval_id,
         "step": instance["current_step"] + (1 if new_status == "PENDING" else 0)},
    )
    document_type, document_id = instance["document_type"], instance["document_id"]
    if new_status == "PENDING":
        await emit(ctx, "approval.step_pending", approval_id,
                   {"document_type": document_type, "document_id": document_id,
                    "step": instance["current_step"] + 1,
                    "role": steps[instance["current_step"]]["role"]})
    else:
        doc_type = REGISTRY.get(document_type)
        if doc_type is not None:
            await doc_type.finalize(ctx, document_id, new_status == "APPROVED")
        await emit(ctx, "approval.decided", approval_id,
                   {"document_type": document_type, "document_id": document_id,
                    "status": new_status})
    await audit(ctx, "approval.decide", "approval", approval_id,
                {"decision": recorded, "step": step["seq"], "note": note,
                 "result": new_status, "on_behalf_of": str(on_behalf) if on_behalf else None})


# ------------------------------------------------------------------ reading
STARTED = (
    "CROSS JOIN LATERAL (SELECT COALESCE((SELECT max(decided_at) FROM erp.approval_action a "
    "WHERE a.approval_id = i.approval_id), i.submitted_at) AS started) st"
)
CURRENT = "i.route_snapshot->'steps'->(i.current_step - 1)"
LIST_SQL = (
    "SELECT i.approval_id, i.document_type, i.document_id, i.status, i.current_step, "
    "i.route_snapshot->>'title' AS title, (i.route_snapshot->>'amount')::numeric AS amount, "
    f"{CURRENT}->>'label' AS step_label, {CURRENT}->>'role' AS step_role, "
    "u.display_name AS submitted_by_name, i.submitted_at, st.started, "
    f"COALESCE(({CURRENT}->>'sla_hours')::int, 0) AS sla_hours "
    f"FROM erp.approval_instance i LEFT JOIN erp.app_user u ON u.user_id = i.submitted_by {STARTED}"
)


def with_due(row: dict[str, Any]) -> dict[str, Any]:
    due = None
    if row["status"] == "PENDING" and row["sla_hours"] > 0:
        due = row["started"] + timedelta(hours=row["sla_hours"])
    return {**row, "due_at": due,
            "overdue": bool(due and datetime.now(UTC) > due)}


async def inbox(
    ctx: Ctx, scope: str, state: str, limit: int, offset: int
) -> tuple[list[dict[str, Any]], int]:
    me = ctx.principal.profile
    conditions = ["i.status = :state"]
    params: dict[str, Any] = {"state": state}
    if scope == "mine":
        conditions.append(
            f"(({CURRENT}->>'user_id') = :uid OR (({CURRENT}->>'user_id') IS NULL "
            f"AND ({CURRENT}->>'role') = :role) OR ({CURRENT}->>'user_id') IN (SELECT "
            f"CAST(uid AS text) FROM ({DELEGATORS}) dx WHERE "
            f"{covers_sql('dx.uid', SNAPSHOT_KNOWN, SNAPSHOT_UNIT)}) OR "
            f"(({CURRENT}->>'user_id') IS NULL AND ({CURRENT}->>'role') IN (SELECT role FROM "
            f"({DELEGATORS}) dy WHERE {covers_sql('dy.uid', SNAPSHOT_KNOWN, SNAPSHOT_UNIT)})))"
        )
        params |= {"uid": str(me.app_user_id), "role": me.role, "duid": me.app_user_id}
    elif not (has_permission(ctx.principal, "approval.view_all")
              or has_permission(ctx.principal, "approval.override")):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Requires permission approval.view_all")
    if me.unit_ids:  # the viewer's own plants, whichever list is asked for
        conditions.append(
            f"{SNAPSHOT_KNOWN} AND ({SNAPSHOT_UNIT} IS NULL OR {SNAPSHOT_UNIT} = "
            "ANY(CAST(:scope AS text[])))")
        params["scope"] = [str(u) for u in me.unit_ids]
    where = " WHERE " + " AND ".join(conditions)
    items = await rows(
        ctx, f"{LIST_SQL}{where} ORDER BY i.submitted_at LIMIT :limit OFFSET :offset",
        {**params, "limit": limit, "offset": offset},
    )
    total = await count(
        ctx, f"SELECT count(*) FROM erp.approval_instance i{where}", params)
    return [with_due(i) for i in items], total


async def ensure_visible(ctx: Ctx, approval_id: UUID) -> None:
    """Leave, kaizen and review approvals are personal: show an approval only to people who
    took part in it (the requester or anyone on its route) or who oversee approvals.
    Everyone else gets 404, so its existence is not revealed either."""
    row = await one(
        ctx, "SELECT submitted_by, route_snapshot FROM erp.approval_instance "
        "WHERE approval_id = :id", {"id": approval_id},
    )
    if row is None:
        raise not_found("Approval")
    me = ctx.principal.profile
    if row["submitted_by"] == me.app_user_id:
        return
    snapshot = row["route_snapshot"]
    if not plant_allows(me.unit_ids, snapshot):
        raise not_found("Approval")
    if (
        has_permission(ctx.principal, "approval.view_all")
        or has_permission(ctx.principal, "approval.override")
        or any(holds_step(s, me.app_user_id, me.role) for s in snapshot["steps"])
    ):
        return
    for d in await delegators(ctx, me.app_user_id):
        if plant_allows(d["units"], snapshot) and any(
                holds_step(s, d["uid"], d["role"]) for s in snapshot["steps"]):
            return
    raise not_found("Approval")


async def detail(ctx: Ctx, approval_id: UUID) -> dict[str, Any]:
    row = await one(ctx, f"{LIST_SQL} WHERE i.approval_id = :id", {"id": approval_id})
    if row is None:
        raise not_found("Approval")
    actions = await rows(
        ctx,
        "SELECT a.step_no, a.decision, a.acting_as_role, a.note, a.decided_at, "
        "u.display_name AS actor FROM erp.approval_action a "
        "JOIN erp.app_user u ON u.user_id = a.actor_user_id "
        "WHERE a.approval_id = :id ORDER BY a.step_no", {"id": approval_id},
    )
    instance = await one(
        ctx, "SELECT route_snapshot, submitted_by FROM erp.approval_instance "
        "WHERE approval_id = :id", {"id": approval_id}) or {}
    snapshot = instance["route_snapshot"]
    by_step = {a["step_no"]: a for a in actions}
    steps = []
    for step in snapshot["steps"]:
        action = by_step.get(step["seq"])
        if action is not None:
            state = "SKIPPED" if action["decision"] == "SKIP" else (
                "REJECTED" if action["decision"].endswith("REJECT") else "APPROVED")
        elif row["status"] == "PENDING" and step["seq"] == row["current_step"]:
            state = "CURRENT"
        else:
            state = "WAITING"
        steps.append({"seq": step["seq"], "label": step["label"], "role": step["role"],
                      "state": state, "decided_by": action and action["actor"],
                      "decision": action and action["decision"],
                      "decided_at": action and action["decided_at"],
                      "note": action and action["note"]})
    # the screen offers no decision on one's own request; decide() refuses it whatever it shows
    mine = instance["submitted_by"] == ctx.principal.profile.app_user_id
    return {**with_due(row), "rule": snapshot["rule"], "steps": steps, "submitted_by_me": mine}


# ------------------------------------------------------------------ SLA reminders and escalation
async def sla_sweep(ctx: Ctx) -> dict[str, int]:
    """Queue in-app notifications for approvals past 50% / 90% / 100% of their step SLA.

    Safe to run as often as wanted: each notification is sent once per approval step.
    Past the SLA the approval is escalated one level (Plant Head, or MD if it is already with
    the Plant Head) and the requester is told (BRD section 5).
    """
    pending = [with_due(r) for r in await rows(
        ctx, f"{LIST_SQL} WHERE i.status = 'PENDING'")]
    now = datetime.now(UTC)
    sent = {"reminders": 0, "escalations": 0}
    for item in pending:
        if item["sla_hours"] <= 0:
            continue
        used = (now - item["started"]).total_seconds() / (item["sla_hours"] * 3600) * 100
        step_role = item["step_role"]
        for percent in REMINDER_AT:
            if used >= percent:
                key = f"APPROVAL_REMINDER_{percent}:{item['current_step']}"
                sent["reminders"] += await notify_role(ctx, item["approval_id"], key, step_role)
        if used >= 100:
            key = f"APPROVAL_OVERDUE:{item['current_step']}"
            boss = "MD" if step_role == FALLBACK_HEAD_ROLE else FALLBACK_HEAD_ROLE
            made = await notify_role(ctx, item["approval_id"], key, boss)
            await notify_requester(ctx, item["approval_id"], key)
            sent["escalations"] += made
    return sent


async def notify_role(ctx: Ctx, approval_id: UUID, template: str, role: str | None) -> int:
    """Tell everyone holding a role (on the channels the message uses); returns new in-app ones."""
    if role is None:
        return 0
    found = await one(ctx, "SELECT route_snapshot FROM erp.approval_instance WHERE "
                      "approval_id = :id", {"id": approval_id})
    if found is None:
        return 0
    people = await role_holders(ctx, role, found["route_snapshot"])
    if not people:
        return 0
    return await queue(ctx, people, template, "approval", approval_id,
                       await approval_data_for(ctx, approval_id))


async def notify_requester(ctx: Ctx, approval_id: UUID, template: str) -> None:
    row = await one(ctx, "SELECT submitted_by FROM erp.approval_instance WHERE approval_id = :id",
                    {"id": approval_id})
    if row is not None and row["submitted_by"] is not None:
        await queue(ctx, [row["submitted_by"]], template, "approval", approval_id,
                    await approval_data_for(ctx, approval_id))
