from __future__ import annotations

import hashlib
import unittest

from evolution_engine.experiment import ExperimentSpec
from evolution_engine.optimization import (
    OptimizationCandidate,
    OptimizationCandidateError,
    OptimizationEngine,
    OptimizationMeasurement,
    OptimizationPolicy,
    OptimizationPolicyError,
)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def make_spec(seed: int = 7) -> ExperimentSpec:
    return ExperimentSpec(
        source_commit="a" * 40,
        config={"context_length": 128, "depth": 2, "learning_rate": 0.001},
        seed=seed,
        corpus_sha256=digest("corpus"),
        tokenizer_sha256=digest("tokenizer"),
        parent_checkpoint_sha256=digest("parent"),
    )


def make_policy(**overrides) -> OptimizationPolicy:
    fields = frozenset({"context_length", "depth", "learning_rate"})
    values = {
        "policy_id": "native-growth-v1",
        "allowed_fields": fields,
        "bounds": {
            "context_length": (128.0, 512.0),
            "depth": (2.0, 6.0),
            "learning_rate": (0.0001, 0.01),
        },
        "max_trials": 4,
        "max_total_cost_units": 10.0,
    }
    values.update(overrides)
    return OptimizationPolicy(**values)


class OptimizationPlannerTests(unittest.TestCase):
    def setUp(self):
        self.engine = OptimizationEngine()
        self.spec = make_spec()
        self.policy = make_policy()
        self.candidates = (
            OptimizationCandidate(
                overrides={"context_length": 256},
                rationale="Increase context within memory budget.",
                estimated_cost_units=2.0,
            ),
            OptimizationCandidate(
                overrides={"depth": 3, "learning_rate": 0.0005},
                rationale="Add depth and reduce step size.",
                estimated_cost_units=3.0,
            ),
        )

    def test_campaign_is_deterministic_and_never_executes(self):
        first = self.engine.propose_campaign(self.spec, policy=self.policy, candidates=self.candidates)
        second = self.engine.propose_campaign(self.spec, policy=self.policy, candidates=self.candidates)
        self.assertEqual(first.campaign_id, second.campaign_id)
        self.assertEqual(first.trials, second.trials)
        self.assertTrue(first.requires_operator_approval)
        self.assertFalse(first.execution_permitted)
        self.assertEqual(first.total_estimated_cost_units, 5.0)
        self.assertEqual(first.base_experiment_id, self.spec.experiment_id())

    def test_campaign_trials_are_sorted_by_cost_then_identity(self):
        campaign = self.engine.propose_campaign(self.spec, policy=self.policy, candidates=self.candidates)
        self.assertEqual([trial.estimated_cost_units for trial in campaign.trials], [2.0, 3.0])
        self.assertNotEqual(campaign.trials[0].candidate_id, campaign.trials[1].candidate_id)

    def test_materialized_spec_applies_overrides_and_preserves_provenance(self):
        campaign = self.engine.propose_campaign(self.spec, policy=self.policy, candidates=self.candidates)
        materialized = self.engine.materialize_trial(self.spec, campaign.trials[0])
        self.assertEqual(materialized.config["context_length"], 256)
        self.assertEqual(materialized.parent_checkpoint_sha256, self.spec.parent_checkpoint_sha256)
        self.assertEqual(materialized.seed, self.spec.seed)
        self.assertEqual(materialized.corpus_sha256, self.spec.corpus_sha256)
        self.assertNotEqual(materialized.experiment_id(), self.spec.experiment_id())

    def test_rejects_fields_outside_policy(self):
        candidate = OptimizationCandidate(
            overrides={"vocab_size": 32000},
            rationale="Unsupported architecture change.",
            estimated_cost_units=1.0,
        )
        with self.assertRaisesRegex(OptimizationPolicyError, "field_not_allowed"):
            self.engine.propose_campaign(self.spec, policy=self.policy, candidates=(candidate,))

    def test_rejects_out_of_bounds_and_non_finite_values(self):
        for value in (64, 1024):
            with self.subTest(value=value):
                candidate = OptimizationCandidate(
                    overrides={"context_length": value},
                    rationale="Out of bounds.",
                    estimated_cost_units=1.0,
                )
                with self.assertRaisesRegex(OptimizationPolicyError, "out_of_bounds"):
                    self.engine.propose_campaign(self.spec, policy=self.policy, candidates=(candidate,))
        with self.assertRaises(OptimizationCandidateError):
            OptimizationCandidate(
                overrides={"context_length": float("nan")},
                rationale="Non-finite.",
                estimated_cost_units=1.0,
            )

    def test_rejects_duplicate_candidates_and_cost_overruns(self):
        duplicate = (self.candidates[0], self.candidates[0])
        with self.assertRaisesRegex(OptimizationPolicyError, "duplicate"):
            self.engine.propose_campaign(self.spec, policy=self.policy, candidates=duplicate)
        expensive = (
            OptimizationCandidate(
                overrides={"depth": 3}, rationale="A", estimated_cost_units=6.0,
            ),
            OptimizationCandidate(
                overrides={"depth": 4}, rationale="B", estimated_cost_units=6.0,
            ),
        )
        with self.assertRaisesRegex(OptimizationPolicyError, "cost_exceeds"):
            self.engine.propose_campaign(self.spec, policy=self.policy, candidates=expensive)

    def test_rejects_candidate_count_above_trial_limit(self):
        candidates = tuple(
            OptimizationCandidate(
                overrides={"depth": value},
                rationale=f"depth {value}",
                estimated_cost_units=0.5,
            )
            for value in (3, 4, 5, 6)
        )
        policy = make_policy(max_trials=3)
        with self.assertRaisesRegex(OptimizationPolicyError, "count_exceeds"):
            self.engine.propose_campaign(self.spec, policy=policy, candidates=candidates)

    def test_ranks_measurements_by_objective_per_cost_unit(self):
        campaign = self.engine.propose_campaign(self.spec, policy=self.policy, candidates=self.candidates)
        cheap, expensive = campaign.trials
        ranked = self.engine.rank_measurements(campaign, (
            OptimizationMeasurement(cheap.candidate_id, objective_value=1.0, measured_cost_units=1.0),
            OptimizationMeasurement(expensive.candidate_id, objective_value=1.5, measured_cost_units=3.0),
        ))
        self.assertEqual(ranked[0].candidate_id, cheap.candidate_id)
        self.assertEqual(ranked[0].objective_per_cost_unit, 1.0)
        self.assertAlmostEqual(ranked[1].objective_per_cost_unit, 0.5)

    def test_measurements_must_cover_exactly_the_campaign(self):
        campaign = self.engine.propose_campaign(self.spec, policy=self.policy, candidates=self.candidates)
        with self.assertRaisesRegex(OptimizationCandidateError, "cover_all_trials"):
            self.engine.rank_measurements(campaign, (
                OptimizationMeasurement(campaign.trials[0].candidate_id, 1.0, 1.0),
            ))
        unknown = OptimizationMeasurement("f" * 64, 1.0, 1.0)
        with self.assertRaisesRegex(OptimizationCandidateError, "not_in_campaign"):
            self.engine.rank_measurements(campaign, (unknown, unknown))

    def test_policy_requires_complete_unique_bounds(self):
        with self.assertRaisesRegex(OptimizationPolicyError, "cover_allowed_fields"):
            make_policy(bounds={"context_length": (128.0, 512.0)})
        with self.assertRaisesRegex(OptimizationPolicyError, "low_must_be_less"):
            make_policy(bounds={
                "context_length": (512.0, 128.0),
                "depth": (2.0, 6.0),
                "learning_rate": (0.0001, 0.01),
            })


if __name__ == "__main__":
    unittest.main()
