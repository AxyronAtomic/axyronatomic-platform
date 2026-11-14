from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.compact_manifest import ingest_jsonl_compact
from atomic_native.dataset_cli import corpus_report
from atomic_native.corpus_cli import _iter_file_rows
from pathlib import Path


class CorpusReportTests(unittest.TestCase):
    def test_report_counts_domains_and_excludes_test_from_training(self):
        with tempfile.TemporaryDirectory() as td:
            jsonl = os.path.join(td, "corpus.jsonl")
            with open(jsonl, "w", encoding="utf-8") as handle:
                for index, domain in enumerate(("software_engineering", "cybersecurity_defensive") * 8):
                    handle.write(json.dumps({
                        "id": f"doc-{index}",
                        "text": f"Distinct authorized corpus document {index} for report tests.",
                        "source": "approved-source",
                        "license": "MIT",
                        "provenance": f"pinned-file-{index}",
                        "authorization": "record:owner-approval-2026",
                        "domain": domain,
                    }) + "\n")
            corpus_dir = os.path.join(td, "corpus")
            ingest_jsonl_compact(jsonl, corpus_dir, seed=4)
            report = corpus_report(os.path.join(corpus_dir, "manifest.json"))
            self.assertEqual(report["accepted_documents"], 16)
            self.assertGreater(report["per_split"]["test"], 0)
            self.assertEqual(report["training_documents"],
                             report["accepted_documents"] - report["per_split"]["test"])
            self.assertFalse(report["test_split_used_for_training"])
            self.assertEqual(report["domain_distribution"],
                             {"cybersecurity_defensive": 8, "software_engineering": 8})


    def test_owner_approved_candidate_snapshot_uses_registry_metadata(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "candidate.jsonl")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(json.dumps({
                    "id": "cisa-kev-CVE-2026-000001",
                    "text": "Defensive vulnerability advisory with mitigation guidance.",
                    "review_status": "CANDIDATE_HUMAN_REVIEW_REQUIRED",
                    "authorization": "untrusted-row-value",
                    "license": "untrusted-row-license",
                }) + "\n")
            entry = {
                "resolved_path": Path(path), "source_id": "cisa-kev",
                "role": "training", "domain": "cybersecurity_defensive",
                "authorization": "owner-decision:phase6:2026-11-13:cisa-kev:APPROVE", "source": "CISA KEV",
                "license": "CC0-1.0", "source_version": "2026.11.10",
                "snapshot_sha256": "a" * 64,
            }
            rows = list(_iter_file_rows(entry))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["authorization"], "owner-decision:phase6:2026-11-13:cisa-kev:APPROVE")
            self.assertEqual(rows[0]["license"], "CC0-1.0")
            self.assertEqual(rows[0]["source_id"], "cisa-kev")

    def test_gsm8k_math_markup_is_not_misclassified_as_phone_number(self):
        from atomic_native.corpus_cli import _contains_sensitive

        text = "Spent $<<6000-600-150-1200-2000=2050>>2050 on gifts."
        self.assertIsNone(_contains_sensitive(text))

    def test_real_phone_number_is_still_detected(self):
        from atomic_native.corpus_cli import _contains_sensitive

        self.assertEqual(_contains_sensitive("Call the office at 212-555-0198."), "personal_data")

    def test_email_is_still_detected(self):
        from atomic_native.corpus_cli import _contains_sensitive

        self.assertEqual(_contains_sensitive("Contact security@example.org."), "personal_data")

    def test_candidate_status_is_rejected_outside_approved_source_role(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "candidate.jsonl")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write(json.dumps({
                    "id": "cisa-kev-CVE-2026-000001",
                    "text": "Defensive vulnerability advisory with mitigation guidance.",
                    "review_status": "CANDIDATE_HUMAN_REVIEW_REQUIRED",
                }) + "\n")
            entry = {
                "resolved_path": Path(path), "source_id": "unapproved-source",
                "role": "training", "domain": "cybersecurity_defensive",
                "authorization": "owner-approved-record", "source": "Fixture",
                "license": "CC0-1.0", "source_version": "v1",
                "snapshot_sha256": "b" * 64,
            }
            with self.assertRaisesRegex(ValueError, "corpus_row_not_approved"):
                list(_iter_file_rows(entry))


if __name__ == "__main__":
    unittest.main()
