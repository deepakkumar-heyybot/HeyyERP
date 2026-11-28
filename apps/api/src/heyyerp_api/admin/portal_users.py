"""Customer portal logins, opened and closed by the administrator (BRD FR-SAL-10).

The auth service makes the sign-in (not a member of the company's organization) and sends the person
a link to set their password; here it is linked to one customer. A staff e-mail address or sign-in
is never given portal access. Closing it ends the person's sessions.
"""

from uuid import UUID

from email_validator import EmailNotValidError, validate_email
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field, field_validator

from heyyerp_api.admin import auth_service
from heyyerp_api.masters.common import Ctx, Strict, audit, not_found, one, requires, rows

router = APIRouter(prefix="/admin/portal-users", tags=["administration"])
admin = requires("admin")


class PortalUserIn(Strict):
    customer_id: UUID
    email: str = Field(min_length=5, max_length=200)
    name: str = Field(min_length=2, max_length=120)

    @field_validator("email")
    @classmethod
    def an_address(cls, value: str) -> str:
        try:
            return str(validate_email(value.strip(), check_deliverability=False,
                                      test_environment=True).normalized).lower()
        except EmailNotValidError as exc:
            raise ValueError("Give a valid e-mail address") from exc


class PortalUserOut(BaseModel):
    portal_user_id: UUID
    customer_id: UUID
    customer_name: str
    email: str
    name: str
    active: bool


SELECT = ("SELECT p.portal_user_id, p.customer_id, c.name AS customer_name, p.email, p.name, "
          "p.active FROM erp.portal_user p JOIN erp.customer c ON c.customer_id = p.customer_id")


async def load(ctx: Ctx, portal_user_id: UUID) -> PortalUserOut:
    row = await one(ctx, f"{SELECT} WHERE p.portal_user_id = :id", {"id": portal_user_id})
    if row is None:
        raise not_found("Portal user")
    return PortalUserOut(**row)


@router.get("", response_model=list[PortalUserOut])
async def listing(customer_id: UUID | None = None, ctx: Ctx = Depends(admin)
                  ) -> list[PortalUserOut]:
    found = await rows(
        ctx, f"{SELECT} WHERE CAST(:c AS uuid) IS NULL OR p.customer_id = :c ORDER BY c.name, "
        "p.email", {"c": customer_id})
    return [PortalUserOut(**r) for r in found]


@router.post("", response_model=PortalUserOut, status_code=status.HTTP_201_CREATED)
async def open_access(body: PortalUserIn, ctx: Ctx = Depends(admin)) -> PortalUserOut:
    if await one(ctx, "SELECT 1 AS x FROM erp.customer WHERE customer_id = :c AND active",
                 {"c": body.customer_id}) is None:
        raise HTTPException(422, "The customer does not exist or is inactive")
    staff = HTTPException(status.HTTP_409_CONFLICT,
                          "That address belongs to a staff account; use the customer's own")
    if await one(ctx, "SELECT 1 AS x FROM erp.app_user WHERE lower(email) = :e",
                 {"e": body.email}):
        raise staff
    if await one(ctx, "SELECT 1 AS x FROM erp.portal_user WHERE email = :e", {"e": body.email}):
        raise HTTPException(status.HTTP_409_CONFLICT, "That address already has portal access")
    made = await auth_service.call("/portal-users", {"email": body.email, "name": body.name})
    if await one(ctx, "SELECT 1 AS x FROM erp.app_user WHERE auth_subject = :s",
                 {"s": made["user_id"]}):
        raise staff
    created = await one(
        ctx, "INSERT INTO erp.portal_user(tenant_id, customer_id, auth_subject, email, name, "
        "created_by) VALUES (erp.current_tenant_id(), :c, :s, :e, :n, :me) RETURNING "
        "portal_user_id", {"c": body.customer_id, "s": made["user_id"], "e": body.email,
                           "n": body.name, "me": ctx.principal.profile.app_user_id})
    assert created is not None
    await audit(ctx, "portal.open", "portal_user", created["portal_user_id"],
                {"customer_id": body.customer_id, "email": body.email})
    return await load(ctx, created["portal_user_id"])


@router.post("/{portal_user_id}/deactivate", response_model=PortalUserOut)
async def close_access(portal_user_id: UUID, ctx: Ctx = Depends(admin)) -> PortalUserOut:
    row = await one(ctx, "UPDATE erp.portal_user SET active = false WHERE portal_user_id = :id "
                    "RETURNING auth_subject", {"id": portal_user_id})
    if row is None:
        raise not_found("Portal user")
    await auth_service.call(f"/users/{row['auth_subject']}/revoke-sessions")
    await audit(ctx, "portal.close", "portal_user", portal_user_id, {})
    return await load(ctx, portal_user_id)
