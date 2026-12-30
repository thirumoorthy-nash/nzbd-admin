"""What each admin role may do. The API enforces it; the portal only hides what would be refused."""

from collections.abc import Awaitable, Callable
from typing import Any, Literal

from fastapi import Depends, HTTPException

from app.config import settings
from app.security import get_current_admin

Role = Literal["owner", "support", "billing", "viewer"]
Permission = Literal[
    "users.read", "users.write", "activity.read", "runs.stop", "invoices.read", "invoices.write",
    "credits.read", "credits.write", "support.read", "support.write", "server.read", "audit.read",
    "announcements.write", "team.manage",
]

_VIEWER: frozenset[str] = frozenset({"users.read", "activity.read", "support.read", "server.read"})
ROLES: dict[str, frozenset[str]] = {
    "viewer": _VIEWER,
    "support": _VIEWER | {"users.write", "runs.stop", "support.write", "credits.read"},
    "billing": frozenset({
        "users.read", "activity.read", "support.read", "invoices.read", "invoices.write",
        "credits.read", "credits.write",
    }),
    "owner": frozenset(Permission.__args__),
}
# Admins created before roles existed keep the access they had.
DEFAULT_ROLE: Role = "owner"


def role_of(admin: dict[str, Any]) -> str:
    return str(admin.get("role") or DEFAULT_ROLE)


def permissions_of(admin: dict[str, Any]) -> frozenset[str]:
    # A role this version does not know grants nothing.
    return ROLES.get(role_of(admin), frozenset())


def mfa_enabled(admin: dict[str, Any]) -> bool:
    return bool((admin.get("mfa") or {}).get("enabled_at"))


def require(permission: Permission) -> Callable[..., Awaitable[dict[str, Any]]]:
    async def dependency(admin: dict[str, Any] = Depends(get_current_admin)) -> dict[str, Any]:
        if settings.ADMIN_REQUIRE_MFA and not mfa_enabled(admin):
            raise HTTPException(403, detail={
                "code": "mfa_required", "message": "Set up two-factor sign-in on the Security page to continue.",
            })
        if permission not in permissions_of(admin):
            raise HTTPException(403, detail="Your admin role does not allow this")
        return admin

    return dependency
