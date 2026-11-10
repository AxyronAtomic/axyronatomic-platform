import unittest

from evolution_engine.experiment import (
    ExperimentRecord,
    ExperimentSpec,
    ExperimentState,
    experiment_record_to_dict,
    transition_experiment,
)


class ExperimentContractTests(unittest.TestCase):
    def setUp(self):
        self.spec = ExperimentSpec(
            source_commit="a" * 40,
            config={"architecture": "transformer-decoder-only", "context_length": 128},
            seed=17,
            corpus_sha256="b" * 64,
            tokenizer_sha256="c" * 64,
        )
        self.record = ExperimentRecord(self.spec)

    def test_experiment_identity_is_deterministic_and_content_addressed(self):
        same = ExperimentSpec(
            source_commit="a" * 40,
            config={"context_length": 128, "architecture": "transformer-decoder-only"},
            seed=17,
            corpus_sha256="b" * 64,
            tokenizer_sha256="c" * 64,
        )
        self.assertEqual(self.spec.experiment_id(), same.experiment_id())
        changed = ExperimentSpec(
            source_commit="a" * 40,
            config={"architecture": "transformer-decoder-only", "context_length": 256},
            seed=17,
            corpus_sha256="b" * 64,
            tokenizer_sha256="c" * 64,
        )
        self.assertNotEqual(self.spec.experiment_id(), changed.experiment_id())

    def test_experiment_configuration_is_deeply_immutable(self):
        nested = {"architecture": {"layers": [2, 4]}}
        spec = ExperimentSpec(
            source_commit="a" * 40, config=nested, seed=3,
            corpus_sha256="b" * 64, tokenizer_sha256="c" * 64,
        )
        original_id = spec.experiment_id()
        nested["architecture"]["layers"].append(8)
        self.assertEqual(spec.experiment_id(), original_id)
        with self.assertRaises(TypeError):
            spec.config["new"] = "mutation"
        with self.assertRaises(TypeError):
            spec.config["architecture"]["layers"] = (1,)

    def test_training_and_selection_splits_are_strictly_separated(self):
        with self.assertRaisesRegex(ValueError, "training_must_use_train_split_only"):
            ExperimentSpec(
                source_commit="a" * 40, config={"x": 1}, seed=1,
                corpus_sha256="b" * 64, tokenizer_sha256="c" * 64,
                training_splits=("train", "test"),
            ).validate()
        with self.assertRaisesRegex(ValueError, "candidate_selection_must_use_validation_only"):
            ExperimentSpec(
                source_commit="a" * 40, config={"x": 1}, seed=1,
                corpus_sha256="b" * 64, tokenizer_sha256="c" * 64,
                selection_splits=("validation", "test"),
            ).validate()

    def test_invalid_lineage_hash_and_incomplete_source_commit_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "source_commit_must_be_full_git_sha"):
            ExperimentSpec(
                source_commit="abc", config={"x": 1}, seed=1,
                corpus_sha256="b" * 64, tokenizer_sha256="c" * 64,
            ).validate()
        with self.assertRaisesRegex(ValueError, "corpus_sha256_must_be_lowercase_sha256"):
            ExperimentSpec(
                source_commit="a" * 40, config={"x": 1}, seed=1,
                corpus_sha256="NOT-A-HASH", tokenizer_sha256="c" * 64,
            ).validate()

    def test_lifecycle_requires_approval_and_separate_execution_grant(self):
        approved = transition_experiment(
            self.record, ExperimentState.APPROVED, reason="operator approved proposal"
        )
        self.assertEqual(approved.revision, 1)
        with self.assertRaisesRegex(PermissionError, "explicit_operator_execution_grant_required"):
            transition_experiment(
                approved, ExperimentState.RUNNING, reason="start run"
            )
        running = transition_experiment(
            approved, ExperimentState.RUNNING, reason="operator granted this run",
            operator_execution_grant=True,
        )
        self.assertEqual(running.state, ExperimentState.RUNNING)
        self.assertEqual(running.revision, 2)
        self.assertEqual(self.record.state, ExperimentState.PROPOSED)

    def test_illegal_and_terminal_transitions_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "illegal_experiment_transition"):
            transition_experiment(
                self.record, ExperimentState.RUNNING, reason="bypass approval",
                operator_execution_grant=True,
            )
        rejected = transition_experiment(
            self.record, ExperimentState.REJECTED, reason="failed policy review"
        )
        with self.assertRaisesRegex(ValueError, "terminal_experiment_state_is_immutable"):
            transition_experiment(
                rejected, ExperimentState.APPROVED, reason="reopen"
            )

    def test_running_transition_rejects_blank_reason_and_wrong_grant_usage(self):
        approved = transition_experiment(
            self.record, ExperimentState.APPROVED, reason="approved"
        )
        with self.assertRaisesRegex(ValueError, "transition_reason_required"):
            transition_experiment(
                approved, ExperimentState.RUNNING, reason=" ",
                operator_execution_grant=True,
            )
        with self.assertRaisesRegex(ValueError, "execution_grant_only_valid_when_starting_run"):
            transition_experiment(
                approved, ExperimentState.CANCELLED, reason="cancelled",
                operator_execution_grant=True,
            )

    def test_completed_evaluated_and_promoted_states_require_evidence_hashes(self):
        approved = transition_experiment(
            self.record, ExperimentState.APPROVED, reason="approved"
        )
        running = transition_experiment(
            approved, ExperimentState.RUNNING, reason="authorized execution",
            operator_execution_grant=True,
        )
        with self.assertRaisesRegex(ValueError, "transition_evidence_sha256_must_be_lowercase_sha256"):
            transition_experiment(
                running, ExperimentState.COMPLETED, reason="training ended"
            )
        completed = transition_experiment(
            running, ExperimentState.COMPLETED, reason="checkpoint verified",
            evidence_sha256="d" * 64,
        )
        with self.assertRaisesRegex(ValueError, "transition_evidence_sha256_must_be_lowercase_sha256"):
            transition_experiment(
                completed, ExperimentState.EVALUATED, reason="evaluation claimed"
            )
        evaluated = transition_experiment(
            completed, ExperimentState.EVALUATED, reason="validation report verified",
            evidence_sha256="e" * 64,
        )
        promoted = transition_experiment(
            evaluated, ExperimentState.PROMOTED, reason="promotion report approved",
            evidence_sha256="f" * 64,
        )
        self.assertEqual(
            promoted.evidence_sha256, ("d" * 64, "e" * 64, "f" * 64)
        )

    def test_serialized_record_contains_identity_revision_and_decisions(self):
        approved = transition_experiment(
            self.record, ExperimentState.APPROVED, reason="review passed"
        )
        payload = experiment_record_to_dict(approved)
        self.assertEqual(payload["experiment_id"], self.spec.experiment_id())
        self.assertEqual(payload["state"], "approved")
        self.assertEqual(payload["revision"], 1)
        self.assertEqual(payload["decision_log"], ["review passed"])
        self.assertEqual(payload["evidence_sha256"], [])
        self.assertEqual(payload["spec"]["model_name"], "AXYRON ATOMIC — Autonomous Evolution Engine")


if __name__ == "__main__":
    unittest.main()
