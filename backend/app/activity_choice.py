"""What the user picked in the planner for one run, in the words of the planner.

Passive: "I'll set them myself → Instant → User option (Energy savings, Water savings)".
Massing: "Detailed → Energy savings, Daylight (sDA)" or "Wind analysis (Instant, Detailed), Shadow".
A part the run record does not hold is left out, never guessed.
"""

from collections.abc import Iterable, Mapping
from typing import Any

from app.activity_clicks import own_envelope

ANALYSES = {
    "energy": "Energy savings", "water": "Water savings", "daylight": "Daylight (sDA)",
    "material": "Embodied carbon savings", "naturalVentilation": "Natural ventilation",
    "ainvUser": "Natural ventilation", "sensitivityAi": "Instasensitivity", "shapeForms": "Shape forms", "wind": "Wind analysis",
    "uhi": "Urban heat island", "shadow": "Shadow", "annualShadow": "Annual shadow",
    "radiation": "Solar radiation", "groundCoverage": "Ground coverage",
    "massingOptimization": "Massing optimisation",
}
_ENVELOPE = {"user": "I'll set them myself", "self": "I'll set them myself", "nash": "Let NashZero suggest"}
_OPTION = {"user": "User option", "nash": "NASH option"}
_MODES = {"instant": "Instant", "detailed": "Detailed"}
_SITE_MODES = ("wind", "uhi")
# Massing instant runs that compute one analysis: the run is the tick
_KIND_ANALYSIS = {
    "natural_ventilation": "Natural ventilation", "water": "Water savings",
    "shape_forms_natural_ventilation": "Shape forms (natural ventilation)",
    "shape_forms_mechanical": "Shape forms (mechanical)",
}


def _names(ids: Any) -> str:
    items = ids.split(",") if isinstance(ids, str) else ids or ()
    return ", ".join(ANALYSES.get(str(item), str(item)) for item in items if item)


def _path(*parts: str | None) -> str | None:
    return " → ".join(part for part in parts if part) or None


def _passive(envelope: Any, mode: str, option: Any, ticks: Any) -> str | None:
    last = _OPTION.get(str(option or "").lower())
    names = _names(ticks) or "analyses not recorded"
    if last:
        last = f"{last} ({names})"
    # The mode alone says no more than the run type
    return _path(_ENVELOPE.get(str(envelope or "").lower()), mode, last) if last else None


def site_steps(doc: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    steps = doc.get("selected_steps") or doc.get("steps") or []
    return [step for step in steps if isinstance(step, Mapping) and step.get("analysis")]


def _site(steps: Iterable[Mapping[str, Any]]) -> str | None:
    modes: dict[str, list[str]] = {}
    for step in steps:
        found = modes.setdefault(str(step["analysis"]), [])
        mode = _MODES.get(str(step.get("fidelity")))
        if step["analysis"] in _SITE_MODES and mode and mode not in found:
            found.append(mode)
    return ", ".join(
        ANALYSES.get(analysis, analysis) + (f" ({', '.join(sorted(found, reverse=True))})" if found else "")
        for analysis, found in modes.items()
    ) or None


def choice(source: str, doc: Mapping[str, Any]) -> str | None:
    phase = str(doc.get("phase") or "").upper()
    if source == "passive_suggest":
        return _path(_ENVELOPE["nash"], _MODES["instant"], _names(doc.get("analyses")))
    if source == "passive_instant":
        return _passive(own_envelope(doc), _MODES["instant"], doc.get("option"), doc.get("analyses"))
    if source == "simulation" and phase == "PASSIVE_INSTANT":
        return _passive(own_envelope(doc), _MODES["instant"], doc.get("kind"), doc.get("analyses"))
    if source == "simulation" and phase == "PASSIVE":
        form = doc.get("input_form")
        return _passive(own_envelope(doc), _MODES["detailed"], doc.get("model_option_source"),
                        form.get("analyses") if isinstance(form, Mapping) else None)
    if source == "simulation" and phase == "MASSING":
        ticks = ["shapeForms"] if doc.get("analysis_type") == "shape_forms" else doc.get("selected_analyses")
        return _path(_MODES["detailed"], _names(ticks)) if ticks else None
    if source == "massing" and doc.get("part_of"):
        return _path(_ENVELOPE.get(str(doc.get("envelope_source"))), "Water savings (part of the Passive run)")
    if source == "massing":
        ticks = _KIND_ANALYSIS.get(str(doc.get("kind"))) or _names(doc.get("selected_analyses"))
        return _path(_MODES.get(str(doc.get("mode"))), ticks) if ticks else None
    if source in ("massing_site", "massing_single", "massing_history"):
        return _site(site_steps(doc))
    return None
