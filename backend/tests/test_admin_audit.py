from datetime import datetime, timezone
import unittest
from unittest.mock import AsyncMock, Mock, patch

from bson import ObjectId
from fastapi import HTTPException, Request
from pymongo.errors import ConnectionFailure

from app import admin_audit
from app.main import app
from app.routers import audit
from app.security import get_current_admin
from test_server_monitor import get


class AuditTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = AsyncMock()
        self.addCleanup(patch.stopall)
        patch.object(admin_audit, "collection", return_value=self.db).start()
        self.request = Request({"type": "http", "client": ("192.0.2.1", 1234), "headers": []})
        self.admin = {"_id": "admin1", "username": "tester", "hashed_password": "private"}

    async def test_mutation_is_reserved_and_finalized(self):
        async with admin_audit.audit_action(self.request, self.admin, "invoice.create") as entry:
            document = self.db.insert_one.await_args.args[0]
            self.assertEqual(document["result"], "pending")
            self.assertEqual(document["ip"], "192.0.2.1")
            self.assertEqual(document["admin_id"], "admin1")
            self.assertNotIn("private", str(document))
            entry.target = "invoice7"
        self.assertEqual(self.db.update_one.await_args.args[1]["$set"], {
            "target": "invoice7", "result": "succeeded",
        })

    async def test_missing_reservation_prevents_mutation(self):
        self.db.insert_one.side_effect = ConnectionFailure()
        with self.assertRaises(HTTPException) as failure:
            async with admin_audit.audit_action(self.request, self.admin, "user.activate", "user1"):
                self.fail("mutation should be blocked")
        self.assertEqual(failure.exception.status_code, 503)

    async def test_finalize_failure_leaves_pending(self):
        self.db.update_one.side_effect = ConnectionFailure()
        async with admin_audit.audit_action(self.request, self.admin, "invoice.send", "invoice7"):
            pass
        self.db.insert_one.assert_awaited_once()

    async def test_failed_unknown_login_has_no_identifier(self):
        await admin_audit.log_sign_in(self.request, None, False)
        entry = self.db.insert_one.await_args.args[0]
        self.assertEqual(entry["result"], "failed")
        self.assertIsNone(entry["admin_id"])
        self.assertIsNone(entry["target"])


class AuditApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_read_requires_authentication(self):
        self.assertEqual((await get("/api/admin/audit"))[0], 401)

    async def test_filter_and_fail_without_exposing_stored_extras(self):
        collection = Mock()
        cursor = collection.find.return_value
        cursor.sort.return_value = cursor
        cursor.limit.return_value = cursor
        cursor.to_list = AsyncMock(return_value=[{
            "_id": ObjectId(), "at": datetime.now(timezone.utc), "action": "invoice.create",
            "result": "succeeded", "target": "ord1", "private": "mock secret",
        }])
        self.addCleanup(app.dependency_overrides.pop, get_current_admin)
        app.dependency_overrides[get_current_admin] = lambda: {}
        with patch.object(audit, "collection", return_value=collection):
            status, headers, data = await get("/api/admin/audit", b"action=invoice.create&target=ord1")
            self.assertEqual((status, headers[b"cache-control"]), (200, b"no-store"))
            self.assertEqual(collection.find.call_args.args[0], {"action": "invoice.create", "target": "ord1"})
            self.assertNotIn("private", data["items"][0])
            cursor.to_list.side_effect = ConnectionFailure()
            self.assertEqual((await get("/api/admin/audit"))[0], 503)
