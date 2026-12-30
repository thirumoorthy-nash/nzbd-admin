"""One local writer, with read-only connections usable from either API worker."""

from contextlib import closing
import fcntl
import math
import os
from pathlib import Path
import sqlite3
import time

from app.server_monitor.models import History, HistoryPoint, HistoryRange, RANGE_SECONDS, Snapshot

MAX_POINTS = 300
GAP_MS = 15_000  # no sample for this long is an outage, not jitter
RETENTION_MS = RANGE_SECONDS["24h"] * 1000


class WriterLease:
    def __init__(self, db_path: Path):
        self.path = db_path.with_suffix(db_path.suffix + ".lock")

    def try_acquire(self) -> int | None:
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            os.close(fd)
            return None
        except OSError:
            os.close(fd)
            raise
        return fd


class SampleStore:
    def __init__(self, path: Path):
        self.path = path

    def initialize(self) -> None:
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        os.close(fd)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS samples (
                    sampled_at INTEGER PRIMARY KEY,
                    cpu_percent REAL,
                    ram_used_bytes INTEGER,
                    users_online INTEGER
                );
                CREATE TABLE IF NOT EXISTS alert_state (
                    name TEXT PRIMARY KEY,
                    bad_since_ms INTEGER,
                    last_bad_ms INTEGER,
                    announced INTEGER NOT NULL,
                    last_started_ms INTEGER
                );
                CREATE TABLE IF NOT EXISTS alert_outbox (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    created_ms INTEGER NOT NULL,
                    line TEXT NOT NULL,
                    attempts INTEGER NOT NULL,
                    next_ms INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS latest (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    snapshot TEXT NOT NULL
                );
            """)

    def append(self, sample: Snapshot) -> None:
        with closing(sqlite3.connect(self.path, timeout=1)) as db, db:
            db.execute("PRAGMA synchronous = NORMAL")
            db.execute(
                "INSERT OR REPLACE INTO samples VALUES (?, ?, ?, ?)",
                (sample.sampled_at, sample.cpu_percent, sample.ram_used_bytes, sample.users_online),
            )
            db.execute("INSERT OR REPLACE INTO latest VALUES (1, ?)", (sample.model_dump_json(),))
            db.execute("DELETE FROM samples WHERE sampled_at < ?", (sample.sampled_at - RETENTION_MS,))

    def _read(self) -> sqlite3.Connection:
        return sqlite3.connect(f"{self.path.as_uri()}?mode=ro", uri=True, timeout=1)

    def latest(self) -> Snapshot | None:
        if not self.path.is_file():
            return None
        with closing(self._read()) as db:
            row = db.execute("SELECT snapshot FROM latest WHERE id = 1").fetchone()
        return Snapshot.model_validate_json(row[0]) if row else None

    def history(self, period: HistoryRange, now_ms: int | None = None) -> History:
        end = int(time.time() * 1000) if now_ms is None else now_ms
        seconds = RANGE_SECONDS[period]
        # Include both window endpoints and reserve room for the bucket containing the latest sample.
        step = max(5, math.ceil(seconds / (MAX_POINTS - 1)))
        result = History(bucket_seconds=step, points=[])
        if not self.path.is_file():
            return result
        start = end - seconds * 1000
        with closing(self._read()) as db:
            rows = db.execute("""
                SELECT MIN(sampled_at), MAX(sampled_at), AVG(cpu_percent), AVG(ram_used_bytes), AVG(users_online)
                FROM samples WHERE sampled_at BETWEEN ? AND ?
                GROUP BY (sampled_at - ?) / ?
                ORDER BY 1
            """, (start, end, start, step * 1000))
            # Ignore short pauses on long ranges, where they are not visible anyway.
            gap = max(GAP_MS, step * 1000 // 2)
            previous = None
            for first, last, cpu, ram, users in rows:
                if previous is not None and first - previous > gap:
                    # An empty point breaks the line, so an outage is not drawn as steady load.
                    result.points.append(HistoryPoint(
                        sampled_at=(previous + first) // 2, cpu_percent=None, ram_used_bytes=None, users_online=None,
                    ))
                previous = last
                result.points.append(HistoryPoint(
                    sampled_at=last, cpu_percent=round(cpu, 1) if cpu is not None else None,
                    ram_used_bytes=round(ram) if ram is not None else None,
                    users_online=round(users, 1) if users is not None else None,
                ))
        return result
