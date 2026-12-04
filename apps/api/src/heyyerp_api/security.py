"""Trusted request authentication and authorisation.

A request is trusted only after four checks: the Better Auth session is valid (asked of the auth
service), the person belongs to the V-Rub organization, the organization maps to an ERP tenant,
and the account has an active ERP profile (app_user) whose role grants permissions and modules.
Only then is request.state.tenant_id set for get_tenant_session. The tenant is never read from
the client, and permissions come from the database, never from the browser.
"""

import logging
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx
from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from heyyerp_api.config import get_settings
from heyyerp_api.db import get_session
from heyyerp_api.rbac.catalog import ADMIN_ONLY

log = logging.getLogger("heyyerp.security")

# BRD section 9.4. Keep in sync with MFA_REQUIRED_ROLES in src/auth-contract.ts.
MFA_REQUIRED_ROLES = frozenset({"ADMIN", "MD", "ACCOUNTS"})
# Roles are editable, so the money rights bring the second factor with them whatever the role is.
MFA_PERMISSIONS = frozenset({"fin.voucher", "fin.bill", "fin.pay"})


SHOP_FLOOR_METHODS = frozenset({"pin", "otp"})


def needs_mfa(role: str, permissions: Iterable[str]) -> bool:
    return role in MFA_REQUIRED_ROLES or not MFA_PERMISSIONS.isdisjoint(permissions)


@dataclass(frozen=True)
class Profile:
    """The caller's ERP profile: one role, its permissions and modules, and plant scope."""

    app_user_id: UUID
    display_name: str
    role: str
    permissions: frozenset[str]
    modules: frozenset[str]
    unit_ids: frozenset[UUID] | None  # None means all plants
    mfa_for_all: bool = False  # the company setting mfaForAll


@dataclass(frozen=True)
class Principal:
    user_id: str  # Better Auth account id
    email: str
    email_verified: bool
    organization_id: str
    two_factor_enabled: bool
    tenant_id: UUID
    profile: Profile
    sign_in_method: str = "password"  # "password", "pin" or "otp" (shop floor), "sso"

    @property
    def role(self) -> str:
        return self.profile.role

    @property
    def mfa_required(self) -> bool:
        # The company switch asks everyone for the code, except a shop-floor PIN or SMS sign-in,
        # which has no second factor to give.
        everyone = self.profile.mfa_for_all and self.sign_in_method not in SHOP_FLOOR_METHODS
        return everyone or needs_mfa(self.profile.role, self.profile.permissions)

    def may_see_unit(self, unit_id: UUID | None) -> bool:
        scope = self.profile.unit_ids
        return scope is None or (unit_id is not None and unit_id in scope)


async def fetch_auth_session(
    cookie: str | None, transport: httpx.AsyncBaseTransport | None = None
) -> dict[str, Any] | None:
    """Ask the auth service who the cookie belongs to. None means not signed in."""
    if not cookie:
        return None
    # ponytail: one HTTP call per request; enable Better Auth cookieCache if latency matters.
    settings = get_settings()
    async with httpx.AsyncClient(
        base_url=settings.auth_base_url,
        timeout=httpx.Timeout(settings.auth_timeout_seconds, connect=5.0),
        transport=transport,
    ) as client:
        try:
            response = await client.get("/api/auth/get-session", headers={"cookie": cookie})
        except httpx.HTTPError as exc:
            log.warning("auth service unavailable: %s", type(exc).__name__)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Authentication service unavailable"
            ) from exc
    if response.status_code >= 500 or response.status_code == 429:
        # Throttled or down is not the same as signed out; never report it as a 401.
        log.warning("auth service unavailable: HTTP %s", response.status_code)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, "Authentication service unavailable"
        )
    if response.status_code != 200:
        return None
    try:
        body = response.json()
    except ValueError:
        return None
    return body if isinstance(body, dict) and body.get("user") else None


async def fetch_membership(db: AsyncSession, user_id: str) -> tuple[str, tuple[str, ...]] | None:
    """Return (organization_id, Better Auth roles) for the user in the V-Rub organization."""
    row = (
        await db.execute(
            text(
                'SELECT o.id, m.role FROM auth.member m '
                'JOIN auth.organization o ON o.id = m."organizationId" '
                'WHERE m."userId" = :user_id AND o.slug = :slug'
            ),
            {"user_id": user_id, "slug": get_settings().required_org_slug},
        )
    ).first()
    if row is None:
        return None
    # Better Auth stores several roles as a comma-separated string.
    roles = tuple(part.strip().upper() for part in str(row[1]).split(",") if part.strip())
    return str(row[0]), roles


def mapped_tenant() -> UUID:
    settings = get_settings()
    tenant_id = settings.org_tenant_map.get(settings.required_org_slug)
    if tenant_id is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Organization is not mapped to a tenant")
    return tenant_id


def apply_overrides(
    permissions: Iterable[str], modules: Iterable[str], changes: Iterable[Any],
) -> tuple[set[str], set[str]]:
    """The role's access, plus the person's extras, minus what the administrator took away.
    A permission only ADMIN may hold is never added, whatever the table says."""
    granted: dict[str, set[str]] = {"PERMISSION": set(permissions), "MODULE": set(modules)}
    for kind, code, effect in changes:
        if effect == "GRANT" and not (kind == "PERMISSION" and code in ADMIN_ONLY):
            granted[kind].add(code)
    for kind, code, effect in changes:
        if effect == "DENY":
            granted[kind].discard(code)
    return granted["PERMISSION"], granted["MODULE"]


async def fetch_profile(db: AsyncSession, tenant_id: UUID, auth_user_id: str) -> Profile | None:
    """Load the ERP profile for a sign-in. Runs under the tenant's row-level security."""
    await db.execute(
        text("SELECT set_config('app.tenant_id', :tenant_id, true)"), {"tenant_id": str(tenant_id)}
    )
    user = (
        await db.execute(
            text(
                "SELECT u.user_id, u.display_name, u.status, u.role_id, r.code AS role "
                "FROM erp.app_user u JOIN erp.role r "
                "ON r.tenant_id = u.tenant_id AND r.role_id = u.role_id "
                "WHERE u.auth_subject = :subject"
            ),
            {"subject": auth_user_id},
        )
    ).mappings().first()
    if user is None:
        return None
    if user["status"] != "ACTIVE":
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, f"Your ERP account is {str(user['status']).lower()}"
        )
    role_id = {"role_id": user["role_id"]}

    async def column(sql: str, params: dict[str, Any]) -> list[Any]:
        return [row[0] for row in (await db.execute(text(sql), params)).all()]

    permissions = await column(
        "SELECT p.code FROM erp.role_permission rp JOIN erp.permission p "
        "ON p.permission_id = rp.permission_id WHERE rp.role_id = :role_id", role_id)
    modules = await column(
        "SELECT module_code FROM erp.role_module WHERE role_id = :role_id", role_id)
    units = await column(
        "SELECT unit_id FROM erp.user_unit_scope WHERE user_id = :user_id",
        {"user_id": user["user_id"]})
    if user["role"] != "ADMIN":  # the administrator role is never trimmed or topped up
        changes = (await db.execute(
            text("SELECT kind, code, effect FROM erp.user_access_override WHERE user_id = :id"),
            {"id": user["user_id"]})).all()
        granted, opened = apply_overrides(permissions, modules, changes)
        permissions, modules = list(granted), list(opened)
    switch = (await db.execute(text(
        "SELECT setting_value FROM erp.business_setting WHERE setting_key = 'mfaForAll' "
        "AND effective_from <= now() AND (effective_to IS NULL OR effective_to > now()) "
        "ORDER BY effective_from DESC LIMIT 1"))).scalar()
    return Profile(
        mfa_for_all=switch is True or switch == "true",
        app_user_id=user["user_id"],
        display_name=user["display_name"],
        role=user["role"],
        permissions=frozenset(permissions),
        modules=frozenset(modules),
        unit_ids=frozenset(units) or None,
    )


async def current_auth_session(request: Request) -> dict[str, Any] | None:
    return await fetch_auth_session(request.headers.get("cookie"))


async def current_membership(
    auth: dict[str, Any] | None = Depends(current_auth_session),
    db: AsyncSession = Depends(get_session),
) -> tuple[str, tuple[str, ...]] | None:
    return await fetch_membership(db, auth["user"]["id"]) if auth else None


async def current_profile(
    auth: dict[str, Any] | None = Depends(current_auth_session),
    membership: tuple[str, tuple[str, ...]] | None = Depends(current_membership),
    db: AsyncSession = Depends(get_session),
) -> Profile | None:
    try:
        if auth is None or membership is None:
            return None
        return await fetch_profile(db, mapped_tenant(), auth["user"]["id"])
    finally:
        # Give the connection back before the route takes one of its own. A request that held both
        # would deadlock the pool: as many requests at once as it is large, each waiting for a
        # second connection that none of them lets go of.
        await db.close()


async def authenticate(
    auth: dict[str, Any] | None = Depends(current_auth_session),
    membership: tuple[str, tuple[str, ...]] | None = Depends(current_membership),
    profile: Profile | None = Depends(current_profile),
) -> Principal:
    """Signed in, email verified, V-Rub member with an active ERP profile. MFA is not checked."""
    if auth is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not signed in")
    user = auth["user"]
    if not user.get("emailVerified"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Email address is not verified")
    if membership is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not a member of the V-Rub organization")
    if profile is None:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "No ERP profile for this account; ask an administrator"
        )
    return Principal(
        user_id=user["id"],
        email=user.get("email", ""),
        email_verified=True,
        organization_id=membership[0],
        two_factor_enabled=bool(user.get("twoFactorEnabled")),
        tenant_id=mapped_tenant(),
        profile=profile,
        sign_in_method=str((auth.get("session") or {}).get("method") or "password"),
    )


async def require_principal(
    request: Request, principal: Principal = Depends(authenticate)
) -> Principal:
    """Full ERP access check; use on every protected route. Sets the trusted tenant."""
    # The auth service asks for the second factor only on a password sign-in, so a PIN or a
    # company-account session must not reach a role that needs one.
    trusted_sso = (principal.sign_in_method == "sso" and get_settings().sso_satisfies_mfa)
    if principal.mfa_required and principal.sign_in_method != "password" and not trusted_sso:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Your role must sign in with the password and the second factor")
    if principal.mfa_required and not (principal.two_factor_enabled or trusted_sso):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Two-factor authentication is required for your role"
        )
    request.state.tenant_id = principal.tenant_id
    request.state.principal = principal
    return principal


def has_permission(principal: Principal, permission: str) -> bool:
    return permission in principal.profile.permissions
