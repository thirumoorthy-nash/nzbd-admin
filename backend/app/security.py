import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import uuid4

import bcrypt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from bson import ObjectId
from bson.errors import InvalidId
from jose import JWTError, jwt
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.config import settings
from app.database import admin_users_collection, main_database

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/admin/auth/login")


def _check_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("utf-8"))
    except ValueError:
        return False


async def verify_password(plain: str, hashed: str) -> bool:
    # bcrypt is CPU-bound; keep it off the event loop
    return await asyncio.to_thread(_check_password, plain, hashed)


def _token(admin_id: str, scope: str, minutes: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": admin_id, "scope": scope, "iat": now, "exp": now + timedelta(minutes=minutes), "jti": uuid4().hex}
    return jwt.encode(payload, settings.ADMIN_JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def create_access_token(admin_id: str) -> str:
    return _token(admin_id, "admin", settings.ADMIN_TOKEN_EXPIRE_MINUTES)


# Between the password and the two-factor code. Its scope opens nothing else.
MFA_SCOPE = "admin-mfa"
MFA_CHALLENGE_MINUTES = 5


def create_mfa_challenge(admin_id: str) -> str:
    return _token(admin_id, MFA_SCOPE, MFA_CHALLENGE_MINUTES)


def is_active_admin(admin: dict[str, Any]) -> bool:
    return admin.get("is_active", True) is not False


def revocations():
    return main_database()["admin-token-revocations"]


async def ensure_indexes():
    await revocations().create_index("expires_at", expireAfterSeconds=0, name="revocation_expiry")


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired admin session",
        headers={"WWW-Authenticate": "Bearer"},
    )


@dataclass(frozen=True)
class Claims:
    admin_id: ObjectId
    jti: str
    expires_at: datetime
    issued_at: datetime | None


def _session_claims(token: str, scope: str = "admin") -> Claims:
    unauthorized = _unauthorized()
    try:
        payload = jwt.decode(
            token, settings.ADMIN_JWT_SECRET, algorithms=[settings.JWT_ALGORITHM],
            options={"require_sub": True, "require_jti": True, "require_exp": True},
        )
        if payload["scope"] != scope or not payload["sub"] or not payload["jti"]:
            raise unauthorized
        issued = payload.get("iat")
        return Claims(
            ObjectId(payload["sub"]), payload["jti"], datetime.fromtimestamp(payload["exp"] + 1, timezone.utc),
            None if issued is None else datetime.fromtimestamp(issued, timezone.utc),
        )
    except (JWTError, InvalidId, TypeError, KeyError, ValueError, OverflowError):
        raise unauthorized from None


async def revoke_access_token(token: str) -> None:
    claims = _session_claims(token)
    try:
        await revocations().update_one(
            {"_id": claims.jti}, {"$setOnInsert": {"expires_at": claims.expires_at}}, upsert=True,
        )
    except DuplicateKeyError:
        # A concurrent sign-out inserted the same unique session ID.
        return
    except PyMongoError:
        raise HTTPException(503, detail="Sign-out is temporarily unavailable. Try again.") from None


# Everything a request may see of an admin. Secrets stay in the database.
_ADMIN_FIELDS = {"hashed_password": 0, "mfa.secret": 0, "mfa.recovery": 0, "mfa_pending": 0}


def _signed_out_since(admin: dict[str, Any], issued_at: datetime | None) -> bool:
    """Whether all sessions of this admin were ended after the token was issued."""
    ended = admin.get("sessions_valid_after")
    if not isinstance(ended, datetime):
        return False
    if ended.tzinfo is None:
        ended = ended.replace(tzinfo=timezone.utc)
    # Tokens keep whole seconds
    return issued_at is None or issued_at < ended.replace(microsecond=0)


async def admin_of_challenge(token: str) -> dict[str, Any]:
    claims = _session_claims(token, MFA_SCOPE)
    admin = await admin_users_collection().find_one({"_id": claims.admin_id}, _ADMIN_FIELDS)
    if not admin or not is_active_admin(admin) or _signed_out_since(admin, claims.issued_at):
        raise _unauthorized()
    return admin


async def get_current_admin(token: str = Depends(oauth2_scheme)) -> dict[str, Any]:
    claims = _session_claims(token)
    try:
        if await revocations().find_one({"_id": claims.jti}, {"_id": 1}):
            raise _unauthorized()
        # Removing or deactivating an admin takes effect on the next request.
        admin = await admin_users_collection().find_one({"_id": claims.admin_id}, _ADMIN_FIELDS)
    except PyMongoError:
        raise HTTPException(503, detail="Admin authentication is temporarily unavailable") from None
    # 401, not 403: the portal signs out on 401 only, and 403 means the role does not allow a page.
    if not admin or not is_active_admin(admin) or _signed_out_since(admin, claims.issued_at):
        raise _unauthorized()
    return admin
