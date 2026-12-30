"""Reads what users are running, from the run records nzbd-backend already keeps.

Read-only. Each ``Source`` names one collection and how its fields map to an ``ActivityItem``.
To show another collection, add a ``Source``.
"""

import asyncio
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from bson import ObjectId
from pymongo.errors import PyMongoError

from app.activity_choice import choice
from app.activity_clicks import add_click_context
from app.activity_massing_history import earlier_analyse_attempts
from app.activity_later_run import SOURCES as RETRIED_SOURCES, add_later_runs
from app.activity_site import add_site_status, suggest_status
from app.schemas import ActivityItem, RunRef

logger = logging.getLogger(__name__)

QUERY_TIMEOUT_MS = 8000
MAX_ERROR_CHARS = 1000
PHASES = ("context", "massing", "passive", "active")

_STATUS_WORDS: dict[str, tuple[str, ...]] = {
    "queued": ("queued", "waiting", "pending", "waiting_for_data"),
    "running": ("running", "processing", "started", "settling"),
    "completed": ("completed", "complete", "done", "ready", "available", "partial", "succeeded", "success"),
    "failed": ("failed", "error", "interrupted"),
    "cancelled": ("cancelled", "canceled", "stopped"),
}
_STATUS = {word: status for status, words in _STATUS_WORDS.items() for word in words}
# What each choice of the page's status filter matches
VIEWS: dict[str, tuple[str, ...]] = {"active": ("queued", "running"), "failed": ("failed",)}

_KIND_LABELS = {
    "standard": "Instant performance",
    "energy_family": "Detailed performance",
    "shape_forms": "Shape forms",
    "instant_performance": "Instant performance",
    "natural_ventilation": "Natural ventilation",
    "shape_forms_natural_ventilation": "Shape forms (natural ventilation)",
    "shape_forms_mechanical": "Shape forms (mechanical)",
    "detailed_performance": "Detailed performance",
    "project.delete": "Delete project",
    "active.water": "Water design",
    "massing.water": "Water analysis",
    "massing.analysis-start": "Start analysis",
    "massing.model-files": "Prepare model files",
}


_STOPPABLE_PHASES = ("MASSING", "PASSIVE", "PASSIVE_INSTANT")
# Massing runs that are queue jobs, which nzbd-backend can stop one at a time
_STOPPABLE_KINDS = ("instant_performance", "natural_ventilation", "shape_forms_natural_ventilation",
                    "shape_forms_mechanical")


@dataclass(frozen=True)
class Source:
    key: str
    label: str
    collection: str
    # The phase of every record, or None when ``phase_field`` decides
    phase: str | None = None
    phase_field: str | None = None
    trigger: str | None = None
    trigger_fields: tuple[str, ...] = ()
    user_field: str = "user_id"
    # Records with an ObjectId sort by _id, which every collection indexes
    time_field: str = "_id"
    # Status of records that hold none
    fixed_status: str | None = None
    # The stored status alone is not the run's status: it is worked out after the read
    derived_status: bool = False
    # Extra conditions every record must meet
    only: Mapping[str, Any] | None = None


SOURCES: tuple[Source, ...] = (
    Source("simulation", "Simulation runs", "simulation_control_runs", phase_field="phase",
           trigger_fields=("analysis_type", "kind")),
    Source("massing", "Massing runs", "massing_runs", phase="massing", trigger_fields=("kind",)),
    Source("massing_site", "Massing site analyses", "massing_simulation_resume_state", phase="massing",
           trigger="Site analysis", time_field="started_at", derived_status=True),
    Source("massing_history", "Earlier Massing analyses", "massing_model_runs", phase="massing",
           trigger="Site analysis", only={"source": "create-analyze", "steps.kind": "create"},
           fixed_status="replaced"),
    Source("massing_single", "Massing single analyses", "massing_model_runs", phase="massing",
           trigger="Site analysis", time_field="created_at", derived_status=True,
           # Analyse clicks are read above; energy steps are simulation runs
           only={"source": {"$ne": "create-analyze"}, "steps.kind": "single"}),
    Source("passive_suggest", "Let NashZero suggest runs", "passive_suggest_runs", phase="passive",
           trigger="Let NashZero suggest", derived_status=True),
    Source("passive_instant", "Passive Instant runs", "passive_instant_runs", phase="passive",
           trigger="Instant performance"),
    Source("active_water", "Active water runs", "active_water_runs", phase="active", trigger="Water design",
           user_field="owner_id"),
    Source("job", "Background jobs", "jobs", phase_field="kind", trigger_fields=("kind",),
           time_field="created_at"),
    Source("context", "Context runs", "context_active_jobs", phase="context", trigger="Context analysis",
           fixed_status="running"),
    Source("context_report", "Context reports", "Context_Report_Jobs", phase="context", trigger="Context report"),
    Source("api_error", "API errors", "api_request_errors", phase_field="flow", trigger_fields=("operation",),
           fixed_status="failed"),
)

_DETAIL_FIELDS = {
    "run_id": "Run ID", "model_uid": "Model", "model_id": "Model", "building_id": "Building",
    "building_key": "Building", "selected_building_ids": "Buildings", "analysis_id": "Analysis",
    "request_id": "Request ID", "http_request_id": "Request ID", "http_status": "HTTP status",
    "failure_type": "Error type", "failure_location": "Error location", "error_code": "Error code",
    "worker_host": "Worker", "attempt": "Attempt", "max_attempts": "Attempts allowed",
    "queue_reason": "Queue reason", "resources": "Resources",
}
_PROJECTION = dict.fromkeys(
    (*_DETAIL_FIELDS, "user_id", "owner_id", "project_id", "phase", "kind", "analysis_type", "flow", "operation",
     "envelope_source", "option", "model_option_source", "mode", "analyses", "selected_analyses",
     "input_form.analyses", "selected_steps", "steps", "cards", "failure_reason", "nv_error_message",
     "building_id", "improved_ready", "sensitivity_error_message", "nv_heartbeat_at", "cancel_requested", "status", "stage", "progress", "progress_pct", "error", "error_message", "reason", "duration_ms", "created_at",
     "started_at", "queued_at", "updated_at", "heartbeat_at", "last_heartbeat", "finished_at", "ended_at",
     "completed_at"),
    1,
)


def _phase(source: Source, doc: Mapping[str, Any]) -> str:
    if doc.get("passive"):
        return "passive"
    value = source.phase or str(doc.get(source.phase_field or "") or "").lower()
    return next((phase for phase in PHASES if value.startswith(phase)), "other")


def _status(raw: str) -> str:
    return _STATUS.get(raw.lower(), "other")


def _words(value: str) -> str:
    text = re.sub(r"[_\-.]+", " ", value).strip()
    return text[:1].upper() + text[1:]


def _trigger(source: Source, doc: Mapping[str, Any]) -> str:
    if source.trigger:
        return source.trigger
    raw = next((str(doc[name]) for name in source.trigger_fields if doc.get(name)), "")
    if source.key == "api_error":
        return raw or "API request"
    return _KIND_LABELS.get(raw) or _words(raw) or source.label


def _text(value: Any) -> str | None:
    """An error or stage as one line; some records keep ``{"code", "message"}``."""
    if isinstance(value, Mapping):
        parts = [value.get("code"), value.get("message") or value.get("detail")]
        value = ": ".join(str(part) for part in parts if part)
    return str(value)[:MAX_ERROR_CHARS] if value else None


def _time(doc: Mapping[str, Any], *names: str) -> datetime | None:
    # Mongo returns naive UTC datetimes; tag them so the UI shows local time correctly
    for name in names:
        value = doc.get(name)
        if isinstance(value, datetime):
            return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    return None


def _progress(doc: Mapping[str, Any]) -> tuple[str | None, float | None]:
    progress = doc.get("progress")
    progress = progress if isinstance(progress, Mapping) else {}
    stage = next((progress[k] for k in ("label", "message", "stage", "step") if isinstance(progress.get(k), str) and progress[k]),
                 doc.get("stage"))
    pct = next((v for v in (doc.get("progress_pct"), progress.get("pct"), progress.get("percent"))
                if isinstance(v, (int, float))), None)
    if pct is None and isinstance(progress.get("step"), int) and progress.get("total_steps"):
        pct = 100 * progress["step"] / progress["total_steps"]
    return _text(stage), None if pct is None else max(0.0, min(100.0, float(pct)))


def _stop_ref(source: Source, doc: Mapping[str, Any]) -> RunRef | None:
    run_id = str(doc.get("run_id") or "")
    steps = doc.get("steps") or []
    stoppable = {
        "simulation": doc.get("phase") in _STOPPABLE_PHASES,
        "massing": doc.get("kind") in _STOPPABLE_KINDS,
        # Without the attempt's own id a stop would also reach newer runs of the model
        "massing_single": bool(steps) and all(
            step.get("kind") == "single" and (step.get("job_id") or step.get("start_token")) for step in steps),
    }.get(source.key, False)
    if not stoppable or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", run_id):
        return None
    return RunRef(source=source.key, run_id=run_id)


def to_item(source: Source, doc: Mapping[str, Any]) -> ActivityItem:
    raw_status = source.fixed_status or str(doc.get("status") or "unknown")
    status = "replaced" if source.key == "massing_history" else _status(raw_status)
    stage, pct = _progress(doc)
    started = _time(doc, "started_at", "created_at", "queued_at")
    finished = _time(doc, "finished_at", "ended_at", "completed_at")
    if source.key == "api_error":
        finished, started = started, None
        if finished and isinstance(doc.get("duration_ms"), (int, float)):
            started = finished - timedelta(milliseconds=doc["duration_ms"])
    if status == "completed":
        # The last step a finished run reported says nothing
        stage = "Partial result" if raw_status.lower() == "partial" else None
    live = status in ("queued", "running")
    stopping = live and bool(doc.get("cancel_requested"))
    if stopping:
        stage = "Stopping"
    # Some records keep the last error of an attempt that later succeeded
    names = ("error_message", "nv_error_message", "sensitivity_error_message", "error", "reason")
    error = next((text for name in names if (text := _text(doc.get(name)))), None)
    details = {}
    for name, label in _DETAIL_FIELDS.items():
        value = doc.get(name)
        if value not in (None, "", []):
            details.setdefault(label, ", ".join(map(str, value)) if isinstance(value, list) else str(value))
    later = doc.get("later_run_id") if status == "failed" else None
    if later:
        details["Later successful run"] = str(later)
    return ActivityItem(
        id=f"{source.key}:{doc['_id']}",
        source=source.label,
        user_id=str(doc.get(source.user_field) or ""),
        project_id=str(doc["project_id"]) if doc.get("project_id") else None,
        phase=_phase(source, doc),
        trigger=_trigger(source, doc),
        choice=choice(source.key, doc),
        part_of=doc.get("part_of"),
        status=status,
        raw_status=raw_status,
        stage=stage,
        progress_pct=pct if status in ("queued", "running") else None,
        error=error if status not in ("completed", "cancelled", "replaced") else None,
        started_at=started,
        updated_at=_time(doc, "heartbeat_at", "last_heartbeat", "updated_at"),
        finished_at=finished if status not in ("queued", "running") else None,
        later_run_id=later,
        details=details,
        stop=_stop_ref(source, doc) if live and not stopping else None,
    )


def build_query(source: Source, *, since: datetime, user_id: str | None, view: str, phase: str) -> dict[str, Any] | None:
    """The filter for one source, or None when it cannot hold a match."""
    query: dict[str, Any] = {
        source.time_field: {"$gte": ObjectId.from_datetime(since) if source.time_field == "_id" else since}
    }
    if user_id:
        query[source.user_field] = user_id
    if source.only:
        query.update(source.only)
    if view in VIEWS and not source.derived_status:
        if source.fixed_status:
            if _status(source.fixed_status) not in VIEWS[view]:
                return None
        else:
            words = [word for status in VIEWS[view] for word in _STATUS_WORDS[status]]
            query["status"] = {"$in": [*words, *(word.upper() for word in words)]}
    if phase != "all":
        if source.phase:
            if source.key == "massing" and phase == "passive":
                query["kind"] = "water"  # Water of a Passive run is stored here
            elif source.phase != phase:
                return None
        else:
            query[source.phase_field] = {"$regex": f"^{phase}", "$options": "i"}
    return query


async def _add_later_runs(database: Any, source: Source, docs: list[dict[str, Any]]) -> None:
    try:
        await add_later_runs(
            database, source.collection, docs, failed=_STATUS_WORDS["failed"], completed=_STATUS_WORDS["completed"],
            timeout_ms=QUERY_TIMEOUT_MS,
        )
    except PyMongoError as error:
        # Only the label is lost: the failed runs themselves are still listed.
        logger.warning("Later runs of %s could not be read: %s", source.key, type(error).__name__)


async def _read(
    database: Any, source: Source, query: dict[str, Any], limit: int, view: str, phase: str
) -> tuple[list[ActivityItem], bool] | None:
    """The newest matches and whether more records exist; None when the source cannot be read."""
    try:
        cursor = database[source.collection].find(query, _PROJECTION).sort(source.time_field, -1).limit(limit + 1)
        docs = await cursor.max_time_ms(QUERY_TIMEOUT_MS).to_list(length=limit + 1)
        more = len(docs) > limit
        if source.key == "massing_history":
            docs = await earlier_analyse_attempts(database, docs, QUERY_TIMEOUT_MS)
        if source.key in ("massing_site", "massing_single"):
            await add_site_status(database, docs, QUERY_TIMEOUT_MS)
        if source.key in ("simulation", "massing"):
            await add_click_context(database, docs, QUERY_TIMEOUT_MS)
        if source.key in RETRIED_SOURCES:
            await _add_later_runs(database, source, docs)
    except PyMongoError as error:
        logger.warning("Activity source %s could not be read: %s", source.key, type(error).__name__)
        return None
    if source.key == "passive_suggest":
        docs = [{**doc, "status": suggest_status(doc)} for doc in docs]
    items = [to_item(source, doc) for doc in docs]
    if source.derived_status and view in VIEWS:
        items = [item for item in items if item.status in VIEWS[view]]
    if phase != "all":
        items = [item for item in items if item.phase == phase]
    return items, more


async def _add_project_names(database: Any, items: list[ActivityItem]) -> None:
    ids = {item.project_id for item in items if item.project_id}
    if not ids:
        return
    try:
        cursor = database["All_Projects"].find({"project_id": {"$in": list(ids)}}, {"_id": 0, "project_id": 1, "project_name": 1})
        names = {doc["project_id"]: doc.get("project_name") async for doc in cursor.max_time_ms(QUERY_TIMEOUT_MS)}
    except PyMongoError as error:
        logger.warning("Project names could not be read: %s", type(error).__name__)
        return
    for item in items:
        item.project_name = names.get(item.project_id)


def _fold_finished_parts(items: list[ActivityItem]) -> list[ActivityItem]:
    """A finished job of a listed run is not a separate click; one still running or failed keeps its row."""
    by_id = {item.id: item for item in items}
    kept = []
    for item in items:
        parent = by_id.get(item.part_of or "")
        if parent is None or item.status != "completed":
            kept.append(item)
        else:
            parent.details["Water job"] = f"Completed, run ID {item.details.get('Run ID', 'unknown')}"
    return kept


async def list_activity(
    database: Any, *, days: int, user_id: str | None, view: str, phase: str, limit: int
) -> tuple[list[ActivityItem], bool, list[str]]:
    since = datetime.now(timezone.utc) - timedelta(days=days)
    reads = []
    for source in SOURCES:
        query = build_query(source, since=since, user_id=user_id, view=view, phase=phase)
        if query is not None:
            reads.append((source, _read(database, source, query, limit, view, phase)))
    results = await asyncio.gather(*(read for _, read in reads))
    unavailable = [source.label for (source, _), result in zip(reads, results) if result is None]
    items = [item for result in results if result for item in result[0]]
    more = any(result[1] for result in results if result)
    oldest = datetime.min.replace(tzinfo=timezone.utc)
    items.sort(key=lambda item: item.started_at or item.finished_at or oldest, reverse=True)
    items = _fold_finished_parts(items)
    truncated, items = more or len(items) > limit, items[:limit]
    await _add_project_names(database, items)
    return items, truncated, unavailable
