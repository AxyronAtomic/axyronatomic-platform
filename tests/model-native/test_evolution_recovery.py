import unittest

from evolution_engine.experiment import ExperimentRecord, ExperimentSpec, ExperimentState
from evolution_engine.recovery import (
    CheckpointStatus, RecoveryAction, plan_recovery,
)


class RecoveryPlannerTests(unittest.TestCase):
    def make_record(self, state):
        spec = ExperimentSpec(
            source_commit="a" * 40,
            config={"architecture": {"layers": 2}},
            seed=7,
            corpus_sha256="b" * 64,
            tokenizer_sha256="c" * 64,
        )
        return ExperimentRecord(spec=spec, state=state, revision=3)

    def test_running_with_verified_checkpoint_recommends_resume_but_never_executes(self):
        plan = plan_recovery(
            self.make_record(ExperimentState.RUNNING),
            checkpoint_status=CheckpointStatus.VALID,
            execution_is_confirmed_interrupted=True,
        )
        self.assertEqual(plan.action, RecoveryAction.RESUME_FROM_VERIFIED_CHECKPOINT)
        self.assertTrue(plan.requires_operator_approval)
        self.assertFalse(plan.execution_permitted)

    def test_running_record_without_confirmed_interruption_never_resumes(self):
        plan = plan_recovery(
            self.make_record(ExperimentState.RUNNING),
            checkpoint_status=CheckpointStatus.VALID,
        )
        self.assertEqual(plan.action, RecoveryAction.REQUIRE_MANUAL_RECOVERY_ASSESSMENT)
        self.assertEqual(plan.reason_code, "execution_not_confirmed_interrupted")

    def test_missing_or_corrupt_checkpoint_is_quarantined(self):
        for status in (CheckpointStatus.MISSING, CheckpointStatus.CORRUPT):
            with self.subTest(status=status):
                plan = plan_recovery(
                    self.make_record(ExperimentState.RUNNING),
                    checkpoint_status=status,
                    execution_is_confirmed_interrupted=True,
                )
                self.assertEqual(plan.action, RecoveryAction.QUARANTINE_AND_REQUIRE_OPERATOR)
                self.assertFalse(plan.execution_permitted)

    def test_unknown_checkpoint_never_recommends_resume(self):
        plan = plan_recovery(
            self.make_record(ExperimentState.RUNNING),
            checkpoint_status=CheckpointStatus.UNKNOWN,
            execution_is_confirmed_interrupted=True,
        )
        self.assertEqual(plan.action, RecoveryAction.REQUIRE_MANUAL_RECOVERY_ASSESSMENT)

    def test_completed_and_evaluated_states_route_to_review(self):
        completed = plan_recovery(self.make_record(ExperimentState.COMPLETED))
        evaluated = plan_recovery(self.make_record(ExperimentState.EVALUATED))
        self.assertEqual(completed.action, RecoveryAction.CONTINUE_TO_EVALUATION_REVIEW)
        self.assertEqual(evaluated.action, RecoveryAction.REVIEW_PROMOTION_ELIGIBILITY)

    def test_terminal_states_are_never_reopened_automatically(self):
        for state in (
            ExperimentState.PROMOTED, ExperimentState.REJECTED,
            ExperimentState.FAILED, ExperimentState.CANCELLED,
        ):
            with self.subTest(state=state):
                plan = plan_recovery(self.make_record(state))
                self.assertEqual(plan.action, RecoveryAction.NO_ACTION_TERMINAL_STATE)

    def test_plan_preserves_record_identity_and_revision(self):
        record = self.make_record(ExperimentState.APPROVED)
        plan = plan_recovery(record)
        self.assertEqual(plan.experiment_id, record.experiment_id)
        self.assertEqual(plan.observed_revision, record.revision)
        self.assertEqual(plan.action, RecoveryAction.WAIT_FOR_OPERATOR_APPROVAL)


if __name__ == "__main__":
    unittest.main()
