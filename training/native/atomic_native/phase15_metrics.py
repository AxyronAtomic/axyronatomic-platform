"""Phase 15: metrics and observability schema/preparation (NO execution, NO fabricated measurements)."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

METRICS_FORMAT = "axyron-phase15-metrics-v1"
MEASUREMENT_CLASSES = ("MEASURED", "ESTIMATED", "SIMULATED", "UNKNOWN")

METRIC_FIELDS = {
    "train_loss": "MEASURED",
    "validation_loss": "MEASURED",
    "learning_rate": "MEASURED",
    "tokens_processed": "MEASURED",
    "tokens_per_second": "MEASURED",
    "time_per_step_sec": "MEASURED",
    "vram_used": "MEASURED",
    "ram_used": "MEASURED",
    "storage_used": "MEASURED",
    "non_finite_gradients": "MEASURED",
    "nan_inf_events": "MEASURED",
    "expert_balance": "MEASURED",
    "expert_utilization": "MEASURED",
    "recoveries": "MEASURED",
    "errors": "MEASURED",
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def validate_metric_record(record: dict[str, Any]) -> dict[str, Any]:
    blockers = []
    if not isinstance(record, dict):
        return {"valid": False, "blockers": ["record_not_object"]}
    if record.get("format") != METRICS_FORMAT:
        blockers.append("format_invalid")
    if not isinstance(record.get("step"), int) or record.get("step") < 0:
        blockers.append("step_invalid")
    if not isinstance(record.get("timestamp"), str):
        blockers.append("timestamp_missing")
    values = record.get("values")
    classes = record.get("measurement_classes")
    if not isinstance(values, dict):
        blockers.append("values_missing")
        values = {}
    if not isinstance(classes, dict):
        blockers.append("measurement_classes_missing")
        classes = {}
    for k, v in values.items():
        cls = classes.get(k)
        if cls not in MEASUREMENT_CLASSES:
            blockers.append(f"measurement_class_missing_or_invalid:{k}")
        if cls in ("ESTIMATED", "SIMULATED", "UNKNOWN") and v is None:
            pass  # allowed explicitly unknown/unmeasured
        if cls == "MEASURED" and v is None:
            blockers.append(f"measured_value_missing:{k}")
        # never fabricate: measured must come with explicit provenance flag
    prov = record.get("provenance") or {}
    if prov.get("fabricated") is True:
        blockers.append("fabricated_measurements_forbidden")
    return {"valid": len(blockers) == 0, "blockers": sorted(set(blockers))}


def build_metric_template(step: int = 0) -> dict[str, Any]:
    values = {k: None for k in METRIC_FIELDS}
    classes = {k: "UNKNOWN" for k in METRIC_FIELDS}
    rec = {
        "format": METRICS_FORMAT,
        "step": step,
        "timestamp": _now_iso(),
        "values": values,
        "measurement_classes": classes,
        "provenance": {"fabricated": False, "source": "not_collected", "note": "template_only_no_execution"},
        "execution_allowed": False,
    }
    return rec
