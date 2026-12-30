"""Admin accounts: their role, and removing two-factor sign-in for someone who lost their device."""

from typing import Any

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel

from app import mfa
from app.admin_audit import audit_action
from app.database import admin_users_collection
from app.permissions import Role, mfa_enabled, require, role_of
from app.security import is_active_admin

router = APIRouter(prefix="/api/admin/team", tags=["team"])
_FIELDS = {"username": 1, "email": 1, "role": 1, "is_active": 1, "mfa.enabled_at": 1}
AdminId = Path(pattern=r"^[0-9a-f]{24}$")


class TeamMember(BaseModel):
    admin_id: str
    username: str
    email: str
    role: str
    is_active: bool
    mfa_enabled: bool


class RoleBody(BaseModel):
    role: Role


def _out(doc: dict[str, Any]) -> TeamMember:
    return TeamMember(
        admin_id=str(doc["_id"]), username=doc.get("username") or "", email=doc.get("email") or "",
        role=role_of(doc), is_active=is_active_admin(doc), mfa_enabled=mfa_enabled(doc),
    )


def _not_self(admin: dict[str, Any], admin_id: str) -> None:
    # Also keeps at least one owner: the one making the change
    if str(admin["_id"]) == admin_id:
        raise HTTPException(400, detail="Ask another owner to change your own account")


@router.get("", response_model=list[TeamMember])
async def list_team(_: dict[str, Any] = Depends(require("team.manage"))) -> list[TeamMember]:
    return [_out(doc) async for doc in admin_users_collection().find({}, _FIELDS).sort("username", 1)]


@router.patch("/{admin_id}/role", response_model=TeamMember)
async def change_role(
    body: RoleBody, request: Request, admin_id: str = AdminId, admin: dict[str, Any] = Depends(require("team.manage")),
) -> TeamMember:
    _not_self(admin, admin_id)
    async with audit_action(request, admin, "team.role", admin_id):
        # Permissions are read on every request, so this applies to open sessions too.
        result = await admin_users_collection().update_one({"_id": ObjectId(admin_id)}, {"$set": {"role": body.role}})
        if not result.matched_count:
            raise HTTPException(404, detail="Admin not found")
        return _out(await admin_users_collection().find_one({"_id": ObjectId(admin_id)}, _FIELDS))


@router.post("/{admin_id}/mfa-reset", response_model=TeamMember)
async def reset_mfa(
    request: Request, admin_id: str = AdminId, admin: dict[str, Any] = Depends(require("team.manage")),
) -> TeamMember:
    _not_self(admin, admin_id)
    async with audit_action(request, admin, "team.mfa_reset", admin_id):
        if not await mfa.remove(ObjectId(admin_id), end_sessions=True):
            raise HTTPException(404, detail="Admin not found")
        return _out(await admin_users_collection().find_one({"_id": ObjectId(admin_id)}, _FIELDS))
