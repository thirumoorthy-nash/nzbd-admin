"""Finds the later run that succeeded after a failed one.

Every attempt keeps its own record, so a failed run stays failed when a retry works. Two records are
attempts of the same thing when the user, project, model, buildings and run type all match.
"""

from collections import defaultdict
from collections.abc import Collection, Mapping
from datetime import datetime
from typing import Any

# Sources whose records name the model and buildings they ran on
SOURCES = frozenset({"simulation", "massing", "passive_instant"})
MAX_LATER_RUNS = 5000
_FIELDS = dict.fromkeys(
    ("run_id", "user_id", "project_id", "model_uid", "model_id", "selected_building_ids", "building_key",
     "building_id", "phase", "kind", "analysis_type", "option", "mode", "model_option_source", "status",
     "improved_ready", "started_at"), 1)


def _same_run(doc: Mapping[str, Any]) -> tuple[str, ...] | None:
    model = doc.get("model_uid") or doc.get("model_id")
    if not (doc.get("user_id") and doc.get("project_id") and model):
        return None
    buildings = doc.get("selected_building_ids") or doc.get("building_key") or doc.get("building_id") or ""
    names = buildings if isinstance(buildings, list) else str(buildings).split(",")
    return (
        str(doc["user_id"]), str(doc["project_id"]), str(model),
        ",".join(sorted(str(name).strip().lower() for name in names if str(name).strip())),
        *(str(doc.get(name) or "") for name in
          ("phase", "kind", "analysis_type", "option", "mode", "model_option_source")),
    )


def _started(doc: Mapping[str, Any]) -> datetime | None:
    value = doc.get("started_at")
    return value.replace(tzinfo=None) if isinstance(value, datetime) else None


def _has_result(doc: Mapping[str, Any]) -> bool:
    """Old "partial" runs can hold only the baseline: nothing for the user's own design."""
    return not (str(doc.get("status")).lower() == "partial" and doc.get("improved_ready") is False)


async def add_later_runs(
    database: Any, collection: str, docs: list[dict[str, Any]], *,
    failed: Collection[str], completed: Collection[str], timeout_ms: int,
) -> None:
    """Set ``later_run_id`` on each failed record that a later run of the same thing made good."""
    wanted = [(doc, key, at) for doc in docs if str(doc.get("status")).lower() in failed
              and (key := _same_run(doc)) and (at := _started(doc))]
    if not wanted:
        return
    models = list({key[2] for _, key, _ in wanted})
    query = {
        "user_id": {"$in": list({key[0] for _, key, _ in wanted})},
        "project_id": {"$in": list({key[1] for _, key, _ in wanted})},
        "$or": [{"model_uid": {"$in": models}}, {"model_id": {"$in": models}}],
        "status": {"$in": [*completed, *(word.upper() for word in completed)]},
        "started_at": {"$gt": min(at for _, _, at in wanted)},
    }
    cursor = database[collection].find(query, _FIELDS).sort("started_at", 1).limit(MAX_LATER_RUNS)
    good: dict[tuple[str, ...], list[tuple[datetime, str]]] = defaultdict(list)
    for run in await cursor.max_time_ms(timeout_ms).to_list(length=MAX_LATER_RUNS):
        key, at = _same_run(run), _started(run)
        if key and at and run.get("run_id") and _has_result(run):
            good[key].append((at, str(run["run_id"])))
    for doc, key, at in wanted:
        doc["later_run_id"] = next((run_id for started, run_id in good[key] if started > at), None)
