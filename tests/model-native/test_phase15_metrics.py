from __future__ import annotations

from atomic_native.phase13_launch_protocol import check_gsm8k_test_isolation
from atomic_native.phase15_metrics import build_metric_template, validate_metric_record


def test_metrics_template_and_no_fabricated_values():
    t = build_metric_template(0)
    v = validate_metric_record(t)
    assert v["valid"] is True
    assert all(c == "UNKNOWN" for c in t["measurement_classes"].values())
    assert all(val is None for val in t["values"].values())
    assert t["provenance"]["fabricated"] is False

    bad = dict(t)
    bad["values"] = dict(t["values"], train_loss=1.23)
    bad["measurement_classes"] = dict(t["measurement_classes"], train_loss="MEASURED")
    bad["provenance"] = {"fabricated": True}
    v2 = validate_metric_record(bad)
    assert v2["valid"] is False and "fabricated_measurements_forbidden" in v2["blockers"]

    bad2 = dict(t)
    bad2["values"] = dict(t["values"], train_loss=None)
    bad2["measurement_classes"] = dict(t["measurement_classes"], train_loss="MEASURED")
    assert "measured_value_missing:train_loss" in validate_metric_record(bad2)["blockers"]


def test_gsm8k_isolation_still_enforced():
    iso = check_gsm8k_test_isolation({"tokenizer_paths": ["data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl"]})
    assert iso["isolated"] is False
