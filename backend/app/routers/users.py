import asyncio
from datetime import datetime, timedelta, timezone
import re
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo import ReturnDocument

from app.admin_audit import audit_action
from app.database import user_sessions_collection, users_collection, utc
from app.mailer import send_activation_email
from app.permissions import require
from app.schemas import StatusUpdate, UserDetail, UserListResponse, UserOut, UserSession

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


# Every login creates a user_sessions doc, so the newest created_at is the last login
_SESSION_TIMES = {
    "$group": {
        "_id": "$user_id",
        "last_login_at": {"$max": "$created_at"},
        "last_seen_at": {"$max": "$last_seen_at"},
        # Only sessions that haven't been logged out / replaced count as live
        "active_seen_at": {"$max": {"$cond": [{"$eq": ["$status", "active"]}, "$last_seen_at", None]}},
    }
}
_SEARCH_FIELDS = ("first_name", "last_name", "username", "email", "company_name", "user_id")
_STATUS_QUERY: dict[str, dict[str, Any]] = {
    # The main app treats a missing is_active as active
    "active": {"is_active": {"$ne": False}}, "inactive": {"is_active": False}, "all": {},
}
MAX_IDS = 200
RECENT_SESSIONS = 10


def _search(q: str | None) -> dict[str, Any]:
    """Every word must appear in some field, so "ada love" finds Ada Lovelace."""
    words = (q or "").split()
    if not words:
        return {}
    return {"$and": [
        {"$or": [{name: {"$regex": re.escape(word), "$options": "i"}} for name in _SEARCH_FIELDS]} for word in words
    ]}


async def _session_times(user_id: str) -> dict[str, Any] | None:
    pipeline = [{"$match": {"user_id": user_id}}, _SESSION_TIMES]
    rows = await user_sessions_collection().aggregate(pipeline).to_list(length=1)
    return rows[0] if rows else None


def _is_online(active_seen_at: Any) -> bool:
    active_seen_at = utc(active_seen_at)
    if not isinstance(active_seen_at, datetime):
        return False
    return datetime.now(timezone.utc) - active_seen_at <= ONLINE_WINDOW


def _to_user_out(doc: dict[str, Any], sessions: dict[str, Any] | None = None) -> UserOut:
    sessions = sessions or {}
    return UserOut(
        **{
            **doc,
            "created_at": utc(doc.get("created_at")),
            "last_login_at": utc(sessions.get("last_login_at")),
            "last_seen_at": utc(sessions.get("last_seen_at")),
            "is_online": _is_online(sessions.get("active_seen_at")),
            # The main app treats a missing is_active as active
            "is_active": doc.get("is_active", True) is not False,
            "email_verified": bool(doc.get("email_verified", False)),
        }
    )


@router.get("", response_model=UserListResponse)
async def list_users(
    q: str | None = Query(default=None, max_length=120),
    status_filter: Literal["all", "active", "inactive"] = Query(default="all", alias="status"),
    ids: str | None = Query(default=None, max_length=8000, description="Comma-separated user IDs"),
    page: int = Query(default=1, ge=1, le=10_000),
    limit: int = Query(default=50, ge=1, le=MAX_IDS),
    _: dict[str, Any] = Depends(require("users.read")),
) -> UserListResponse:
    base = _search(q)
    if ids is not None:
        base["user_id"] = {"$in": [value for value in ids.split(",") if value][:MAX_IDS]}
    pipeline: list[dict[str, Any]] = [
        {"$match": {**base, **_STATUS_QUERY[status_filter]}},
        {"$project": _PROJECTION},
        {"$lookup": {
            "from": "user_sessions", "let": {"uid": "$user_id"}, "as": "session",
            "pipeline": [{"$match": {"$expr": {"$eq": ["$user_id", "$$uid"]}}}, _SESSION_TIMES],
        }},
        {"$set": {"session": {"$arrayElemAt": ["$session", 0]}}},
        {"$set": {"seen": {"$ifNull": ["$session.last_seen_at", "$session.last_login_at"]}}},
        # Most recently active first; users who never logged in go last, newest sign-up first
        {"$sort": {"seen": -1, "created_at": -1, "user_id": 1}},
        {"$skip": (page - 1) * limit},
        {"$limit": limit},
    ]
    everyone, active, docs = await asyncio.gather(
        users_collection().count_documents(base),
        users_collection().count_documents({**base, **_STATUS_QUERY["active"]}),
        users_collection().aggregate(pipeline, allowDiskUse=True).to_list(length=limit),
    )
    counts = {"all": everyone, "active": active, "inactive": everyone - active}
    users = [_to_user_out(doc, doc.pop("session", None)) for doc in docs]
    return UserListResponse(users=users, total=counts[status_filter], counts=counts)


@router.get("/{user_id}", response_model=UserDetail)
async def get_user(user_id: str, _: dict[str, Any] = Depends(require("users.read"))) -> UserDetail:
    doc = await users_collection().find_one({"user_id": user_id}, _PROJECTION)
    if doc is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    fields = ("created_at", "last_seen_at", "status", "ip_address", "user_agent", "revoked_reason")
    cursor = user_sessions_collection().find({"user_id": user_id}, dict.fromkeys(fields, 1))
    rows, times = await asyncio.gather(
        cursor.sort([("created_at", -1), ("_id", -1)]).to_list(length=RECENT_SESSIONS), _session_times(user_id),
    )
    return UserDetail(user=_to_user_out(doc, times), sessions=[
        UserSession(
            created_at=utc(row.get("created_at")), last_seen_at=utc(row.get("last_seen_at")), status=row.get("status"),
            ip_address=row.get("ip_address"), user_agent=row.get("user_agent"), ended_reason=row.get("revoked_reason"),
        )
        for row in rows
    ])


@router.patch("/{user_id}/status", response_model=UserOut)
async def update_user_status(
    user_id: str,
    body: StatusUpdate,
    request: Request,
    admin: dict[str, Any] = Depends(require("users.write")),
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
        user = _to_user_out(updated, await _session_times(user_id))
        # The status change stands even if the email fails; the UI reports it
        if body.is_active and body.notify:
            name = " ".join(filter(None, [user.first_name, user.last_name])) or user.username
            user.notification_sent = await send_activation_email(user.email, name)
        return user
