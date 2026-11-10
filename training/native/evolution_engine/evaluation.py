"""Deterministic validation-report comparison for candidate promotion gates.

Only validation reports are accepted here. Test-set metrics are deliberately
rejected because they must remain isolated from candidate selection.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
from types import MappingProxyType
from typing import Mapping

from .identity import MODEL_ID, MODEL_NAME

_ALLOWED_DIRECTIONS = {"minimize", "maximize"}


def _sha256(value: str, field: str) -> None:
    if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
        raise ValueError(f"{field}_must_be_lowercase_sha256")


def _canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


@dataclass(frozen=True)
class MetricRule:
    direction: str
    minimum_improvement: float = 0.0
    maximum_regression: float = 0.0
    required: bool = True

    def __post_init__(self) -> None:
        if self.direction not in _ALLOWED_DIRECTIONS:
            raise ValueError("metric_direction_must_be_minimize_or_maximize")
        for name, value in (
            ("minimum_improvement", self.minimum_improvement),
            ("maximum_regression", self.maximum_regression),
        ):
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
                raise ValueError(f"{name}_must_be_finite_nonnegative")


@dataclass(frozen=True)
class EvaluationPolicy:
    policy_id: str
    suite_id: str
    primary_metric: str
    metric_rules: Mapping[str, MetricRule]
    model_id: str = MODEL_ID

    def __post_init__(self) -> None:
        if not self.policy_id.strip() or not self.suite_id.strip() or not self.primary_metric.strip():
            raise ValueError("evaluation_policy_identity_fields_required")
        if self.model_id != MODEL_ID:
            raise ValueError("evaluation_policy_model_id_mismatch")
        if not isinstance(self.metric_rules, Mapping) or not self.metric_rules:
            raise ValueError("evaluation_policy_requires_metric_rules")
        normalized = dict(self.metric_rules)
        if any(not isinstance(k, str) or not k.strip() or not isinstance(v, MetricRule) for k, v in normalized.items()):
            raise ValueError("invalid_evaluation_metric_rule")
        if self.primary_metric not in normalized:
            raise ValueError("primary_metric_must_have_a_rule")
        object.__setattr__(self, "metric_rules", MappingProxyType(normalized))


@dataclass(frozen=True)
class ValidationReport:
    experiment_id: str
    checkpoint_sha256: str
    suite_id: str
    split: str
    metrics: Mapping[str, float]
    sample_count: int
    model_name: str = MODEL_NAME

    def __post_init__(self) -> None:
        if not isinstance(self.experiment_id, str) or len(self.experiment_id) != 64:
            raise ValueError("experiment_id_must_be_sha256")
        _sha256(self.experiment_id, "experiment_id")
        _sha256(self.checkpoint_sha256, "checkpoint_sha256")
        if self.model_name != MODEL_NAME:
            raise ValueError("validation_report_model_name_mismatch")
        if self.split != "validation":
            raise ValueError("candidate_comparison_accepts_validation_split_only")
        if not isinstance(self.suite_id, str) or not self.suite_id.strip():
            raise ValueError("evaluation_suite_id_required")
        if not isinstance(self.sample_count, int) or isinstance(self.sample_count, bool) or self.sample_count <= 0:
            raise ValueError("validation_sample_count_must_be_positive")
        if not isinstance(self.metrics, Mapping) or not self.metrics:
            raise ValueError("validation_report_metrics_required")
        values = dict(self.metrics)
        for name, value in values.items():
            if not isinstance(name, str) or not name.strip():
                raise ValueError("metric_name_required")
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError(f"metric_{name}_must_be_finite_numeric")
        object.__setattr__(self, "metrics", MappingProxyType(values))

    def payload(self) -> dict:
        return {
            "model_name": self.model_name,
            "experiment_id": self.experiment_id,
            "checkpoint_sha256": self.checkpoint_sha256,
            "suite_id": self.suite_id,
            "split": self.split,
            "metrics": dict(sorted(self.metrics.items())),
            "sample_count": self.sample_count,
        }

    @property
    def report_sha256(self) -> str:
        return hashlib.sha256(_canonical(self.payload()).encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class MetricComparison:
    metric: str
    incumbent: float
    candidate: float
    delta: float
    passed: bool
    reason: str


@dataclass(frozen=True)
class ComparisonResult:
    policy_id: str
    suite_id: str
    incumbent_experiment_id: str
    candidate_experiment_id: str
    incumbent_report_sha256: str
    candidate_report_sha256: str
    incumbent_checkpoint_sha256: str
    candidate_checkpoint_sha256: str
    eligible: bool
    comparisons: tuple[MetricComparison, ...]
    reasons: tuple[str, ...]


def compare_validation_reports(
    incumbent: ValidationReport,
    candidate: ValidationReport,
    policy: EvaluationPolicy,
) -> ComparisonResult:
    """Compare reports using one fixed suite and explicit, versioned rules."""
    if incumbent.suite_id != policy.suite_id or candidate.suite_id != policy.suite_id:
        raise ValueError("evaluation_suite_mismatch")
    if incumbent.experiment_id == candidate.experiment_id:
        raise ValueError("candidate_and_incumbent_must_be_distinct")
    comparisons: list[MetricComparison] = []
    failures: list[str] = []
    for metric, rule in policy.metric_rules.items():
        if metric not in incumbent.metrics or metric not in candidate.metrics:
            if rule.required:
                failures.append(f"required_metric_missing:{metric}")
            continue
        old = float(incumbent.metrics[metric])
        new = float(candidate.metrics[metric])
        delta = (old - new) if rule.direction == "minimize" else (new - old)
        if delta >= rule.minimum_improvement:
            passed, reason = True, "improvement_threshold_met"
        elif delta < -rule.maximum_regression:
            passed, reason = False, "regression_limit_exceeded"
            failures.append(f"regression_limit_exceeded:{metric}")
        elif metric == policy.primary_metric:
            passed, reason = False, "primary_metric_improvement_not_met"
            failures.append(f"primary_metric_improvement_not_met:{metric}")
        else:
            passed, reason = True, "within_secondary_metric_regression_tolerance"
        comparisons.append(MetricComparison(metric, old, new, delta, passed, reason))
    if not any(item.metric == policy.primary_metric for item in comparisons):
        failures.append(f"primary_metric_unavailable:{policy.primary_metric}")
    return ComparisonResult(
        policy_id=policy.policy_id,
        suite_id=policy.suite_id,
        incumbent_experiment_id=incumbent.experiment_id,
        candidate_experiment_id=candidate.experiment_id,
        incumbent_report_sha256=incumbent.report_sha256,
        candidate_report_sha256=candidate.report_sha256,
        incumbent_checkpoint_sha256=incumbent.checkpoint_sha256,
        candidate_checkpoint_sha256=candidate.checkpoint_sha256,
        eligible=not failures,
        comparisons=tuple(comparisons),
        reasons=tuple(failures),
    )
