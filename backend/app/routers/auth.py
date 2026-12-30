import asyncio
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm

from pymongo.errors import PyMongoError

from app import login_limits
from app.admin_audit import log_sign_in
from app.database import admin_users_collection
from app.schemas import AdminInfo, LoginResponse
from app.security import (
    create_access_token, get_current_admin, is_active_admin, oauth2_scheme, revoke_access_token, verify_password,
)

router = APIRouter(prefix="/api/admin/auth", tags=["auth"])


def _admin_info(admin: dict[str, Any]) -> AdminInfo:
    return AdminInfo(
        admin_id=str(admin["_id"]),
        username=admin.get("username", ""),
        email=admin.get("email", ""),
    )


# Match the bcrypt default cost for unknown accounts.
DUMMY_PASSWORD_HASH = "$2b$12$sa9JIGjk84jUZ0bvEo45BOaXpjCh8bQ7EO627opzJuNZGpSdrXTze"


@router.post("/login", response_model=LoginResponse)
async def login(request: Request, form: OAuth2PasswordRequestForm = Depends()) -> LoginResponse:
    identifier = form.username.strip()
    ip = request.client.host if request.client else "unavailable"
    try:
        if await login_limits.increment("ip:" + ip, login_limits.IP_WINDOW) > login_limits.IP_LIMIT:
            await log_sign_in(request, None, False)
            raise HTTPException(429, detail="Too many requests", headers={"Retry-After": "60"})
        admin = await admin_users_collection().find_one(
            {"$or": [{"username": identifier}, {"email": identifier}, {"email": identifier.lower()}]}
        )
        key = login_limits.account_key(identifier, admin)
        delay = await login_limits.account_delay(key)
        if delay:
            await asyncio.sleep(delay)
        hashed = (admin or {}).get("hashed_password")
        password_ok = await verify_password(form.password, hashed or DUMMY_PASSWORD_HASH)
        if not admin or not hashed or not password_ok or not is_active_admin(admin):
            await login_limits.increment(key, login_limits.ACCOUNT_WINDOW)
            await log_sign_in(request, admin, False)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Incorrect username/email or password",
            )
    except PyMongoError:
        raise HTTPException(503, detail="Sign-in is temporarily unavailable") from None

    await log_sign_in(request, admin, True)
    return LoginResponse(
        access_token=create_access_token(str(admin["_id"])), admin=_admin_info(admin)
    )


@router.get("/me", response_model=AdminInfo)
async def me(admin: dict[str, Any] = Depends(get_current_admin)) -> AdminInfo:
    return _admin_info(admin)


@router.post("/logout", status_code=204)
async def logout(token: str = Depends(oauth2_scheme)) -> Response:
    await revoke_access_token(token)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
