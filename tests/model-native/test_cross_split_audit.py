import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.compact_manifest import ingest_jsonl_compact
from atomic_native.corpus import CorpusDocument
from atomic_native.data_pipeline import DataPipelineConfig
from atomic_native.cross_split_audit import (
    audit_compact_manifest_near_duplicates,
    audit_cross_split_near_duplicates,
)


def document(identifier, text):
    return CorpusDocument(
        id=identifier, text=text, source="fixture-source",
        license="CC-BY-4.0", provenance="fixture://source",
        authorization="record:fixture-permission",
    )


def compact_row(index):
    return {
        "id": f"compact-{index}",
        "text": f"Compact manifest document {index} has distinct words for streaming verification. " * 2,
        "source": "fixture-source",
        "license": "CC-BY-4.0",
        "provenance": "fixture://compact",
        "authorization": "record:fixture-permission",
    }


class CrossSplitAuditTests(unittest.TestCase):
    def config(self, **overrides):
        values = {
            "min_chars": 1,
            "near_dup_shingle_size": 3,
            "near_dup_jaccard_threshold": 0.5,
            "max_near_dup_candidates": 20,
        }
        values.update(overrides)
        return DataPipelineConfig(**values)

    def test_reports_near_duplicate_across_train_and_validation(self):
        base = "alpha beta gamma delta epsilon zeta eta theta"
        changed = "alpha beta gamma delta epsilon zeta eta theta additional"
        result = audit_cross_split_near_duplicates(
            {"train": [document("train-1", base)],
             "validation": [document("validation-1", changed)]},
            self.config(),
        )
        self.assertEqual(len(result["findings"]), 1)
        finding = result["findings"][0]
        self.assertEqual(finding["left_split"], "train")
        self.assertEqual(finding["right_split"], "validation")
        self.assertEqual(finding["left_id"], "train-1")
        self.assertEqual(finding["right_id"], "validation-1")
        self.assertFalse(result["complete"])

    def test_does_not_report_matches_within_same_split(self):
        text = "alpha beta gamma delta epsilon zeta eta theta"
        result = audit_cross_split_near_duplicates(
            {"train": [document("a", text), document("b", text)]},
            self.config(),
        )
        self.assertEqual(result["findings"], [])

    def test_caps_findings_without_mutating_documents(self):
        text = "alpha beta gamma delta epsilon zeta eta theta"
        docs = [document(f"doc-{i}", text + f" {i}") for i in range(5)]
        result = audit_cross_split_near_duplicates(
            {"train": docs[:1], "validation": docs[1:]},
            self.config(), max_findings=1,
        )
        self.assertEqual(len(result["findings"]), 1)
        self.assertTrue(result["findings_truncated"])
        self.assertEqual(docs[0].id, "doc-0")

    def test_global_candidate_store_is_bounded(self):
        text = "alpha beta gamma delta epsilon zeta eta theta"
        train = [document(f"train-{i}", text + f" variation {i}") for i in range(8)]
        result = audit_cross_split_near_duplicates(
            {"train": train, "validation": [document("validation-1", text)]},
            self.config(), max_total_candidates=2,
        )
        self.assertEqual(result["candidate_memory_limit"], 2)
        self.assertLessEqual(result["peak_retained_candidates"], 2)
        self.assertEqual(result["documents_seen"], 9)

    def test_audits_verified_compact_manifest_as_stream(self):
        with tempfile.TemporaryDirectory() as directory:
            source = os.path.join(directory, "source.jsonl")
            with open(source, "w", encoding="utf-8") as handle:
                for index in range(80):
                    handle.write(json.dumps(compact_row(index)) + "\n")
            output = os.path.join(directory, "compact")
            ingested = ingest_jsonl_compact(source, output, seed=5)
            result = audit_compact_manifest_near_duplicates(
                ingested["manifest_path"], self.config(), max_total_candidates=12,
            )
        self.assertTrue(result["source_manifest_verified"])
        self.assertEqual(result["source_manifest_sha256"], ingested["manifest_sha256"])
        self.assertEqual(result["documents_seen"], 80)
        self.assertLessEqual(result["peak_retained_candidates"], 12)
        self.assertFalse(result["complete"])

    def test_rejects_unknown_split_and_invalid_limits(self):
        with self.assertRaisesRegex(ValueError, "invalid_split_mapping"):
            audit_cross_split_near_duplicates({"holdout": []}, self.config())
        with self.assertRaisesRegex(ValueError, "max_findings_must_be_positive_integer"):
            audit_cross_split_near_duplicates({}, self.config(), max_findings=0)
        with self.assertRaisesRegex(ValueError, "max_total_candidates_must_be_positive_integer"):
            audit_cross_split_near_duplicates({}, self.config(), max_total_candidates=0)


if __name__ == "__main__":
    unittest.main()
