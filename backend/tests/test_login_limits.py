import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException, Request
from pymongo.errors import DuplicateKeyError, OperationFailure

from app import login_limits
from app.routers import auth


class LoginBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_aliases_share_account_budget_and_delay_is_bounded(self):
        account = {"_id": "admin1"}
        key = login_limits.account_key("username", account)
        self.assertEqual(key, login_limits.account_key("admin@example.invalid", account))
        self.assertNotIn("unknown@example.invalid", login_limits.account_key("unknown@example.invalid", None))
        db = AsyncMock()
        db.find_one.side_effect = [None, {"count": 4}, {"count": 400}]
        with patch.object(login_limits, "collection", return_value=db):
            self.assertEqual(await login_limits.account_delay(key), 0)
            self.assertEqual(await login_limits.account_delay(key), 0.25)
            self.assertEqual(await login_limits.account_delay(key), 1)

    async def test_concurrent_first_write_retries_with_same_window_update(self):
        db = AsyncMock()
        db.find_one_and_update.side_effect = [DuplicateKeyError("race"), {"count": 2}]
        with patch.object(login_limits, "collection", return_value=db):
            self.assertEqual(await login_limits.increment("ip:192.0.2.1", login_limits.IP_WINDOW), 2)
        first, second = db.find_one_and_update.await_args_list
        self.assertEqual(first.args, second.args)
        self.assertTrue(first.kwargs["upsert"])
        self.assertFalse(second.kwargs["upsert"])


class LoginTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.request = Request({"type": "http", "client": ("192.0.2.1", 1234), "headers": []})
        self.form = SimpleNamespace(username="test", password="bad")
        self.admin = {"_id": "admin1", "username": "test", "hashed_password": "hash"}
        self.db = AsyncMock()
        self.addCleanup(patch.stopall)
        patch.object(auth, "admin_users_collection", return_value=self.db).start()
        self.increment = patch.object(login_limits, "increment", new_callable=AsyncMock, return_value=1).start()
        self.delay = patch.object(login_limits, "account_delay", new_callable=AsyncMock, return_value=0).start()
        patch.object(auth, "log_sign_in", new_callable=AsyncMock).start()
        self.verify = patch.object(auth, "verify_password", new_callable=AsyncMock, return_value=False).start()

    async def test_unknown_wrong_and_inactive_share_error_and_hash_path(self):
        self.db.find_one.side_effect = [None, self.admin, {**self.admin, "is_active": False}]
        self.verify.side_effect = [False, False, True]
        outcomes = []
        for _ in range(3):
            with self.assertRaises(HTTPException) as failure:
                await auth.login(self.request, self.form)
            outcomes.append((failure.exception.status_code, failure.exception.detail))
        self.assertEqual(outcomes, [outcomes[0]] * 3)
        self.assertEqual(outcomes[0][0], 401)
        self.assertEqual(self.verify.await_args_list[0].args[1], auth.DUMMY_PASSWORD_HASH)

    async def test_delayed_account_can_still_sign_in(self):
        self.db.find_one.return_value = self.admin
        self.delay.return_value = 1
        self.verify.return_value = True
        with patch.object(auth.asyncio, "sleep", new_callable=AsyncMock) as sleep:
            self.assertEqual((await auth.login(self.request, self.form)).admin.admin_id, "admin1")
        sleep.assert_awaited_once_with(1)

    async def test_ip_limit_and_mongo_outage_fail_before_password_check(self):
        self.increment.side_effect = [login_limits.IP_LIMIT + 1, OperationFailure("offline")]
        for status in (429, 503):
            with self.assertRaises(HTTPException) as failure:
                await auth.login(self.request, self.form)
            self.assertEqual(failure.exception.status_code, status)
        self.verify.assert_not_awaited()
