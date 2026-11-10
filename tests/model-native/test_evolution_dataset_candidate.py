from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from evolution_engine.dataset_candidate import (
    DatasetCandidateError, DatasetCandidateRegistry, DatasetCandidateRevisionConflictError,
    DatasetCandidateSourceError, DatasetCandidateStatus,
)
from evolution_engine.learning import LearningEngine, LearningStatus
from evolution_engine.memory import MemoryStore
from evolution_engine.research import ResearchRegistry


def sha(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class DatasetCandidateRegistryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.memory = MemoryStore(root / "memory.sqlite3")
        self.research = ResearchRegistry(root / "research.sqlite3")
        self.learning = LearningEngine(root / "learning.sqlite3",
            memory_store=self.memory, research_registry=self.research)
        self.registry = DatasetCandidateRegistry(root / "candidates.sqlite3",
            learning_engine=self.learning)
        self.evidence = sha("operator evidence")
        item = self.memory.add(kind="lesson", title="Lesson",
            content="A verified lesson.", source_type="experiment", source_ref="run-1",
            experiment_id=sha("experiment"), evidence_sha256=sha("memory evidence"))
        self.memory.approve(item.memory_id, expected_revision=0, reason="reviewed",
            evidence_sha256=self.evidence, operator_approval=True)
        proposal = self.learning.create_proposal(task_id="task-1",
            objective="Improve reliability", rationale="Use reviewed evidence.",
            memory_ids=(item.memory_id,))
        self.proposal = self.learning.review(proposal.proposal_id, expected_revision=0,
            decision="approved", reason="approved", evidence_sha256=self.evidence,
            operator_approval=True)

    def tearDown(self):
        self.temp.cleanup()

    def test_creates_pending_provenance_only_manifest(self):
        candidate = self.registry.create_from_learning(self.proposal.proposal_id)
        manifest = json.loads(candidate.manifest_json)
        self.assertEqual(candidate.status, DatasetCandidateStatus.PENDING)
        self.assertFalse(manifest["training_data_exported"])
        self.assertFalse(manifest["training_started"])
        self.assertEqual(manifest["sources"]["memory"][0]["id"],
                         self.proposal.memory_ids[0])

    def test_duplicate_candidate_is_not_overwritten(self):
        first = self.registry.create_from_learning(self.proposal.proposal_id)
        with self.assertRaises(DatasetCandidateError):
            self.registry.create_from_learning(self.proposal.proposal_id)
        self.assertEqual(self.registry.get(first.candidate_id).revision, 0)

    def test_operator_approval_and_revision_conflict(self):
        candidate = self.registry.create_from_learning(self.proposal.proposal_id)
        with self.assertRaises(PermissionError):
            self.registry.review(candidate.candidate_id, expected_revision=0,
                decision="approved", reason="approve", evidence_sha256=self.evidence)
        approved = self.registry.review(candidate.candidate_id, expected_revision=0,
            decision="approved", reason="operator approved", evidence_sha256=self.evidence,
            operator_approval=True)
        self.assertEqual(approved.status, DatasetCandidateStatus.APPROVED)
        with self.assertRaises(DatasetCandidateRevisionConflictError):
            self.registry.review(candidate.candidate_id, expected_revision=0,
                decision="revoked", reason="stale", evidence_sha256=self.evidence,
                operator_approval=True)

    def test_revoked_source_blocks_candidate_approval(self):
        candidate = self.registry.create_from_learning(self.proposal.proposal_id)
        self.memory.revoke(self.proposal.memory_ids[0], expected_revision=1,
            reason="withdrawn", evidence_sha256=self.evidence, operator_approval=True)
        with self.assertRaises(DatasetCandidateSourceError):
            self.registry.review(candidate.candidate_id, expected_revision=0,
                decision="approved", reason="must fail closed",
                evidence_sha256=self.evidence, operator_approval=True)
        self.assertEqual(self.registry.get(candidate.candidate_id).status,
                         DatasetCandidateStatus.PENDING)


    def test_list_is_stable_paginated_and_status_filterable(self):
        first = self.registry.create_from_learning(self.proposal.proposal_id)
        all_items = self.registry.list(limit=10)
        self.assertEqual([item.candidate_id for item in all_items],
                         [first.candidate_id])
        approved = self.registry.review(first.candidate_id, expected_revision=0,
            decision="approved", reason="approved", evidence_sha256=self.evidence,
            operator_approval=True)
        self.assertEqual(self.registry.list(status=DatasetCandidateStatus.APPROVED),
                         (approved,))
        self.assertEqual(self.registry.list(status=DatasetCandidateStatus.PENDING), ())
        self.assertEqual(self.registry.list(limit=1, offset=1), ())
        with self.assertRaises(ValueError):
            self.registry.list(limit=0)
        with self.assertRaises(ValueError):
            self.registry.list(offset=-1)

    def test_manifest_digest_and_event_history_are_stable(self):
        candidate = self.registry.create_from_learning(self.proposal.proposal_id)
        self.assertEqual(candidate.manifest_sha256,
            sha(candidate.manifest_json))
        self.assertEqual(len(self.registry.history(candidate.candidate_id)), 1)


if __name__ == "__main__":
    unittest.main()
