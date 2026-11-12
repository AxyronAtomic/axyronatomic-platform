"""Deterministic, non-executing optimization campaign planner.

The optimization engine proposes bounded configuration changes for a new
native experiment. It never starts training, allocates compute, changes an
experiment record, or modifies model weights. A proposal is metadata only;
separate operator approval and execution grants remain mandatory.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import datetime, timezone
import hashlib
import json
import math
import re
from types import MappingProxyType
from typing import Any, Mapping

from .experiment import ExperimentSpec

_SHA = re.compile(r"^[0-9a-f]{64}$")
_FIELDS = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,63}$")


class OptimizationError(RuntimeError):
    pass


class OptimizationPolicyError(ValueError):
    pass


class OptimizationCandidateError(ValueError):
    pass


def _canonical(value: object) -> bytes:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"),
        ensure_ascii=False, allow_nan=False,
    ).encode("utf-8")


def _digest(value: object) -> str:
    return hashlib.sha256(_canonical(value)).hexdigest()


def _thaw(value: object) -> object:
    if isinstance(value, Mapping):
        return {key: _thaw(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [_thaw(item) for item in value]
    return value


def _number(value: object, field: str, error_type: type[ValueError] = OptimizationPolicyError) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise error_type(f"{field}_must_be_numeric")
    number = float(value)
    if not math.isfinite(number):
        raise error_type(f"{field}_must_be_finite")
    return number


@dataclass(frozen=True)
class OptimizationPolicy:
    """Hard constraints for one reproducible optimization campaign."""

    policy_id: str
    allowed_fields: frozenset[str]
    bounds: Mapping[str, tuple[float, float]]
    max_trials: int = 8
    max_total_cost_units: float = 100.0

    def __post_init__(self) -> None:
        if not isinstance(self.policy_id, str) or not self.policy_id.strip() or len(self.policy_id) > 128:
            raise OptimizationPolicyError("optimization_policy_id_required")
        if not isinstance(self.allowed_fields, frozenset) or not self.allowed_fields:
            raise OptimizationPolicyError("optimization_allowed_fields_required")
        for field in self.allowed_fields:
            if not isinstance(field, str) or not _FIELDS.fullmatch(field):
                raise OptimizationPolicyError("invalid_optimization_field")
        if not isinstance(self.bounds, Mapping) or set(self.bounds) != set(self.allowed_fields):
            raise OptimizationPolicyError("optimization_bounds_must_cover_allowed_fields")
        normalized: dict[str, tuple[float, float]] = {}
        for field, bound in self.bounds.items():
            if not isinstance(bound, tuple) or len(bound) != 2:
                raise OptimizationPolicyError("optimization_bound_must_be_pair")
            low = _number(bound[0], f"optimization_bound_{field}_low")
            high = _number(bound[1], f"optimization_bound_{field}_high")
            if low >= high:
                raise OptimizationPolicyError("optimization_bound_low_must_be_less_than_high")
            normalized[field] = (low, high)
        if isinstance(self.max_trials, bool) or not isinstance(self.max_trials, int) or not 1 <= self.max_trials <= 64:
            raise OptimizationPolicyError("optimization_max_trials_must_be_1_to_64")
        max_cost = _number(self.max_total_cost_units, "optimization_max_total_cost_units")
        if max_cost <= 0:
            raise OptimizationPolicyError("optimization_max_total_cost_must_be_positive")
        object.__setattr__(self, "bounds", MappingProxyType(normalized))
        object.__setattr__(self, "max_total_cost_units", max_cost)

    def identity_payload(self) -> dict[str, Any]:
        return {
            "policy_id": self.policy_id,
            "allowed_fields": sorted(self.allowed_fields),
            "bounds": {key: list(value) for key, value in sorted(self.bounds.items())},
            "max_trials": self.max_trials,
            "max_total_cost_units": self.max_total_cost_units,
        }

    def policy_sha256(self) -> str:
        return _digest(self.identity_payload())


@dataclass(frozen=True)
class OptimizationCandidate:
    """A requested configuration override and its estimated relative cost."""

    overrides: Mapping[str, float]
    rationale: str
    estimated_cost_units: float

    def __post_init__(self) -> None:
        if not isinstance(self.overrides, Mapping) or not self.overrides:
            raise OptimizationCandidateError("optimization_candidate_overrides_required")
        normalized: dict[str, float] = {}
        for field, value in self.overrides.items():
            if not isinstance(field, str) or not _FIELDS.fullmatch(field):
                raise OptimizationCandidateError("invalid_optimization_candidate_field")
            normalized[field] = _number(value, f"optimization_candidate_{field}", OptimizationCandidateError)
        if not isinstance(self.rationale, str) or not self.rationale.strip() or len(self.rationale) > 1000:
            raise OptimizationCandidateError("optimization_candidate_rationale_required")
        cost = _number(self.estimated_cost_units, "optimization_candidate_estimated_cost_units", OptimizationCandidateError)
        if cost <= 0:
            raise OptimizationCandidateError("optimization_candidate_cost_must_be_positive")
        object.__setattr__(self, "overrides", MappingProxyType(normalized))
        object.__setattr__(self, "rationale", self.rationale.strip())
        object.__setattr__(self, "estimated_cost_units", cost)


@dataclass(frozen=True)
class OptimizationTrial:
    candidate_id: str
    overrides: Mapping[str, float]
    rationale: str
    estimated_cost_units: float


@dataclass(frozen=True)
class OptimizationCampaign:
    campaign_id: str
    base_experiment_id: str
    base_config_sha256: str
    policy_id: str
    policy_sha256: str
    trials: tuple[OptimizationTrial, ...]
    total_estimated_cost_units: float
    created_at: str
    requires_operator_approval: bool = True
    execution_permitted: bool = False

    def identity_payload(self) -> dict[str, Any]:
        return {
            "base_experiment_id": self.base_experiment_id,
            "base_config_sha256": self.base_config_sha256,
            "policy_id": self.policy_id,
            "policy_sha256": self.policy_sha256,
            "trials": [
                {
                    "candidate_id": trial.candidate_id,
                    "overrides": dict(sorted(trial.overrides.items())),
                    "rationale": trial.rationale,
                    "estimated_cost_units": trial.estimated_cost_units,
                }
                for trial in self.trials
            ],
        }


@dataclass(frozen=True)
class OptimizationMeasurement:
    candidate_id: str
    objective_value: float
    measured_cost_units: float

    def __post_init__(self) -> None:
        if not isinstance(self.candidate_id, str) or not _SHA.fullmatch(self.candidate_id):
            raise OptimizationCandidateError("optimization_measurement_candidate_id_invalid")
        value = _number(self.objective_value, "optimization_measurement_objective", OptimizationCandidateError)
        cost = _number(self.measured_cost_units, "optimization_measurement_cost", OptimizationCandidateError)
        if cost <= 0:
            raise OptimizationCandidateError("optimization_measurement_cost_must_be_positive")
        object.__setattr__(self, "objective_value", value)
        object.__setattr__(self, "measured_cost_units", cost)


@dataclass(frozen=True)
class RankedTrial:
    candidate_id: str
    objective_value: float
    measured_cost_units: float
    objective_per_cost_unit: float


class OptimizationEngine:
    """Build and rank bounded campaigns without executing them."""

    def propose_campaign(
        self,
        base_spec: ExperimentSpec,
        *,
        policy: OptimizationPolicy,
        candidates: tuple[OptimizationCandidate, ...],
    ) -> OptimizationCampaign:
        base_spec.validate()
        if not isinstance(policy, OptimizationPolicy):
            raise TypeError("optimization_requires_optimization_policy")
        if not isinstance(candidates, tuple) or not candidates:
            raise OptimizationPolicyError("optimization_candidates_required")
        if len(candidates) > policy.max_trials:
            raise OptimizationPolicyError("optimization_candidate_count_exceeds_policy")
        base_config = _thaw(base_spec.config)
        trials: list[OptimizationTrial] = []
        seen: set[str] = set()
        total_cost = 0.0
        for candidate in candidates:
            if not isinstance(candidate, OptimizationCandidate):
                raise TypeError("optimization_candidate_type_invalid")
            overrides = dict(candidate.overrides)
            unknown = set(overrides) - policy.allowed_fields
            if unknown:
                raise OptimizationPolicyError("optimization_field_not_allowed")
            for field, value in overrides.items():
                low, high = policy.bounds[field]
                if not low <= value <= high:
                    raise OptimizationPolicyError(f"optimization_value_out_of_bounds:{field}")
                if field in base_config and isinstance(base_config[field], bool):
                    raise OptimizationPolicyError(f"optimization_target_is_boolean:{field}")
            identity = {
                "base_experiment_id": base_spec.experiment_id(),
                "policy_sha256": policy.policy_sha256(),
                "overrides": {key: overrides[key] for key in sorted(overrides)},
            }
            candidate_id = _digest(identity)
            if candidate_id in seen:
                raise OptimizationPolicyError("duplicate_optimization_candidate")
            seen.add(candidate_id)
            total_cost += candidate.estimated_cost_units
            if total_cost > policy.max_total_cost_units + 1e-12:
                raise OptimizationPolicyError("optimization_campaign_cost_exceeds_policy")
            trials.append(OptimizationTrial(
                candidate_id=candidate_id,
                overrides=MappingProxyType(overrides),
                rationale=candidate.rationale,
                estimated_cost_units=candidate.estimated_cost_units,
            ))
        trials.sort(key=lambda item: (item.estimated_cost_units, item.candidate_id))
        created_at = datetime.now(timezone.utc).isoformat(timespec="microseconds")
        campaign = OptimizationCampaign(
            campaign_id="",
            base_experiment_id=base_spec.experiment_id(),
            base_config_sha256=hashlib.sha256(_canonical(base_config)).hexdigest(),
            policy_id=policy.policy_id,
            policy_sha256=policy.policy_sha256(),
            trials=tuple(trials),
            total_estimated_cost_units=round(total_cost, 12),
            created_at=created_at,
        )
        return replace(campaign, campaign_id=_digest({
            "identity": campaign.identity_payload(),
        }))

    def materialize_trial(self, base_spec: ExperimentSpec, trial: OptimizationTrial) -> ExperimentSpec:
        """Return a new immutable experiment spec with the trial overrides.

        The returned spec has not been approved, registered or executed. The
        caller must perform those steps separately.
        """
        base_spec.validate()
        if not isinstance(trial, OptimizationTrial):
            raise TypeError("optimization_trial_type_invalid")
        config = _thaw(base_spec.config)
        config.update(dict(trial.overrides))
        candidate = replace(base_spec, config=config)
        candidate.validate()
        return candidate

    def rank_measurements(
        self,
        campaign: OptimizationCampaign,
        measurements: tuple[OptimizationMeasurement, ...],
    ) -> tuple[RankedTrial, ...]:
        """Rank observed trials by objective value per measured cost unit.

        Higher objective values are better. Ranking is advisory and never
        promotes or executes a trial. Every measurement must belong to the
        campaign and all campaign trials must be measured exactly once.
        """
        if not isinstance(campaign, OptimizationCampaign):
            raise TypeError("optimization_campaign_type_invalid")
        if not isinstance(measurements, tuple) or len(measurements) != len(campaign.trials):
            raise OptimizationCandidateError("optimization_measurements_must_cover_all_trials")
        known = {trial.candidate_id for trial in campaign.trials}
        seen: set[str] = set()
        ranked: list[RankedTrial] = []
        for measurement in measurements:
            if not isinstance(measurement, OptimizationMeasurement):
                raise TypeError("optimization_measurement_type_invalid")
            if measurement.candidate_id not in known:
                raise OptimizationCandidateError("optimization_measurement_not_in_campaign")
            if measurement.candidate_id in seen:
                raise OptimizationCandidateError("duplicate_optimization_measurement")
            seen.add(measurement.candidate_id)
            ranked.append(RankedTrial(
                candidate_id=measurement.candidate_id,
                objective_value=measurement.objective_value,
                measured_cost_units=measurement.measured_cost_units,
                objective_per_cost_unit=measurement.objective_value / measurement.measured_cost_units,
            ))
        ranked.sort(key=lambda item: (-item.objective_per_cost_unit, -item.objective_value, item.candidate_id))
        return tuple(ranked)
