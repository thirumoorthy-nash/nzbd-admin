import asyncio
from datetime import datetime, timezone
import json
import multiprocessing
from pathlib import Path
import os
import shutil
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from pymongo.errors import ServerSelectionTimeoutError

from app.main import app
from app.server_monitor import host, service
from app.server_monitor.host import HostSampler, ProcStat, identify_owner, pm2_names, process_name
from app.server_monitor.models import CoreUsage, ProcessUsage, RunOwner, Snapshot
from app.server_monitor.store import RETENTION_MS, SampleStore


def sample(stamp, pid=1):
    return Snapshot(
        sampled_at=stamp, cpu_percent=12.5, ram_used_bytes=80, ram_total_bytes=100,
        users_online=3, load_average=(1.0, 0.7, 0.3), cores=[CoreUsage(core=0, cpu_percent=12.5)],
        processes=[ProcessUsage(
            pid=pid, name="worker", cpu_percent=12.5, rss_bytes=3, main_core=0, runtime_seconds=5,
        )], unavailable=[],
    )


def run_test_worker(path):
    class WorkerSampler:
        def __init__(self, _):
            pass

        def sample(self, _users, _owners):
            return sample(int(time.time() * 1000), os.getpid())

    async def run():
        with (
            patch.object(service, "HostSampler", WorkerSampler),
            patch.object(service, "online_users", AsyncMock(return_value=3)),
            patch.object(service, "slot_owners", AsyncMock(return_value={})),
            patch.object(service, "SAMPLE_SECONDS", 0.12),
            patch.object(service, "ELECTION_SECONDS", 0.05),
        ):
            await service.sample_server(SampleStore(Path(path)), Path("/unused"), asyncio.Event())

    asyncio.run(run())


def wait_for(predicate, timeout=8):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            value = predicate()
        except sqlite3.OperationalError:
            value = None
        if value:
            return value
        time.sleep(0.025)
    raise AssertionError("Sampler did not publish the expected snapshot")


def proc(pid, start, parent=0, name="python", n_threads=1):
    return ProcStat(pid, name, parent, 3, start, 4, n_threads, 2)


def ticks(seconds):
    return seconds * host.CLOCK_TICKS


def write_stat(directory, pid, started=1, parent=0, ticks=0, child_ticks=0, core=0, threads=1, state="R"):
    fields = ["0"] * 37
    fields[0], fields[1], fields[11], fields[13], fields[17], fields[19], fields[36] = (
        state, str(parent), str(ticks), str(child_ticks), str(threads), str(started), str(core),
    )
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "stat").write_text(f"{pid} (worker) " + " ".join(fields))


async def get(path, query=b"", authorization=None):
    messages = []
    headers = [(b"authorization", authorization.encode())] if authorization else []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message):
        messages.append(message)

    await app({
        "type": "http", "http_version": "1.1", "method": "GET", "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": query,
        "root_path": "", "headers": headers, "server": ("localhost", 80), "client": ("127.0.0.1", 1),
    }, receive, send)
    start, body = messages
    return start["status"], dict(start["headers"]), json.loads(body["body"])


class ApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_both_routes_require_admin_auth(self):
        for path in ("/api/admin/server/snapshot", "/api/admin/server/history"):
            with self.subTest(path=path):
                self.assertEqual((await get(path))[0], 401)
                self.assertEqual((await get(path, authorization="Bearer invalid"))[0], 401)

    async def test_routes_read_the_shared_store_and_validate_the_range(self):
        from app.security import get_current_admin

        with tempfile.TemporaryDirectory() as directory:
            store = SampleStore(Path(directory) / "monitor.sqlite3")
            store.initialize()
            stamp = int(time.time() * 1000)
            store.append(sample(stamp))
            app.state.server_samples = store
            app.dependency_overrides[get_current_admin] = lambda: {}
            try:
                _, headers, response = await get("/api/admin/server/snapshot")
                self.assertEqual(response["sampled_at"], stamp)
                self.assertEqual(headers[b"cache-control"], b"no-store")
                _, _, history = await get("/api/admin/server/history", b"range=1h")
                self.assertEqual(history["points"][0]["users_online"], 3)
                self.assertEqual((await get("/api/admin/server/history", b"range=30d"))[0], 422)
            finally:
                app.dependency_overrides.pop(get_current_admin)


class StorageTests(unittest.TestCase):
    def test_history_prunes_and_downsamples_each_range(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "monitor.sqlite3"
            store = SampleStore(path)
            store.initialize()
            end = 2 * RETENTION_MS
            with sqlite3.connect(path) as db:
                db.executemany(
                    "INSERT INTO samples VALUES (?, ?, ?, ?)",
                    [(end - RETENTION_MS - 1, 10, 80, 3)]
                    + [(t, 10, 80, None) for t in range(end - RETENTION_MS, end, 5000)],
                )
            store.append(sample(end))
            with sqlite3.connect(path) as db:
                self.assertEqual(db.execute("SELECT MIN(sampled_at) FROM samples").fetchone()[0], end - RETENTION_MS)
                self.assertEqual(db.execute("PRAGMA journal_mode").fetchone()[0], "wal")
            for period in ("15m", "1h", "24h"):
                result = store.history(period, now_ms=end)
                self.assertGreater(len(result.points), 100)
                self.assertLessEqual(len(result.points), 300)
                self.assertIsNone(result.points[0].users_online)
                self.assertEqual(result.points[-1].sampled_at, end)
                self.assertEqual(result.points[-1].users_online, 3)

    def test_history_marks_an_outage_as_a_gap(self):
        with tempfile.TemporaryDirectory() as directory:
            store = SampleStore(Path(directory) / "monitor.sqlite3")
            store.initialize()
            end = 2 * RETENTION_MS
            for stamp in (end - 620_000, end - 615_000, end - 10_000, end - 5_000, end):
                store.append(sample(stamp))
            points = store.history("15m", now_ms=end).points
        self.assertEqual([p.cpu_percent for p in points], [12.5, 12.5, None, 12.5, 12.5, 12.5])
        self.assertTrue(end - 615_000 < points[2].sampled_at < end - 10_000)
        self.assertIsNone(points[2].ram_used_bytes)
        self.assertIsNone(points[2].users_online)

    def test_two_workers_one_writer_and_takeover_after_worker_death(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "monitor.sqlite3"
            store = SampleStore(path)
            ctx = multiprocessing.get_context("spawn")
            first, second = [ctx.Process(target=run_test_worker, args=(str(path),)) for _ in range(2)]
            first.start()
            try:
                initial = wait_for(store.latest)
                second.start()
                time.sleep(0.4)
                newest = store.latest()
                self.assertGreater(newest.sampled_at, initial.sampled_at)
                self.assertEqual(newest.processes[0].pid, first.pid)
                first.kill()
                first.join(timeout=4)
                self.assertEqual(
                    wait_for(lambda: (found := store.latest()) and found.processes[0].pid == second.pid),
                    True,
                )
            finally:
                for worker in (first, second):
                    if worker.is_alive():
                        worker.terminate()
                    if worker.pid is not None:
                        worker.join(timeout=4)


class ProcessTests(unittest.TestCase):
    def test_ancestor_matched_and_reused_pid_does_not_match(self):
        parent, child = proc(10, 100), proc(11, 130, 10)
        owner = RunOwner(user_id="user1", run_id="run1")
        found = identify_owner(child, {10: parent, 11: child}, {(10, 100): owner})
        self.assertEqual(found, owner)
        self.assertIsNone(identify_owner(child, {10: proc(10, 101), 11: child}, {(10, 100): owner}))
        self.assertIsNone(identify_owner(child, {10: proc(10, 200), 11: child}, {(10, 200): owner}))
        nearest = RunOwner(user_id="child-owner")
        self.assertEqual(identify_owner(child, {10: parent}, {(10, 100): owner, (11, 130): nearest}), nearest)

    def test_pm2_child_and_plain_name_are_safe(self):
        parent, child = proc(10, 100), proc(11, 120, 10, "/private/bin/plain")
        processes = {10: parent, 11: child}
        with tempfile.TemporaryDirectory() as directory:
            pids = Path(directory)
            (pids / "nzbd-simulation-worker-0.pid").write_text("10\n")
            self.assertEqual(process_name(child, processes, pm2_names(pids, processes, 0)), "nzbd-simulation-worker")
            self.assertEqual(process_name(child, processes, pm2_names(pids, processes, time.time() + 60)), "plain")

    def test_threads_of_one_process_account_for_multiple_cores(self):
        def thread(tid, core, ticks):
            fields = ["0"] * 37
            fields[0], fields[1], fields[11], fields[17], fields[19], fields[36] = (
                "R", "1", str(ticks), "1", str(tid * 100), str(core),
            )
            path = root / "10" / "task" / str(tid)
            path.mkdir(parents=True, exist_ok=True)
            (path / "stat").write_text(f"{tid} (worker) " + " ".join(fields))

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sampler = HostSampler(root, root)
            process = proc(10, 100, n_threads=2)
            thread(10, 4, 100)
            thread(11, 7, 60)
            sampler._thread_load([process], {10: None}, 0)
            thread(10, 4, 200)
            thread(11, 7, 110)
            loads, incomplete = sampler._thread_load([process], {10: 150}, 1)
            self.assertEqual(loads, {10: {4: 100, 7: 50}})
            self.assertFalse(incomplete)

    def test_every_thread_of_a_large_process_is_read(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sampler = HostSampler(root, root)
            process = proc(10, 100, n_threads=151)
            for ticks in (0, 500):
                for tid in range(10, 161):
                    write_stat(root / "10" / "task" / str(tid), tid, ticks=ticks if tid == 160 else 0, core=6)
                loads, incomplete = sampler._thread_load([process], {10: 100}, 5)
            self.assertEqual(loads, {10: {6: 500}})
            self.assertFalse(incomplete)


class ShortLivedProcessTests(unittest.TestCase):
    """The sampler sees each process only every few seconds; its work must be counted anyway."""

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.sampler = HostSampler(self.root, self.root)

    def sample_at(self, seconds, *processes):
        for old in self.root.iterdir():
            shutil.rmtree(old)
        for fields in processes:
            write_stat(self.root / str(fields["pid"]), **fields)
        pids = [fields["pid"] for fields in processes]
        with patch.object(host.psutil, "pids", return_value=pids), patch.object(host, "uptime", return_value=seconds):
            result = self.sampler.sample(0, {})
        return {p.pid: p for p in result.processes}

    def test_process_started_since_the_last_sample_is_counted_and_placed_on_its_core(self):
        idle = {"pid": 5, "started": 1}
        self.sample_at(100, idle)
        rows = self.sample_at(105, idle, {"pid": 10, "started": ticks(103), "ticks": ticks(2), "core": 3})
        self.assertEqual(next(iter(rows)), 10)
        self.assertEqual((rows[10].cpu_percent, rows[10].main_core), (40, 3))

    def test_process_first_seen_late_is_not_given_its_lifetime_cpu(self):
        self.sample_at(100, {"pid": 5, "started": 1})
        rows = self.sample_at(105, {"pid": 5, "started": 1}, {"pid": 10, "started": ticks(50), "ticks": ticks(40)})
        self.assertIsNone(rows[10].cpu_percent)

    def test_finished_children_count_once_for_their_parent(self):
        parent = {"pid": 5, "started": 1}
        # 11 used 30 s before this window and 1 s in it; two unseen children used 3 s.
        self.sample_at(100, parent, {"pid": 11, "started": 2, "parent": 5, "ticks": ticks(30)})
        rows = self.sample_at(105, {**parent, "child_ticks": ticks(34)})
        self.assertEqual(rows[5].cpu_percent, 80)
        self.assertIsNone(rows[5].main_core)
        self.assertEqual(self.sample_at(110, {**parent, "child_ticks": ticks(34)})[5].cpu_percent, 0)

    def test_grandchildren_are_not_counted_again_when_the_middle_process_exits(self):
        top, middle = {"pid": 5, "started": 1}, {"pid": 6, "started": 2, "parent": 5}
        self.sample_at(100, top, {**middle, "ticks": ticks(1), "child_ticks": ticks(20)},
                       {"pid": 7, "started": 3, "parent": 6, "ticks": ticks(10)})
        rows = self.sample_at(105, {**top, "child_ticks": ticks(32)})
        self.assertEqual(rows[5].cpu_percent, 20)

    def test_init_is_not_charged_for_orphans(self):
        self.sample_at(100, {"pid": 1, "started": 1})
        self.assertEqual(self.sample_at(105, {"pid": 1, "started": 1, "child_ticks": ticks(900)})[1].cpu_percent, 0)


class TelemetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_mongo_outage_keeps_host_snapshot(self):
        with tempfile.TemporaryDirectory() as directory:
            store = SampleStore(Path(directory) / "monitor.sqlite3")
            stop = asyncio.Event()
            down = ServerSelectionTimeoutError("database unavailable")
            with (
                patch.object(service, "online_users", AsyncMock(side_effect=down)),
                patch.object(service, "slot_owners", AsyncMock(side_effect=down)),
            ):
                task = asyncio.create_task(service.sample_server(store, Path(directory), stop))
                try:
                    for _ in range(100):
                        if found := await asyncio.to_thread(store.latest):
                            break
                        await asyncio.sleep(0.025)
                    else:
                        self.fail("No host sample recorded during Mongo outage")
                    self.assertGreater(found.ram_total_bytes, 0)
                    self.assertTrue(found.cores)
                    self.assertIsNone(found.users_online)
                    self.assertIn("run_owners", found.unavailable)
                finally:
                    stop.set()
                    await task

    async def test_distinct_active_online_users_share_the_users_window(self):
        cursor = MagicMock(to_list=AsyncMock(return_value=[{"total": 2}]))
        collection = MagicMock(aggregate=MagicMock(return_value=cursor))
        with patch.object(service, "user_sessions_collection", return_value=collection):
            self.assertEqual(await service.online_users(), 2)
        pipeline = collection.aggregate.call_args.args[0]
        self.assertEqual(pipeline[0]["$match"]["status"], "active")
        self.assertLess(abs((datetime.now(timezone.utc) - pipeline[0]["$match"]["last_seen_at"]["$gte"]
                             - service.ONLINE_WINDOW).total_seconds()), 2)
        self.assertEqual(pipeline[1], {"$group": {"_id": "$user_id"}})

    async def test_run_id_requires_matching_host_and_a_verified_user_job(self):
        docs = [{"active": [
            {"pid": 10, "start": "99", "host": "local", "user_id": "user1", "token": "run1",
             "delegates": [{"pid": 12, "start": "101", "host": "local"}]},
            {"pid": 11, "start": "100", "host": "remote", "user_id": "user2", "token": "run2"},
            {"pid": 13, "start": "103", "host": "local", "user_id": "user3", "token": "admission-only"},
        ]}]
        cursor = MagicMock()
        cursor.max_time_ms.return_value = cursor
        cursor.to_list = AsyncMock(return_value=docs)
        with (
            patch.object(service, "main_database", return_value={"simulation_compute_slots": MagicMock(find=MagicMock(return_value=cursor))}),
            patch.object(service, "_verified_runs", AsyncMock(return_value={("run1", "user1")})),
        ):
            owners = await service.slot_owners("local")
        self.assertEqual(owners[(10, 99)], RunOwner(user_id="user1", run_id="run1"))
        self.assertEqual(owners[(12, 101)], owners[(10, 99)])
        self.assertNotIn((11, 100), owners)
        self.assertIsNone(owners[(13, 103)].run_id)

    async def test_sampling_continues_after_an_unexpected_error(self):
        with tempfile.TemporaryDirectory() as directory:
            store = SampleStore(Path(directory) / "monitor.sqlite3")
            stop = asyncio.Event()
            sampler = MagicMock()
            sampler.sample.side_effect = [ValueError("unexpected"), *(sample(stamp) for stamp in range(1, 500))]
            with (
                patch.object(service, "HostSampler", return_value=sampler),
                patch.object(service, "online_users", AsyncMock(return_value=1)),
                patch.object(service, "slot_owners", AsyncMock(return_value={})),
                patch.object(service, "SAMPLE_SECONDS", 0.02),
                self.assertLogs(service.logger, "ERROR"),
            ):
                task = asyncio.create_task(service.sample_server(store, Path(directory), stop))
                try:
                    for _ in range(100):
                        if store.latest():
                            break
                        await asyncio.sleep(0.02)
                    self.assertFalse(task.done())
                    self.assertIsNotNone(store.latest())
                finally:
                    stop.set()
                    await asyncio.gather(task, return_exceptions=True)

    async def test_malformed_slots_are_skipped(self):
        good = {"pid": 10, "start": "99", "host": "local", "user_id": "user1", "token": "run1", "delegates": [None, 3]}
        cursor = MagicMock()
        cursor.max_time_ms.return_value = cursor
        cursor.to_list = AsyncMock(return_value=[{"active": [None, "x", good]}, {"active": 7}])
        with (
            patch.object(service, "main_database", return_value={"simulation_compute_slots": MagicMock(find=MagicMock(return_value=cursor))}),
            patch.object(service, "_verified_runs", AsyncMock(return_value=set())),
        ):
            self.assertEqual(await service.slot_owners("local"), {(10, 99): RunOwner(user_id="user1")})
