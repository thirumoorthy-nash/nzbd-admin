from typing import Any, Literal

from fastapi import APIRouter, Depends, Query, Request

from app import main_api
from app.activity import list_activity
from app.admin_audit import audit_action
from app.database import main_database
from app.permissions import require
from app.schemas import ActivityResponse, RunRef

router = APIRouter(prefix="/api/admin/activity", tags=["activity"])


@router.get("", response_model=ActivityResponse)
async def get_activity(
    user_id: str | None = Query(default=None, max_length=128),
    view: Literal["all", "active", "failed"] = "all",
    phase: Literal["all", "context", "massing", "passive", "active"] = "all",
    days: int = Query(default=1, ge=1, le=30),
    limit: int = Query(default=200, ge=1, le=500),
    _: dict[str, Any] = Depends(require("activity.read")),
) -> ActivityResponse:
    items, truncated, unavailable = await list_activity(
        main_database(), days=days, user_id=user_id, view=view, phase=phase, limit=limit
    )
    return ActivityResponse(items=items, truncated=truncated, unavailable=unavailable)


@router.post("/stop")
async def stop_run(run: RunRef, request: Request, admin: dict[str, Any] = Depends(require("runs.stop"))) -> dict[str, Any]:
    """Stop one run. nzbd-backend ends the worker and settles the credits; nothing is written here."""
    async with audit_action(request, admin, "run.stop", run.run_id):
        payload = {"stopped_by": str(admin.get("username") or admin.get("email") or admin.get("_id"))}
        path = f"/{run.source}/{run.run_id}/stop"
        return (await main_api.call("POST", path, payload=payload, prefix=main_api.RUNS_PREFIX)).json()
