"""The portal API end to end, against a throwaway database on a local MongoDB.

Set TEST_MONGODB_URI=mongodb://127.0.0.1:<port> to run these. They are skipped without it.
"""

from datetime import datetime, timedelta, timezone
import json
import os
import unittest
from unittest.mock import AsyncMock, patch
from urllib.parse import urlparse
from uuid import uuid4

import bcrypt
from bson import ObjectId
from cryptography.fernet import Fernet
import pyotp

from app import database, main_api
from app.activity import list_activity
from app.config import settings
from app.main import app
from app.main_api import MainApiResponse
from app.server_monitor import app_checks

URI = os.getenv("TEST_MONGODB_URI", "")
NOW = datetime.now(timezone.utc)
PASSWORD = "correct horse"
HASH = bcrypt.hashpw(PASSWORD.encode(), bcrypt.gensalt(4)).decode()


async def call(method, path, token=None, body=None, form=None):
    path, _, query = path.partition("?")
    data = b"" if body is None and form is None else (form or json.dumps(body)).encode()
    headers = [(b"content-type", b"application/x-www-form-urlencoded" if form else b"application/json")]
    if token:
        headers.append((b"authorization", f"Bearer {token}".encode()))
    sent = []

    async def receive():
        return {"type": "http.request", "body": data, "more_body": False}

    async def send(message):
        sent.append(message)

    await app({
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method, "scheme": "http",
        "path": path, "raw_path": path.encode(), "query_string": query.encode(), "headers": headers,
        "client": ("192.0.2.1", 1), "server": ("test", 80), "root_path": "",
    }, receive, send)
    raw = b"".join(message.get("body", b"") for message in sent[1:])
    return sent[0]["status"], json.loads(raw) if raw else None


@unittest.skipUnless(URI and urlparse(URI).hostname in ("127.0.0.1", "localhost"), "needs a local TEST_MONGODB_URI")
class PortalTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        for name, value in {"MONGODB_URI": URI, "MONGODB_DB": f"admin_test_{uuid4().hex[:10]}",
                            "ADMIN_MFA_KEY": Fernet.generate_key().decode(), "ADMIN_REQUIRE_MFA": False}.items():
            patcher = patch.object(settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        database.connect()
        self.db = database.main_database()
        self.ids = {}
        for role in ("legacy", "owner", "support", "billing", "viewer", "strange"):
            doc = {"username": role, "email": f"{role}@example.invalid", "hashed_password": HASH, "is_active": True}
            if role != "legacy":
                doc["role"] = role
            self.ids[role] = str((await self.db["admin-users"].insert_one(doc)).inserted_id)

    async def asyncTearDown(self):
        await self.db.client.drop_database(settings.MONGODB_DB)
        database.close()

    async def sign_in(self, name):
        status, data = await call("POST", "/api/admin/auth/login", form=f"username={name}&password=correct+horse")
        self.assertEqual(status, 200)
        return data

    async def token(self, name):
        return (await self.sign_in(name))["access_token"]

    # ── Roles ───────────────────────────────────────────────

    async def test_roles_limit_what_each_admin_can_do(self):
        expected = {
            "legacy": (200, 200, 200, 200), "owner": (200, 200, 200, 200), "support": (200, 200, 403, 403),
            "billing": (200, 200, 403, 403), "viewer": (200, 200, 403, 403), "strange": (403, 403, 403, 403),
        }
        for role, statuses in expected.items():
            token = await self.token(role)
            paths = ("users", "support", "team", "audit")
            got = [(await call("GET", f"/api/admin/{path}", token))[0] for path in paths]
            self.assertEqual(tuple(got), statuses, role)
        for role, status in {"viewer": 403, "support": 403, "billing": 404}.items():
            with patch.object(settings, "MAIN_API_SERVICE_KEY", "k"), patch.object(
                    main_api, "_request", return_value=MainApiResponse(404, b'{"detail":"Customer not found"}', {})):
                got, _ = await call("POST", "/api/admin/credits/u1/adjust", await self.token(role),
                                    {"adjustment_id": str(uuid4()), "credits": 5, "reason": "refund"})
            self.assertEqual(got, status, role)

    async def test_role_change_applies_to_open_sessions_and_never_to_oneself(self):
        owner, viewer = await self.token("owner"), await self.token("viewer")
        self.assertEqual((await call("GET", "/api/admin/audit", viewer))[0], 403)
        status, _ = await call("PATCH", f"/api/admin/team/{self.ids['viewer']}/role", owner, {"role": "owner"})
        self.assertEqual(status, 200)
        self.assertEqual((await call("GET", "/api/admin/audit", viewer))[0], 200)
        self.assertEqual((await call("PATCH", f"/api/admin/team/{self.ids['owner']}/role", owner, {"role": "viewer"}))[0], 400)
        self.assertEqual((await call("PATCH", f"/api/admin/team/{self.ids['viewer']}/role", owner, {"role": "root"}))[0], 422)
        entry = await self.db["admin-action-log"].find_one({"action": "team.role"})
        self.assertEqual((entry["target"], entry["result"]), (self.ids["viewer"], "succeeded"))

    async def test_deactivated_admin_is_signed_out(self):
        token = await self.token("viewer")
        await self.db["admin-users"].update_one({"username": "viewer"}, {"$set": {"is_active": False}})
        self.assertEqual((await call("GET", "/api/admin/users", token))[0], 401)

    # ── Two-factor sign-in ──────────────────────────────────

    async def enroll(self, name):
        token = await self.token(name)
        status, setup = await call("POST", "/api/admin/auth/mfa/setup", token, {"password": PASSWORD})
        self.assertEqual(status, 200)
        code = pyotp.TOTP(setup["secret"]).at(int(datetime.now().timestamp()) - 30)
        status, enabled = await call("POST", "/api/admin/auth/mfa/enable", token, {"code": code})
        self.assertEqual(status, 200, enabled)
        return token, setup["secret"], enabled["recovery_codes"], code

    async def test_code_is_needed_and_works_once(self):
        _, secret, recovery, used = await self.enroll("support")
        stored = await self.db["admin-users"].find_one({"username": "support"})
        self.assertNotIn(secret, str(stored))
        self.assertNotIn(recovery[0], str(stored))
        data = await self.sign_in("support")
        self.assertIsNone(data["access_token"])
        challenge = data["mfa_challenge"]
        self.assertEqual((await call("GET", "/api/admin/users", challenge))[0], 401)

        async def verify(code):
            return await call("POST", "/api/admin/auth/mfa/verify", body={"challenge": challenge, "code": code})

        self.assertEqual((await verify(used))[0], 400)
        code = pyotp.TOTP(secret).now()
        status, data = await verify(code)
        self.assertEqual(status, 200)
        self.assertEqual((await call("GET", "/api/admin/users", data["access_token"]))[0], 200)
        self.assertEqual((await verify(code))[0], 400)
        self.assertEqual((await verify(recovery[0]))[0], 200)
        self.assertEqual((await verify(recovery[0]))[0], 400)

    async def test_guesses_are_limited(self):
        await self.enroll("support")
        challenge = (await self.sign_in("support"))["mfa_challenge"]
        statuses = [(await call("POST", "/api/admin/auth/mfa/verify", body={"challenge": challenge, "code": "000000"}))[0]
                    for _ in range(11)]
        self.assertEqual(statuses[0], 400)
        self.assertEqual(statuses[-1], 429)

    async def test_setup_needs_the_password(self):
        token = await self.token("viewer")
        self.assertEqual((await call("POST", "/api/admin/auth/mfa/setup", token, {"password": "wrong"}))[0], 400)

    async def test_required_two_factor_blocks_pages_until_set_up(self):
        with patch.object(settings, "ADMIN_REQUIRE_MFA", True):
            token = await self.token("viewer")
            status, data = await call("GET", "/api/admin/users", token)
            self.assertEqual((status, data["detail"]["code"]), (403, "mfa_required"))
            self.assertTrue((await call("GET", "/api/admin/auth/me", token))[1]["mfa_required"])
            token, *_ = await self.enroll("viewer")
            self.assertEqual((await call("GET", "/api/admin/users", token))[0], 200)

    async def test_owner_reset_ends_the_sessions_of_that_admin(self):
        token, *_ = await self.enroll("support")
        await self.db["admin-users"].update_one({"username": "support"}, {"$set": {"sessions_valid_after": NOW - timedelta(days=1)}})
        self.assertEqual((await call("GET", "/api/admin/users", token))[0], 200)
        status, member = await call("POST", f"/api/admin/team/{self.ids['support']}/mfa-reset", await self.token("owner"))
        self.assertEqual((status, member["mfa_enabled"]), (200, False))
        await self.db["admin-users"].update_one(
            {"username": "support"}, {"$set": {"sessions_valid_after": datetime.now(timezone.utc) + timedelta(seconds=2)}})
        self.assertEqual((await call("GET", "/api/admin/users", token))[0], 401)

    # ── Users ───────────────────────────────────────────────

    async def add_users(self):
        await self.db["users"].insert_many([
            {"user_id": f"NASH{i}", "username": f"user{i}", "email": f"u{i}@example.invalid", "first_name": "Ada",
             "last_name": f"Love{i}", "is_active": i != 2, "created_at": NOW - timedelta(days=i), "hashed_password": "private"}
            for i in range(5)])
        await self.db["user_sessions"].insert_many([
            {"user_id": "NASH3", "status": "active", "created_at": NOW, "last_seen_at": NOW, "access_token_jti": "private"},
            {"user_id": "NASH4", "status": "revoked", "created_at": NOW - timedelta(hours=2), "last_seen_at": NOW - timedelta(hours=1)}])

    async def test_users_are_paged_searched_and_sorted_by_last_activity(self):
        await self.add_users()
        token = await self.token("viewer")
        _, first = await call("GET", "/api/admin/users?limit=2", token)
        _, rest = await call("GET", "/api/admin/users?limit=3&page=2", token)
        self.assertEqual([u["user_id"] for u in first["users"]], ["NASH3", "NASH4"])
        self.assertEqual((first["users"][0]["is_online"], first["users"][1]["is_online"]), (True, False))
        self.assertEqual([u["user_id"] for u in rest["users"]], ["NASH1", "NASH2"])
        self.assertEqual((first["total"], first["counts"]), (5, {"all": 5, "active": 4, "inactive": 1}))
        _, found = await call("GET", "/api/admin/users?q=ada%20love2&status=inactive", token)
        self.assertEqual([u["user_id"] for u in found["users"]], ["NASH2"])
        self.assertEqual((await call("GET", "/api/admin/users?q=.*", token))[1]["total"], 0)
        _, named = await call("GET", "/api/admin/users?ids=NASH1,NASH0,gone", token)
        self.assertEqual({u["user_id"] for u in named["users"]}, {"NASH0", "NASH1"})
        self.assertEqual((await call("GET", "/api/admin/users?ids=", token))[1]["users"], [])

    async def test_user_page_has_sessions_and_no_secrets(self):
        await self.add_users()
        status, data = await call("GET", "/api/admin/users/NASH3", await self.token("viewer"))
        self.assertEqual((status, data["user"]["is_online"], len(data["sessions"])), (200, True, 1))
        self.assertNotIn("private", json.dumps(data))
        self.assertEqual((await call("GET", "/api/admin/users/none", await self.token("viewer")))[0], 404)

    # ── Support inbox ───────────────────────────────────────

    async def test_support_messages_can_be_filtered_assigned_noted_and_resolved(self):
        await self.db["support_messages"].insert_many([
            {"reference": f"NZ-00000{i}", "user_id": "NASH1", "topic": "problem", "subject": f"Help {i}", "message": "It broke.",
             "status": "failed" if i == 1 else "sent", "created_at": NOW - timedelta(hours=i)} for i in range(3)])
        token, viewer = await self.token("support"), await self.token("viewer")
        _, page = await call("GET", "/api/admin/support?state=open&limit=2", token)
        self.assertEqual([m["reference"] for m in page["items"]], ["NZ-000000", "NZ-000001"])
        _, older = await call("GET", f"/api/admin/support?state=open&limit=2&before={page['next_before']}", token)
        self.assertEqual(([m["reference"] for m in older["items"]], older["next_before"]), (["NZ-000002"], None))
        _, failed = await call("GET", "/api/admin/support?undelivered=true", token)
        self.assertEqual([m["reference"] for m in failed["items"]], ["NZ-000001"])

        path = "/api/admin/support/NZ-000001"
        self.assertEqual((await call("PATCH", path, viewer, {"state": "resolved"}))[0], 403)
        self.assertEqual((await call("PATCH", path, token, {"assignee_id": self.ids["viewer"]}))[0], 400)
        status, message = await call("PATCH", path, token, {"state": "in_progress", "assignee_id": self.ids["support"]})
        self.assertEqual((status, message["state"], message["assignee_name"]), (200, "in_progress", "support"))
        _, message = await call("PATCH", path, token, {"assignee_id": ""})
        self.assertEqual((message["state"], message["assignee_id"]), ("in_progress", None))
        _, message = await call("POST", f"{path}/notes", token, {"text": " Called them "})
        self.assertEqual([(n["text"], n["by"]) for n in message["notes"]], [("Called them", "support")])
        self.assertEqual((await call("POST", f"{path}/notes", token, {"text": "  "}))[0], 422)
        self.assertEqual((await call("PATCH", "/api/admin/support/NZ-FFFFFF", token, {"state": "open"}))[0], 404)
        self.assertEqual((await call("GET", "/api/admin/support", token))[1]["counts"],
                         {"open": 2, "in_progress": 1, "resolved": 0})
        # The delivery status belongs to the main app
        self.assertEqual((await self.db["support_messages"].find_one({"reference": "NZ-000001"}))["status"], "failed")

    # ── Notice ──────────────────────────────────────────────

    async def test_notice_is_published_and_removed(self):
        token = await self.token("owner")
        path = "/api/admin/announcement"
        self.assertEqual(await call("GET", path, token), (200, None))
        late = (NOW - timedelta(hours=1)).isoformat()
        self.assertEqual((await call("POST", path, token, {"message": "Maintenance", "ends_at": late}))[0], 400)
        status, _ = await call("POST", path, token, {"message": "Maintenance at 6 pm"})
        self.assertEqual(status, 200)
        stored = await self.db["app_announcements"].find_one({"_id": "current"})
        # What nzbd-backend's app/modules/announcements.py reads
        self.assertTrue({"revision", "message", "level", "starts_at", "ends_at"} <= set(stored))
        self.assertEqual((await call("POST", f"{path}/clear", token))[0], 204)
        self.assertEqual(await call("GET", path, token), (200, None))
        self.assertEqual((await call("GET", path, await self.token("support")))[0], 403)

    # ── Activity: later successful run ──────────────────────

    async def test_failed_run_names_the_later_run_that_succeeded(self):
        base = {"user_id": "u", "project_id": "p", "model_uid": "m", "selected_building_ids": "b1,b2",
                "phase": "MASSING", "analysis_type": "energy_family"}

        async def outcome(**later):
            runs = self.db["simulation_control_runs"]
            await runs.delete_many({})
            await runs.insert_many([
                {**base, "run_id": "bad", "status": "failed", "error_message": "Worker lost", "started_at": NOW - timedelta(hours=2)},
                {**base, "run_id": "good", "status": "completed", "started_at": NOW - timedelta(hours=1), **later}])
            items, _, unavailable = await list_activity(self.db, days=1, user_id=None, view="failed", phase="all", limit=50)
            self.assertEqual(unavailable, [])
            return next(item for item in items if item.details["Run ID"] == "bad")

        found = await outcome(selected_building_ids="b2,b1")
        self.assertEqual((found.status, found.error, found.later_run_id), ("failed", "Worker lost", "good"))
        self.assertEqual(found.details["Later successful run"], "good")
        self.assertEqual((await outcome(status="partial", improved_ready=True)).later_run_id, "good")
        for other in ({"status": "partial", "improved_ready": False}, {"status": "failed"}, {"model_uid": "m2"},
                      {"selected_building_ids": "b1"}, {"analysis_type": "shape_forms"}, {"user_id": "u2"},
                      {"project_id": "p2"}, {"started_at": NOW - timedelta(hours=3)}):
            self.assertIsNone((await outcome(**other)).later_run_id, other)

    # ── Alerts ──────────────────────────────────────────────

    async def test_application_checks(self):
        now = datetime.now(timezone.utc)
        await self.db["simulation_control_runs"].insert_many([
            {"status": "failed", "updated_at": now}, {"status": "failed", "updated_at": now - timedelta(hours=1)},
            {"status": "running", "heartbeat_at": now, "updated_at": now - timedelta(hours=5)},
            {"status": "running", "updated_at": now - timedelta(hours=5)},
            {"status": "queued", "updated_at": now - timedelta(hours=5)}])
        await self.db["massing_runs"].insert_many([
            {"status": "failed", "source_kind": "energy_family", "updated_at": now},
            {"status": "failed", "source_kind": "ainv", "updated_at": now}])
        await self.db["support_messages"].insert_many([
            {"status": "failed", "created_at": now}, {"status": "pending", "created_at": now},
            {"status": "failed", "created_at": now, "support_state": "resolved"}])
        self.assertEqual(await app_checks.failed_runs(now), 2)
        self.assertEqual(await app_checks.stuck_runs(now, 60), 1)
        self.assertEqual(await app_checks.unsent_support_messages(now), 1)
        checks = app_checks.AppChecks()
        with patch.object(app_checks, "main_api_status", return_value="ok"), patch.object(app_checks, "_ping") as ping, \
                patch.object(settings, "SERVER_HEARTBEAT_URL", "https://example.invalid/x"):
            await checks.check()
            self.assertEqual(checks.observations(), {
                "mongodb": False, "main_api": False, "failed_runs": False, "stuck_runs": True, "support_email": True})
            ping.assert_called_once()
            with patch.object(app_checks, "mongo_status", AsyncMock(return_value="unavailable")):
                await checks.check()
            ping.assert_called_once()
        checks._checked_at -= 1000
        self.assertEqual(set(checks.observations().values()), {None})
