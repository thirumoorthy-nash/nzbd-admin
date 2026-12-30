"""Slower checks behind the server alerts: dependencies, failed and stuck runs, support emails.

They run once a minute in their own task, so a slow database never delays the five-second samples.
"""

import asyncio
from datetime import datetime, timedelta, timezone
import logging
import time
from typing import Any
from urllib.parse import urlparse
from urllib.request import urlopen

from bson import ObjectId
from pymongo.errors import PyMongoError

from app.config import settings
from app.database import main_database
from app.server_monitor.health import main_api_status, mongo_status

logger = logging.getLogger(__name__)
CHECK_SECONDS = 60.0
# An older result says nothing about now
STALE_SECONDS = 180.0
QUERY_TIMEOUT_MS = 8000
FAILED_WINDOW = timedelta(minutes=15)
# Runs started before this are left out, so the id index bounds each count
LOOK_BACK = timedelta(days=2)
UNSENT_AFTER = timedelta(minutes=10)
_FAILED = ["failed", "error", "interrupted", "FAILED"]
# massing_runs copies these from simulation_control_runs; counting both would double them
_COPIED_KINDS = ["energy_family", "shape_forms"]


async def _count(collection: str, query: dict[str, Any]) -> int:
    return await main_database()[collection].count_documents(query, maxTimeMS=QUERY_TIMEOUT_MS)


async def failed_runs(now: datetime) -> int:
    """Runs that failed, and requests that ended in a server error, in the last 15 minutes."""
    since = now - FAILED_WINDOW
    recent = {"_id": {"$gte": ObjectId.from_datetime(now - LOOK_BACK)}, "status": {"$in": _FAILED},
              "$or": [{name: {"$gte": since}} for name in ("updated_at", "finished_at", "ended_at")]}
    return sum(await asyncio.gather(
        _count("simulation_control_runs", recent),
        _count("massing_runs", {**recent, "source_kind": {"$nin": _COPIED_KINDS}}),
        _count("passive_instant_runs", recent),
        _count("api_request_errors", {"created_at": {"$gte": since}, "http_status": {"$gte": 500}}),
    ))


async def stuck_runs(now: datetime, minutes: int) -> int:
    """Runs marked running whose worker has not reported for too long. Queued runs may wait."""
    cutoff = now - timedelta(minutes=minutes)
    query = {"_id": {"$gte": ObjectId.from_datetime(now - LOOK_BACK)}, "status": "running", "$or": [
        {"heartbeat_at": {"$lt": cutoff}}, {"heartbeat_at": None, "updated_at": {"$lt": cutoff}},
    ]}
    return sum(await asyncio.gather(_count("simulation_control_runs", query), _count("passive_instant_runs", query)))


async def unsent_support_messages(now: datetime) -> int:
    """Help messages that never reached the inbox and that nobody has resolved in the portal."""
    return await _count("support_messages", {
        "created_at": {"$gte": now - timedelta(days=7)}, "support_state": {"$ne": "resolved"},
        "$or": [{"status": "failed"}, {"status": "pending", "created_at": {"$lt": now - UNSENT_AFTER}}],
    })


def _ping(url: str) -> None:
    with urlopen(url, timeout=5):
        pass


class AppChecks:
    def __init__(self) -> None:
        self._results: dict[str, bool | None] = {}
        self._checked_at = float("-inf")

    def observations(self) -> dict[str, bool | None]:
        """Whether each check is bad now; None when that is unknown."""
        if time.monotonic() - self._checked_at > STALE_SECONDS:
            return dict.fromkeys(self._results)
        return dict(self._results)

    async def _over(self, count: Any, limit: int) -> bool | None:
        try:
            return await asyncio.wait_for(count, timeout=2 * QUERY_TIMEOUT_MS / 1000) >= limit
        except (PyMongoError, TimeoutError):
            return None

    async def check(self) -> None:
        now = datetime.now(timezone.utc)
        mongo, api = await asyncio.gather(mongo_status(), asyncio.to_thread(main_api_status))
        results: dict[str, bool | None] = {"mongodb": mongo != "ok", "main_api": api != "ok"}
        if settings.SERVER_ALERT_FAILED_RUNS > 0:
            results["failed_runs"] = await self._over(failed_runs(now), settings.SERVER_ALERT_FAILED_RUNS)
        if settings.SERVER_ALERT_STUCK_MINUTES > 0:
            results["stuck_runs"] = await self._over(stuck_runs(now, settings.SERVER_ALERT_STUCK_MINUTES), 1)
        results["support_email"] = await self._over(unsent_support_messages(now), 1)
        self._results, self._checked_at = results, time.monotonic()
        if settings.SERVER_HEARTBEAT_URL and mongo == api == "ok":
            try:
                await asyncio.to_thread(_ping, settings.SERVER_HEARTBEAT_URL)
            except (OSError, ValueError) as error:
                # The address holds a private token: log its host only.
                logger.warning("Heartbeat to %s failed (%s)", urlparse(settings.SERVER_HEARTBEAT_URL).hostname,
                               type(error).__name__)

    async def run(self) -> None:
        while True:
            try:
                await self.check()
            except Exception:
                logger.exception("Application checks hit an unexpected error. Will retry.")
            await asyncio.sleep(CHECK_SECONDS)
