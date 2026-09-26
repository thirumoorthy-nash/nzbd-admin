from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm

from app.database import admin_users_collection
from app.schemas import AdminInfo, LoginResponse
from app.security import create_access_token, get_current_admin, is_active_admin, verify_password

router = APIRouter(prefix="/api/admin/auth", tags=["auth"])


def _admin_info(admin: dict[str, Any]) -> AdminInfo:
    return AdminInfo(
        admin_id=str(admin["_id"]),
        username=admin.get("username", ""),
        email=admin.get("email", ""),
    )


@router.post("/login", response_model=LoginResponse)
async def login(form: OAuth2PasswordRequestForm = Depends()) -> LoginResponse:
    identifier = form.username.strip()
    admin = await admin_users_collection().find_one(
        {"$or": [{"username": identifier}, {"email": identifier}, {"email": identifier.lower()}]}
    )
    password_ok = bool(admin) and await verify_password(
        form.password, admin.get("hashed_password", "")
    )
    if not password_ok:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect username/email or password",
        )
    if not is_active_admin(admin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Admin account is disabled"
        )

    return LoginResponse(
        access_token=create_access_token(str(admin["_id"])), admin=_admin_info(admin)
    )


@router.get("/me", response_model=AdminInfo)
async def me(admin: dict[str, Any] = Depends(get_current_admin)) -> AdminInfo:
    return _admin_info(admin)
