import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

from bson import ObjectId
from fastapi import HTTPException
from jose import jwt
from pymongo.errors import ConnectionFailure

from app import security
from app.routers.auth import logout


class LogoutTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.id = ObjectId()
        self.db = AsyncMock()
        self.admins = AsyncMock()
        self.admins.find_one.return_value = {"_id": self.id}
        self.revoked = {}
        self.db.find_one.side_effect = lambda query, _: self.revoked.get(query["_id"])

        def update(query, operation, *, upsert):
            self.assertTrue(upsert)
            self.revoked.setdefault(query["_id"], operation["$setOnInsert"])

        self.db.update_one.side_effect = update
        self.addCleanup(patch.stopall)
        patch.object(security, "revocations", return_value=self.db).start()
        patch.object(security, "admin_users_collection", return_value=self.admins).start()

    async def test_logout_revokes_only_its_token_and_can_be_repeated(self):
        token = security.create_access_token(str(self.id))
        other = security.create_access_token(str(self.id))
        self.assertEqual((await security.get_current_admin(token))["_id"], self.id)
        self.assertEqual((await logout(token)).status_code, 204)
        self.assertEqual((await logout(token)).status_code, 204)
        self.assertEqual(len(self.revoked), 1)
        self.assertEqual((await security.get_current_admin(other))["_id"], self.id)
        with self.assertRaises(HTTPException) as failure:
            await security.get_current_admin(token)
        self.assertEqual(failure.exception.status_code, 401)

    async def test_legacy_token_requires_sign_in(self):
        token = jwt.encode({
            "scope": "admin", "sub": str(self.id), "exp": datetime.now(timezone.utc) + timedelta(hours=1),
        }, security.settings.ADMIN_JWT_SECRET, algorithm=security.settings.JWT_ALGORITHM)
        with self.assertRaises(HTTPException) as failure:
            await security.get_current_admin(token)
        self.assertEqual(failure.exception.status_code, 401)

    async def test_mongo_outage_does_not_accept_or_claim_to_revoke_token(self):
        token = security.create_access_token(str(self.id))
        self.db.find_one.side_effect = ConnectionFailure()
        self.db.update_one.side_effect = ConnectionFailure()
        for call in (security.get_current_admin, logout):
            with self.assertRaises(HTTPException) as failure:
                await call(token)
            self.assertEqual(failure.exception.status_code, 503)
