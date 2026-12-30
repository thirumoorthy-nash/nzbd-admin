"""Authenticator app codes (TOTP) and single-use recovery codes for admins.

Secrets are encrypted with ADMIN_MFA_KEY, which is not in MongoDB. A code works once: the time
step it belongs to is saved in the same update that accepts it.
"""

from datetime import datetime, timedelta, timezone
from hashlib import sha256
import hmac
import secrets
from typing import Any

from bson import ObjectId
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
import pyotp
import segno

from app.config import settings
from app.database import admin_users_collection

ISSUER = "NashZero Admin"
STEP_SECONDS = 30
SETUP_LIFETIME = timedelta(minutes=10)
RECOVERY_CODES = 10


def _cipher() -> Fernet:
    try:
        return Fernet(settings.ADMIN_MFA_KEY.encode())
    except ValueError:
        raise HTTPException(503, detail="Two-factor sign-in is not configured: set ADMIN_MFA_KEY") from None


def _decrypt(value: str) -> str:
    try:
        return _cipher().decrypt(value.encode()).decode()
    except InvalidToken:
        raise HTTPException(503, detail="Two-factor sign-in is unavailable: ADMIN_MFA_KEY has changed") from None


def _matching_step(secret: str, code: str) -> int | None:
    """The time step the code belongs to, allowing one step of clock difference."""
    now = int(datetime.now(timezone.utc).timestamp()) // STEP_SECONDS
    totp = pyotp.TOTP(secret)
    return next((
        step for step in (now, now - 1, now + 1) if hmac.compare_digest(totp.at(step * STEP_SECONDS), code)
    ), None)


def _recovery_hash(code: str) -> str:
    # Codes hold 80 random bits, so a fast hash is enough.
    return sha256(code.replace("-", "").upper().encode()).hexdigest()


def _digits(code: str) -> str | None:
    text = code.replace(" ", "")
    return text if len(text) == 6 and text.isascii() and text.isdecimal() else None


async def start_setup(admin: dict[str, Any]) -> dict[str, str]:
    secret = pyotp.random_base32()
    encrypted = _cipher().encrypt(secret.encode()).decode()
    await admin_users_collection().update_one(
        {"_id": admin["_id"]},
        {"$set": {"mfa_pending": {"secret": encrypted, "expires_at": datetime.now(timezone.utc) + SETUP_LIFETIME}}},
    )
    uri = pyotp.TOTP(secret).provisioning_uri(admin.get("username") or admin.get("email") or "admin", ISSUER)
    return {"secret": secret, "qr": segno.make(uri).svg_data_uri(scale=5)}


async def finish_setup(admin_id: ObjectId, code: str) -> list[str] | None:
    """Turn two-factor sign-in on and return the recovery codes, or None for a wrong code."""
    now = datetime.now(timezone.utc)
    doc = await admin_users_collection().find_one(
        {"_id": admin_id, "mfa_pending.expires_at": {"$gt": now}}, {"mfa_pending": 1},
    )
    if not doc:
        raise HTTPException(409, detail="The setup expired. Start again.")
    pending = doc["mfa_pending"]["secret"]
    digits = _digits(code)
    step = _matching_step(_decrypt(pending), digits) if digits else None
    if step is None:
        return None
    raw = [secrets.token_hex(10).upper() for _ in range(RECOVERY_CODES)]
    updated = await admin_users_collection().update_one(
        {"_id": admin_id, "mfa_pending.secret": pending, "mfa.enabled_at": None},
        {
            "$set": {"mfa": {
                "secret": pending, "enabled_at": now, "last_step": step,
                "recovery": [_recovery_hash(value) for value in raw],
            }},
            "$unset": {"mfa_pending": ""},
        },
    )
    if not updated.modified_count:
        raise HTTPException(409, detail="Two-factor sign-in was changed elsewhere. Reload the page.")
    return ["-".join(value[i:i + 5] for i in range(0, 20, 5)) for value in raw]


async def use_code(admin_id: ObjectId, code: str) -> str | None:
    """Accept a code once: "app", "recovery", or None when it is wrong or already used."""
    admins = admin_users_collection()
    digits = _digits(code)
    if digits is None:
        hashed = _recovery_hash(code.strip())
        used = await admins.update_one({"_id": admin_id, "mfa.recovery": hashed}, {"$pull": {"mfa.recovery": hashed}})
        return "recovery" if used.modified_count else None
    doc = await admins.find_one({"_id": admin_id}, {"mfa.secret": 1})
    secret = ((doc or {}).get("mfa") or {}).get("secret")
    step = _matching_step(_decrypt(secret), digits) if secret else None
    if step is None:
        return None
    used = await admins.update_one(
        {"_id": admin_id, "mfa.secret": secret, "mfa.last_step": {"$lt": step}}, {"$set": {"mfa.last_step": step}},
    )
    return "app" if used.modified_count else None


async def remove(admin_id: ObjectId, *, end_sessions: bool) -> bool:
    """Turn two-factor sign-in off. ``end_sessions`` also signs the admin out everywhere."""
    update: dict[str, Any] = {"$unset": {"mfa": "", "mfa_pending": ""}}
    if end_sessions:
        update["$set"] = {"sessions_valid_after": datetime.now(timezone.utc)}
    return bool((await admin_users_collection().update_one({"_id": admin_id}, update)).matched_count)
