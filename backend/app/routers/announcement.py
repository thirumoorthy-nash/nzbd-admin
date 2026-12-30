"""The notice every user of the main app sees. nzbd-backend serves it from ``app_announcements``."""

from datetime import datetime, timezone
from typing import Any, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, Field

from app.admin_audit import audit_action
from app.database import main_database, utc
from app.permissions import require

router = APIRouter(prefix="/api/admin/announcement", tags=["announcement"])
CURRENT_ID = "current"


class AnnouncementIn(BaseModel):
    message: str = Field(..., min_length=3, max_length=300, pattern=r"\S")
    level: Literal["info", "warning"] = "warning"
    # Empty: shown now, until it is removed
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None


class AnnouncementOut(BaseModel):
    message: str
    level: Literal["info", "warning"]
    starts_at: datetime
    ends_at: datetime | None = None
    updated_by: str


def collection():
    return main_database()["app_announcements"]


@router.get("", response_model=AnnouncementOut | None)
async def get_announcement(_: dict[str, Any] = Depends(require("announcements.write"))) -> AnnouncementOut | None:
    doc = await collection().find_one({"_id": CURRENT_ID})
    if not doc:
        return None
    return AnnouncementOut(**{**doc, "starts_at": utc(doc["starts_at"]), "ends_at": utc(doc.get("ends_at"))})


@router.post("", response_model=AnnouncementOut)
async def publish(
    body: AnnouncementIn, request: Request, admin: dict[str, Any] = Depends(require("announcements.write")),
) -> AnnouncementOut:
    now = datetime.now(timezone.utc)
    starts = body.starts_at or now
    if body.ends_at and body.ends_at <= max(starts, now):
        raise HTTPException(400, detail="The end must be later than the start and later than now")
    doc = {
        "message": body.message.strip(), "level": body.level, "starts_at": starts, "ends_at": body.ends_at,
        "updated_by": str(admin.get("username") or admin["_id"]), "updated_at": now, "revision": uuid4().hex,
    }
    async with audit_action(request, admin, "announcement.publish"):
        await collection().replace_one({"_id": CURRENT_ID}, doc, upsert=True)
    return AnnouncementOut(**doc)


@router.post("/clear", status_code=204)
async def clear(request: Request, admin: dict[str, Any] = Depends(require("announcements.write"))) -> Response:
    async with audit_action(request, admin, "announcement.clear"):
        await collection().delete_one({"_id": CURRENT_ID})
    return Response(status_code=204)
