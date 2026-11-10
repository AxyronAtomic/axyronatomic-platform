from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

from evolution_engine.research import (
    ResearchRegistry, ResearchRightsError, ResearchRevisionConflictError,
    ResearchReview,
)


def sha(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class ResearchRegistryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.registry = ResearchRegistry(Path(self.temp.name) / "research.sqlite3")
        self.source_digest = sha("captured source bytes")
        self.review_digest = sha("human review evidence")

    def tearDown(self):
        self.temp.cleanup()

    def add(self, **overrides):
        values = {
            "task_id": "architecture-review-01",
            "title": "Attention architecture reference",
            "source_url": "https://example.org/paper",
            "publisher": "Example Research",
            "author": "A. Author",
            "excerpt": "The paper describes a causal attention mechanism.",
            "source_sha256": self.source_digest,
            "license_status": "open_license",
            "authorization_status": "authorized",
        }
        values.update(overrides)
        return self.registry.add_source(**values)

    def test_sources_are_pending_and_not_retrievable_by_default(self):
        record = self.add()
        self.assertEqual(record.review_status, ResearchReview.PENDING)
        self.assertEqual(self.registry.retrieve_approved(task_id=record.task_id), [])

    def test_approval_requires_explicit_operator_action(self):
        record = self.add()
        with self.assertRaises(PermissionError):
            self.registry.review(
                record.record_id, expected_revision=0, decision="approved",
                reason="reviewed", evidence_sha256=self.review_digest,
            )
        approved = self.registry.review(
            record.record_id, expected_revision=0, decision="approved",
            reason="rights and source reviewed", evidence_sha256=self.review_digest,
            operator_approval=True,
        )
        self.assertEqual(approved.review_status, ResearchReview.APPROVED)
        self.assertEqual(len(self.registry.retrieve_approved(task_id=record.task_id)), 1)

    def test_unknown_or_unapproved_rights_cannot_be_approved(self):
        record = self.add(license_status="unknown", authorization_status="pending")
        with self.assertRaises(ResearchRightsError):
            self.registry.review(
                record.record_id, expected_revision=0, decision="approved",
                reason="attempted approval", evidence_sha256=self.review_digest,
                operator_approval=True,
            )
        self.assertEqual(self.registry.get(record.record_id).review_status,
                         ResearchReview.PENDING)

    def test_restricted_material_cannot_be_approved_even_if_authorized(self):
        record = self.add(license_status="restricted")
        with self.assertRaises(ResearchRightsError):
            self.registry.review(
                record.record_id, expected_revision=0, decision="approved",
                reason="restricted source", evidence_sha256=self.review_digest,
                operator_approval=True,
            )

    def test_revision_conflicts_are_rejected(self):
        record = self.add()
        self.registry.review(
            record.record_id, expected_revision=0, decision="rejected",
            reason="not relevant", evidence_sha256=self.review_digest,
            operator_approval=True,
        )
        with self.assertRaises(ResearchRevisionConflictError):
            self.registry.review(
                record.record_id, expected_revision=0, decision="approved",
                reason="stale approval", evidence_sha256=self.review_digest,
                operator_approval=True,
            )

    def test_rejected_sources_are_never_retrieved(self):
        record = self.add()
        self.registry.review(
            record.record_id, expected_revision=0, decision="rejected",
            reason="insufficient source quality", evidence_sha256=self.review_digest,
            operator_approval=True,
        )
        self.assertEqual(self.registry.retrieve_approved(task_id=record.task_id), [])

    def test_non_https_and_credential_urls_are_rejected(self):
        for url in ("http://example.org/paper", "https://user:pass@example.org/paper",
                    "file:///etc/passwd", "https://example.org/paper#fragment"):
            with self.subTest(url=url):
                with self.assertRaises(ValueError):
                    self.add(source_url=url)

    def test_history_and_excerpt_digest_are_preserved(self):
        record = self.add()
        self.registry.review(
            record.record_id, expected_revision=0, decision="approved",
            reason="verified", evidence_sha256=self.review_digest,
            operator_approval=True,
        )
        history = self.registry.history(record.record_id)
        self.assertEqual([event["to_status"] for event in history],
                         ["pending", "approved"])
        self.assertEqual(record.excerpt_sha256, sha(record.excerpt))


if __name__ == "__main__":
    unittest.main()
