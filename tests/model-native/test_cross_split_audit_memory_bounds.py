import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.corpus import CorpusDocument
from atomic_native.data_pipeline import DataPipelineConfig
from atomic_native.cross_split_audit import audit_cross_split_near_duplicates


def doc(identifier, text):
    return CorpusDocument(
        id=identifier, text=text, source="fixture-source",
        license="CC-BY-4.0", provenance="fixture://source",
        authorization="record:fixture-permission",
    )


class CrossSplitAuditMemoryBoundTests(unittest.TestCase):
    def config(self):
        return DataPipelineConfig(
            min_chars=1, near_dup_shingle_size=5,
            near_dup_jaccard_threshold=0.1, max_near_dup_candidates=8,
        )

    def test_long_documents_obey_per_document_and_global_shingle_budgets(self):
        long_text = "alpha beta gamma delta epsilon zeta eta theta " * 5000
        result = audit_cross_split_near_duplicates(
            {
                "train": [doc("train-1", long_text), doc("train-2", long_text + " extra")],
                "validation": [doc("validation-1", long_text + " changed")],
            },
            self.config(),
            max_total_candidates=10,
            max_shingles_per_document=64,
            max_total_shingles=96,
        )
        self.assertEqual(result["shingle_sample_method"], "deterministic_bottom_k_sha256")
        self.assertEqual(result["effective_shingles_per_document_limit"], 64)
        self.assertLessEqual(result["peak_retained_shingles"], 96)
        self.assertLessEqual(result["peak_retained_candidates"], 10)
        self.assertFalse(result["complete"])
        self.assertTrue(all(item["score_is_approximate"] for item in result["findings"]))

    def test_global_budget_can_lower_effective_per_document_sample(self):
        result = audit_cross_split_near_duplicates(
            {"train": [doc("one", "alpha beta gamma delta epsilon " * 100)]},
            self.config(),
            max_shingles_per_document=64,
            max_total_shingles=12,
        )
        self.assertEqual(result["effective_shingles_per_document_limit"], 12)
        self.assertLessEqual(result["peak_retained_shingles"], 12)

    def test_bottom_k_sampling_and_report_are_deterministic(self):
        text = "alpha beta gamma delta epsilon zeta eta theta " * 100
        args = (
            {"train": [doc("a", text)], "validation": [doc("b", text + " extra")]},
            self.config(),
        )
        first = audit_cross_split_near_duplicates(
            *args, max_shingles_per_document=32, max_total_shingles=32
        )
        second = audit_cross_split_near_duplicates(
            *args, max_shingles_per_document=32, max_total_shingles=32
        )
        self.assertEqual(first, second)

    def test_rejects_invalid_shingle_memory_limits(self):
        for name, value in (
            ("max_shingles_per_document", 0),
            ("max_shingles_per_document", True),
            ("max_total_shingles", 0),
            ("max_total_shingles", 1.5),
        ):
            with self.subTest(name=name, value=value):
                with self.assertRaisesRegex(ValueError, name + "_must_be_positive_integer"):
                    audit_cross_split_near_duplicates(
                        {}, self.config(), **{name: value}
                    )


if __name__ == "__main__":
    unittest.main()
