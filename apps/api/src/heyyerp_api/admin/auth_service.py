"""The auth service's internal routes, used on an administrator's behalf.

Accounts and sessions belong to the auth service (Better Auth), so the API asks it to make a new
sign-in, send a password reset or end a person's sessions, with the shared secret
`AUTH_INTERNAL_TOKEN`. `override` lets tests put their own stand-in here.
"""

from typing import Any

import httpx
from fastapi import HTTPException, status

from heyyerp_api.config import get_settings

override: dict[str, Any] = {}


async def call(
    path: str, body: dict[str, Any] | None = None, timeout: float = 15,
) -> dict[str, Any]:
    """POST to an internal route; 503 if it is not set up or cannot be reached."""
    if "call" in override:
        return await override["call"](path, body or {})  # type: ignore[no-any-return]
    cfg = get_settings()
    if not cfg.auth_internal_token:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                            "User accounts cannot be managed: AUTH_INTERNAL_TOKEN is not set")
    try:
        async with httpx.AsyncClient(base_url=cfg.auth_base_url, timeout=timeout) as client:
            answer = await client.post(
                f"/internal{path}", json=body or {},
                headers={"Authorization": f"Bearer {cfg.auth_internal_token}"})
    except httpx.HTTPError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE,
                            "Authentication service unavailable") from exc
    if answer.status_code >= 300:
        # 404 here means the two services do not share the same secret, or an unknown account.
        raise HTTPException(status.HTTP_502_BAD_GATEWAY,
                            f"The authentication service refused ({answer.status_code})")
    return dict(answer.json())
