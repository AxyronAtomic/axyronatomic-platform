from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.source_registry import verify_source_registry


class SourceRegistryGateTests(unittest.TestCase):
    def _manifest(self, directory, source="approved-python-docs", license_name="PSF-2.0",
                  authorization="record:owner-approval-2026"):
        docs = [
            CorpusDocument(
                id=f"record-{index}", text=f"Distinct approved training example {index}.",
                source=source, license=license_name, provenance=f"pinned-file-{index}",
                authorization=authorization,
            )
            for index in range(12)
        ]
        path = os.path.join(directory, "manifest.json")
        save_manifest(build_manifest(docs, seed=11), path)
        return path

    def _registry(self, directory, *, status="APPROVED", training=True, commercial=True,
                  authorization="record:owner-approval-2026", license_name="PSF-2.0",
                  copyleft_review=None):
        value = {
            "format": "axyron-domain-corpus-source-registry-v1",
            "status": "APPROVED_SOURCES_PRESENT",
            "sources": [{
                "id": "approved-python-docs", "status": status,
                "source_url": "https://example.org/python-docs",
                "license_evidence_url": "https://example.org/python-license",
                "license": license_name, "training_use_allowed": training,
                "commercial_use_allowed": commercial, "rights_review_status": "CLEARED",
                "authorization_reference": authorization,
                **({"copyleft_review_status": copyleft_review} if copyleft_review else {}),
            }],
        }
        path = os.path.join(directory, "sources.registry.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(value, handle)
        return path

    def test_empty_registry_blocks_corpus(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = self._manifest(directory)
            registry = self._registry(directory, status="CANDIDATE_NOT_APPROVED")
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn("source_registry_has_no_approved_sources", report["blockers"])

    def test_exact_approved_source_license_and_authorization_pass(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = self._manifest(directory)
            registry = self._registry(directory)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "PASS")
            self.assertEqual(report["records_checked"], 12)

    def test_noncommercial_or_unapproved_training_rights_block(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = self._manifest(directory)
            registry = self._registry(directory, commercial=False)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn("approved_source_approved-python-docs_invalid_commercial_use_allowed",
                          report["blockers"])

    def test_gpl_or_later_variant_requires_copyleft_review(self):
        with tempfile.TemporaryDirectory() as directory:
            license_name = "GPL-3.0-or-later"
            manifest = self._manifest(directory, license_name=license_name)
            registry = self._registry(directory, license_name=license_name)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn("approved_source_approved-python-docs_copyleft_review_not_cleared",
                          report["blockers"])

    def test_gpl_or_later_variant_passes_after_copyleft_review(self):
        with tempfile.TemporaryDirectory() as directory:
            license_name = "GPL-3.0-or-later"
            manifest = self._manifest(directory, license_name=license_name)
            registry = self._registry(directory, license_name=license_name,
                                      copyleft_review="CLEARED")
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "PASS")

    def test_manifest_authorization_must_match_registry_approval_reference(self):
        with tempfile.TemporaryDirectory() as directory:
            manifest = self._manifest(directory, authorization="record:other-owner-approval")
            registry = self._registry(directory)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertTrue(any("record_authorization_reference_mismatch" in item
                                for item in report["blockers"]))


if __name__ == "__main__":
    unittest.main()
