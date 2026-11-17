from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.config import sha256_text, stable_json
from atomic_native.source_registry import source_registry_report, verify_source_registry


def _snapshot(directory):
    snapshot_dir = os.path.join(directory, "snapshots")
    os.makedirs(snapshot_dir, exist_ok=True)
    snapshot_path = os.path.join(snapshot_dir, "approved-source.jsonl")
    with open(snapshot_path, "wb") as handle:
        handle.write(b"approved source snapshot fixture\\n")
    with open(snapshot_path, "rb") as handle:
        return hashlib.sha256(handle.read()).hexdigest()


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
        manifest = build_manifest(docs, seed=11)
        snapshot_digest = _snapshot(directory)
        for split_name in ("train", "validation", "test"):
            for row in manifest[split_name]:
                row.update({
                    "source_id": "approved-python-docs",
                    "domain": "software_engineering",
                    "source_version": "v1",
                    "snapshot_sha256": snapshot_digest,
                })
        manifest["manifest_sha256"] = sha256_text(stable_json({
            key: value for key, value in manifest.items() if key != "manifest_sha256"
        }))
        save_manifest(manifest, path)
        return path

    def _registry(self, directory, *, status="APPROVED", training=True, commercial=True,
                  authorization="record:owner-approval-2026", license_name="PSF-2.0",
                  copyleft_review=None):
        value = {
            "format": "axyron-domain-corpus-source-registry-v1",
            "status": "APPROVED_SOURCES_PRESENT",
            "sources": [{
                "id": "approved-python-docs", "status": status,
                "name": "Approved Python documentation examples",
                "domain": "software_engineering",
                "provenance": "Pinned CPython revision and per-file notices",
                "source_url": "https://example.org/python-docs",
                "license_evidence_url": "https://example.org/python-license",
                "license": license_name, "training_use_allowed": training,
                "commercial_use_allowed": commercial, "rights_review_status": "CLEARED",
                "authorization_reference": authorization,
                "attribution_requirements": "Preserve PSF notices",
                "redistribution_restrictions": "NONE",
                "snapshot_sha256": _snapshot(directory),
                "snapshot_path": "snapshots/approved-source.jsonl",
                "source_version": "v1",
                "captured_at": "2026-11-13",
                "reviewed_by": "owner",
                "approval_evidence": "record:owner-approval-2026",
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

    def test_noncommercial_license_cannot_be_auto_approved(self):
        with tempfile.TemporaryDirectory() as directory:
            license_name = "CC-BY-NC-4.0"
            manifest = self._manifest(directory, license_name=license_name)
            registry = self._registry(directory, license_name=license_name)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn(
                "approved_source_approved-python-docs_noncommercial_conditions_require_review",
                report["blockers"],
            )

    def test_sharealike_license_requires_redistribution_review(self):
        with tempfile.TemporaryDirectory() as directory:
            license_name = "CC-BY-SA-4.0"
            manifest = self._manifest(directory, license_name=license_name)
            registry = self._registry(directory, license_name=license_name)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn(
                "approved_source_approved-python-docs_sharealike_conditions_require_review",
                report["blockers"],
            )

    def test_attribution_license_requires_attribution_requirements(self):
        with tempfile.TemporaryDirectory() as directory:
            license_name = "CC-BY-4.0"
            manifest = self._manifest(directory, license_name=license_name)
            registry = self._registry(directory, license_name=license_name)
            value = json.load(open(registry, encoding="utf-8"))
            value["sources"][0]["attribution_requirements"] = "NONE"
            with open(registry, "w", encoding="utf-8") as handle:
                json.dump(value, handle)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn(
                "approved_source_approved-python-docs_attribution_requirements_missing",
                report["blockers"],
            )

    def test_malformed_spdx_expression_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            license_name = "MIT OR"
            manifest = self._manifest(directory, license_name=license_name)
            registry = self._registry(directory, license_name=license_name)
            report = verify_source_registry(manifest, registry)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertIn("approved_source_approved-python-docs_license_expression_invalid",
                          report["blockers"])

    def test_report_lists_pending_and_excluded_sources(self):
        report = source_registry_report(
            os.path.join(ROOT, "data", "domain", "sources.registry.json")
        )
        self.assertGreaterEqual(report["counts"]["approved"], 2)
        self.assertGreater(report["counts"]["pending"], 0)
        self.assertGreater(report["counts"]["excluded"], 0)
        self.assertIn("cybersecurity_defensive", report["domain_distribution"])


if __name__ == "__main__":
    unittest.main()
