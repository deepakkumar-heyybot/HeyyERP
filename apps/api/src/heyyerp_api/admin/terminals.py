"""Shop-floor terminals on which PIN sign-in works (BRD FR-ADM-07).

The auth service keeps them. Registering one returns its key once: the administrator enters it on
that computer, which then offers PIN sign-in. Disabling a terminal ends its sessions. Only the
administrator may do either, and both are audited; the key is never stored or logged here.
"""

from datetime import datetime

from fastapi import APIRouter, Depends, Path, status
from pydantic import BaseModel, Field

from heyyerp_api.admin import auth_service
from heyyerp_api.masters.common import Ctx, Strict, audit, requires

router = APIRouter(prefix="/admin/terminals", tags=["administration"])
admin = requires("admin")
TerminalId = Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")  # it goes into a path of the auth service


class TerminalIn(Strict):
    name: str = Field(min_length=2, max_length=80)


class TerminalOut(BaseModel):
    terminal_id: str
    name: str
    active: bool
    created_at: datetime


class NewTerminal(BaseModel):
    terminal_id: str
    name: str
    key: str  # shown once


@router.get("", response_model=list[TerminalOut])
async def list_terminals(ctx: Ctx = Depends(admin)) -> list[TerminalOut]:
    found = await auth_service.call("/terminals/list", {})
    return [TerminalOut(**t) for t in found["terminals"]]


@router.post("", response_model=NewTerminal, status_code=status.HTTP_201_CREATED)
async def register_terminal(body: TerminalIn, ctx: Ctx = Depends(admin)) -> NewTerminal:
    made = NewTerminal(**await auth_service.call("/terminals", {"name": body.name.strip()}))
    await audit(ctx, "terminal.register", "terminal", made.terminal_id, {"name": made.name})
    return made


@router.post("/{terminal_id}/disable", response_model=dict[str, bool])
async def disable_terminal(
    terminal_id: str = TerminalId, ctx: Ctx = Depends(admin)
) -> dict[str, bool]:
    await auth_service.call(f"/terminals/{terminal_id}/disable", {})
    await audit(ctx, "terminal.disable", "terminal", terminal_id, {})
    return {"disabled": True}
