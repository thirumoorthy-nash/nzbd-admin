"""A customer's credits. nzbd-backend owns the wallet and applies every change once."""

import re
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app import main_api
from app.admin_audit import audit_action
from app.permissions import require

router = APIRouter(prefix="/api/admin/credits", tags=["credits"])


class AdjustBody(BaseModel):
    # Made once per form, so sending the same form again changes nothing
    adjustment_id: UUID
    credits: float = Field(..., allow_inf_nan=False)
    reason: str = Field(..., min_length=3, max_length=500)


def _path(user_id: str) -> str:
    # Refuse anything that could alter the upstream path
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", user_id):
        raise HTTPException(404, detail="Customer not found")
    return f"/wallets/{user_id}"


@router.get("/{user_id}")
async def wallet(user_id: str, _: dict[str, Any] = Depends(require("credits.read"))):
    return (await main_api.call("GET", _path(user_id))).json()


@router.post("/{user_id}/adjust")
async def adjust(
    user_id: str, body: AdjustBody, request: Request, admin: dict[str, Any] = Depends(require("credits.write")),
):
    path = _path(user_id)
    async with audit_action(request, admin, "credits.adjust", user_id):
        payload = {
            **body.model_dump(mode="json"),
            "adjusted_by": str(admin.get("username") or admin.get("email") or admin["_id"]),
        }
        return (await main_api.call("POST", f"{path}/adjust", payload=payload)).json()
