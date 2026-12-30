import asyncio
import sqlite3

from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app.security import get_current_admin
from app.server_monitor.health import DependencyHealth, dependency_health
from app.server_monitor.models import History, HistoryRange, Snapshot

router = APIRouter(
    prefix="/api/admin/server", tags=["server"], dependencies=[Depends(get_current_admin)],
)


@router.get("/snapshot", response_model=Snapshot | None)
async def snapshot(request: Request, response: Response) -> Snapshot | None:
    response.headers["Cache-Control"] = "no-store"
    try:
        return await asyncio.to_thread(request.app.state.server_samples.latest)
    except (OSError, sqlite3.Error):
        raise HTTPException(503, detail="Server samples are temporarily unavailable") from None


@router.get("/history", response_model=History)
async def history(request: Request, response: Response, range: HistoryRange = "15m") -> History:
    response.headers["Cache-Control"] = "no-store"
    try:
        return await asyncio.to_thread(request.app.state.server_samples.history, range)
    except (OSError, sqlite3.Error):
        raise HTTPException(503, detail="Server history is temporarily unavailable") from None

@router.get("/health", response_model=DependencyHealth)
async def health(request: Request, response: Response) -> DependencyHealth:
    response.headers["Cache-Control"] = "no-store"
    return await dependency_health(request.app.state.server_samples)
