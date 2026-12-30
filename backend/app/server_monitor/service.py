"""Collect this host's metrics, with independent degradation for Mongo reads."""

import asyncio
from collections import defaultdict
from collections.abc import Awaitable
from datetime import datetime, timezone
import logging
import os
from pathlib import Path
import re
import socket
import sqlite3
import time
from typing import TypeVar

from pymongo.errors import PyMongoError

from app.config import settings
from app.database import main_database, user_sessions_collection
from app.mailer import send_server_alert
from app.routers.users import ONLINE_WINDOW
from app.server_monitor.alerts import AlertSettings, claim_transitions, due_alerts, finish_alerts
from app.server_monitor.app_checks import AppChecks
from app.server_monitor.host import HostSampler
from app.server_monitor.models import RunOwner
from app.server_monitor.store import SampleStore, WriterLease

logger = logging.getLogger(__name__)
SAMPLE_SECONDS = 5.0
ELECTION_SECONDS = 1.5
MONGO_TIMEOUT = 1.4
IDENTIFIER = re.compile(r"[A-Za-z0-9_.:-]{1,128}\Z")
T = TypeVar("T")


async def _optional(read: Awaitable[T]) -> T | None:
    try:
        return await asyncio.wait_for(read, timeout=MONGO_TIMEOUT)
    except (PyMongoError, TimeoutError):
        return None
    except Exception:
        # Unexpected data in one read must not cost the host's own measurements.
        logger.exception("Server monitor could not use a database read")
        return None


async def online_users() -> int:
    cutoff = datetime.now(timezone.utc) - ONLINE_WINDOW
    pipeline = [
        {"$match": {"status": "active", "last_seen_at": {"$gte": cutoff}, "user_id": {"$type": "string", "$ne": ""}}},
        {"$group": {"_id": "$user_id"}},
        # The Users page only lists users that still exist.
        {"$lookup": {
            "from": "users", "localField": "_id", "foreignField": "user_id", "as": "account",
            "pipeline": [{"$limit": 1}, {"$project": {"_id": 1}}],
        }},
        {"$match": {"account.0": {"$exists": True}}},
        {"$count": "total"},
    ]
    rows = await user_sessions_collection().aggregate(pipeline, maxTimeMS=1000).to_list(length=1)
    return rows[0]["total"] if rows else 0


def _identifier(value: object) -> str | None:
    return value if isinstance(value, str) and IDENTIFIER.fullmatch(value) else None


def _entries(value: object) -> list[dict]:
    return [entry for entry in value if isinstance(entry, dict)] if isinstance(value, list) else []


def _slot_identity(entry: dict, hostname: str) -> tuple[int, int] | None:
    if entry.get("host") != hostname:
        return None
    raw_pid, raw_start = entry.get("pid"), entry.get("start")
    if type(raw_pid) is not int or not isinstance(raw_start, (int, str)):
        return None
    if isinstance(raw_start, bool) or not str(raw_start).isascii() or not str(raw_start).isdecimal():
        return None
    start = int(raw_start)
    return (raw_pid, start) if raw_pid > 0 and start > 0 else None


async def _verified_runs(db, tokens: set[str]) -> set[tuple[str, str]]:
    if not tokens:
        return set()

    async def read(collection: str, id_field: str) -> list[dict]:
        query = {id_field: {"$in": list(tokens)}}
        projection = {id_field: 1, "user_id": 1}
        return await db[collection].find(query, projection).max_time_ms(850).to_list(length=len(tokens))

    # The slot token may be an admission-only identifier. Display it only if it matches a run
    # or job record for the same user, never expose the raw admission token by itself.
    fields = (
        ("simulation_control_runs", "run_id"), ("passive_instant_runs", "run_id"),
        ("simulation_compute_jobs", "_id"),
    )
    rows = await asyncio.gather(*(_optional(read(collection, field)) for collection, field in fields))
    return {
        (doc[field], doc["user_id"])
        for (_, field), docs in zip(fields, rows)
        for doc in docs or [] if _identifier(doc.get(field)) and _identifier(doc.get("user_id"))
    }


async def slot_owners(hostname: str) -> dict[tuple[int, int], RunOwner]:
    db = main_database()
    docs = await db["simulation_compute_slots"].find(
        {"_id": {"$in": ["host", "host:massing"]}},
        {
            "active.user_id": 1, "active.host": 1, "active.pid": 1, "active.start": 1,
            "active.token": 1, "active.released": 1, "active.delegates.host": 1,
            "active.delegates.pid": 1, "active.delegates.start": 1,
        },
    ).max_time_ms(850).to_list(length=2)
    candidates: dict[tuple[int, int], set[tuple[str, str | None]]] = defaultdict(set)
    for doc in docs:
        for slot in _entries(doc.get("active")):
            user = _identifier(slot.get("user_id"))
            if user is None:
                continue
            identities = _entries(slot.get("delegates"))
            if not slot.get("released"):
                identities.append(slot)
            for entry in identities:
                identity = _slot_identity(entry, hostname)
                if identity:
                    candidates[identity].add((user, _identifier(slot.get("token"))))
    # Conflicting identities are omitted instead of guessing ownership.
    matches = {identity: next(iter(entries)) for identity, entries in candidates.items() if len(entries) == 1}
    tokens = {token for _, token in matches.values() if token is not None}
    runs = await _verified_runs(db, tokens)
    return {
        identity: RunOwner(user_id=user, run_id=token if (token, user) in runs else None)
        for identity, (user, token) in matches.items()
    }


async def _sleep_or_stop(stop: asyncio.Event, seconds: float) -> None:
    try:
        await asyncio.wait_for(stop.wait(), timeout=seconds)
    except TimeoutError:
        pass


async def deliver_alerts(path: Path, recipients: list[str]) -> None:
    try:
        rows = await asyncio.to_thread(due_alerts, path, int(time.time() * 1000))
        if rows:
            sent = await send_server_alert(recipients, [line for _, line in rows])
            await asyncio.to_thread(finish_alerts, path, [row_id for row_id, _ in rows], int(time.time() * 1000), sent)
    except sqlite3.Error:
        logger.warning("Queued server alerts could not be read or updated")


async def sample_server(store: SampleStore, pids_dir: Path, stop: asyncio.Event) -> None:
    try:
        alert_settings = AlertSettings.from_env()
    except ValueError as error:
        logger.warning("Server alerts disabled: %s", error)
        alert_settings = None
    lease = WriterLease(store.path)
    while not stop.is_set():
        try:
            fd = await asyncio.to_thread(lease.try_acquire)
        except OSError:
            logger.warning("Server monitor cannot acquire the local sampler lock")
            await _sleep_or_stop(stop, SAMPLE_SECONDS)
            continue
        if fd is None:
            await _sleep_or_stop(stop, ELECTION_SECONDS)
            continue

        delivery: asyncio.Task | None = None
        checks = AppChecks()
        # Only the elected worker checks, alerts and sends the outside heartbeat.
        checking = asyncio.create_task(checks.run()) if alert_settings or settings.SERVER_HEARTBEAT_URL else None
        try:
            await asyncio.to_thread(store.initialize)
            sampler = await asyncio.to_thread(HostSampler, pids_dir)
            hostname = socket.gethostname()
            while not stop.is_set():
                started = time.monotonic()
                users, owners = await asyncio.gather(
                    _optional(online_users()), _optional(slot_owners(hostname)),
                )
                snapshot = await asyncio.to_thread(sampler.sample, users, owners)
                await asyncio.to_thread(store.append, snapshot)
                if alert_settings:
                    try:
                        await asyncio.to_thread(
                            claim_transitions, store.path, snapshot, alert_settings, checks.observations(),
                        )
                        if delivery is None or delivery.done():
                            delivery = asyncio.create_task(deliver_alerts(store.path, alert_settings.recipients))
                    except sqlite3.Error:
                        logger.warning("Server alert state could not be recorded")
                await _sleep_or_stop(stop, max(0, SAMPLE_SECONDS - (time.monotonic() - started)))
        except (OSError, sqlite3.Error):
            logger.warning("Server monitor sampling failed. Will retry.")
            await _sleep_or_stop(stop, SAMPLE_SECONDS)
        except Exception:
            # Without this the task ends silently and nothing samples until a restart.
            logger.exception("Server monitor hit an unexpected error. Will retry.")
            await _sleep_or_stop(stop, SAMPLE_SECONDS)
        finally:
            # Graceful shutdown waits for the in-flight sample before closing the election FD.
            try:
                if checking is not None:
                    checking.cancel()
                    await asyncio.gather(checking, return_exceptions=True)
                if delivery is not None:
                    await delivery
            finally:
                os.close(fd)
