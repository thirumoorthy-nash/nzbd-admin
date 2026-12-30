from datetime import datetime, timedelta, timezone
import unittest

from bson import ObjectId
from pymongo.errors import OperationFailure

from app.activity import SOURCES, _read, build_query, list_activity
from test_activity import Cursor, Database


def attempt(now, attempt_id, *, owner="u1", ref="draft"):
    return {
        "_id": ObjectId(), "run_id": f"mrun_{attempt_id}", "user_id": owner, "project_id": "p1",
        "model_uid": "generated", "created_at": now, "source": "create-analyze", "steps": [{
            "kind": "create", "ref": ref, "create_attempt_id": attempt_id, "analysis": "wind",
            "fidelity": "detailed", "started_status": "completed",
        }],
    }


class HistoryDatabase(Database):
    def __getitem__(self, name):
        docs = self.get(name, [])

        def find(query, projection):
            if name == "massing_model_runs":
                source = query.get("source")
                if isinstance(source, str):
                    return Cursor([doc for doc in docs if doc["source"] == source])
                return Cursor([doc for doc in docs if doc["source"] != source.get("$ne")])
            if name == "massing_simulation_resume_state" and isinstance(query.get("_id"), dict):
                keys = query["_id"]["$in"]
                return Cursor([doc for doc in docs if doc["_id"] in keys])
            return Cursor(docs)
        return type("Collection", (), {"find": staticmethod(find)})


class MassingHistoryTests(unittest.IsolatedAsyncioTestCase):
    async def test_old_attempt_is_replaced_and_latest_shows_once(self):
        now = datetime.now(timezone.utc)
        latest = {
            "_id": "create_model_analysis:u1:p1:draft", "create_attempt_id": "new",
            "user_id": "u1", "project_id": "p1", "model_uid": "generated",
            "started_at": now, "status": "primary_result_ready",
        }
        old = attempt(now - timedelta(minutes=10), "old")
        database = HistoryDatabase(
            massing_simulation_resume_state=[latest],
            massing_model_runs=[
                attempt(now + timedelta(seconds=1), "new"),
                attempt(now, "ambiguous"),
                old, old,
                attempt(now - timedelta(minutes=10), "other", owner="u2"),
            ],
        )
        rows, _, unavailable = await list_activity(database, days=1, user_id=None, view="all", phase="massing", limit=30)
        self.assertEqual([row.status for row in rows], ["completed", "replaced"])
        self.assertEqual(rows[1].details["Run ID"], "mrun_old")
        self.assertIsNone(rows[1].error)
        self.assertIsNone(rows[1].stop)
        self.assertEqual(unavailable, [])

    async def test_unavailable_identity_lookup_does_not_guess_status(self):
        now = datetime.now(timezone.utc)
        source = next(source for source in SOURCES if source.key == "massing_history")
        query = build_query(source, since=now - timedelta(days=1), user_id="u1", view="all", phase="massing")
        database = Database(massing_model_runs=[attempt(now, "latest")],
                            massing_simulation_resume_state=OperationFailure("offline"))
        self.assertIsNone(await _read(database, source, query, 30, "all", "massing"))
        self.assertIsNone(build_query(source, since=now, user_id=None, view="active", phase="massing"))
