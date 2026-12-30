import asyncio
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


def create_access_token(admin_id: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.ADMIN_TOKEN_EXPIRE_MINUTES)
    payload = {"sub": admin_id, "scope": "admin", "exp": expire, "jti": uuid4().hex}
    return jwt.encode(payload, settings.ADMIN_JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def is_active_admin(admin: dict[str, Any]) -> bool:
    return admin.get("is_active", True) is not False


def revocations():
    return main_database()["admin-token-revocations"]


async def ensure_indexes():
    await revocations().create_index("expires_at", expireAfterSeconds=0, name="revocation_expiry")


def _session_claims(token: str) -> tuple[ObjectId, str, datetime]:
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired admin session",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(
            token, settings.ADMIN_JWT_SECRET, algorithms=[settings.JWT_ALGORITHM],
            options={"require_sub": True, "require_jti": True, "require_exp": True},
        )
        if payload["scope"] != "admin" or not payload["sub"] or not payload["jti"]:
            raise unauthorized
        return ObjectId(payload["sub"]), payload["jti"], datetime.fromtimestamp(payload["exp"] + 1, timezone.utc)
    except (JWTError, InvalidId, TypeError, KeyError, ValueError, OverflowError):
        raise unauthorized from None


async def revoke_access_token(token: str) -> None:
    _, jti, expires_at = _session_claims(token)
    try:
        await revocations().update_one(
            {"_id": jti}, {"$setOnInsert": {"expires_at": expires_at}}, upsert=True,
        )
    except DuplicateKeyError:
        # A concurrent sign-out inserted the same unique session ID.
        return
    except PyMongoError:
        raise HTTPException(503, detail="Sign-out is temporarily unavailable. Try again.") from None


async def get_current_admin(token: str = Depends(oauth2_scheme)) -> dict[str, Any]:
    admin_id, jti, _ = _session_claims(token)
    try:
        if await revocations().find_one({"_id": jti}, {"_id": 1}):
            raise HTTPException(
                401, detail="Invalid or expired admin session", headers={"WWW-Authenticate": "Bearer"},
            )
        # Removing or deactivating an admin takes effect on the next request.
        admin = await admin_users_collection().find_one({"_id": admin_id}, {"hashed_password": 0})
    except PyMongoError:
        raise HTTPException(503, detail="Admin authentication is temporarily unavailable") from None
    if not admin or not is_active_admin(admin):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return admin
