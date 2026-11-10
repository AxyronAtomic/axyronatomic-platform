from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

from evolution_engine.core import CoreAction, CoreOrchestrator
from evolution_engine.dataset_candidate import DatasetCandidateStatus
from evolution_engine.experiment import ExperimentRecord, ExperimentSpec, ExperimentState
from evolution_engine.registry import ExperimentRegistry


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def make_record(seed: int = 1) -> ExperimentRecord:
    return ExperimentRecord(ExperimentSpec(
        source_commit="a" * 40,
        config={"layers": 2, "width": 32},
        seed=seed,
        corpus_sha256=digest("corpus"),
        tokenizer_sha256=digest("tokenizer"),
    ))


class CoreOrchestratorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.registry = ExperimentRegistry(Path(self.temp.name) / "experiments.sqlite3")
        self.core = CoreOrchestrator(self.registry)

    def tearDown(self):
        self.temp.cleanup()

    def test_empty_registry_returns_empty_safe_plan(self):
        plan = self.core.plan()
        self.assertEqual(plan.items, ())
        self.assertEqual(plan.counts, ())
        self.assertFalse(plan.execution_permitted)
        self.assertFalse(plan.state_mutation_permitted)

    def test_proposed_experiment_requires_operator_approval(self):
        record = self.registry.create(make_record())
        plan = self.core.plan()
        self.assertEqual(len(plan.items), 1)
        self.assertEqual(plan.items[0].experiment_id, record.experiment_id)
        self.assertEqual(plan.items[0].action, CoreAction.OPERATOR_APPROVAL_REQUIRED)

    def test_approved_experiment_requires_a_separate_execution_grant(self):
        record = self.registry.create(make_record())
        approved = self.registry.transition(
            record.experiment_id, ExperimentState.APPROVED,
            expected_revision=0, reason="operator approved proposal",
        )
        item = self.core.plan().items[0]
        self.assertEqual(item.revision, approved.revision)
        self.assertEqual(item.action, CoreAction.EXECUTION_GRANT_REQUIRED)
        self.assertFalse(self.core.plan().execution_permitted)

    def test_running_experiment_is_only_flagged_for_status_review(self):
        record = self.registry.create(make_record())
        self.registry.transition(record.experiment_id, ExperimentState.APPROVED,
                                 expected_revision=0, reason="approved")
        self.registry.transition(record.experiment_id, ExperimentState.RUNNING,
                                 expected_revision=1, reason="operator grant",
                                 operator_execution_grant=True)
        item = self.core.plan().items[0]
        self.assertEqual(item.action, CoreAction.EXECUTION_STATUS_REVIEW_REQUIRED)

    def test_completed_experiment_is_queued_for_evaluation_review(self):
        record = self.registry.create(make_record())
        self.registry.transition(record.experiment_id, ExperimentState.APPROVED,
                                 expected_revision=0, reason="approved")
        self.registry.transition(record.experiment_id, ExperimentState.RUNNING,
                                 expected_revision=1, reason="operator grant",
                                 operator_execution_grant=True)
        self.registry.transition(record.experiment_id, ExperimentState.COMPLETED,
                                 expected_revision=2, reason="run completed",
                                 evidence_sha256=digest("run evidence"))
        self.assertEqual(self.core.plan().items[0].action,
                         CoreAction.EVALUATION_REVIEW_REQUIRED)

    def test_evaluated_experiment_is_queued_for_promotion_review_only(self):
        record = self.registry.create(make_record())
        self.registry.transition(record.experiment_id, ExperimentState.APPROVED,
                                 expected_revision=0, reason="approved")
        self.registry.transition(record.experiment_id, ExperimentState.RUNNING,
                                 expected_revision=1, reason="operator grant",
                                 operator_execution_grant=True)
        self.registry.transition(record.experiment_id, ExperimentState.COMPLETED,
                                 expected_revision=2, reason="run completed",
                                 evidence_sha256=digest("run evidence"))
        self.registry.transition(record.experiment_id, ExperimentState.EVALUATED,
                                 expected_revision=3, reason="validation reviewed",
                                 evidence_sha256=digest("validation evidence"))
        self.assertEqual(self.core.plan().items[0].action,
                         CoreAction.PROMOTION_REVIEW_REQUIRED)

    def test_terminal_experiment_is_not_reopened(self):
        record = self.registry.create(make_record())
        self.registry.transition(record.experiment_id, ExperimentState.REJECTED,
                                 expected_revision=0, reason="operator rejected")
        self.assertEqual(self.core.plan().items[0].action, CoreAction.NO_ACTION_TERMINAL)

    def test_plan_is_deterministic_and_does_not_mutate_registry(self):
        first = self.registry.create(make_record(1))
        second = self.registry.create(make_record(2))
        before = (self.registry.get(first.experiment_id).revision,
                  self.registry.get(second.experiment_id).revision)
        plan_a, plan_b = self.core.plan(), self.core.plan()
        after = (self.registry.get(first.experiment_id).revision,
                 self.registry.get(second.experiment_id).revision)
        self.assertEqual(plan_a, plan_b)
        self.assertEqual(before, after)
        self.assertEqual(
            [item.experiment_id for item in plan_a.items],
            sorted([first.experiment_id, second.experiment_id]),
        )


    def test_pending_dataset_candidates_are_included_for_operator_review(self):
        class FakeCandidate:
            candidate_id = "candidate-1"
            status = DatasetCandidateStatus.PENDING
            revision = 3

        class FakeCandidateRegistry:
            def list(self, *, limit, offset, status):
                self.last_query = (limit, offset, status)
                return (FakeCandidate(),)

        candidate_registry = FakeCandidateRegistry()
        core = CoreOrchestrator(self.registry, candidate_registry=candidate_registry)
        plan = core.plan(limit=20, offset=2)
        self.assertEqual(len(plan.dataset_candidates), 1)
        item = plan.dataset_candidates[0]
        self.assertEqual(item.candidate_id, "candidate-1")
        self.assertEqual(item.status, DatasetCandidateStatus.PENDING)
        self.assertEqual(item.revision, 3)
        self.assertEqual(item.action, CoreAction.DATASET_CANDIDATE_APPROVAL_REQUIRED)
        self.assertEqual(candidate_registry.last_query,
                         (20, 2, DatasetCandidateStatus.PENDING))
        self.assertFalse(plan.execution_permitted)
        self.assertFalse(plan.state_mutation_permitted)
        self.assertIn((CoreAction.DATASET_CANDIDATE_APPROVAL_REQUIRED.value, 1),
                      plan.counts)

    def test_candidate_registry_type_is_checked(self):
        with self.assertRaisesRegex(TypeError, "core_candidate_registry_must_expose_list"):
            CoreOrchestrator(self.registry, candidate_registry=object())

    def test_invalid_registry_is_rejected(self):
        with self.assertRaises(TypeError):
            CoreOrchestrator(object())


if __name__ == "__main__":
    unittest.main()
