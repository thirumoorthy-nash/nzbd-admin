"""Run with: venv/bin/python -m unittest (from backend/)."""

import unittest
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from pymongo.errors import OperationFailure

from app.activity import SOURCES, build_query, list_activity, to_item

BY_KEY = {source.key: source for source in SOURCES}
NOW = datetime.now(timezone.utc)


def item(key, **doc):
    return to_item(BY_KEY[key], {"_id": ObjectId(), "user_id": "u", "project_id": "p", **doc})


def query(key, **options):
    return build_query(BY_KEY[key], **{"since": NOW, "user_id": None, "view": "all", "phase": "all", **options})


class Mapping(unittest.TestCase):
    def test_running_simulation(self):
        got = item("simulation", phase="MASSING_CREATE_MODEL", status="running", analysis_type="energy",
                   progress={"stage": "Simulating", "percent": 40}, started_at=datetime(2026, 1, 1))
        self.assertEqual((got.phase, got.status, got.trigger, got.stage, got.progress_pct),
                         ("massing", "running", "Energy", "Simulating", 40))
        self.assertEqual(got.started_at.tzinfo, timezone.utc)

    def test_water_run_uses_owner_upper_case_status_and_structured_error(self):
        got = to_item(BY_KEY["active_water"], {"_id": ObjectId(), "owner_id": "o", "status": "FAILED",
                                               "error": {"code": "ENGINE", "message": "no tank"}})
        self.assertEqual((got.user_id, got.status, got.error), ("o", "failed", "ENGINE: no tank"))

    def test_error_of_an_earlier_attempt_is_hidden_after_success(self):
        self.assertIsNone(item("job", kind="massing.water", status="completed", error="first try").error)

    def test_api_error(self):
        got = item("api_error", flow="passive", operation="POST /v1/x", http_status=500, reason="boom",
                   duration_ms=2000, created_at=NOW)
        self.assertEqual((got.phase, got.status, got.trigger, got.error), ("passive", "failed", "POST /v1/x", "boom"))
        self.assertEqual(got.finished_at - got.started_at, timedelta(seconds=2))
        self.assertEqual(got.details["HTTP status"], "500")

    def test_unknown_status_is_shown_as_other(self):
        self.assertEqual(item("massing", status="odd").status, "other")


class Stop(unittest.TestCase):
    def ref(self, key, **doc):
        got = item(key, **{"run_id": "r1", "status": "running", **doc}).stop
        return got and (got.source, got.run_id)

    def test_live_runs_with_their_own_stop(self):
        self.assertEqual(self.ref("massing", kind="shape_forms_natural_ventilation"), ("massing", "r1"))
        self.assertEqual(self.ref("simulation", phase="PASSIVE", status="queued"), ("simulation", "r1"))
        self.assertEqual(self.ref("massing_single", steps=[{"kind": "single", "job_id": "j"}]), ("massing_single", "r1"))

    def test_no_button_for_the_rest(self):
        self.assertIsNone(self.ref("massing", kind="water"))
        self.assertIsNone(self.ref("massing", kind="instant_performance", status="ready"))
        self.assertIsNone(self.ref("massing", kind="instant_performance", run_id="../x"))
        self.assertIsNone(self.ref("massing_single", steps=[{"kind": "single"}]))
        self.assertIsNone(self.ref("active_water"))

    def test_a_requested_stop_is_shown_and_not_offered_again(self):
        got = item("simulation", run_id="r1", phase="MASSING", status="running", cancel_requested=True)
        self.assertEqual((got.stop, got.stage), (None, "Stopping"))

    def test_the_stop_is_forwarded_and_audited(self):
        import asyncio
        from contextlib import asynccontextmanager
        from unittest.mock import AsyncMock, patch

        from app import main_api
        from app.routers import activity as router
        from app.schemas import RunRef

        audited = []

        @asynccontextmanager
        async def audit(_request, _admin, action, target):
            audited.append((action, target))
            yield

        call = AsyncMock(return_value=main_api.MainApiResponse(200, b'{"run_id": "r1", "status": "stopped"}', {}))
        with patch.object(router, "audit_action", audit), patch.object(main_api, "call", call):
            got = asyncio.run(router.stop_run(RunRef(source="massing", run_id="r1"), None, {"username": "boss"}))
        self.assertEqual((got["status"], audited), ("stopped", [("run.stop", "r1")]))
        call.assert_awaited_once_with("POST", "/massing/r1/stop", payload={"stopped_by": "boss"},
                                      prefix="/api/v1/admin/runs")


class Choices(unittest.TestCase):
    def check(self, expected, key, **doc):
        self.assertEqual(item(key, **doc).choice, expected)

    def test_passive(self):
        self.check("I'll set them myself → Instant → User option (Energy savings, Water savings)", "simulation",
                   phase="PASSIVE_INSTANT", kind="user", envelope_source="user", analyses="energy,water")
        self.check("I'll set them myself → Detailed → NASH option (Daylight (sDA))", "simulation", phase="PASSIVE",
                   model_option_source="nash", envelope_source="user", input_form={"analyses": "daylight"})
        self.check("Let NashZero suggest → Instant → Energy savings, Instasensitivity", "passive_suggest",
                   analyses=["energy", "sensitivityAi"], cards={"energy": "ready"})

    def test_passive_parts_that_were_not_recorded_are_left_out(self):
        self.check("I'll set them myself → Instant → User option (analyses not recorded)", "passive_instant", option="user")
        self.check("Detailed → NASH option (analyses not recorded)", "simulation", phase="PASSIVE", model_option_source="nash")
        self.check(None, "passive_instant")

    def test_massing(self):
        self.check("Detailed → Energy savings, Shape forms", "simulation", phase="MASSING",
                   analysis_type="energy_family", selected_analyses=["energy", "shapeForms"])
        self.check("Instant → Daylight (sDA)", "massing", kind="instant_performance", mode="instant",
                   selected_analyses=["daylight"])
        self.check(None, "massing", kind="instant_performance", mode="instant", analyses=["energy", "daylight"])
        self.check("Wind analysis (Instant, Detailed), Shadow", "massing_site", selected_steps=[
            {"analysis": "wind", "fidelity": "detailed"}, {"analysis": "wind", "fidelity": "instant"},
            {"analysis": "shadow", "fidelity": None}])


class Queries(unittest.TestCase):
    def test_user_filter_uses_the_owner_field(self):
        self.assertEqual(query("active_water", user_id="o")["owner_id"], "o")

    def test_failed_view_matches_both_cases_and_skips_running_only_sources(self):
        self.assertIn("FAILED", query("active_water", view="failed")["status"]["$in"])
        self.assertIsNone(query("context", view="failed"))
        self.assertIsNone(query("api_error", view="active"))

    def test_phase_filter(self):
        self.assertEqual(query("massing", phase="passive")["kind"], "water")
        self.assertIsNone(query("massing", phase="active"))
        self.assertEqual(query("simulation", phase="passive")["phase"]["$regex"], "^passive")


class Cursor:
    def __init__(self, docs):
        self.docs = docs

    def sort(self, *_):
        return self

    def limit(self, _):
        return self

    def max_time_ms(self, _):
        return self

    async def to_list(self, length):
        if isinstance(self.docs, Exception):
            raise self.docs
        return self.docs[:length]

    async def __aiter__(self):
        for doc in self.docs:
            yield doc


class Database(dict):
    def __getitem__(self, name):
        docs = self.get(name, [])
        return type("Collection", (), {"find": staticmethod(lambda *_: Cursor(docs))})


class Listing(unittest.IsolatedAsyncioTestCase):
    async def read(self, database, limit=10):
        return await list_activity(database, days=1, user_id=None, view="all", phase="all", limit=limit)

    async def test_merges_newest_first_with_project_names(self):
        old = {"_id": ObjectId(), "user_id": "u", "project_id": "p", "status": "ready", "created_at": NOW - timedelta(hours=1)}
        new = {"_id": ObjectId(), "user_id": "u", "project_id": "p", "status": "running", "started_at": NOW}
        database = Database(massing_runs=[old], passive_instant_runs=[new],
                            All_Projects=[{"project_id": "p", "project_name": "Tower"}])
        items, truncated, unavailable = await self.read(database)
        self.assertEqual([i.phase for i in items], ["passive", "massing"])
        self.assertEqual((items[0].project_name, truncated, unavailable), ("Tower", False, []))

    async def test_reports_truncation_and_unreadable_sources(self):
        docs = [{"_id": ObjectId(), "status": "ready", "created_at": NOW} for _ in range(3)]
        items, truncated, unavailable = await self.read(Database(massing_runs=docs, jobs=OperationFailure("slow")), limit=2)
        self.assertEqual((len(items), truncated, unavailable), (2, True, ["Background jobs"]))

    async def test_site_run_status_comes_from_its_analyses(self):
        ids = {"user_id": "u", "project_id": "p", "model_uid": "m"}
        steps = [{"analysis": "wind", "fidelity": "detailed"}, {"analysis": "shadow", "fidelity": None}]
        run = {**ids, "_id": "text id", "status": "primary_result_ready", "started_at": NOW, "selected_steps": steps}
        shadow = {**ids, "analysis_id": "shadow", "status": "succeeded", "updated_at": NOW}

        def wind(status, written=NOW):
            return {**ids, "cached_at": written, "mode_results": {"detailed": {"seasons": {"Summer": {"status": status}}}}}

        async def read(**collections):
            return (await self.read(Database(massing_simulation_resume_state=[dict(run)], **collections)))[0][0]

        got = await read(massing_analysis_jobs=[shadow], massing_openfoam_wind_cache=[wind("processing")])
        self.assertEqual((got.status, got.stage), ("running", "Still running: Wind analysis"))
        got = await read(massing_analysis_jobs=[{**shadow, "status": "failed", "error": "no sun"}],
                         massing_openfoam_wind_cache=[wind("success")])
        self.assertEqual((got.status, got.error), ("failed", "Shadow: no sun"))
        got = await read(massing_analysis_jobs=[shadow],
                         massing_openfoam_wind_cache=[wind("failed", NOW - timedelta(hours=1))])
        self.assertEqual(got.status, "completed")  # the failure is an earlier run's

    async def test_water_of_a_passive_click_is_shown_with_that_click(self):
        ids = {"user_id": "u", "project_id": "p"}
        nash = {**ids, "_id": ObjectId(), "model_uid": "m", "phase": "PASSIVE", "model_option_source": "nash",
                "status": "running", "started_at": NOW, "input_form": {"analyses": "energy,water"}}
        user = {**nash, "_id": ObjectId(), "model_option_source": "user"}
        water = {**ids, "_id": ObjectId(), "model_id": "m", "kind": "water", "mode": "any", "status": "ready",
                 "created_at": NOW + timedelta(seconds=9)}

        async def read(runs, phase="all", **changes):
            database = Database(simulation_control_runs=[dict(run) for run in runs], massing_runs=[{**water, **changes}])
            items, _, _ = await list_activity(database, days=1, user_id=None, view="all", phase=phase, limit=9)
            return {item.choice: item.phase for item in items}

        ticks = "(Energy savings, Water savings)"
        got = await read([nash, user], "passive")
        self.assertEqual(got, {
            f"I'll set them myself → Detailed → NASH option {ticks}": "passive",
            f"I'll set them myself → Detailed → User option {ticks}": "passive"})
        got = await read([user], status="failed")
        self.assertIn("I'll set them myself → Water savings (part of the Passive run)", got)
        # Its own click: the Passive run did not tick water
        got = await read([{**user, "input_form": {"analyses": "energy"}}])
        self.assertEqual(got["Water savings"], "massing")

    async def test_instant_ticks_of_an_older_run_come_from_the_planner(self):
        ids = {"user_id": "u", "project_id": "p"}
        run = {**ids, "_id": ObjectId(), "model_uid": "new", "phase": "PASSIVE_INSTANT", "kind": "nash",
               "selected_building_ids": "Building 2", "status": "available", "started_at": NOW}
        tower = {**ids, "model_uid": "draft", "logical_key": "building_2", "instant_analysis_ids": ["energy", "water"],
                 "updated_at": NOW - timedelta(minutes=1)}
        other = {**tower, "logical_key": "building_1", "instant_analysis_ids": ["daylight"]}

        async def read(*towers, own=()):
            database = Database(simulation_control_runs=[dict(run)], massing_planner_towers=list(towers),
                                passive_planner_towers=list(own))
            return (await self.read(database))[0][0].choice

        prefix = "I'll set them myself → Instant → NASH option "
        self.assertEqual(await read(tower, other), prefix + "(Energy savings, Water savings)")
        # Passive's own planner wins over the one it shared with Massing
        self.assertEqual(await read(tower, own=[{**tower, "instant_analysis_ids": ["daylight"]}]),
                         prefix + "(Daylight (sDA))")
        # Ticks saved after the run are another click's
        self.assertEqual(await read({**tower, "updated_at": NOW + timedelta(hours=1)}), prefix + "(analyses not recorded)")

    async def test_only_the_newest_click_takes_the_stored_status(self):
        ids = {"user_id": "u", "project_id": "p", "model_uid": "m",
               "steps": [{"analysis": "radiation", "fidelity": "detailed", "kind": "single"}]}
        runs = [{**ids, "_id": ObjectId(), "created_at": NOW - timedelta(minutes=age)} for age in (0, 9)]
        job = {**ids, "analysis_id": "radiation", "status": "failed", "error": "x", "updated_at": NOW}
        items, _, _ = await self.read(Database(massing_model_runs=runs, massing_analysis_jobs=[job]))
        self.assertEqual([i.status for i in items], ["failed", "other"])

    async def test_suggest_run_that_has_a_failed_analysis_is_listed_as_failed(self):
        run = {"_id": ObjectId(), "status": "ready", "cards": {"energy": "ready", "naturalVentilation": "failed"},
               "nv_error_message": "no openings", "started_at": NOW}
        items, _, _ = await list_activity(Database(passive_suggest_runs=[run]), days=1, user_id=None, view="failed",
                                          phase="passive", limit=5)
        self.assertEqual([(i.status, i.error) for i in items], [("failed", "no openings")])


if __name__ == "__main__":
    unittest.main()
