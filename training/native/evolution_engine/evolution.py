"""Evidence-bound candidate evaluation coordination for AXYRON ATOMIC.

The Evolution Engine records validation outcomes. It never trains, changes
weights, or promotes a champion; promotion remains a separate operator-gated
operation in ChampionRegistry.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json

from .champion import ChampionRegistry
from .evaluation import (
    ComparisonResult, EvaluationPolicy, ValidationReport,
    compare_validation_reports,
)
from .experiment import ExperimentState
from .registry import ExperimentRegistry


class EvolutionError(RuntimeError):
    pass


class EvolutionEvidenceError(EvolutionError):
    pass


@dataclass(frozen=True)
class EvolutionDecision:
    experiment_id: str
    previous_revision: int
    resulting_revision: int
    comparison: ComparisonResult
    comparison_sha256: str
    eligible_for_promotion_review: bool


def _comparison_payload(result: ComparisonResult) -> dict[str, object]:
    return {
        "policy_id": result.policy_id,
        "suite_id": result.suite_id,
        "incumbent_experiment_id": result.incumbent_experiment_id,
        "candidate_experiment_id": result.candidate_experiment_id,
        "incumbent_report_sha256": result.incumbent_report_sha256,
        "candidate_report_sha256": result.candidate_report_sha256,
        "incumbent_checkpoint_sha256": result.incumbent_checkpoint_sha256,
        "candidate_checkpoint_sha256": result.candidate_checkpoint_sha256,
        "eligible": result.eligible,
        "reasons": list(result.reasons),
        "comparisons": [
            {
                "metric": item.metric, "incumbent": item.incumbent,
                "candidate": item.candidate, "delta": item.delta,
                "passed": item.passed, "reason": item.reason,
            }
            for item in result.comparisons
        ],
    }


class EvolutionEngine:
    """Compare a completed candidate with the current champion and record evidence."""

    def __init__(self, registry: ExperimentRegistry, champions: ChampionRegistry):
        if not isinstance(registry, ExperimentRegistry):
            raise TypeError("evolution_requires_experiment_registry")
        if not isinstance(champions, ChampionRegistry):
            raise TypeError("evolution_requires_champion_registry")
        self.registry = registry
        self.champions = champions

    def evaluate_candidate(
        self,
        experiment_id: str,
        *,
        expected_revision: int,
        incumbent_report: ValidationReport,
        candidate_report: ValidationReport,
        policy: EvaluationPolicy,
        reason: str,
    ) -> EvolutionDecision:
        """Compare validation-only reports and persist the comparison digest.

        The candidate must be COMPLETED. The supplied incumbent report must
        exactly match the active champion's experiment, checkpoint and report
        hashes. This method only moves the candidate to EVALUATED; it does not
        promote it or change any model weights.
        """
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError("evolution_evaluation_reason_required")
        record = self.registry.get(experiment_id)
        if record.state is not ExperimentState.COMPLETED:
            raise EvolutionError("candidate_must_be_completed_before_evaluation")
        if record.revision != expected_revision:
            raise EvolutionError("candidate_revision_mismatch")
        if candidate_report.experiment_id != experiment_id:
            raise EvolutionEvidenceError("candidate_report_experiment_mismatch")

        champion = self.champions.current()
        if incumbent_report.experiment_id != champion.experiment_id:
            raise EvolutionEvidenceError("incumbent_report_experiment_mismatch")
        if incumbent_report.checkpoint_sha256 != champion.checkpoint_sha256:
            raise EvolutionEvidenceError("incumbent_report_checkpoint_mismatch")
        if incumbent_report.report_sha256 != champion.validation_report_sha256:
            raise EvolutionEvidenceError("incumbent_report_hash_mismatch")
        if candidate_report.suite_id != champion.suite_id:
            raise EvolutionEvidenceError("candidate_suite_must_match_champion_suite")
        if policy.policy_id != champion.policy_id or policy.suite_id != champion.suite_id:
            raise EvolutionEvidenceError("evaluation_policy_must_match_champion_policy")

        comparison = compare_validation_reports(
            incumbent_report, candidate_report, policy
        )
        payload = json.dumps(
            _comparison_payload(comparison), sort_keys=True,
            separators=(",", ":"), ensure_ascii=False, allow_nan=False,
        ).encode("utf-8")
        comparison_sha = hashlib.sha256(payload).hexdigest()
        updated = self.registry.transition(
            experiment_id, ExperimentState.EVALUATED,
            expected_revision=expected_revision,
            reason=reason.strip(),
            evidence_sha256=comparison_sha,
        )
        return EvolutionDecision(
            experiment_id=experiment_id,
            previous_revision=record.revision,
            resulting_revision=updated.revision,
            comparison=comparison,
            comparison_sha256=comparison_sha,
            eligible_for_promotion_review=comparison.eligible,
        )
