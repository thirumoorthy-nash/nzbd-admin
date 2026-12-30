"""Status of Massing site runs, whose analyses finish in their own stores after the run record is written."""

import asyncio
from collections.abc import Iterable, Mapping
from datetime import datetime
from typing import Any

from app.activity_choice import ANALYSES, site_steps

JOBS, WIND, UHI, RHT = "massing_analysis_jobs", "massing_openfoam_wind_cache", "massing_uhi_engine_cache", "massing_rht_cache"
_TIMES = {"updated_at": 1, "cached_at": 1}
_KEY = {"user_id": 1, "project_id": 1, "model_uid": 1}
_FIELDS = {
    JOBS: {**_KEY, **_TIMES, "analysis_id": 1, "status": 1, "error": 1},
    # Only each season's status is needed, never its images
    WIND: {**_KEY, **_TIMES, **{f"mode_results.{mode}.seasons.{season}.status": 1
                                for mode in ("instant", "detailed")
                                for season in ("Summer", "Spring", "Autumn", "Winter")}},
    UHI: {**_KEY, **_TIMES, "status": 1, "error_code": 1},
    RHT: {**_KEY, **_TIMES, "status": 1, "error": 1},
}
_FAILED = ("failed", "error", "stale_recoverable")
_LIVE = ("processing", "running", "queued", "pending")
_STOPPED = ("stopped", "cancelled")


def _key(doc: Mapping[str, Any]) -> tuple[str, str, str]:
    return str(doc.get("user_id")), str(doc.get("project_id")), str(doc.get("model_uid"))


def _naive(value: Any) -> datetime | None:
    return value.replace(tzinfo=None) if isinstance(value, datetime) else None


def _started(doc: Mapping[str, Any]) -> datetime | None:
    return _naive(doc.get("started_at") or doc.get("created_at"))


def _combine(words: list[str]) -> str:
    for group, result in ((_LIVE, "running"), (_FAILED, "failed"), (_STOPPED, "stopped")):
        if any(word in group for word in words):
            return result
    return "completed" if words else ""


async def add_site_status(database: Any, docs: list[dict[str, Any]], timeout_ms: int) -> None:
    """Set ``status`` / ``error`` / ``stage`` of each site run from the stores its analyses report to."""
    models = list({str(doc["model_uid"]) for doc in docs if doc.get("model_uid")})
    if not models:
        return

    async def read(name: str) -> list[dict[str, Any]]:
        cursor = database[name].find({"model_uid": {"$in": models}}, _FIELDS[name])
        return await cursor.max_time_ms(timeout_ms).to_list(length=None)

    jobs, wind, uhi, rht = await asyncio.gather(*(read(name) for name in (JOBS, WIND, UHI, RHT)))
    stores = {
        "jobs": {(*_key(row), str(row.get("analysis_id"))): row for row in jobs},
        "wind": {_key(row): row for row in wind}, "uhi": {_key(row): row for row in uhi},
        "rht": {_key(row): row for row in rht},
    }
    # Each store keeps the latest run of an analysis only, so it says nothing about an earlier click
    claimed: set[tuple[Any, ...]] = set()
    for doc in sorted(docs, key=lambda row: _started(row) or datetime.min, reverse=True):
        _set_status(doc, stores, claimed)


def _set_status(doc: dict[str, Any], stores: Mapping[str, Any], claimed: set[tuple[Any, ...]]) -> None:
    own = str(doc.get("status") or "")
    if own and own not in ("primary_result_ready", "completed"):
        doc["error"] = doc.get("failure_reason") if own in _FAILED else None
        doc["status"] = "failed" if own in _FAILED else own
        return
    found: list[tuple[str, str, Any]] = []
    replaced = False
    for step in site_steps(doc):
        analysis, mode = str(step["analysis"]), str(step.get("fidelity"))
        if step.get("error"):
            found.append((analysis, "failed", step["error"]))
            continue
        slot = (*_key(doc), analysis, mode if analysis in ("wind", "uhi") else None)
        if slot in claimed:
            replaced = True
            continue
        claimed.add(slot)
        word, error = _analysis_status(doc, analysis, mode, stores)
        if word:
            found.append((analysis, word, error))
    status = _combine([word for _, word, _ in found])
    if not status:
        # The Analyse request itself ended well; a lone run has no such record
        status = "completed" if own and not replaced else "replaced" if replaced else "unknown"
    doc["status"] = status
    if replaced and status == "replaced":
        doc["stage"] = "Run again later; see the newer run"
    names = {word: ", ".join(dict.fromkeys(ANALYSES.get(a, a) for a, w, _ in found if w in group))
             for word, group in (("running", _LIVE), ("failed", _FAILED))}
    if status == "running":
        doc["stage"] = f"Still running: {names['running']}"
    if names["failed"]:
        reasons = [error.get("message") if isinstance(error, Mapping) else error
                   for _, word, error in found if word in _FAILED and error]
        doc["error"] = f"{names['failed']}: {'; '.join(map(str, reasons)) or 'failed, no reason recorded'}"


def _analysis_status(doc: Mapping[str, Any], analysis: str, mode: str, stores: Mapping[str, Any]) -> tuple[str, Any]:
    key, since = _key(doc), _started(doc)

    def current(row: Mapping[str, Any] | None) -> Mapping[str, Any]:
        """The row, unless it was last written before this run started."""
        written = _naive((row or {}).get("updated_at") or (row or {}).get("cached_at"))
        return {} if not row or (since and written and written < since) else row

    job = current(stores["jobs"].get((*key, analysis)))
    if analysis == "wind":
        result = (current(stores["wind"].get(key)).get("mode_results") or {}).get(mode) or {}
        seasons = [str(row.get("status")).lower() for row in (result.get("seasons") or {}).values()
                   if isinstance(row, Mapping) and row.get("status")]
        if seasons:
            return _combine(seasons), None
    elif analysis == "uhi":
        row = current(stores["rht" if mode == "instant" else "uhi"].get(key))
        if row.get("status"):
            return _combine([str(row["status"]).lower()]), row.get("error") or row.get("error_code")
    word = str(job.get("status") or "").lower()
    return ("" if word == "idle" else word), job.get("error")


def suggest_status(doc: Mapping[str, Any]) -> str:
    """"Let NashZero suggest" runs keep one status per analysis; together they are the run's status."""
    cards = [str(value) for value in (doc.get("cards") or {}).values() if value != "not_supported"]
    words = ["failed" if word == "interrupted" else word for word in cards] or [str(doc.get("status") or "")]
    if any(word in _LIVE for word in words):
        return "queued" if all(word == "queued" for word in words) else "running"
    return _combine(words)
