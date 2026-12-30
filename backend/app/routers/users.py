from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pymongo import ReturnDocument

from app.admin_audit import audit_action
from app.database import user_sessions_collection, users_collection
from app.mailer import send_activation_email
from app.schemas import StatusUpdate, UserListResponse, UserOut
from app.security import get_current_admin

router = APIRouter(prefix="/api/admin/users", tags=["users"])

# The main app bumps last_seen_at on every authenticated request, so a live session
# seen within this window means the user is currently online
ONLINE_WINDOW = timedelta(minutes=5)

# Never read secrets out of the users collection
_PROJECTION = {
    "_id": 0,
    "user_id": 1,
    "username": 1,
    "email": 1,
    "first_name": 1,
    "last_name": 1,
    "company_name": 1,
    "phone_number": 1,
    "is_active": 1,
    "email_verified": 1,
    "created_at": 1,
}


def _as_utc(value: Any) -> Any:
    # Mongo returns naive UTC datetimes; tag them so the UI shows local time correctly
    if isinstance(value, datetime) and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _sort_ts(value: datetime | None) -> float:
    return value.timestamp() if value else float("-inf")


async def _session_times(user_id: str | None = None) -> dict[str, dict[str, Any]]:
    # Every login creates a user_sessions doc, so the newest created_at is the last login
    pipeline: list[dict[str, Any]] = [{"$match": {"user_id": user_id}}] if user_id else []
    pipeline.append(
        {
            "$group": {
                "_id": "$user_id",
                "last_login_at": {"$max": "$created_at"},
                "last_seen_at": {"$max": "$last_seen_at"},
                # Only sessions that haven't been logged out / replaced count as live
                "active_seen_at": {
                    "$max": {
                        "$cond": [{"$eq": ["$status", "active"]}, "$last_seen_at", None]
                    }
                },
            }
        }
    )
    cursor = user_sessions_collection().aggregate(pipeline)
    return {str(doc["_id"]): doc async for doc in cursor}


def _is_online(active_seen_at: Any) -> bool:
    active_seen_at = _as_utc(active_seen_at)
    if not isinstance(active_seen_at, datetime):
        return False
    return datetime.now(timezone.utc) - active_seen_at <= ONLINE_WINDOW


def _to_user_out(doc: dict[str, Any], sessions: dict[str, Any] | None = None) -> UserOut:
    sessions = sessions or {}
    return UserOut(
        **{
            **doc,
            "created_at": _as_utc(doc.get("created_at")),
            "last_login_at": _as_utc(sessions.get("last_login_at")),
            "last_seen_at": _as_utc(sessions.get("last_seen_at")),
            "is_online": _is_online(sessions.get("active_seen_at")),
            # The main app treats a missing is_active as active
            "is_active": doc.get("is_active", True) is not False,
            "email_verified": bool(doc.get("email_verified", False)),
        }
    )


@router.get("", response_model=UserListResponse)
async def list_users(_: dict[str, Any] = Depends(get_current_admin)) -> UserListResponse:
    sessions = await _session_times()
    cursor = users_collection().find({}, _PROJECTION)
    users = [_to_user_out(doc, sessions.get(doc.get("user_id"))) async for doc in cursor]
    # Most recently active first (falling back to last login for sessions without
    # last_seen_at); users who never logged in go last, newest sign-up first
    users.sort(
        key=lambda u: (_sort_ts(u.last_seen_at or u.last_login_at), _sort_ts(u.created_at)),
        reverse=True,
    )
    return UserListResponse(users=users, total=len(users))


@router.patch("/{user_id}/status", response_model=UserOut)
async def update_user_status(
    user_id: str,
    body: StatusUpdate,
    request: Request,
    admin: dict[str, Any] = Depends(get_current_admin),
) -> UserOut:
    action = "user.activate" if body.is_active else "user.deactivate"
    async with audit_action(request, admin, action, user_id) as audit:
        updated = await users_collection().find_one_and_update(
            {"user_id": user_id},
            {"$set": {"is_active": body.is_active, "updated_at": datetime.now(timezone.utc)}},
            projection=_PROJECTION,
            return_document=ReturnDocument.AFTER,
        )
        if updated is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
        sessions = await _session_times(user_id)
        user = _to_user_out(updated, sessions.get(user_id))
        # The status change stands even if the email fails; the UI reports it
        if body.is_active and body.notify:
            name = " ".join(filter(None, [user.first_name, user.last_name])) or user.username
            user.notification_sent = await send_activation_email(user.email, name)
        return user
