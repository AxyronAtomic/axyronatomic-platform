from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

from evolution_engine.champion import ChampionRecord, ChampionRegistry
from evolution_engine.evaluation import EvaluationPolicy, MetricRule, ValidationReport
from evolution_engine.evolution import EvolutionEngine, EvolutionEvidenceError, EvolutionError
from evolution_engine.experiment import ExperimentRecord, ExperimentSpec, ExperimentState
from evolution_engine.registry import ExperimentRegistry


def sha(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class EvolutionEngineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.registry = ExperimentRegistry(root / "experiments.sqlite3")
        self.champions = ChampionRegistry(root / "champions.sqlite3")
        self.policy = EvaluationPolicy(
            policy_id="policy-v1", suite_id="suite-v1",
            primary_metric="loss",
            metric_rules={"loss": MetricRule(direction="minimize",
                                               minimum_improvement=0.01)},
        )
        self.incumbent = ValidationReport(
            experiment_id=sha("incumbent-experiment"),
            checkpoint_sha256=sha("incumbent-checkpoint"),
            suite_id="suite-v1", split="validation",
            metrics={"loss": 2.0}, sample_count=100,
        )
        # Seed the first champion through the same approval-gated registry API.
        from evolution_engine.evaluation import ComparisonResult
        bootstrap = ComparisonResult(
            policy_id="policy-v1", suite_id="suite-v1",
            incumbent_experiment_id=sha("bootstrap-incumbent"),
            candidate_experiment_id=self.incumbent.experiment_id,
            incumbent_report_sha256=sha("bootstrap-report"),
            candidate_report_sha256=self.incumbent.report_sha256,
            incumbent_checkpoint_sha256=sha("bootstrap-checkpoint"),
            candidate_checkpoint_sha256=self.incumbent.checkpoint_sha256,
            eligible=True, comparisons=(), reasons=(),
        )
        self.champions.promote(
            experiment_id=self.incumbent.experiment_id,
            checkpoint_sha256=self.incumbent.checkpoint_sha256,
            validation_report_sha256=self.incumbent.report_sha256,
            comparison=bootstrap, expected_revision=None,
            reason="test fixture bootstrap", operator_promotion_approval=True,
        )
        self.candidate = ExperimentRecord(ExperimentSpec(
            source_commit="a" * 40, config={"layers": 2, "width": 32},
            seed=9, corpus_sha256=sha("corpus"), tokenizer_sha256=sha("tokenizer"),
        ))
        self.registry.create(self.candidate)
        self.registry.transition(self.candidate.experiment_id, ExperimentState.APPROVED,
                                 expected_revision=0, reason="approved")
        self.registry.transition(self.candidate.experiment_id, ExperimentState.RUNNING,
                                 expected_revision=1, reason="operator grant",
                                 operator_execution_grant=True)
        self.registry.transition(self.candidate.experiment_id, ExperimentState.COMPLETED,
                                 expected_revision=2, reason="run completed",
                                 evidence_sha256=sha("run evidence"))
        self.engine = EvolutionEngine(self.registry, self.champions)

    def tearDown(self):
        self.temp.cleanup()

    def candidate_report(self, loss=1.8):
        return ValidationReport(
            experiment_id=self.candidate.experiment_id,
            checkpoint_sha256=sha("candidate-checkpoint"),
            suite_id="suite-v1", split="validation",
            metrics={"loss": loss}, sample_count=100,
        )

    def test_records_eligible_candidate_for_promotion_review_without_promoting(self):
        decision = self.engine.evaluate_candidate(
            self.candidate.experiment_id, expected_revision=3,
            incumbent_report=self.incumbent,
            candidate_report=self.candidate_report(), policy=self.policy,
            reason="validation comparison completed",
        )
        self.assertTrue(decision.eligible_for_promotion_review)
        self.assertEqual(decision.resulting_revision, 4)
        self.assertEqual(self.registry.get(self.candidate.experiment_id).state,
                         ExperimentState.EVALUATED)
        self.assertEqual(self.champions.current().experiment_id,
                         self.incumbent.experiment_id)

    def test_ineligible_candidate_is_evaluated_but_not_promotion_eligible(self):
        decision = self.engine.evaluate_candidate(
            self.candidate.experiment_id, expected_revision=3,
            incumbent_report=self.incumbent,
            candidate_report=self.candidate_report(loss=2.5), policy=self.policy,
            reason="regression recorded",
        )
        self.assertFalse(decision.eligible_for_promotion_review)
        self.assertFalse(decision.comparison.eligible)
        self.assertEqual(self.registry.get(self.candidate.experiment_id).state,
                         ExperimentState.EVALUATED)

    def test_incumbent_report_must_match_current_champion(self):
        wrong = ValidationReport(
            experiment_id=self.incumbent.experiment_id,
            checkpoint_sha256=sha("wrong-checkpoint"), suite_id="suite-v1",
            split="validation", metrics={"loss": 2.0}, sample_count=100,
        )
        with self.assertRaises(EvolutionEvidenceError):
            self.engine.evaluate_candidate(
                self.candidate.experiment_id, expected_revision=3,
                incumbent_report=wrong, candidate_report=self.candidate_report(),
                policy=self.policy, reason="wrong incumbent evidence",
            )

    def test_candidate_must_be_completed(self):
        self.registry.transition(self.candidate.experiment_id, ExperimentState.FAILED,
                                 expected_revision=3, reason="failed")
        with self.assertRaises(EvolutionError):
            self.engine.evaluate_candidate(
                self.candidate.experiment_id, expected_revision=4,
                incumbent_report=self.incumbent, candidate_report=self.candidate_report(),
                policy=self.policy, reason="cannot evaluate failed run",
            )

    def test_evaluation_uses_optimistic_revision(self):
        with self.assertRaises(EvolutionError):
            self.engine.evaluate_candidate(
                self.candidate.experiment_id, expected_revision=2,
                incumbent_report=self.incumbent, candidate_report=self.candidate_report(),
                policy=self.policy, reason="stale revision",
            )


if __name__ == "__main__":
    unittest.main()
