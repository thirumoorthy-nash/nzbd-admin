from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from pymongo import ReturnDocument

from app.database import users_collection
from app.schemas import StatusUpdate, UserListResponse, UserOut
from app.security import get_current_admin

router = APIRouter(prefix="/api/admin/users", tags=["users"])

# Never read secrets out of the users collection
_PROJECTION = {
    "_id": 0,
    "user_id": 1,
    "username": 1,
    "email": 1,
    "first_name": 1,
    "last_name": 1,
    "company_name": 1,
    "phone_number": 1,
    "is_active": 1,
    "email_verified": 1,
    "created_at": 1,
}


def _to_user_out(doc: dict[str, Any]) -> UserOut:
    return UserOut(
        **{
            **doc,
            # The main app treats a missing is_active as active
            "is_active": doc.get("is_active", True) is not False,
            "email_verified": bool(doc.get("email_verified", False)),
        }
    )


@router.get("", response_model=UserListResponse)
async def list_users(_: dict[str, Any] = Depends(get_current_admin)) -> UserListResponse:
    cursor = users_collection().find({}, _PROJECTION).sort("created_at", -1)
    users = [_to_user_out(doc) async for doc in cursor]
    return UserListResponse(users=users, total=len(users))


@router.patch("/{user_id}/status", response_model=UserOut)
async def update_user_status(
    user_id: str,
    body: StatusUpdate,
    _: dict[str, Any] = Depends(get_current_admin),
) -> UserOut:
    updated = await users_collection().find_one_and_update(
        {"user_id": user_id},
        {"$set": {"is_active": body.is_active, "updated_at": datetime.now(timezone.utc)}},
        projection=_PROJECTION,
        return_document=ReturnDocument.AFTER,
    )
    if updated is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    return _to_user_out(updated)
