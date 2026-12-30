"""Use the parent attempt's stored resume key to identify superseded Analyse clicks."""

from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Any

from app.activity_choice import site_steps

RESUME_COLLECTION = "massing_simulation_resume_state"


def _timestamp(value: Any) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def _parent_identity(doc: Mapping[str, Any]) -> tuple[str, str | None] | None:
    user, project = doc.get("user_id"), doc.get("project_id")
    if not user or not project:
        return None
    keys = {
        (step["ref"], step.get("create_attempt_id")) for step in site_steps(doc)
        if step.get("kind") == "create" and isinstance(step.get("ref"), str) and step["ref"]
    }
    if len(keys) != 1:
        return None
    reference, attempt = keys.pop()
    return f"create_model_analysis:{user}:{project}:{reference}", attempt


async def earlier_analyse_attempts(database: Any, docs: list[dict], timeout_ms: int) -> list[dict]:
    candidates = [(doc, identity) for doc in docs if (identity := _parent_identity(doc))]
    if not candidates:
        return []
    keys = {key for _, (key, _) in candidates}
    projection = {"started_at": 1, "create_attempt_id": 1, "user_id": 1, "project_id": 1}
    cursor = database[RESUME_COLLECTION].find({"_id": {"$in": list(keys)}}, projection)
    resume = {row["_id"]: row for row in await cursor.max_time_ms(timeout_ms).to_list(length=len(keys))}
    earlier = []
    seen = set()
    for doc, (key, attempt) in candidates:
        current = resume.get(key)
        if not current or (doc["user_id"], doc["project_id"]) != (current.get("user_id"), current.get("project_id")):
            continue
        # Match a current attempt by ID even if its start timestamp and recorded time differ.
        if attempt and attempt == current.get("create_attempt_id"):
            continue
        # The attempt record is created after its request starts. If it predates the
        # newer claim, the old status has been overwritten. For overlapping or
        # legacy timestamps, suppress ambiguous rows rather than duplicating the
        # latest attempt or attributing its result to an earlier one.
        created = _timestamp(doc.get("created_at"))
        newer_start = _timestamp(current.get("started_at"))
        if not created or not newer_start or created >= newer_start:
            continue
        identity = (key, attempt or str(doc["_id"]))
        if identity in seen:
            continue
        seen.add(identity)
        earlier.append({
            **doc,
            "status": "replaced",
            "stage": "A newer attempt replaced this run’s status",
        })
    return earlier
