from __future__ import annotations

import math

from atomic_native.phase13_launch_protocol import check_gsm8k_test_isolation
from atomic_native.phase15_metrics import build_metric_template, validate_metric_record


def _measured(step=1):
    t = build_metric_template(step)
    t["values"]["train_loss"] = 1.0
    t["measurement_classes"]["train_loss"] = "MEASURED"
    t["provenance"] = {"fabricated": False, "source": "trainer", "verified": True}
    t["timestamp"] = "2026-12-02T12:00:00Z"
    return t


def test_rejects_nan_inf_invalid_timestamp_and_measured_without_provenance():
    bad = _measured()
    bad["values"]["train_loss"] = float('nan')
    assert "nan_or_inf:train_loss" in validate_metric_record(bad)["blockers"]
    bad2 = _measured()
    bad2["values"]["validation_loss"] = float('inf')
    bad2["measurement_classes"]["validation_loss"] = "MEASURED"
    assert "nan_or_inf:validation_loss" in validate_metric_record(bad2)["blockers"]

    bad3 = _measured()
    bad3["timestamp"] = "not-a-ts"
    assert "timestamp_invalid" in validate_metric_record(bad3)["blockers"]

    bad4 = build_metric_template(1)
    bad4["values"]["train_loss"] = 1.0
    bad4["measurement_classes"]["train_loss"] = "MEASURED"
    bad4["provenance"] = {"fabricated": False, "source": "not_collected", "verified": False}
    bad4["timestamp"] = "2026-12-02T12:00:00Z"
    assert "measured_without_verifiable_provenance:train_loss" in validate_metric_record(bad4)["blockers"]


def test_rejects_fabricated_type_range_and_contradictions():
    bad = _measured()
    bad["provenance"]["fabricated"] = True
    assert "fabricated_measurements_forbidden" in validate_metric_record(bad)["blockers"]

    bad2 = _measured()
    bad2["values"]["tokens_processed"] = -1
    bad2["measurement_classes"]["tokens_processed"] = "MEASURED"
    assert "out_of_range:tokens_processed" in validate_metric_record(bad2)["blockers"]

    bad3 = _measured()
    bad3["values"]["tokens_processed"] = 1.5
    bad3["measurement_classes"]["tokens_processed"] = "MEASURED"
    assert "invalid_type:tokens_processed" in validate_metric_record(bad3)["blockers"]

    bad4 = _measured()
    bad4["values"]["nan_inf_events"] = 2
    bad4["measurement_classes"]["nan_inf_events"] = "MEASURED"
    bad4["values"]["non_finite_gradients"] = 0
    bad4["measurement_classes"]["non_finite_gradients"] = "MEASURED"
    assert "contradictory_non_finite_fields" in validate_metric_record(bad4)["blockers"]


def test_template_unknown_and_gsm8k_isolated():
    t = build_metric_template(0)
    v = validate_metric_record(t)
    assert v["valid"] is True and all(c == "UNKNOWN" for c in t["measurement_classes"].values())
    iso = check_gsm8k_test_isolation({"training_paths": ["data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl"]})
    assert iso["isolated"] is False
