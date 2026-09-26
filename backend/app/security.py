import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any

import bcrypt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from bson import ObjectId
from bson.errors import InvalidId
from jose import JWTError, jwt

from app.config import settings
from app.database import admin_users_collection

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
    payload = {"sub": admin_id, "scope": "admin", "exp": expire}
    return jwt.encode(payload, settings.ADMIN_JWT_SECRET, algorithm=settings.JWT_ALGORITHM)


def is_active_admin(admin: dict[str, Any]) -> bool:
    return admin.get("is_active", True) is not False


async def get_current_admin(token: str = Depends(oauth2_scheme)) -> dict[str, Any]:
    unauthorized = HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or expired admin session",
        headers={"WWW-Authenticate": "Bearer"},
    )
    try:
        payload = jwt.decode(
            token, settings.ADMIN_JWT_SECRET, algorithms=[settings.JWT_ALGORITHM]
        )
    except JWTError:
        raise unauthorized
    if payload.get("scope") != "admin":
        raise unauthorized
    try:
        admin_id = ObjectId(payload.get("sub"))
    except (InvalidId, TypeError):
        raise unauthorized

    # Re-check on every request so removing or deactivating an admin takes effect immediately
    admin = await admin_users_collection().find_one({"_id": admin_id}, {"hashed_password": 0})
    if not admin or not is_active_admin(admin):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin access required")
    return admin
