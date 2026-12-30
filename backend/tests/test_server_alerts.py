from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app import mailer
from app.server_monitor.alerts import AlertSettings, claim_transitions
from app.server_monitor.models import DiskUsage, ServiceStatus, Snapshot
from app.server_monitor.store import SampleStore


def sample(at, cpu=95, service="running", disk=None, ram=75):
    return Snapshot(
        sampled_at=at, cpu_percent=cpu, ram_used_bytes=ram, ram_total_bytes=100,
        users_online=0, load_average=None, cores=[], processes=[], unavailable=[],
        services=[ServiceStatus(name="nzbd-backend", status=service)],
        disk=None if disk is None else DiskUsage(used_bytes=disk, total_bytes=100, percent=disk),
    )


class AlertTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "samples.sqlite"
        SampleStore(self.path).initialize()
        self.options = AlertSettings(["admin@example.invalid"], {"nzbd-backend"}, {
            "cpu": 90, "disk": 90, "ram": 90,
        }, sustain_ms=10000, repeat_ms=60000)

    def claim(self, *args, can_send=True, **kwargs):
        return claim_transitions(self.path, sample(*args, **kwargs), self.options, can_send)

    def test_sustained_overload_restart_clear_and_cooldown(self):
        self.assertEqual(self.claim(0, ram=95, disk=95), [])
        self.assertEqual(self.claim(5000, ram=95, disk=95), [])
        self.assertEqual(self.claim(10000, ram=95, disk=95), [
            "CPU usage: problem started", "Main disk usage: problem started", "RAM usage: problem started",
        ])
        SampleStore(self.path).initialize()
        self.assertEqual(self.claim(15000, ram=95, disk=95), [])
        self.assertEqual(self.claim(20000, cpu=40, disk=75), [
            "CPU usage: cleared", "Main disk usage: cleared", "RAM usage: cleared",
        ])
        for now in range(25000, 70000, 5000):
            self.assertEqual(self.claim(now), [])
        self.assertEqual(self.claim(70000), ["CPU usage: problem started"])

    def test_no_clear_when_unknown_and_gap_breaks_sustain(self):
        self.assertEqual(self.claim(0, service="stopped"), ["nzbd-backend: problem started"])
        self.assertEqual(self.claim(20000, service="unknown"), [])
        self.assertEqual(self.claim(25000, cpu=None, service="unknown"), [])
        self.assertEqual(self.claim(30000, service="running"), ["nzbd-backend: cleared"])
        self.assertEqual(self.claim(35000, can_send=False), [])
        self.assertEqual(self.claim(40000), ["CPU usage: problem started"])

    def test_switch_defaults_to_off(self):
        with patch.object(mailer.settings, "SERVER_ALERTS_ENABLED", False):
            self.assertIsNone(AlertSettings.from_env())


class AlertMailerTests(unittest.IsolatedAsyncioTestCase):
    async def test_smtp_failure_does_not_crash_sampler_or_expose_recipient(self):
        with (
            patch.object(mailer.settings, "SMTP_USERNAME", "fake"),
            patch.object(mailer.settings, "SMTP_PASSWORD", "fake"),
            patch.object(mailer.settings, "SMTP_FROM_EMAIL", "fake@example.invalid"),
            patch.object(mailer, "_send_html_email", side_effect=OSError("PRIVATE")) as send,
            self.assertLogs(mailer.logger, level="WARNING") as logs,
        ):
            await mailer.send_server_alert(["admin@example.invalid"], ["CPU usage: cleared"])
        send.assert_called_once()
        self.assertNotIn("PRIVATE", "".join(logs.output))
