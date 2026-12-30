"""Append an admin attempt before a mutation, and finalize it after the outcome."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import logging
import re
from typing import Any, Literal

from bson import ObjectId
from fastapi import HTTPException, Request
from pymongo.errors import PyMongoError

from app.database import main_database

logger = logging.getLogger(__name__)
COLLECTION = "admin-action-log"
Action = Literal[
    "sign_in", "user.activate", "user.deactivate", "invoice.create", "invoice.send",
    "invoice.mark_paid", "invoice.cancel", "run.stop", "credits.adjust", "support.update", "support.note",
    "announcement.publish", "announcement.clear", "team.role", "team.mfa_reset", "mfa.enable", "mfa.disable",
    "mfa.recovery_code",
]
Result = Literal["pending", "succeeded", "failed", "partial"]


def collection():
    return main_database()[COLLECTION]


def safe_target(value: Any) -> str | None:
    if isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", value):
        return value
    return None


def event(request: Request, admin: dict[str, Any] | None, action: Action, target: str | None, result: Result):
    return {
        "_id": ObjectId(),
        "admin_id": str(admin["_id"]) if admin else None,
        "admin_name": admin.get("username") if admin else None,
        "action": action,
        "target": safe_target(target),
        "at": datetime.now(timezone.utc),
        "result": result,
        "ip": request.client.host if request.client else None,
    }


async def _insert(doc: dict, *, required: bool) -> None:
    try:
        await asyncio.wait_for(collection().insert_one(doc), timeout=2)
    except (PyMongoError, TimeoutError):
        logger.warning("Admin audit insert failed action=%s", doc["action"])
        if required:
            raise HTTPException(503, detail="The audit log is unavailable. Try again shortly.") from None


async def log_sign_in(request: Request, admin: dict[str, Any] | None, success: bool) -> None:
    # An unknown identifier could be a password typed into the wrong field.
    # Do not persist it. Use the matched account ID when one exists.
    doc = event(request, admin, "sign_in", str(admin["_id"]) if admin else None, "succeeded" if success else "failed")
    await _insert(doc, required=success)


@dataclass
class AuditAttempt:
    target: str | None
    result: Result = "succeeded"


@asynccontextmanager
async def audit_action(request: Request, admin: dict[str, Any], action: Action, target: str | None = None):
    doc = event(request, admin, action, target, "pending")
    await _insert(doc, required=True)
    attempt = AuditAttempt(target=doc["target"])
    finish = True
    try:
        yield attempt
    except asyncio.CancelledError:
        finish = False
        raise
    except Exception:
        if attempt.result != "partial":
            attempt.result = "failed"
        raise
    finally:
        if finish:
            try:
                await asyncio.wait_for(collection().update_one(
                    {"_id": doc["_id"]}, {"$set": {"result": attempt.result, "target": safe_target(attempt.target)}},
                ), timeout=2)
            except (PyMongoError, TimeoutError):
                logger.warning("Admin audit outcome could not be saved event=%s", doc["_id"])


async def ensure_indexes() -> None:
    await collection().create_index([("at", -1), ("_id", -1)], name="admin_audit_recent")
