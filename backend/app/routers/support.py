"""Help messages users send from Profile → Help & FAQ, with the team's own status and notes.

nzbd-backend stores each message in ``support_messages`` and emails it; ``status`` there says
whether the email went out. The fields written here all start with ``support_``.
"""

from datetime import datetime, timezone
import re
from typing import Any, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from pymongo import ReturnDocument

from app.admin_audit import audit_action
from app.database import admin_users_collection, main_database, utc
from app.permissions import permissions_of, require
from app.security import is_active_admin

router = APIRouter(prefix="/api/admin/support", tags=["support"])

State = Literal["open", "in_progress", "resolved"]
MAX_NOTES = 200
_REFERENCE = r"^NZ-[0-9A-F]{6}$"


class Note(BaseModel):
    text: str
    by: str
    at: datetime


class Message(BaseModel):
    id: str
    reference: str
    user_id: str
    email: str | None = None
    topic: str
    subject: str
    message: str
    user_agent: str | None = None
    created_at: datetime
    # "sent", "failed", or "pending" when the main app stopped before emailing it
    delivery: str
    state: State
    assignee_id: str | None = None
    assignee_name: str | None = None
    notes: list[Note]


class MessageList(BaseModel):
    items: list[Message]
    next_before: str | None
    counts: dict[State, int]


class Update(BaseModel):
    state: State | None = None
    # An empty text removes the assignee
    assignee_id: str | None = Field(default=None, max_length=24, pattern=r"^([0-9a-f]{24})?$")


class NoteIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000, pattern=r"\S")


def collection():
    return main_database()["support_messages"]


def _state_query(state: State) -> dict[str, Any]:
    # Messages nobody has touched have no state yet
    return {"support_state": {"$in": [None, "open"]}} if state == "open" else {"support_state": state}


def _out(doc: dict[str, Any]) -> Message:
    return Message(
        **{name: doc.get(name) for name in ("reference", "user_id", "email", "topic", "subject", "message", "user_agent")},
        id=str(doc["_id"]),
        created_at=utc(doc["created_at"]),
        delivery=doc.get("status") or "pending",
        state=doc.get("support_state") or "open",
        assignee_id=doc.get("support_assignee_id"),
        assignee_name=doc.get("support_assignee_name"),
        notes=[Note(text=note["text"], by=note["by"], at=utc(note["at"])) for note in doc.get("support_notes") or []],
    )


@router.get("", response_model=MessageList)
async def list_messages(
    state: State | None = None,
    undelivered: bool = False,
    user_id: str | None = Query(default=None, max_length=128),
    q: str | None = Query(default=None, max_length=120),
    before: str | None = Query(default=None, pattern=r"^[0-9a-f]{24}$"),
    limit: int = Query(default=50, ge=1, le=100),
    _: dict[str, Any] = Depends(require("support.read")),
) -> MessageList:
    base: dict[str, Any] = {}
    if user_id:
        base["user_id"] = user_id
    if undelivered:
        base["status"] = {"$ne": "sent"}
    if q and q.strip():
        text = {"$regex": re.escape(q.strip()), "$options": "i"}
        base["$or"] = [{name: text} for name in ("reference", "subject", "email", "user_id", "message")]
    states: tuple[State, ...] = ("open", "in_progress", "resolved")
    counts = {name: await collection().count_documents({**base, **_state_query(name)}) for name in states}
    query = {**base, **(_state_query(state) if state else {})}
    if before:
        last = await collection().find_one({"_id": ObjectId(before)}, {"created_at": 1})
        if not last:
            return MessageList(items=[], next_before=None, counts=counts)
        query["$and"] = [{"$or": [
            {"created_at": {"$lt": last["created_at"]}},
            {"created_at": last["created_at"], "_id": {"$lt": ObjectId(before)}},
        ]}]
    cursor = collection().find(query).sort([("created_at", -1), ("_id", -1)]).limit(limit + 1)
    docs = await cursor.to_list(length=limit + 1)
    items = [_out(doc) for doc in docs[:limit]]
    return MessageList(items=items, next_before=items[-1].id if len(docs) > limit else None, counts=counts)


@router.get("/assignees")
async def assignees(_: dict[str, Any] = Depends(require("support.write"))) -> list[dict[str, str]]:
    """Active admins whose role lets them work on messages."""
    cursor = admin_users_collection().find({}, {"username": 1, "role": 1, "is_active": 1}).sort("username", 1)
    return [
        {"admin_id": str(doc["_id"]), "username": doc.get("username") or ""}
        async for doc in cursor
        if is_active_admin(doc) and "support.write" in permissions_of(doc)
    ]


async def _change(reference: str, update: dict[str, Any]) -> Message:
    if not re.fullmatch(_REFERENCE, reference):
        raise HTTPException(404, detail="Message not found")
    doc = await collection().find_one_and_update(
        {"reference": reference}, update, return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(404, detail="Message not found")
    return _out(doc)


@router.patch("/{reference}", response_model=Message)
async def update_message(
    reference: str, body: Update, request: Request, admin: dict[str, Any] = Depends(require("support.write")),
) -> Message:
    changes: dict[str, Any] = {}
    if body.state:
        changes["support_state"] = body.state
    if body.assignee_id is not None:
        assignee = None
        if body.assignee_id:
            assignee = await admin_users_collection().find_one(
                {"_id": ObjectId(body.assignee_id)}, {"username": 1, "role": 1, "is_active": 1},
            )
            if not assignee or not is_active_admin(assignee) or "support.write" not in permissions_of(assignee):
                raise HTTPException(400, detail="This admin cannot be assigned support messages")
        changes["support_assignee_id"] = str(assignee["_id"]) if assignee else None
        changes["support_assignee_name"] = assignee.get("username") if assignee else None
    if not changes:
        raise HTTPException(400, detail="Nothing to change")
    async with audit_action(request, admin, "support.update", reference):
        return await _change(reference, {"$set": {**changes, "support_updated_at": datetime.now(timezone.utc)}})


@router.post("/{reference}/notes", response_model=Message)
async def add_note(
    reference: str, body: NoteIn, request: Request, admin: dict[str, Any] = Depends(require("support.write")),
) -> Message:
    note = {"text": body.text.strip(), "by": str(admin.get("username") or admin["_id"]), "at": datetime.now(timezone.utc)}
    async with audit_action(request, admin, "support.note", reference):
        return await _change(reference, {"$push": {"support_notes": {"$each": [note], "$slice": -MAX_NOTES}}})
