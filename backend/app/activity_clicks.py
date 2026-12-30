"""Ties runs that one Passive click started together, for what a single run record leaves out.

- Water ticked in a Passive run is started by the app as its own job and stored with the Massing runs.
- Instant runs saved before their ticks were recorded take them from the planner, which saves them at the click.
- Detailed NASH runs saved before the envelope choice was recorded take it from the same click.
"""

import asyncio
import re
from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

RUNS, INSTANT, SUGGEST = "simulation_control_runs", "passive_instant_runs", "passive_suggest_runs"
MODELS, PLANNER = "user_created_models", "passive_planner_towers"
# Where Passive ticks were kept before they had their own collection
OLD_PLANNER = "massing_planner_towers"
_FIELDS = dict.fromkeys(
    ("user_id", "project_id", "model_uid", "phase", "kind", "option", "model_option_source", "envelope_source",
     "analyses", "input_form.analyses", "started_at"), 1)
_BUILDING_FIELDS = ("canonical_parent_id", "logical_key", "anchor_shape_id")
_PLANNER_FIELDS = dict.fromkeys(
    ("user_id", "project_id", "model_uid", "instant_analysis_ids", "updated_at", *_BUILDING_FIELDS), 1)
# Water starts once the Passive run is accepted; a retry can come a little later
_CLICK_BEFORE, _CLICK_AFTER = timedelta(minutes=10), timedelta(minutes=1)


def _model(doc: Mapping[str, Any]) -> tuple[str, str, str]:
    return str(doc.get("user_id")), str(doc.get("project_id")), str(doc.get("model_uid") or doc.get("model_id"))


def _started(doc: Mapping[str, Any]) -> datetime | None:
    value = doc.get("started_at") or doc.get("created_at")
    return value.replace(tzinfo=None) if isinstance(value, datetime) else None


def is_water(doc: Mapping[str, Any]) -> bool:
    return doc.get("kind") == "water"


def _needs_envelope(doc: Mapping[str, Any]) -> bool:
    return (str(doc.get("phase") or "").upper() == "PASSIVE" and doc.get("model_option_source") == "nash"
            and not doc.get("envelope_source"))


def _is_instant(doc: Mapping[str, Any]) -> bool:
    phase = str(doc.get("phase") or "").upper()
    return phase == "PASSIVE_INSTANT" or bool(not phase and doc.get("option"))


def _building(value: Any) -> str:
    text = str(value or "").split(",")[0].strip().lower()
    number = re.match(r"building[_\s-]?(\d+)", text)
    return number.group(1) if number else text


def _planner_ticks(doc: Mapping[str, Any], towers: list[dict[str, Any]]) -> list[str]:
    """The Instant ticks saved by the click that started this run; none when they changed since."""
    at, owner = _started(doc), _model(doc)
    saved = [row for row in towers if _model(row)[:2] == owner[:2] and isinstance(row.get("updated_at"), datetime)
             and at - _CLICK_BEFORE <= row["updated_at"].replace(tzinfo=None) <= at + _CLICK_AFTER]
    # A click on a draft saves its ticks under the draft, then runs on the new model
    rows = [row for row in saved if _model(row) == owner] or saved
    if len(rows) > 1:
        building = _building(doc.get("building_key") or doc.get("selected_building_ids"))
        rows = [row for row in rows if building in {_building(row.get(name)) for name in _BUILDING_FIELDS}]
    ticks = {tuple(row.get("instant_analysis_ids") or ()) for row in rows}
    return list(ticks.pop()) if len(ticks) == 1 else []


def own_envelope(doc: Mapping[str, Any]) -> str | None:
    """The recorded choice, or the only one that can start this kind of run.

    "Let NashZero suggest" locks the User option, and its Instant runs have their own collection.
    """
    if doc.get("envelope_source"):
        return str(doc["envelope_source"])
    phase = str(doc.get("phase") or "").upper()
    return "user" if _is_instant(doc) or (phase == "PASSIVE" and doc.get("model_option_source") == "user") else None


def _ticks(doc: Mapping[str, Any]) -> str:
    form = doc.get("input_form")
    ticks = form.get("analyses") if isinstance(form, Mapping) else doc.get("analyses")
    return ",".join(ticks) if isinstance(ticks, list) else str(ticks or "")


async def add_click_context(database: Any, docs: list[dict[str, Any]], timeout_ms: int) -> None:
    wanted = [doc for doc in docs if _started(doc) and (
        is_water(doc) or _needs_envelope(doc) or (_is_instant(doc) and not doc.get("analyses")))]
    if not wanted:
        return
    models = list({_model(doc)[2] for doc in wanted})
    times = [_started(doc) for doc in wanted]
    near = {"model_uid": {"$in": models},
            "started_at": {"$gte": min(times) - _CLICK_BEFORE, "$lte": max(times) + _CLICK_BEFORE}}

    async def read(name: str, query: dict[str, Any], fields: dict[str, int]) -> list[dict[str, Any]]:
        return await database[name].find(query, fields).max_time_ms(timeout_ms).to_list(length=None)

    projects = list({_model(doc)[1] for doc in wanted if _is_instant(doc)})
    saved = {"project_id": {"$in": projects}, "updated_at": near["started_at"]}
    detailed, instant, suggest, passive_models, towers, old_towers = await asyncio.gather(
        read(RUNS, {**near, "phase": {"$in": ["PASSIVE", "PASSIVE_INSTANT"]}}, _FIELDS),
        read(INSTANT, near, _FIELDS), read(SUGGEST, near, _FIELDS),
        read(MODELS, {"model_uid": {"$in": models}, "analysis_type": {"$regex": "^passive", "$options": "i"}},
             {"user_id": 1, "project_id": 1, "model_uid": 1}),
        read(PLANNER, saved, _PLANNER_FIELDS), read(OLD_PLANNER, saved, _PLANNER_FIELDS),
    )
    sources = (("simulation", detailed), ("passive_instant", instant),
               ("passive_suggest", [{**doc, "envelope_source": "nash"} for doc in suggest]))
    runs = [{**doc, "item_id": f"{source}:{doc['_id']}"} for source, rows in sources for doc in rows]
    passive = {_model(doc) for doc in passive_models}
    for doc in wanted:
        at = _started(doc)
        after = _CLICK_AFTER if is_water(doc) else _CLICK_BEFORE
        same = [run for run in runs if _model(run) == _model(doc) and _started(run)
                and at - _CLICK_BEFORE <= _started(run) <= at + after]
        same.sort(key=lambda run: abs(_started(run) - at))
        envelope = next((found for run in same if (found := own_envelope(run))), None)
        if _is_instant(doc):
            # NASH gets the same ticks as the User run of its click
            doc["analyses"] = _planner_ticks(doc, towers) or _planner_ticks(doc, old_towers) or next(
                (run["analyses"] for run in same if _is_instant(run) and run.get("analyses")), None)
            continue
        if not is_water(doc):
            doc["envelope_source"] = envelope
            continue
        # A run whose ticks are known to leave water out did not start it
        starters = [run for run in same if not _ticks(run) or "water" in _ticks(run).split(",")]
        if starters or _model(doc) in passive:
            doc["passive"] = True
        if starters:
            doc["part_of"] = starters[0]["item_id"]
            doc["envelope_source"] = next((found for run in starters if (found := own_envelope(run))), envelope)
