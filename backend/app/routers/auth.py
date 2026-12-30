import asyncio
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm

from pydantic import BaseModel, Field
from pymongo.errors import PyMongoError

from app import login_limits, mfa
from app.admin_audit import audit_action, log_sign_in
from app.config import settings
from app.database import admin_users_collection
from app.permissions import mfa_enabled, permissions_of, role_of
from app.schemas import AdminInfo, LoginResponse
from app.security import (
    admin_of_challenge, create_access_token, create_mfa_challenge, get_current_admin, is_active_admin, oauth2_scheme, revoke_access_token, verify_password,
)

router = APIRouter(prefix="/api/admin/auth", tags=["auth"])


def _admin_info(admin: dict[str, Any]) -> AdminInfo:
    return AdminInfo(
        admin_id=str(admin["_id"]),
        username=admin.get("username", ""),
        email=admin.get("email", ""),
        role=role_of(admin),
        permissions=sorted(permissions_of(admin)),
        mfa_enabled=mfa_enabled(admin),
        mfa_required=settings.ADMIN_REQUIRE_MFA and not mfa_enabled(admin),
    )


class PasswordBody(BaseModel):
    password: str = Field(..., min_length=1, max_length=200)


class CodeBody(BaseModel):
    code: str = Field(..., min_length=6, max_length=40)


class VerifyBody(CodeBody):
    challenge: str = Field(..., max_length=2000)


class DisableBody(PasswordBody, CodeBody):
    pass


async def _limit_codes(admin: dict[str, Any]) -> None:
    # Counted before the check, so parallel guesses cannot pass the limit.
    key = "mfa:" + str(admin["_id"])
    if await login_limits.increment(key, login_limits.ACCOUNT_WINDOW) > login_limits.MFA_LIMIT:
        raise HTTPException(429, detail="Too many codes. Wait ten minutes and try again.", headers={"Retry-After": "600"})


async def _confirm_password(admin: dict[str, Any], password: str) -> None:
    """An open session alone must not change two-factor sign-in. Never 401: the portal would sign out."""
    key = "confirm:" + str(admin["_id"])
    if await login_limits.increment(key, login_limits.ACCOUNT_WINDOW) > login_limits.MFA_LIMIT:
        raise HTTPException(429, detail="Too many attempts. Wait ten minutes and try again.", headers={"Retry-After": "600"})
    doc = await admin_users_collection().find_one({"_id": admin["_id"]}, {"hashed_password": 1})
    if not await verify_password(password, (doc or {}).get("hashed_password") or DUMMY_PASSWORD_HASH):
        raise HTTPException(400, detail="The password is wrong")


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

    if mfa_enabled(admin):
        # Not signed in yet: the audit log records the sign-in once the code is accepted.
        return LoginResponse(mfa_challenge=create_mfa_challenge(str(admin["_id"])))
    await log_sign_in(request, admin, True)
    return LoginResponse(
        access_token=create_access_token(str(admin["_id"])), admin=_admin_info(admin)
    )


@router.post("/mfa/verify", response_model=LoginResponse)
async def verify_mfa(body: VerifyBody, request: Request) -> LoginResponse:
    try:
        admin = await admin_of_challenge(body.challenge)
        await _limit_codes(admin)
        used = await mfa.use_code(admin["_id"], body.code)
    except PyMongoError:
        raise HTTPException(503, detail="Sign-in is temporarily unavailable") from None
    if not used:
        await log_sign_in(request, admin, False)
        raise HTTPException(400, detail="This code is wrong or was already used")
    if used == "recovery":
        async with audit_action(request, admin, "mfa.recovery_code", str(admin["_id"])):
            pass
    await log_sign_in(request, admin, True)
    return LoginResponse(access_token=create_access_token(str(admin["_id"])), admin=_admin_info(admin))


@router.post("/mfa/setup")
async def setup_mfa(
    body: PasswordBody, response: Response, admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, str]:
    """Start two-factor setup: a secret for the authenticator app, saved only as pending."""
    if mfa_enabled(admin):
        raise HTTPException(409, detail="Two-factor sign-in is already on")
    await _confirm_password(admin, body.password)
    response.headers["Cache-Control"] = "no-store"
    return await mfa.start_setup(admin)


@router.post("/mfa/enable")
async def enable_mfa(
    body: CodeBody, request: Request, response: Response, admin: dict[str, Any] = Depends(get_current_admin),
) -> dict[str, list[str]]:
    await _limit_codes(admin)
    async with audit_action(request, admin, "mfa.enable", str(admin["_id"])):
        codes = await mfa.finish_setup(admin["_id"], body.code)
        if codes is None:
            raise HTTPException(400, detail="This code is wrong. Check the time on your phone and try again.")
    response.headers["Cache-Control"] = "no-store"
    return {"recovery_codes": codes}


@router.post("/mfa/disable", status_code=204)
async def disable_mfa(
    body: DisableBody, request: Request, admin: dict[str, Any] = Depends(get_current_admin),
) -> Response:
    if settings.ADMIN_REQUIRE_MFA:
        raise HTTPException(409, detail="Two-factor sign-in is required for every admin")
    await _confirm_password(admin, body.password)
    await _limit_codes(admin)
    async with audit_action(request, admin, "mfa.disable", str(admin["_id"])):
        if not await mfa.use_code(admin["_id"], body.code):
            raise HTTPException(400, detail="This code is wrong or was already used")
        await mfa.remove(admin["_id"], end_sessions=False)
    return Response(status_code=204)


@router.get("/me", response_model=AdminInfo)
async def me(admin: dict[str, Any] = Depends(get_current_admin)) -> AdminInfo:
    return _admin_info(admin)


@router.post("/logout", status_code=204)
async def logout(token: str = Depends(oauth2_scheme)) -> Response:
    await revoke_access_token(token)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})
