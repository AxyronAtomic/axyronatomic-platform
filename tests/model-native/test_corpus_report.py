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


if __name__ == "__main__":
    unittest.main()
