"""Administration: ERP users (profiles). Needs the admin permission. Roles are in `roles.py`.

A person first signs up and joins the V-Rub organization through Better Auth; an administrator
then gives that account an ERP profile here: one role, an optional department, and a plant scope.
A deactivated or locked profile is refused on the person's very next request.
"""

from typing import Any, Literal, Self
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, EmailStr, Field, model_validator
from sqlalchemy import text

from heyyerp_api.admin import auth_service
from heyyerp_api.config import get_settings
from heyyerp_api.masters.common import (
    Ctx,
    Page,
    Paging,
    Strict,
    audit,
    count,
    db_errors,
    not_found,
    one,
    requires,
    rows,
)
from heyyerp_api.rbac.catalog import ADMIN_ONLY, ALL_MODULES
from heyyerp_api.security import apply_overrides, needs_mfa

router = APIRouter(prefix="/admin", tags=["administration"])
manage = requires("admin")
UserStatus = Literal["ACTIVE", "DEACTIVATED", "LOCKED"]


class UserIn(Strict):
    email: EmailStr
    role_code: str
    display_name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, max_length=20)
    department_id: UUID | None = None
    all_plants: bool = False
    unit_ids: list[UUID] = []

    @model_validator(mode="after")
    def _scope(self) -> Self:
        if self.all_plants == bool(self.unit_ids):
            raise ValueError("Give either all_plants=true or a non-empty unit_ids list")
        return self


class InviteIn(UserIn):
    """An invitation may also set the person's access at once: the full lists of permissions and
    modules they should have (the role's defaults, with ticks added or removed)."""

    permissions: list[str] | None = None
    modules: list[str] | None = None


class AccessIn(Strict):
    """The complete access the person should have. What differs from the role is stored."""

    permissions: list[str]
    modules: list[str]


class AccessOut(BaseModel):
    role: str
    editable: bool
    role_permissions: list[str]
    role_modules: list[str]
    permissions: list[str]
    modules: list[str]
    extra_permissions: list[str]
    removed_permissions: list[str]
    extra_modules: list[str]
    removed_modules: list[str]
    mfa_required: bool


class UserPatch(Strict):
    role_code: str | None = None
    display_name: str | None = Field(default=None, min_length=1, max_length=120)
    phone: str | None = Field(default=None, max_length=20)
    department_id: UUID | None = None
    status: UserStatus | None = None
    all_plants: bool | None = None
    unit_ids: list[UUID] | None = None

    @model_validator(mode="after")
    def _scope(self) -> Self:
        if self.all_plants is not None or self.unit_ids is not None:
            if bool(self.all_plants) == bool(self.unit_ids):
                raise ValueError("Give either all_plants=true or a non-empty unit_ids list")
        return self


class UserOut(BaseModel):
    user_id: UUID
    email: str | None
    display_name: str
    phone: str | None
    role: str
    department_id: UUID | None
    status: UserStatus
    all_plants: bool
    unit_ids: list[UUID]
    # Invited but has not yet set a password or joined by company sign-in. Unknown (false) when
    # the sign-in service cannot be asked.
    invited: bool = False


class InvitedOut(UserOut):
    email_sent: bool
    email_note: str | None = None


USER_SQL = (
    "SELECT u.user_id, u.auth_subject, u.email, u.display_name, u.phone, r.code AS role, "
    "u.department_id, u.status, COALESCE((SELECT array_agg(s.unit_id ORDER BY s.unit_id) FROM "
    "erp.user_unit_scope s WHERE s.user_id = u.user_id), ARRAY[]::uuid[]) AS unit_ids "
    "FROM erp.app_user u JOIN erp.role r ON r.tenant_id = u.tenant_id AND r.role_id = u.role_id"
)


def user_out(row: dict[str, Any], invited: bool = False) -> UserOut:
    fields = {k: v for k, v in row.items() if k != "auth_subject"}
    return UserOut(**fields, all_plants=not row["unit_ids"], invited=invited)


async def invited_among(subjects: list[str]) -> set[str]:
    """Of these sign-ins, the ones that have not finished joining (asked of the sign-in service)."""
    if not subjects:
        return set()
    try:
        answer = await auth_service.call("/users/activation", {"ids": subjects}, timeout=3)
    except HTTPException:
        return set()
    return set(subjects) - set(answer.get("activated", subjects))


async def fetch_user(ctx: Ctx, user_id: UUID) -> dict[str, Any] | None:
    return await one(ctx, f"{USER_SQL} WHERE u.user_id = :id", {"id": user_id})


async def replace_scope(ctx: Ctx, user_id: UUID, unit_ids: list[UUID]) -> None:
    await ctx.session.execute(
        text("DELETE FROM erp.user_unit_scope WHERE user_id = :id"), {"id": user_id})
    if unit_ids:
        with db_errors("Plant scope"):
            await ctx.session.execute(
                text("INSERT INTO erp.user_unit_scope(tenant_id, user_id, unit_id) "
                     "SELECT erp.current_tenant_id(), :id, unnest(CAST(:units AS uuid[]))"),
                {"id": user_id, "units": unit_ids},
            )


async def other_active_admins(ctx: Ctx, excluding: UUID) -> int:
    return await count(
        ctx,
        "SELECT count(*) FROM erp.app_user u JOIN erp.role r ON r.role_id = u.role_id "
        "WHERE r.code = 'ADMIN' AND u.status = 'ACTIVE' AND u.user_id <> :id",
        {"id": excluding},
    )


async def role_defaults(ctx: Ctx, role: str) -> tuple[set[str], set[str]]:
    permissions = {r["code"] for r in await rows(
        ctx, "SELECT p.code FROM erp.role r JOIN erp.role_permission rp ON rp.role_id = "
        "r.role_id JOIN erp.permission p ON p.permission_id = rp.permission_id "
        "WHERE r.code = :r", {"r": role})}
    modules = {r["module_code"] for r in await rows(
        ctx, "SELECT m.module_code FROM erp.role r JOIN erp.role_module m ON m.role_id = "
        "r.role_id WHERE r.code = :r", {"r": role})}
    return permissions, modules


async def access_of(ctx: Ctx, user_id: UUID, role: str) -> AccessOut:
    base_permissions, base_modules = await role_defaults(ctx, role)
    changes = [(r["kind"], r["code"], r["effect"]) for r in await rows(
        ctx, "SELECT kind, code, effect FROM erp.user_access_override WHERE user_id = :id",
        {"id": user_id})]
    editable = role != "ADMIN"
    if editable:
        permissions, modules = apply_overrides(base_permissions, base_modules, changes)
    else:
        permissions, modules = base_permissions, base_modules
    return AccessOut(
        role=role, editable=editable,
        role_permissions=sorted(base_permissions), role_modules=sorted(base_modules),
        permissions=sorted(permissions), modules=sorted(modules),
        extra_permissions=sorted(permissions - base_permissions),
        removed_permissions=sorted(base_permissions - permissions),
        extra_modules=sorted(modules - base_modules),
        removed_modules=sorted(base_modules - modules),
        mfa_required=needs_mfa(role, permissions))


async def save_access(ctx: Ctx, user_id: UUID, role: str, has_email: bool,
                      permissions: list[str], modules: list[str]) -> None:
    """Store how the person's access differs from their role's: ticks added, ticks removed."""
    if role == "ADMIN":
        raise HTTPException(status.HTTP_409_CONFLICT, "The ADMIN role's access cannot be changed")
    wanted_permissions, wanted_modules = set(permissions), set(modules)
    base_permissions, base_modules = await role_defaults(ctx, role)
    reserved = sorted(wanted_permissions & ADMIN_ONLY)
    if reserved or "admin" in wanted_modules - base_modules:
        held = reserved + (["admin module"] if "admin" in wanted_modules - base_modules else [])
        raise HTTPException(422, f"Only the ADMIN role may hold: {', '.join(held)}")
    known = {r["code"] for r in await rows(ctx, "SELECT code FROM erp.permission")}
    unknown = sorted(wanted_permissions - known)
    if unknown:
        raise HTTPException(422, f"Unknown permission: {', '.join(unknown)}")
    strange = sorted(wanted_modules - set(ALL_MODULES))
    if strange:
        raise HTTPException(422, f"Unknown module: {', '.join(strange)}")
    if not has_email and needs_mfa(role, wanted_permissions):
        raise HTTPException(422, "These permissions need a second factor; "
                                 "a worker who signs in by SMS cannot have them")
    changes = (
        [("PERMISSION", c, "GRANT") for c in sorted(wanted_permissions - base_permissions)]
        + [("PERMISSION", c, "DENY") for c in sorted(base_permissions - wanted_permissions)]
        + [("MODULE", c, "GRANT") for c in sorted(wanted_modules - base_modules)]
        + [("MODULE", c, "DENY") for c in sorted(base_modules - wanted_modules)])
    await ctx.session.execute(
        text("DELETE FROM erp.user_access_override WHERE user_id = :id"), {"id": user_id})
    for kind, code, effect in changes:
        await ctx.session.execute(
            text("INSERT INTO erp.user_access_override(tenant_id, user_id, kind, code, effect, "
                 "changed_by) VALUES (erp.current_tenant_id(), :id, :kind, :code, :effect, :by)"),
            {"id": user_id, "kind": kind, "code": code, "effect": effect,
             "by": ctx.principal.profile.app_user_id})


@router.get("/users", response_model=Page[UserOut])
async def list_users(
    user_status: UserStatus | None = None,
    role: str | None = None,
    page: Paging = Depends(),
    ctx: Ctx = Depends(manage),
) -> Page[UserOut]:
    conditions: list[str] = []
    params: dict[str, Any] = {}
    if user_status:
        conditions.append("u.status = :status")
        params["status"] = user_status
    if role:
        conditions.append("r.code = :role")
        params["role"] = role.upper()
    where = (" WHERE " + " AND ".join(conditions)) if conditions else ""
    items = await rows(
        ctx, f"{USER_SQL}{where} ORDER BY u.display_name LIMIT :limit OFFSET :offset",
        {**params, "limit": page.limit, "offset": page.offset},
    )
    total = await count(
        ctx, "SELECT count(*) FROM erp.app_user u JOIN erp.role r ON r.role_id = u.role_id"
        f"{where}", params)
    waiting = await invited_among([i["auth_subject"] for i in items])
    return Page(items=[user_out(i, i["auth_subject"] in waiting) for i in items], total=total,
                limit=page.limit, offset=page.offset)


@router.get("/users/{user_id}", response_model=UserOut)
async def get_user(user_id: UUID, ctx: Ctx = Depends(manage)) -> UserOut:
    row = await fetch_user(ctx, user_id)
    if row is None:
        raise not_found("User")
    return user_out(row, row["auth_subject"] in await invited_among([row["auth_subject"]]))


@router.post("/users", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def create_user(body: UserIn, ctx: Ctx = Depends(manage)) -> UserOut:
    account = await one(
        ctx, 'SELECT id, name, email FROM auth."user" WHERE lower(email) = lower(:email)',
        {"email": str(body.email)},
    )
    if account is None:
        raise HTTPException(404, "No sign-in with that email; the person must sign up first")
    member = await one(
        ctx, 'SELECT 1 AS x FROM auth.member m JOIN auth.organization o '
        'ON o.id = m."organizationId" WHERE m."userId" = :id AND o.slug = :slug',
        {"id": account["id"], "slug": get_settings().required_org_slug},
    )
    if member is None:
        raise HTTPException(422, "That person is not a member of the V-Rub organization yet")
    with db_errors("This account already has an ERP profile; user"):
        created = await one(
            ctx,
            "INSERT INTO erp.app_user(tenant_id, auth_subject, role_id, department_id, "
            "display_name, email, phone) SELECT erp.current_tenant_id(), :sub, role_id, "
            ":department_id, :name, :email, :phone FROM erp.role WHERE code = :role AND active "
            "RETURNING user_id",
            {"sub": account["id"], "department_id": body.department_id,
             "name": body.display_name or account["name"], "email": account["email"],
             "phone": body.phone, "role": body.role_code.upper()},
        )
    if created is None:
        raise HTTPException(422, f"Unknown or retired role {body.role_code}")
    await replace_scope(ctx, created["user_id"], [] if body.all_plants else body.unit_ids)
    await audit(ctx, "user.create", "app_user", created["user_id"],
                {"role": body.role_code.upper(), "all_plants": body.all_plants,
                 "unit_ids": body.unit_ids})
    row = await fetch_user(ctx, created["user_id"])
    assert row is not None
    return user_out(row)


class ShopFloorIn(Strict):
    display_name: str = Field(min_length=2, max_length=120)
    phone: str = Field(pattern=r"^(\+\d{10,15}|[6-9]\d{9})$")
    role_code: str
    department_id: UUID | None = None
    all_plants: bool = False
    unit_ids: list[UUID] = []

    @model_validator(mode="after")
    def _scope(self) -> Self:
        if self.all_plants == bool(self.unit_ids):
            raise ValueError("Give either all_plants=true or a non-empty unit_ids list")
        return self


@router.post("/users/shop-floor", response_model=UserOut, status_code=status.HTTP_201_CREATED)
async def add_shop_floor_worker(body: ShopFloorIn, ctx: Ctx = Depends(manage)) -> UserOut:
    """A worker with no e-mail, who signs in on a shop-floor terminal with a code sent by SMS
    (BRD FR-ADM-06). Roles that need a second factor cannot be given such a sign-in."""
    role = body.role_code.upper()
    permissions = [r["code"] for r in await rows(
        ctx, "SELECT p.code FROM erp.role r JOIN erp.role_permission rp ON rp.role_id = "
        "r.role_id JOIN erp.permission p ON p.permission_id = rp.permission_id WHERE r.code = :r",
        {"r": role})]
    if not await one(ctx, "SELECT 1 AS x FROM erp.role WHERE code = :r AND active", {"r": role}):
        raise HTTPException(422, f"Unknown or retired role {body.role_code}")
    if needs_mfa(role, permissions):
        raise HTTPException(422, "This role needs a second factor; it needs an e-mail sign-in")
    made = await auth_service.call("/phone-users",
                                   {"phone": body.phone, "name": body.display_name})
    with db_errors("This number already has an ERP profile; user"):
        created = await one(
            ctx, "INSERT INTO erp.app_user(tenant_id, auth_subject, role_id, department_id, "
            "display_name, phone) SELECT erp.current_tenant_id(), :sub, role_id, :dept, :name, "
            ":phone FROM erp.role WHERE code = :role RETURNING user_id",
            {"sub": made["user_id"], "dept": body.department_id, "name": body.display_name,
             "phone": made["phone"], "role": role})
    assert created is not None
    await replace_scope(ctx, created["user_id"], [] if body.all_plants else body.unit_ids)
    await audit(ctx, "user.create", "app_user", created["user_id"],
                {"role": role, "sign_in": "sms", "phone_ends": made["phone"][-4:],
                 "all_plants": body.all_plants, "unit_ids": body.unit_ids})
    row = await fetch_user(ctx, created["user_id"])
    assert row is not None
    return user_out(row)


@router.post("/users/invite", response_model=InvitedOut, status_code=status.HTTP_201_CREATED)
async def invite_user(body: InviteIn, ctx: Ctx = Depends(manage)) -> InvitedOut:
    """One step for a new person: their sign-in, V-Rub membership and ERP profile. They get a
    one-time link by e-mail and set their own password; nobody else ever knows it. The answer
    says whether the e-mail really left; if not, "Send the invitation again" retries it."""
    if body.display_name is None:
        raise HTTPException(422, "Give the person's name (display_name)")
    role = body.role_code.upper()
    # Check what can be checked before an account is made for nothing.
    if not await one(ctx, "SELECT 1 AS x FROM erp.role WHERE code = :r AND active", {"r": role}):
        raise HTTPException(422, f"Unknown or retired role {body.role_code}")
    if body.unit_ids and await count(
            ctx, "SELECT count(*) FROM erp.unit WHERE unit_id = ANY(CAST(:u AS uuid[]))",
            {"u": body.unit_ids}) != len(set(body.unit_ids)):
        raise HTTPException(422, "A plant does not exist")
    if (body.permissions is None) != (body.modules is None):
        raise HTTPException(422, "Give both permissions and modules, or neither")
    if body.permissions is not None and body.modules is not None:
        await save_access_check(ctx, role, body.permissions, body.modules)
    made = await auth_service.call(
        "/users", {"email": str(body.email), "name": body.display_name})
    created = await create_user(body, ctx)
    if body.permissions is not None and body.modules is not None:
        await save_access(ctx, created.user_id, role, True, body.permissions, body.modules)
        await audit(ctx, "user.access", "app_user", created.user_id,
                    {"permissions": sorted(set(body.permissions)),
                     "modules": sorted(set(body.modules))})
    sent = bool(made.get("email_sent", True))
    note = made.get("email_error")
    if not sent and not note:
        note = "The invitation e-mail was not sent"
    return InvitedOut(**created.model_dump(), email_sent=sent, email_note=note)


async def save_access_check(
    ctx: Ctx, role: str, permissions: list[str], modules: list[str]
) -> None:
    """The same checks as saving, before anything is made (the person has no id yet)."""
    if role == "ADMIN":
        if set(permissions) != (await role_defaults(ctx, role))[0]:
            raise HTTPException(
                status.HTTP_409_CONFLICT, "The ADMIN role's access cannot be changed")
        return
    reserved = sorted(set(permissions) & ADMIN_ONLY)
    if reserved or "admin" in set(modules) - (await role_defaults(ctx, role))[1]:
        raise HTTPException(422, "Only the ADMIN role may hold the admin permissions and module")
    known = {r["code"] for r in await rows(ctx, "SELECT code FROM erp.permission")}
    unknown = sorted(set(permissions) - known)
    if unknown:
        raise HTTPException(422, f"Unknown permission: {', '.join(unknown)}")
    strange = sorted(set(modules) - set(ALL_MODULES))
    if strange:
        raise HTTPException(422, f"Unknown module: {', '.join(strange)}")


@router.get("/users/{user_id}/access", response_model=AccessOut)
async def get_access(user_id: UUID, ctx: Ctx = Depends(manage)) -> AccessOut:
    """The role's access, what was added or removed for this person, and the result."""
    row = await fetch_user(ctx, user_id)
    if row is None:
        raise not_found("User")
    return await access_of(ctx, user_id, row["role"])


@router.put("/users/{user_id}/access", response_model=AccessOut)
async def put_access(user_id: UUID, body: AccessIn, ctx: Ctx = Depends(manage)) -> AccessOut:
    """Set the person's access from the ticks: it applies on their very next request."""
    row = await fetch_user(ctx, user_id)
    if row is None:
        raise not_found("User")
    before = await access_of(ctx, user_id, row["role"])
    await save_access(ctx, user_id, row["role"], bool(row["email"]), body.permissions, body.modules)
    after = await access_of(ctx, user_id, row["role"])
    await audit(ctx, "user.access", "app_user", user_id, {
        "role": row["role"],
        "permissions_added": sorted(set(after.permissions) - set(before.permissions)),
        "permissions_removed": sorted(set(before.permissions) - set(after.permissions)),
        "modules_added": sorted(set(after.modules) - set(before.modules)),
        "modules_removed": sorted(set(before.modules) - set(after.modules))})
    return after


@router.post("/users/{user_id}/reset-password", response_model=dict[str, bool])
async def reset_password(user_id: UUID, ctx: Ctx = Depends(manage)) -> dict[str, bool]:
    """Send the person a one-time link to set a new password, and end their sessions."""
    row = await one(ctx, "SELECT auth_subject FROM erp.app_user WHERE user_id = :id",
                    {"id": user_id})
    if row is None:
        raise not_found("User")
    answer = await auth_service.call(f"/users/{row['auth_subject']}/reset-password")
    sent = bool(answer.get("sent", True))
    await audit(ctx, "user.password_reset", "app_user", user_id, {"email_sent": sent})
    return {"sent": sent}


async def subject_of(ctx: Ctx, user_id: UUID) -> str:
    row = await one(ctx, "SELECT auth_subject FROM erp.app_user WHERE user_id = :id",
                    {"id": user_id})
    assert row is not None
    return str(row["auth_subject"])


async def sign_out_everywhere(ctx: Ctx, user_id: UUID) -> bool:
    """Suspend the person at the sign-in service: their open sessions end and they cannot sign in
    again. The ERP already refuses them on their next request, so a failure here is recorded,
    not fatal."""
    try:
        await auth_service.call(f"/users/{await subject_of(ctx, user_id)}/suspend")
    except HTTPException:
        return False
    return True


@router.patch("/users/{user_id}", response_model=UserOut)
async def update_user(user_id: UUID, body: UserPatch, ctx: Ctx = Depends(manage)) -> UserOut:
    current = await fetch_user(ctx, user_id)
    if current is None:
        raise not_found("User")
    changes = body.model_dump(exclude_unset=True)
    new_role = (body.role_code or current["role"]).upper()
    new_status = body.status or current["status"]
    reviving = new_status == "ACTIVE" and current["status"] != "ACTIVE"
    if ("role_code" in changes or reviving) and not await one(
        ctx, "SELECT 1 AS x FROM erp.role WHERE code = :r AND active", {"r": new_role}
    ):
        raise HTTPException(422, f"Unknown or retired role {new_role}")
    losing_admin = current["role"] == "ADMIN" and current["status"] == "ACTIVE" and (
        new_role != "ADMIN" or new_status != "ACTIVE")
    if losing_admin and (
        user_id == ctx.principal.profile.app_user_id
        or await other_active_admins(ctx, user_id) == 0
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "This would leave no active administrator, or lock you out of your own account",
        )
    if reviving:
        # Lift the sign-in block first: if that fails, the person stays suspended everywhere.
        await auth_service.call(f"/users/{await subject_of(ctx, user_id)}/unsuspend")
    if "role_code" in changes or "department_id" in changes or "display_name" in changes \
            or "phone" in changes or "status" in changes:
        with db_errors("User"):
            updated = await one(
                ctx,
                "UPDATE erp.app_user SET role_id = (SELECT role_id FROM erp.role "
                "WHERE code = :role), department_id = :department_id, "
                "display_name = :name, phone = :phone, status = :status "
                "WHERE user_id = :id RETURNING user_id",
                {"role": new_role, "department_id": changes.get(
                    "department_id", current["department_id"]),
                 "name": body.display_name or current["display_name"],
                 "phone": changes.get("phone", current["phone"]),
                 "status": new_status, "id": user_id},
            )
        assert updated is not None
    if body.all_plants is not None or body.unit_ids is not None:
        await replace_scope(ctx, user_id, [] if body.all_plants else (body.unit_ids or []))
    details: dict[str, Any] = {"changes": changes}
    if current["status"] == "ACTIVE" and new_status != "ACTIVE":
        details["sessions_ended"] = await sign_out_everywhere(ctx, user_id)
    await audit(ctx, "user.update", "app_user", user_id, details)
    row = await fetch_user(ctx, user_id)
    assert row is not None
    return user_out(row)


@router.post("/users/{user_id}/suspend", response_model=UserOut)
async def suspend_user(user_id: UUID, ctx: Ctx = Depends(manage)) -> UserOut:
    """Suspend: no sign-in and no access at all. Their role, plants and extra access are kept."""
    return await update_user(user_id, UserPatch(status="DEACTIVATED"), ctx)


@router.post("/users/{user_id}/unsuspend", response_model=UserOut)
async def unsuspend_user(user_id: UUID, ctx: Ctx = Depends(manage)) -> UserOut:
    """Restore a suspended person to exactly the access they had before."""
    return await update_user(user_id, UserPatch(status="ACTIVE"), ctx)
