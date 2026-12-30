"""Independent, bounded probes for the authenticated operations endpoint."""

import asyncio
import json
import sqlite3
import time
from typing import Literal
from urllib.request import urlopen

from pydantic import BaseModel, ValidationError
from pymongo.errors import PyMongoError

from app.config import settings
from app.database import main_database
from app.server_monitor.store import GAP_MS, SampleStore

ProbeStatus = Literal["ok", "unavailable", "warming", "stale"]
TIMEOUT_SECONDS = 1.5


class DependencyHealth(BaseModel):
    mongodb: ProbeStatus
    main_api: ProbeStatus
    sampler: ProbeStatus


async def mongo_status() -> ProbeStatus:
    try:
        await asyncio.wait_for(main_database().command("ping"), timeout=TIMEOUT_SECONDS)
    except (PyMongoError, RuntimeError, TimeoutError):
        return "unavailable"
    return "ok"


def main_api_status() -> ProbeStatus:
    try:
        with urlopen(settings.MAIN_API_BASE_URL + "/health", timeout=TIMEOUT_SECONDS) as response:
            data = json.loads(response.read(4096))
            if response.status == 200 and isinstance(data, dict) and data.get("status") in {"ok", "healthy"}:
                return "ok"
    except (OSError, ValueError):
        pass
    return "unavailable"


def sampler_status(store: SampleStore) -> ProbeStatus:
    try:
        snapshot = store.latest()
    except (OSError, sqlite3.Error, ValidationError):
        return "unavailable"
    if snapshot is None:
        return "warming"
    age = int(time.time() * 1000) - snapshot.sampled_at
    return "ok" if 0 <= age <= GAP_MS else "stale"


async def dependency_health(store: SampleStore) -> DependencyHealth:
    mongo, api, sampler = await asyncio.gather(
        mongo_status(), asyncio.to_thread(main_api_status), asyncio.to_thread(sampler_status, store),
    )
    return DependencyHealth(mongodb=mongo, main_api=api, sampler=sampler)
