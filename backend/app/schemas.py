from datetime import datetime
from typing import Optional

from pydantic import BaseModel


class LoginResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    admin: "AdminInfo"


class AdminInfo(BaseModel):
    admin_id: str
    username: str
    email: str


class UserOut(BaseModel):
    user_id: str
    username: str
    email: str
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    company_name: Optional[str] = None
    phone_number: Optional[str] = None
    is_active: bool
    email_verified: bool = False
    created_at: Optional[datetime] = None
    last_login_at: Optional[datetime] = None
    last_seen_at: Optional[datetime] = None
    is_online: bool = False


class UserListResponse(BaseModel):
    users: list[UserOut]
    total: int


class StatusUpdate(BaseModel):
    is_active: bool


LoginResponse.model_rebuild()
