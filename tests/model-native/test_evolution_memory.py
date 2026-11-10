from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import tempfile
import unittest
from pathlib import Path

from evolution_engine.memory import (
    MemoryNotFoundError,
    MemoryRevisionConflictError,
    MemoryStatus,
    MemoryStore,
)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class MemoryStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = MemoryStore(Path(self.temp.name) / "memory.sqlite3")
        self.evidence = digest("evidence-v1")

    def tearDown(self):
        self.temp.cleanup()

    def add_pending(self, *, expires_at=None):
        return self.store.add(
            kind="lesson",
            title="Validation loss regression",
            content="A larger context caused validation loss regression.",
            source_type="experiment",
            source_ref="experiment:run-001",
            experiment_id=digest("experiment-001"),
            evidence_sha256=self.evidence,
            expires_at=expires_at,
        )

    def test_new_memory_is_pending_and_never_retrieved_implicitly(self):
        entry = self.add_pending()
        self.assertEqual(entry.status, MemoryStatus.PENDING)
        self.assertEqual(self.store.retrieve("validation loss"), [])

    def test_approval_requires_explicit_operator_flag_and_evidence(self):
        entry = self.add_pending()
        with self.assertRaises(PermissionError):
            self.store.approve(
                entry.memory_id, expected_revision=0, reason="reviewed",
                evidence_sha256=self.evidence,
            )
        approved = self.store.approve(
            entry.memory_id, expected_revision=0, reason="human reviewed",
            evidence_sha256=self.evidence, operator_approval=True,
        )
        self.assertEqual(approved.status, MemoryStatus.APPROVED)
        self.assertEqual(approved.revision, 1)
        self.assertEqual(len(self.store.retrieve("validation loss")), 1)

    def test_revision_conflict_is_rejected(self):
        entry = self.add_pending()
        self.store.approve(
            entry.memory_id, expected_revision=0, reason="approved",
            evidence_sha256=self.evidence, operator_approval=True,
        )
        with self.assertRaises(MemoryRevisionConflictError):
            self.store.revoke(
                entry.memory_id, expected_revision=0, reason="stale revoke",
                evidence_sha256=self.evidence, operator_approval=True,
            )

    def test_revoked_memory_is_not_retrieved(self):
        entry = self.add_pending()
        revoked = self.store.revoke(
            entry.memory_id, expected_revision=0, reason="not reliable",
            evidence_sha256=self.evidence, operator_approval=True,
        )
        self.assertEqual(revoked.status, MemoryStatus.REVOKED)
        self.assertEqual(self.store.retrieve("validation loss"), [])

    def test_retrieval_is_scoped_and_deterministic(self):
        first = self.add_pending()
        second = self.add_pending()
        for item in (first, second):
            self.store.approve(
                item.memory_id, expected_revision=0, reason="reviewed",
                evidence_sha256=self.evidence, operator_approval=True,
            )
        result = self.store.retrieve(
            "validation loss", limit=1, experiment_id=digest("experiment-001")
        )
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].experiment_id, digest("experiment-001"))

    def test_expired_entries_are_not_retrieved_and_purge_requires_approval(self):
        expiry = datetime.now(timezone.utc) + timedelta(minutes=1)
        entry = self.add_pending(expires_at=expiry.isoformat())
        self.store.approve(
            entry.memory_id, expected_revision=0, reason="temporary approved lesson",
            evidence_sha256=self.evidence, operator_approval=True,
        )
        future = expiry + timedelta(seconds=1)
        self.assertEqual(self.store.retrieve("validation loss", now=future), [])
        with self.assertRaises(PermissionError):
            self.store.purge_expired(now=future)
        self.assertEqual(self.store.purge_expired(
            now=future, operator_approval=True, reason="retention elapsed"
        ), 1)
        with self.assertRaises(MemoryNotFoundError):
            self.store.get(entry.memory_id)
        self.assertEqual(len(self.store.history(entry.memory_id)), 2)

    def test_invalid_evidence_digest_is_rejected(self):
        with self.assertRaises(ValueError):
            self.store.add(
                kind="lesson", title="x", content="y", source_type="test",
                source_ref="test:1", experiment_id=digest("exp"),
                evidence_sha256="not-a-digest",
            )

    def test_memory_payload_is_immutable(self):
        entry = self.add_pending()
        import sqlite3
        with sqlite3.connect(self.store.database_path) as db:
            with self.assertRaises(sqlite3.IntegrityError):
                db.execute(
                    "UPDATE memory_items SET content='tampered' WHERE memory_id=?",
                    (entry.memory_id,),
                )


if __name__ == "__main__":
    unittest.main()
