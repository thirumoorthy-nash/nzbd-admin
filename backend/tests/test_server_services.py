import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from app.server_monitor.host import CLOCK_TICKS, HostSampler, ProcStat, pm2_inventory


class ServerServiceTests(unittest.TestCase):
    def test_disk_available_and_denied(self):
        sampler = HostSampler(Path("/missing"))
        with patch("app.server_monitor.host.psutil.pids", return_value=[]):
            with patch("app.server_monitor.host.psutil.disk_usage", return_value=SimpleNamespace(
                used=400, total=1000, percent=40,
            )):
                self.assertEqual(sampler.sample(0, {}).disk.percent, 40)
            with patch("app.server_monitor.host.psutil.disk_usage", side_effect=PermissionError):
                snapshot = sampler.sample(0, {})
                self.assertIsNone(snapshot.disk)
                self.assertIn("disk", snapshot.unavailable)

    def test_service_uptime_stale_pid_unknown_and_missing_daemon(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            directory = root / "pids"
            directory.mkdir()
            processes = {
                4: ProcStat(4, "PM2 v6 Daemon", 0, 1, 10 * CLOCK_TICKS, 1, 1, 0),
                5: ProcStat(5, "python", 4, 1, 20 * CLOCK_TICKS, 1, 1, 0),
                6: ProcStat(6, "unrelated", 0, 1, 40 * CLOCK_TICKS, 1, 1, 0),
            }
            def write(path, value):
                path.write_text(value)
                os.utime(path, (1030, 1030))
            write(root / "pm2.pid", "4")
            write(directory / "nzbd-backend-1.pid", "5")
            write(directory / "nzbd-job-worker-2.pid", "6")
            write(directory / "nzbd-ai-worker-3.pid", "invalid")

            names, services = pm2_inventory(directory, processes, 1000, 1060)
            by_name = {service.name: service for service in services}
            self.assertEqual(names, {5: "nzbd-backend"})
            self.assertEqual((by_name["nzbd-backend"].status, by_name["nzbd-backend"].uptime_seconds), ("running", 40))
            self.assertEqual(by_name["nzbd-job-worker"].status, "stopped")
            self.assertEqual(by_name["nzbd-ai-worker"].status, "unknown")
            self.assertEqual(by_name["nzbd-report-worker"].status, "stopped")
            (root / "pm2.pid").unlink()
            _, services = pm2_inventory(directory, processes, 1000, 1060)
            self.assertEqual(next(service.status for service in services if service.name == "nzbd-report-worker"), "unknown")
