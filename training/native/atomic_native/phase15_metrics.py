"""Phase 15/16: metrics and observability schema/preparation (NO execution, NO fabricated measurements)."""
from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from typing import Any

METRICS_FORMAT = "axyron-phase15-metrics-v1"
MEASUREMENT_CLASSES = ("MEASURED", "ESTIMATED", "SIMULATED", "UNKNOWN")
_ISO_TS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")

METRIC_SPECS = {
    "train_loss": {"types": (int, float), "min": 0.0},
    "validation_loss": {"types": (int, float), "min": 0.0},
    "learning_rate": {"types": (int, float), "min": 0.0},
    "tokens_processed": {"types": (int,), "min": 0},
    "tokens_per_second": {"types": (int, float), "min": 0.0},
    "time_per_step_sec": {"types": (int, float), "min": 0.0},
    "vram_used": {"types": (int, float), "min": 0.0},
    "ram_used": {"types": (int, float), "min": 0.0},
    "storage_used": {"types": (int, float), "min": 0.0},
    "non_finite_gradients": {"types": (int,), "min": 0},
    "nan_inf_events": {"types": (int,), "min": 0},
    "expert_balance": {"types": (int, float, dict, list), "min": None},
    "expert_utilization": {"types": (int, float, dict, list), "min": None},
    "recoveries": {"types": (int,), "min": 0},
    "errors": {"types": (int,), "min": 0},
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _is_valid_ts(ts: Any) -> bool:
    if not isinstance(ts, str) or not _ISO_TS.match(ts):
        return False
    try:
        datetime.fromisoformat(ts.replace("Z", "+00:00"))
        return True
    except Exception:
        return False


def _is_bad_number(v: Any) -> bool:
    return isinstance(v, float) and (math.isnan(v) or math.isinf(v))


def validate_metric_record(record: dict[str, Any]) -> dict[str, Any]:
    blockers = []
    if not isinstance(record, dict):
        return {"valid": False, "blockers": ["record_not_object"]}
    if record.get("format") != METRICS_FORMAT:
        blockers.append("format_invalid")
    step = record.get("step")
    if not isinstance(step, int) or isinstance(step, bool) or step < 0:
        blockers.append("step_invalid")
    ts = record.get("timestamp")
    if not _is_valid_ts(ts):
        blockers.append("timestamp_invalid")
    values = record.get("values")
    classes = record.get("measurement_classes")
    if not isinstance(values, dict):
        blockers.append("values_missing")
        values = {}
    if not isinstance(classes, dict):
        blockers.append("measurement_classes_missing")
        classes = {}
    prov = record.get("provenance") if isinstance(record.get("provenance"), dict) else {}
    if prov.get("fabricated") is True:
        blockers.append("fabricated_measurements_forbidden")
    prov_source = prov.get("source")
    prov_verified = prov.get("verified") is True or (isinstance(prov_source, str) and prov_source not in ("", "not_collected", "unknown", "simulated", "fabricated"))

    for k, v in values.items():
        cls = classes.get(k)
        if cls not in MEASUREMENT_CLASSES:
            blockers.append(f"measurement_class_missing_or_invalid:{k}")
        spec = METRIC_SPECS.get(k)
        if v is None:
            if cls == "MEASURED":
                blockers.append(f"measured_value_missing:{k}")
            continue
        if _is_bad_number(v):
            blockers.append(f"nan_or_inf:{k}")
        if isinstance(v, bool):
            blockers.append(f"invalid_type:{k}")
        if spec:
            if not isinstance(v, spec["types"]) or isinstance(v, bool):
                blockers.append(f"invalid_type:{k}")
            if isinstance(v, (int, float)) and not isinstance(v, bool) and spec["min"] is not None and v < spec["min"]:
                blockers.append(f"out_of_range:{k}")
        if cls == "MEASURED":
            # reject measured without verifiable provenance
            if not (isinstance(prov_source, str) and prov_source.strip() and prov_source not in ("not_collected", "unknown", "simulated", "fabricated")):
                blockers.append(f"measured_without_verifiable_provenance:{k}")
        if cls in ("SIMULATED", "UNKNOWN") and v is not None and prov.get("fabricated") is True:
            blockers.append(f"fabricated_measurements_forbidden:{k}")

    # coherence: measured metrics require timestamp and non-fabricated provenance record
    if any(classes.get(k) == "MEASURED" for k in values.keys()):
        if not _is_valid_ts(ts):
            blockers.append("measured_requires_valid_timestamp")
        if prov.get("fabricated") is True:
            blockers.append("fabricated_measurements_forbidden")
    # contradictory critical fields
    if "nan_inf_events" in values and isinstance(values.get("nan_inf_events"), int) and values["nan_inf_events"] > 0 and isinstance(values.get("non_finite_gradients"), int) and values.get("non_finite_gradients") == 0 and classes.get("nan_inf_events") == "MEASURED" and classes.get("non_finite_gradients") == "MEASURED":
        blockers.append("contradictory_non_finite_fields")

    return {"valid": len(blockers) == 0, "blockers": sorted(set(blockers))}


def build_metric_template(step: int = 0) -> dict[str, Any]:
    values = {k: None for k in METRIC_SPECS}
    classes = {k: "UNKNOWN" for k in METRIC_SPECS}
    rec = {
        "format": METRICS_FORMAT,
        "step": step,
        "timestamp": _now_iso(),
        "values": values,
        "measurement_classes": classes,
        "provenance": {"fabricated": False, "source": "not_collected", "verified": False, "note": "template_only_no_execution"},
        "execution_allowed": False,
    }
    return rec
