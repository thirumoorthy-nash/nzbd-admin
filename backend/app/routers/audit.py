from datetime import datetime, timezone
from typing import Any

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pymongo.errors import PyMongoError

from app.admin_audit import Action, Result, collection
from app.security import get_current_admin

router = APIRouter(prefix="/api/admin/audit", tags=["audit"], dependencies=[Depends(get_current_admin)])


@router.get("")
async def list_audit(
    response: Response,
    action: Action | None = None,
    result: Result | None = None,
    admin_id: str | None = Query(None, max_length=64),
    target: str | None = Query(None, max_length=128),
    before: str | None = Query(None, pattern=r"^[0-9a-f]{24}$"),
    limit: int = Query(50, ge=1, le=100),
) -> dict[str, Any]:
    response.headers["Cache-Control"] = "no-store"
    query = {k: v for k, v in {"action": action, "result": result, "admin_id": admin_id, "target": target}.items() if v}
    try:
        if before:
            previous = await collection().find_one({"_id": ObjectId(before)}, {"at": 1})
            if not previous:
                return {"items": [], "next_before": None}
            query["$or"] = [{"at": {"$lt": previous["at"]}}, {"at": previous["at"], "_id": {"$lt": ObjectId(before)}}]
        fields = ("admin_id", "admin_name", "action", "target", "at", "result", "ip")
        cursor = collection().find(query, dict.fromkeys(fields, 1)).sort([("at", -1), ("_id", -1)]).limit(limit + 1)
        docs = await cursor.to_list(length=limit + 1)
    except PyMongoError:
        raise HTTPException(503, detail="The audit log is temporarily unavailable") from None
    items = []
    for doc in docs[:limit]:
        row = {field: doc.get(field) for field in fields}
        date = row["at"]
        if isinstance(date, datetime) and date.tzinfo is None:
            row["at"] = date.replace(tzinfo=timezone.utc)
        items.append({**row, "id": str(doc["_id"])})
    return {"items": items, "next_before": items[-1]["id"] if len(docs) > limit else None}
