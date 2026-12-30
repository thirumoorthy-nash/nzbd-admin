"""Shared MongoDB login budgets. Expiration is enforced in code and cleaned by TTL."""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import hmac

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.config import settings
from app.database import main_database

COLLECTION = "admin-login-limits"
IP_WINDOW = timedelta(minutes=1)
IP_LIMIT = 15
ACCOUNT_WINDOW = timedelta(minutes=10)
ACCOUNT_FREE_FAILURES = 4
ACCOUNT_MAX_DELAY = 1.0
# Two-factor codes, and password confirmations, per admin in one account window
MFA_LIMIT = 10


def collection():
    return main_database()[COLLECTION]


def account_key(identifier: str, admin: dict | None) -> str:
    if admin:
        return "admin:" + str(admin["_id"])
    digest = hmac.new(
        settings.ADMIN_JWT_SECRET.encode(), identifier.casefold().encode(), sha256,
    ).hexdigest()
    return "unknown:" + digest


async def increment(key: str, window: timedelta) -> int:
    now = datetime.now(timezone.utc)
    previous_window = {"$gt": [{"$ifNull": ["$expires_at", now]}, now]}
    update = [{"$set": {
        "count": {"$cond": [previous_window, {"$add": ["$count", 1]}, 1]},
        "expires_at": {"$cond": [previous_window, "$expires_at", now + window]},
    }}]
    # Two first writes can race to insert the same key.
    try:
        doc = await collection().find_one_and_update(
            {"_id": key}, update, upsert=True, return_document=ReturnDocument.AFTER,
        )
    except DuplicateKeyError:
        doc = await collection().find_one_and_update(
            {"_id": key}, update, upsert=False, return_document=ReturnDocument.AFTER,
        )
    return doc["count"]


async def account_delay(key: str) -> float:
    doc = await collection().find_one(
        {"_id": key, "expires_at": {"$gt": datetime.now(timezone.utc)}}, {"count": 1},
    )
    failures = doc["count"] if doc else 0
    return min(ACCOUNT_MAX_DELAY, max(0, failures - ACCOUNT_FREE_FAILURES + 1) * 0.25)


async def ensure_indexes():
    await collection().create_index("expires_at", expireAfterSeconds=0, name="login_budget_expiry")
