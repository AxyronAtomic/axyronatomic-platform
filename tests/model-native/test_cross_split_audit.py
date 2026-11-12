import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.corpus import CorpusDocument
from atomic_native.data_pipeline import DataPipelineConfig
from atomic_native.cross_split_audit import audit_cross_split_near_duplicates


def document(identifier, text):
    return CorpusDocument(
        id=identifier, text=text, source="fixture-source",
        license="CC-BY-4.0", provenance="fixture://source",
        authorization="record:fixture-permission",
    )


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

    def test_rejects_unknown_split_and_invalid_finding_limit(self):
        with self.assertRaisesRegex(ValueError, "invalid_split_mapping"):
            audit_cross_split_near_duplicates({"holdout": []}, self.config())
        with self.assertRaisesRegex(ValueError, "max_findings_must_be_positive_integer"):
            audit_cross_split_near_duplicates({}, self.config(), max_findings=0)


if __name__ == "__main__":
    unittest.main()
