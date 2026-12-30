import asyncio
import io
import time
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from pymongo.errors import ConnectionFailure

from app.main import app
from app.security import get_current_admin
from app.server_monitor import health
from test_server_monitor import get, sample


class HttpBody(io.BytesIO):
    status = 200


class HealthTests(unittest.IsolatedAsyncioTestCase):
    async def test_auth_required_and_deploy_probe_unchanged(self):
        self.assertEqual((await get("/api/admin/server/health"))[0], 401)
        self.assertEqual((await get("/api/admin/health"))[2], {"status": "ok"})

    async def test_all_healthy_and_partial_failure(self):
        mongo = AsyncMock()
        store = Mock()
        store.latest.return_value = sample(int(time.time() * 1000))
        app.state.server_samples = store
        self.addCleanup(app.dependency_overrides.pop, get_current_admin)
        app.dependency_overrides[get_current_admin] = lambda: {}
        with (
            patch.object(health, "main_database", return_value=mongo),
            patch.object(health, "urlopen", return_value=HttpBody(b'{"status":"healthy"}')) as http,
        ):
            status, headers, data = await get("/api/admin/server/health")
            self.assertEqual((status, headers[b"cache-control"]), (200, b"no-store"))
            self.assertEqual(data, {"mongodb": "ok", "main_api": "ok", "sampler": "ok"})
            mongo.command.side_effect = ConnectionFailure()
            http.side_effect = TimeoutError()
            store.latest.return_value = SimpleNamespace(sampled_at=1)
            self.assertEqual((await get("/api/admin/server/health"))[2], {
                "mongodb": "unavailable", "main_api": "unavailable", "sampler": "stale",
            })

    async def test_malformed_main_response_is_unavailable(self):
        with patch.object(health, "urlopen", return_value=HttpBody(b"<html>")):
            self.assertEqual(await asyncio.to_thread(health.main_api_status), "unavailable")

