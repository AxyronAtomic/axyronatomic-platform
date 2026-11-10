import sqlite3
import tempfile
import unittest
from pathlib import Path

from evolution_engine.champion import (
    ChampionNotFoundError, ChampionPromotionRejectedError,
    ChampionRegistry, ChampionRevisionConflictError,
)
from evolution_engine.evaluation import (
    EvaluationPolicy, MetricRule, ValidationReport, compare_validation_reports,
)


class EvaluationAndChampionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name) / "champion.sqlite3"
        self.registry = ChampionRegistry(self.db)
        self.incumbent = ValidationReport(
            experiment_id="1" * 64, checkpoint_sha256="a" * 64,
            suite_id="suite-v1", split="validation",
            metrics={"loss": 1.0, "accuracy": 0.80}, sample_count=100,
        )
        self.candidate = ValidationReport(
            experiment_id="2" * 64, checkpoint_sha256="b" * 64,
            suite_id="suite-v1", split="validation",
            metrics={"loss": 0.8, "accuracy": 0.82}, sample_count=100,
        )
        self.policy = EvaluationPolicy(
            policy_id="promotion-policy-v1", suite_id="suite-v1",
            primary_metric="loss",
            metric_rules={
                "loss": MetricRule("minimize", minimum_improvement=0.1, maximum_regression=0.0),
                "accuracy": MetricRule("maximize", minimum_improvement=0.0, maximum_regression=0.01),
            },
        )

    def tearDown(self):
        self.temp.cleanup()

    def test_validation_report_rejects_test_split_and_nonfinite_metrics(self):
        with self.assertRaisesRegex(ValueError, "validation_split_only"):
            ValidationReport("3" * 64, "c" * 64, "suite-v1", "test", {"loss": 1.0}, 10)
        with self.assertRaisesRegex(ValueError, "finite"):
            ValidationReport("3" * 64, "c" * 64, "suite-v1", "validation", {"loss": float("nan")}, 10)

    def test_comparison_uses_fixed_suite_and_policy(self):
        result = compare_validation_reports(self.incumbent, self.candidate, self.policy)
        self.assertTrue(result.eligible)
        self.assertEqual(result.policy_id, "promotion-policy-v1")
        self.assertEqual(result.candidate_report_sha256, self.candidate.report_sha256)

    def test_comparison_rejects_missing_required_metric_and_regression(self):
        worse = ValidationReport(
            experiment_id="4" * 64, checkpoint_sha256="d" * 64,
            suite_id="suite-v1", split="validation",
            metrics={"loss": 0.7, "accuracy": 0.70}, sample_count=100,
        )
        result = compare_validation_reports(self.incumbent, worse, self.policy)
        self.assertFalse(result.eligible)
        self.assertIn("regression_limit_exceeded:accuracy", result.reasons)
        incomplete = ValidationReport(
            experiment_id="5" * 64, checkpoint_sha256="e" * 64,
            suite_id="suite-v1", split="validation",
            metrics={"loss": 0.7}, sample_count=100,
        )
        self.assertFalse(compare_validation_reports(self.incumbent, incomplete, self.policy).eligible)

    def test_comparison_rejects_suite_mismatch(self):
        other = ValidationReport(
            experiment_id="6" * 64, checkpoint_sha256="f" * 64,
            suite_id="suite-v2", split="validation",
            metrics={"loss": 0.5, "accuracy": 0.9}, sample_count=100,
        )
        with self.assertRaisesRegex(ValueError, "suite_mismatch"):
            compare_validation_reports(self.incumbent, other, self.policy)

    def test_promotion_requires_operator_approval_and_passing_comparison(self):
        result = compare_validation_reports(self.incumbent, self.candidate, self.policy)
        with self.assertRaises(PermissionError):
            self.registry.promote(
                experiment_id=self.candidate.experiment_id,
                checkpoint_sha256=self.candidate.checkpoint_sha256,
                validation_report_sha256=self.candidate.report_sha256,
                comparison=result, expected_revision=None, reason="candidate passed",
            )
        rejected = compare_validation_reports(
            self.incumbent,
            ValidationReport("7" * 64, "7" * 64, "suite-v1", "validation",
                             {"loss": 1.2, "accuracy": 0.6}, 100),
            self.policy,
        )
        with self.assertRaises(ChampionPromotionRejectedError):
            self.registry.promote(
                experiment_id="7" * 64, checkpoint_sha256="7" * 64,
                validation_report_sha256=rejected.candidate_report_sha256,
                comparison=rejected, expected_revision=None, reason="must not promote",
                operator_promotion_approval=True,
            )

    def test_promotion_persists_rollback_history_and_requires_revision(self):
        result = compare_validation_reports(self.incumbent, self.candidate, self.policy)
        first = self.registry.promote(
            experiment_id=self.candidate.experiment_id,
            checkpoint_sha256=self.candidate.checkpoint_sha256,
            validation_report_sha256=self.candidate.report_sha256,
            comparison=result, expected_revision=None, reason="approved first champion",
            operator_promotion_approval=True,
        )
        self.assertEqual(first.revision, 0)
        self.assertEqual(self.registry.current(), first)
        self.assertIsNone(self.registry.history()[0].previous_experiment_id)
        with self.assertRaises(ChampionRevisionConflictError):
            self.registry.promote(
                experiment_id=self.candidate.experiment_id,
                checkpoint_sha256=self.candidate.checkpoint_sha256,
                validation_report_sha256=self.candidate.report_sha256, comparison=result,
                expected_revision=None, reason="stale attempt",
                operator_promotion_approval=True,
            )
        with sqlite3.connect(self.db) as connection:
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append_only"):
                connection.execute("DELETE FROM champion_events")
        self.assertEqual(len(self.registry.history()), 1)

    def test_replacement_promotion_records_previous_champion_for_rollback(self):
        first_result = compare_validation_reports(self.incumbent, self.candidate, self.policy)
        first = self.registry.promote(
            experiment_id=self.candidate.experiment_id,
            checkpoint_sha256=self.candidate.checkpoint_sha256,
            validation_report_sha256=self.candidate.report_sha256,
            comparison=first_result, expected_revision=None, reason="first approved champion",
            operator_promotion_approval=True,
        )
        next_report = ValidationReport(
            experiment_id="8" * 64, checkpoint_sha256="9" * 64,
            suite_id="suite-v1", split="validation",
            metrics={"loss": 0.65, "accuracy": 0.84}, sample_count=100,
        )
        replacement_result = compare_validation_reports(self.candidate, next_report, self.policy)
        second = self.registry.promote(
            experiment_id=next_report.experiment_id,
            checkpoint_sha256=next_report.checkpoint_sha256,
            validation_report_sha256=next_report.report_sha256,
            comparison=replacement_result, expected_revision=first.revision,
            reason="replacement passed the same versioned suite",
            operator_promotion_approval=True,
        )
        self.assertEqual(second.revision, 1)
        events = self.registry.history()
        self.assertEqual(events[-1].previous_experiment_id, first.experiment_id)
        self.assertEqual(events[-1].promoted_experiment_id, next_report.experiment_id)

    def test_promotion_rejects_checkpoint_hash_not_bound_to_validation_report(self):
        result = compare_validation_reports(self.incumbent, self.candidate, self.policy)
        with self.assertRaisesRegex(ChampionPromotionRejectedError, "checkpoint_evidence_mismatch"):
            self.registry.promote(
                experiment_id=self.candidate.experiment_id,
                checkpoint_sha256="9" * 64,
                validation_report_sha256=self.candidate.report_sha256,
                comparison=result, expected_revision=None, reason="wrong checkpoint",
                operator_promotion_approval=True,
            )

    def test_empty_champion_registry_is_explicitly_empty(self):
        with self.assertRaises(ChampionNotFoundError):
            self.registry.current()


if __name__ == "__main__":
    unittest.main()
