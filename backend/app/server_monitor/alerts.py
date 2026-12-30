"""Queue alert emails together with the state change behind them, and send them until SMTP accepts.

An email can arrive twice if the process stops right after SMTP accepted it. It is not lost.
"""

from collections.abc import Mapping
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
import re
import sqlite3
from types import MappingProxyType

from app.config import settings
from app.server_monitor.host import MAIN_SERVICES
from app.server_monitor.models import Snapshot

SAMPLE_GAP_MS = 15_000
LABELS = {
    "cpu": "CPU usage", "ram": "RAM usage", "disk": "Main disk usage",
    "mongodb": "MongoDB connection", "main_api": "Main app API", "failed_runs": "Many failed runs or server errors",
    "stuck_runs": "Runs that stopped reporting", "support_email": "Support messages not emailed",
}
# Time a check must stay bad. Restarting the main app takes less than two minutes.
CHECK_SUSTAIN_MS = {"mongodb": 60_000, "main_api": 120_000}
RETRY_MS = (30_000, 60_000, 300_000, 900_000)
OUTBOX_KEEP_MS = 24 * 3600 * 1000


@dataclass(frozen=True)
class AlertSettings:
    recipients: list[str]
    services: set[str]
    thresholds: dict[str, float]
    sustain_ms: int
    repeat_ms: int

    @classmethod
    def from_env(cls):
        if not settings.SERVER_ALERTS_ENABLED:
            return None
        recipients = list(dict.fromkeys(settings.SERVER_ALERT_RECIPIENTS))
        thresholds = {
            "cpu": settings.SERVER_ALERT_CPU_PERCENT,
            "ram": settings.SERVER_ALERT_RAM_PERCENT,
            "disk": settings.SERVER_ALERT_DISK_PERCENT,
        }
        services = set(settings.SERVER_ALERT_SERVICES)
        if not recipients or any(not re.fullmatch(r"[^@\s,<>]+@[^@\s,<>]+", value) for value in recipients):
            raise ValueError("Server alerts need valid recipient addresses")
        if services - set(MAIN_SERVICES) or any(not 0 < value <= 100 for value in thresholds.values()):
            raise ValueError("Server alert services or resource thresholds are invalid")
        if settings.SERVER_ALERT_SUSTAIN_SECONDS < 5 or settings.SERVER_ALERT_REPEAT_SECONDS < 5:
            raise ValueError("Server alert times must be at least five seconds")
        return cls(
            recipients, services, thresholds,
            settings.SERVER_ALERT_SUSTAIN_SECONDS * 1000, settings.SERVER_ALERT_REPEAT_SECONDS * 1000,
        )


def _observations(snapshot: Snapshot, options: AlertSettings, checks: Mapping[str, bool | None]):
    values = {
        "cpu": snapshot.cpu_percent,
        "ram": snapshot.ram_used_bytes / snapshot.ram_total_bytes * 100
        if snapshot.ram_used_bytes is not None and snapshot.ram_total_bytes else None,
        "disk": snapshot.disk.percent if snapshot.disk else None,
    }
    for name, limit in options.thresholds.items():
        value = values[name]
        yield name, None if value is None else value >= limit, options.sustain_ms

    service_states = {service.name: service.status for service in snapshot.services}
    for name in sorted(options.services):
        status = service_states.get(name, "unknown")
        yield name, None if status == "unknown" else status == "stopped", 0

    for name, bad in checks.items():
        yield name, bad, CHECK_SUSTAIN_MS.get(name, 0)


def claim_transitions(
    path: Path, snapshot: Snapshot, options: AlertSettings, checks: Mapping[str, bool | None] = MappingProxyType({}),
) -> list[str]:
    """Record what started or cleared, and queue one email line for each."""
    now = snapshot.sampled_at
    events = []
    with closing(sqlite3.connect(path, timeout=1)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        for name, bad, sustain_ms in _observations(snapshot, options, checks):
            previous = db.execute(
                "SELECT bad_since_ms, last_bad_ms, announced, last_started_ms FROM alert_state WHERE name = ?",
                (name,),
            ).fetchone() or (None, None, 0, None)
            since, last_bad, announced, last_started = previous
            label = LABELS.get(name, name)

            if bad:
                if since is None or last_bad is None or now - last_bad > SAMPLE_GAP_MS:
                    since = now
                last_bad = now
                if (not announced and now - since >= sustain_ms
                        and (last_started is None or now - last_started >= options.repeat_ms)):
                    events.append(f"{label}: problem started")
                    announced, last_started = 1, now
            else:
                since = last_bad = None
                if bad is False and announced:
                    events.append(f"{label}: cleared")
                    announced = 0

            current = (since, last_bad, announced, last_started)
            if current != previous:
                db.execute("INSERT OR REPLACE INTO alert_state VALUES (?, ?, ?, ?, ?)", (name, *current))
        db.executemany(
            "INSERT INTO alert_outbox (created_ms, line, attempts, next_ms) VALUES (?, ?, 0, ?)",
            [(now, line, now) for line in events],
        )
    return events


def due_alerts(path: Path, now: int) -> list[tuple[int, str]]:
    """Queued lines to send now, oldest first. All of them go in one email once any is due."""
    with closing(sqlite3.connect(path, timeout=1)) as db, db:
        db.execute("DELETE FROM alert_outbox WHERE created_ms < ?", (now - OUTBOX_KEEP_MS,))
        if not db.execute("SELECT 1 FROM alert_outbox WHERE next_ms <= ? LIMIT 1", (now,)).fetchone():
            return []
        rows = db.execute("SELECT id, created_ms, line FROM alert_outbox ORDER BY id").fetchall()
    return [
        (row_id, f"{datetime.fromtimestamp(created / 1000, timezone.utc):%d %b %H:%M} UTC. {line}")
        for row_id, created, line in rows
    ]


def finish_alerts(path: Path, ids: list[int], now: int, sent: bool) -> None:
    with closing(sqlite3.connect(path, timeout=1)) as db, db:
        if sent:
            db.executemany("DELETE FROM alert_outbox WHERE id = ?", [(row_id,) for row_id in ids])
            return
        for row_id in ids:
            attempts = db.execute("SELECT attempts FROM alert_outbox WHERE id = ?", (row_id,)).fetchone()[0]
            wait = RETRY_MS[min(attempts, len(RETRY_MS) - 1)]
            db.execute("UPDATE alert_outbox SET attempts = attempts + 1, next_ms = ? WHERE id = ?", (now + wait, row_id))
