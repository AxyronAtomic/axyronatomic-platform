import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path

from evolution_engine.experiment import ExperimentRecord, ExperimentSpec, ExperimentState
from evolution_engine.registry import (
    ExperimentAlreadyExistsError,
    ExperimentNotFoundError,
    ExperimentRegistry,
    ExperimentRevisionConflictError,
)


class ExperimentRegistryTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.database = Path(self.temp_dir.name) / "experiments.sqlite3"
        self.registry = ExperimentRegistry(self.database)
        self.record = ExperimentRecord(
            ExperimentSpec(
                source_commit="a" * 40,
                config={"architecture": {"layers": [2, 4]}, "context_length": 128},
                seed=19,
                corpus_sha256="b" * 64,
                tokenizer_sha256="c" * 64,
            )
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_create_get_and_duplicate_is_rejected_without_overwrite(self):
        created = self.registry.create(self.record)
        self.assertEqual(self.registry.get(created.experiment_id), self.record)
        with self.assertRaises(ExperimentAlreadyExistsError):
            self.registry.create(self.record)
        self.assertEqual(self.registry.get(created.experiment_id), self.record)

    def test_state_and_append_only_history_survive_reopening(self):
        created = self.registry.create(self.record)
        approved = self.registry.transition(
            created.experiment_id, ExperimentState.APPROVED,
            expected_revision=0, reason="operator reviewed proposal",
        )
        running = self.registry.transition(
            created.experiment_id, ExperimentState.RUNNING,
            expected_revision=1, reason="operator authorized this run",
            operator_execution_grant=True,
        )
        reopened = ExperimentRegistry(self.database)
        self.assertEqual(reopened.get(created.experiment_id), running)
        events = reopened.history(created.experiment_id)
        self.assertEqual([event.revision for event in events], [0, 1, 2])
        self.assertEqual([event.to_state for event in events], [
            "proposed", "approved", "running"
        ])
        self.assertTrue(events[2].operator_execution_grant)

    def test_compare_and_swap_rejects_stale_revision(self):
        created = self.registry.create(self.record)
        self.registry.transition(
            created.experiment_id, ExperimentState.APPROVED,
            expected_revision=0, reason="approved",
        )
        with self.assertRaises(ExperimentRevisionConflictError):
            self.registry.transition(
                created.experiment_id, ExperimentState.CANCELLED,
                expected_revision=0, reason="stale cancellation",
            )
        self.assertEqual(self.registry.get(created.experiment_id).state, ExperimentState.APPROVED)

    def test_running_still_requires_explicit_execution_grant(self):
        created = self.registry.create(self.record)
        self.registry.transition(
            created.experiment_id, ExperimentState.APPROVED,
            expected_revision=0, reason="approved",
        )
        with self.assertRaises(PermissionError):
            self.registry.transition(
                created.experiment_id, ExperimentState.RUNNING,
                expected_revision=1, reason="attempt without grant",
            )
        self.assertEqual(self.registry.get(created.experiment_id).state, ExperimentState.APPROVED)

    def test_completion_and_evaluation_require_evidence_and_are_persisted(self):
        created = self.registry.create(self.record)
        approved = self.registry.transition(
            created.experiment_id, ExperimentState.APPROVED,
            expected_revision=0, reason="approved",
        )
        running = self.registry.transition(
            created.experiment_id, ExperimentState.RUNNING,
            expected_revision=approved.revision, reason="authorized",
            operator_execution_grant=True,
        )
        with self.assertRaises(ValueError):
            self.registry.transition(
                created.experiment_id, ExperimentState.COMPLETED,
                expected_revision=running.revision, reason="missing evidence",
            )
        completed = self.registry.transition(
            created.experiment_id, ExperimentState.COMPLETED,
            expected_revision=running.revision, reason="checkpoint digest verified",
            evidence_sha256="d" * 64,
        )
        evaluated = self.registry.transition(
            created.experiment_id, ExperimentState.EVALUATED,
            expected_revision=completed.revision, reason="validation report verified",
            evidence_sha256="e" * 64,
        )
        self.assertEqual(evaluated.evidence_sha256, ("d" * 64, "e" * 64))

    def test_list_filters_and_paginates(self):
        first = self.registry.create(self.record)
        second_spec = ExperimentSpec(
            source_commit="f" * 40, config={"context_length": 256},
            seed=20, corpus_sha256="1" * 64, tokenizer_sha256="2" * 64,
        )
        second = self.registry.create(ExperimentRecord(second_spec))
        self.registry.transition(
            first.experiment_id, ExperimentState.REJECTED,
            expected_revision=0, reason="not selected",
        )
        self.assertEqual(len(self.registry.list(limit=1)), 1)
        self.assertEqual(
            [item.experiment_id for item in self.registry.list(state=ExperimentState.PROPOSED)],
            [second.experiment_id],
        )
        self.assertEqual(
            [item.experiment_id for item in self.registry.list(offset=1)],
            [second.experiment_id],
        )

    def test_event_history_is_database_enforced_append_only(self):
        created = self.registry.create(self.record)
        with sqlite3.connect(self.database) as connection:
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append_only"):
                connection.execute(
                    "UPDATE experiment_events SET reason = 'rewritten' WHERE experiment_id = ?",
                    (created.experiment_id,),
                )
            with self.assertRaisesRegex(sqlite3.IntegrityError, "append_only"):
                connection.execute(
                    "DELETE FROM experiment_events WHERE experiment_id = ?",
                    (created.experiment_id,),
                )
        self.assertEqual(self.registry.history(created.experiment_id)[0].reason, "experiment_created")

    def test_memory_database_is_rejected_because_registry_must_survive_connections(self):
        with self.assertRaisesRegex(ValueError, "file_backed"):
            ExperimentRegistry(":memory:")

    def test_missing_records_and_invalid_pagination_are_rejected(self):
        with self.assertRaises(ExperimentNotFoundError):
            self.registry.get("0" * 64)
        with self.assertRaises(ValueError):
            self.registry.list(limit=0)
        with self.assertRaises(ValueError):
            self.registry.list(offset=-1)

    def test_concurrent_duplicate_creation_has_one_winner(self):
        barrier = threading.Barrier(2)
        outcomes = []
        outcome_lock = threading.Lock()

        def attempt():
            registry = ExperimentRegistry(self.database)
            barrier.wait()
            try:
                registry.create(self.record)
                result = "created"
            except ExperimentAlreadyExistsError:
                result = "duplicate"
            with outcome_lock:
                outcomes.append(result)

        threads = [threading.Thread(target=attempt) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=10)
        self.assertEqual(sorted(outcomes), ["created", "duplicate"])


if __name__ == "__main__":
    unittest.main()
