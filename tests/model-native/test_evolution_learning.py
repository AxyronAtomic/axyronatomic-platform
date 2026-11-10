from __future__ import annotations

import hashlib
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from evolution_engine.learning import (
    LearningEngine, LearningError, LearningRevisionConflictError,
    LearningSourceError, LearningStatus,
)
from evolution_engine.memory import MemoryStatus, MemoryStore
from evolution_engine.research import ResearchRegistry, ResearchReview


def sha(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class LearningEngineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        self.memory = MemoryStore(root / "memory.sqlite3")
        self.research = ResearchRegistry(root / "research.sqlite3")
        self.engine = LearningEngine(root / "learning.sqlite3",
                                     memory_store=self.memory,
                                     research_registry=self.research)
        self.evidence = sha("operator evidence")

    def tearDown(self):
        self.temp.cleanup()

    def approved_memory(self):
        item = self.memory.add(
            kind="lesson", title="Stable lesson", content="Use deterministic validation.",
            source_type="experiment", source_ref="run-1",
            experiment_id=sha("experiment"), evidence_sha256=sha("memory evidence"),
        )
        return self.memory.approve(item.memory_id, expected_revision=0,
                                   reason="reviewed", evidence_sha256=self.evidence,
                                   operator_approval=True)

    def approved_research(self):
        item = self.research.add_source(
            task_id="task-1", title="Open source", source_url="https://example.org/source",
            publisher="Publisher", author="Author", excerpt="Evidence excerpt",
            source_sha256=sha("source"), license_status="open_license",
            authorization_status="authorized",
        )
        return self.research.review(
            item.record_id, expected_revision=0, decision="approved",
            reason="rights checked", evidence_sha256=self.evidence,
            operator_approval=True,
        )

    def test_pending_by_default_with_approved_sources(self):
        memory = self.approved_memory()
        research = self.approved_research()
        proposal = self.engine.create_proposal(
            task_id="task-1", objective="Improve consistency",
            rationale="Combine approved evidence only.",
            memory_ids=(memory.memory_id,), research_ids=(research.record_id,),
        )
        self.assertEqual(proposal.status, LearningStatus.PENDING)
        self.assertEqual(proposal.revision, 0)
        self.assertEqual(len(self.engine.history(proposal.proposal_id)), 1)

    def test_pending_memory_is_rejected_as_source(self):
        item = self.memory.add(
            kind="observation", title="Pending", content="Not reviewed",
            source_type="experiment", source_ref="run-2",
            experiment_id=sha("experiment"), evidence_sha256=sha("memory evidence"),
        )
        with self.assertRaises(LearningSourceError):
            self.engine.create_proposal(task_id="task", objective="Objective",
                rationale="Rationale", memory_ids=(item.memory_id,))

    def test_research_without_rights_clearance_is_rejected(self):
        item = self.research.add_source(
            task_id="task", title="Unknown rights", source_url="https://example.org/x",
            publisher="Publisher", author="Author", excerpt="Excerpt",
            source_sha256=sha("source"),
        )
        with self.assertRaises(LearningSourceError):
            self.engine.create_proposal(task_id="task", objective="Objective",
                rationale="Rationale", research_ids=(item.record_id,))

    def test_review_requires_explicit_operator_approval(self):
        memory = self.approved_memory()
        proposal = self.engine.create_proposal(task_id="task", objective="Objective",
            rationale="Rationale", memory_ids=(memory.memory_id,))
        with self.assertRaises(PermissionError):
            self.engine.review(proposal.proposal_id, expected_revision=0,
                decision="approved", reason="review", evidence_sha256=self.evidence)

    def test_approval_and_revocation_are_revision_checked(self):
        memory = self.approved_memory()
        proposal = self.engine.create_proposal(task_id="task", objective="Objective",
            rationale="Rationale", memory_ids=(memory.memory_id,))
        approved = self.engine.review(proposal.proposal_id, expected_revision=0,
            decision="approved", reason="approved by operator",
            evidence_sha256=self.evidence, operator_approval=True)
        self.assertEqual(approved.status, LearningStatus.APPROVED)
        with self.assertRaises(LearningRevisionConflictError):
            self.engine.review(proposal.proposal_id, expected_revision=0,
                decision="revoked", reason="stale", evidence_sha256=self.evidence,
                operator_approval=True)
        revoked = self.engine.review(proposal.proposal_id, expected_revision=1,
            decision="revoked", reason="withdrawn", evidence_sha256=self.evidence,
            operator_approval=True)
        self.assertEqual(revoked.status, LearningStatus.REVOKED)

    def test_source_revocation_after_proposal_blocks_learning_approval(self):
        memory = self.approved_memory()
        proposal = self.engine.create_proposal(
            task_id="task", objective="Objective", rationale="Rationale",
            memory_ids=(memory.memory_id,),
        )
        self.memory.revoke(
            memory.memory_id, expected_revision=1, reason="source withdrawn",
            evidence_sha256=self.evidence, operator_approval=True,
        )
        with self.assertRaises(LearningSourceError):
            self.engine.review(
                proposal.proposal_id, expected_revision=0, decision="approved",
                reason="must fail closed", evidence_sha256=self.evidence,
                operator_approval=True,
            )
        self.assertEqual(self.engine.get(proposal.proposal_id).status,
                         LearningStatus.PENDING)

    def test_duplicate_proposal_is_not_overwritten(self):
        memory = self.approved_memory()
        args = dict(task_id="task", objective="Objective", rationale="Rationale",
                    memory_ids=(memory.memory_id,))
        first = self.engine.create_proposal(**args)
        with self.assertRaises(LearningError):
            self.engine.create_proposal(**args)
        self.assertEqual(self.engine.get(first.proposal_id).revision, 0)

    def test_expired_memory_is_rejected(self):
        expired = self.memory.add(
            kind="lesson", title="Expired", content="Expired content",
            source_type="experiment", source_ref="run-expired",
            experiment_id=sha("experiment"), evidence_sha256=sha("memory evidence"),
            expires_at=(datetime.now(timezone.utc)-timedelta(days=1)).isoformat(),
        )
        self.memory.approve(expired.memory_id, expected_revision=0, reason="reviewed",
                            evidence_sha256=self.evidence, operator_approval=True)
        with self.assertRaises(LearningSourceError):
            self.engine.create_proposal(task_id="task", objective="Objective",
                rationale="Rationale", memory_ids=(expired.memory_id,))


if __name__ == "__main__":
    unittest.main()
