"""Administration of roles (FR-ADM-02): what each role may open and do, and custom roles.

Roles, their modules and their permissions are data. The administrator changes them, makes a custom
role as a copy of another and retires a custom role that is no longer used; a change applies on each
user's very next request. What cannot be changed, so that nobody can raise their own power or lock
everybody out: the ADMIN role itself, and the permissions `admin` and `approval.override`, which
only ADMIN holds (BRD section 3). A role that can book, pay or post money needs the second factor
whatever it is called. Standard roles cannot be retired, and a role in use cannot be retired.
Approval rules name roles one by one, so a copy of a role does not approve for its source until a
rule names it. Nothing is deleted.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import text

from heyyerp_api.masters.common import Ctx, Strict, audit, db_errors, not_found, one, requires, rows
from heyyerp_api.rbac.catalog import ADMIN_ONLY, ALL_MODULES
from heyyerp_api.security import needs_mfa

router = APIRouter(prefix="/admin", tags=["administration"])
manage = requires("admin")


class PermissionOut(BaseModel):
    code: str
    description: str
    grantable: bool


class RoleOut(BaseModel):
    role_id: UUID
    code: str
    name: str
    is_system: bool
    active: bool
    editable: bool
    mfa_required: bool
    user_count: int
    permissions: list[str]
    modules: list[str]


class RoleIn(Strict):
    code: str = Field(pattern=r"^[A-Z][A-Z0-9_]{1,29}$")
    name: str = Field(min_length=2, max_length=80)
    clone_from: str
    permissions: list[str] | None = None  # None: as the source has them
    modules: list[str] | None = None


class RolePatch(Strict):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    permissions: list[str] | None = None
    modules: list[str] | None = None
    active: bool | None = None


def refuse(message: str, code: int = status.HTTP_422_UNPROCESSABLE_ENTITY) -> HTTPException:
    return HTTPException(code, message)


async def fetch_roles(ctx: Ctx, role_id: UUID | None = None) -> list[RoleOut]:
    where, params = (" WHERE r.role_id = :id", {"id": role_id}) if role_id else ("", {})
    found = await rows(
        ctx, "SELECT r.role_id, r.code, r.name, r.is_system, r.active, "
        "(SELECT count(*) FROM erp.app_user u WHERE u.role_id = r.role_id AND u.status <> "
        "'DEACTIVATED') AS user_count, "
        "ARRAY(SELECT p.code FROM erp.role_permission rp JOIN erp.permission p ON "
        "p.permission_id = rp.permission_id WHERE rp.role_id = r.role_id ORDER BY p.code) AS "
        "permissions, ARRAY(SELECT m.module_code FROM erp.role_module m WHERE m.role_id = "
        f"r.role_id ORDER BY m.module_code) AS modules FROM erp.role r{where} ORDER BY r.code",
        params)
    return [RoleOut(**r, editable=r["code"] != "ADMIN",
                    mfa_required=needs_mfa(r["code"], r["permissions"])) for r in found]


async def fetch_role(ctx: Ctx, role_id: UUID) -> RoleOut:
    found = await fetch_roles(ctx, role_id)
    if not found:
        raise not_found("Role")
    return found[0]


async def check_grants(ctx: Ctx, permissions: list[str], modules: list[str]) -> None:
    reserved = sorted(set(permissions) & ADMIN_ONLY)
    if reserved:
        raise refuse(f"Only the ADMIN role may hold: {', '.join(reserved)}")
    known = {r["code"] for r in await rows(ctx, "SELECT code FROM erp.permission")}
    unknown = sorted(set(permissions) - known)
    if unknown:
        raise refuse(f"Unknown permission: {', '.join(unknown)}")
    strange = sorted(set(modules) - set(ALL_MODULES))
    if strange:
        raise refuse(f"Unknown module: {', '.join(strange)}")


async def replace_permissions(ctx: Ctx, role_id: UUID, permissions: list[str]) -> None:
    await ctx.session.execute(
        text("DELETE FROM erp.role_permission WHERE role_id = :id"), {"id": role_id})
    await ctx.session.execute(
        text("INSERT INTO erp.role_permission(tenant_id, role_id, permission_id) "
             "SELECT erp.current_tenant_id(), :id, permission_id FROM erp.permission "
             "WHERE code = ANY(CAST(:codes AS text[]))"),
        {"id": role_id, "codes": sorted(set(permissions))})


async def replace_modules(ctx: Ctx, role_id: UUID, modules: list[str]) -> None:
    await ctx.session.execute(
        text("DELETE FROM erp.role_module WHERE role_id = :id"), {"id": role_id})
    await ctx.session.execute(
        text("INSERT INTO erp.role_module(tenant_id, role_id, module_code) "
             "SELECT erp.current_tenant_id(), :id, unnest(CAST(:codes AS text[]))"),
        {"id": role_id, "codes": sorted(set(modules))})


async def uses_of(ctx: Ctx, role: RoleOut) -> list[str]:
    """Why the role cannot be retired: whatever still depends on it."""
    found = await one(
        ctx, "SELECT (SELECT count(*) FROM erp.app_user WHERE role_id = :id AND status <> "
        "'DEACTIVATED') AS users, (SELECT count(*) FROM erp.approval_rule_step s JOIN "
        "erp.approval_rule a ON a.rule_id = s.rule_id WHERE s.role_id = :id AND "
        "(a.active_to IS NULL OR a.active_to > now())) AS steps, (SELECT count(*) FROM "
        "erp.department WHERE head_role_id = :id AND active) AS departments, (SELECT count(*) "
        "FROM erp.approval_instance WHERE status = 'PENDING' AND route_snapshot->'steps' @> "
        "jsonb_build_array(jsonb_build_object('role', CAST(:code AS text)))) AS pending",
        {"id": role.role_id, "code": role.code})
    assert found is not None
    labels = (("users", "user(s) hold it"), ("steps", "approval rule step(s) name it"),
              ("departments", "department(s) have it as head role"),
              ("pending", "pending approval(s) are routed to it"))
    return [f"{found[key]} {label}" for key, label in labels if found[key]]


@router.get("/permissions", response_model=list[PermissionOut])
async def list_permissions(ctx: Ctx = Depends(manage)) -> list[PermissionOut]:
    found = await rows(ctx, "SELECT code, description FROM erp.permission ORDER BY code")
    return [PermissionOut(**p, grantable=p["code"] not in ADMIN_ONLY) for p in found]


@router.get("/modules", response_model=list[str])
async def list_modules(ctx: Ctx = Depends(manage)) -> list[str]:
    return ALL_MODULES


@router.get("/roles", response_model=list[RoleOut])
async def list_roles(ctx: Ctx = Depends(manage)) -> list[RoleOut]:
    return await fetch_roles(ctx)


@router.get("/roles/{role_id}", response_model=RoleOut)
async def get_role(role_id: UUID, ctx: Ctx = Depends(manage)) -> RoleOut:
    return await fetch_role(ctx, role_id)


@router.post("/roles", response_model=RoleOut, status_code=status.HTTP_201_CREATED)
async def create_role(body: RoleIn, ctx: Ctx = Depends(manage)) -> RoleOut:
    """A custom role, as a copy of another (not ADMIN), optionally changed at once."""
    source = next((r for r in await fetch_roles(ctx)
                   if r.code == body.clone_from.upper() and r.active), None)
    if source is None or source.code == "ADMIN":
        raise refuse(f"Cannot copy the role {body.clone_from}")
    permissions = source.permissions if body.permissions is None else body.permissions
    modules = source.modules if body.modules is None else body.modules
    await check_grants(ctx, permissions, modules)
    with db_errors("A role with this code already exists; role"):
        made = await one(
            ctx, "INSERT INTO erp.role(tenant_id, code, name) VALUES (erp.current_tenant_id(), "
            ":code, :name) RETURNING role_id", {"code": body.code, "name": body.name})
    assert made is not None
    await replace_permissions(ctx, made["role_id"], permissions)
    await replace_modules(ctx, made["role_id"], modules)
    await audit(ctx, "role.create", "role", made["role_id"], {
        "code": body.code, "cloned_from": source.code, "permissions": sorted(set(permissions)),
        "modules": sorted(set(modules))})
    return await fetch_role(ctx, made["role_id"])


@router.patch("/roles/{role_id}", response_model=RoleOut)
async def update_role(role_id: UUID, body: RolePatch, ctx: Ctx = Depends(manage)) -> RoleOut:
    """Rename a role, replace its permissions or modules, or retire or revive a custom role."""
    await rows(ctx, "SELECT role_id FROM erp.role WHERE role_id = :id FOR UPDATE", {"id": role_id})
    before = await fetch_role(ctx, role_id)
    if not before.editable:
        raise refuse("The ADMIN role cannot be changed", status.HTTP_409_CONFLICT)
    await check_grants(ctx, body.permissions or [], body.modules or [])
    if body.active is False and before.active:
        if before.is_system:
            raise refuse("A standard role cannot be retired", status.HTTP_409_CONFLICT)
        held_by = await uses_of(ctx, before)
        if held_by:
            raise refuse(f"The role is in use: {'; '.join(held_by)}", status.HTTP_409_CONFLICT)
    if body.name is not None or body.active is not None:
        await rows(
            ctx, "UPDATE erp.role SET name = :name, active = :active WHERE role_id = :id "
            "RETURNING role_id",
            {"id": role_id, "name": body.name or before.name,
             "active": before.active if body.active is None else body.active})
    if body.permissions is not None:
        await replace_permissions(ctx, role_id, body.permissions)
    if body.modules is not None:
        await replace_modules(ctx, role_id, body.modules)
    after = await fetch_role(ctx, role_id)
    # The seed command leaves a role alone once an administrator has changed it (this entry).
    await audit(ctx, "role.update", "role", role_id, {
        "code": before.code, "name": after.name, "active": after.active,
        "permissions_added": sorted(set(after.permissions) - set(before.permissions)),
        "permissions_removed": sorted(set(before.permissions) - set(after.permissions)),
        "modules_added": sorted(set(after.modules) - set(before.modules)),
        "modules_removed": sorted(set(before.modules) - set(after.modules))})
    return after
