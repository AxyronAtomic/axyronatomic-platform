import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.evaluate import (
    compare_checkpoints,
    evaluate_splits,
    load_eval_suite,
    run_domain_suite,
    write_evaluation_report,
)
from atomic_native.inference import load_inference_checkpoint
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import train_native


TRAIN = ["software engineering training sample " * 8 for _ in range(4)]
VALIDATION = ["validation reasoning sample " * 8 for _ in range(3)]
TEST = ["held out cybersecurity sample " * 8 for _ in range(3)]


class NativeEvaluationTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.tokenizer = ByteBPETokenizer.train(TRAIN, vocab_size=300)
        self.config = AtomicModelConfig(vocab_size=len(self.tokenizer), context_length=8,
                                        n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=17)
        train_native(self.config, self.tokenizer, TRAIN, VALIDATION,
                     output_dir=self.td.name, steps=1, batch_size=2, eval_interval=1,
                     eval_batches=1, checkpoint_interval=1, device="cpu",
                     corpus_manifest_hash="evaluation-test")
        self.checkpoint = os.path.join(self.td.name, "checkpoint-last.pt")

    def tearDown(self):
        self.td.cleanup()

    def test_split_evaluation_is_reproducible_and_finite(self):
        model, _ = load_inference_checkpoint(self.checkpoint, self.tokenizer, device="cpu")
        first = evaluate_splits(model, self.tokenizer, {"train": TRAIN, "validation": VALIDATION, "test": TEST}, device="cpu")
        second = evaluate_splits(model, self.tokenizer, {"train": TRAIN, "validation": VALIDATION, "test": TEST}, device="cpu")
        self.assertEqual(set(first), {"train", "validation", "test"})
        for split in first:
            self.assertGreater(first[split]["loss"], 0.0)
            self.assertGreater(first[split]["perplexity"], 1.0)
            self.assertEqual(first[split], second[split])
        with self.assertRaisesRegex(ValueError, "evaluation_text_too_small"):
            evaluate_splits(model, self.tokenizer, {"tiny": ["x"]}, device="cpu")

    def test_domain_suite_report_and_checkpoint_comparison(self):
        suite_path = os.path.join(self.td.name, "suite.jsonl")
        rows = [
            {"id": "s1", "domain": "software_engineering", "prompt": "Write a safe function:", "completion": " validate inputs"},
            {"id": "c1", "domain": "cybersecurity_defensive", "prompt": "Review this defense:", "completion": " apply least privilege"},
            {"id": "r1", "domain": "reasoning", "prompt": "Explain the steps:", "completion": " state assumptions first"},
        ]
        with open(suite_path, "w", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps(row) + "\n")
        suite = load_eval_suite(suite_path)
        self.assertEqual(len(suite), 3)
        model, metadata = load_inference_checkpoint(self.checkpoint, self.tokenizer, device="cpu")
        report = {
            "checkpoint": metadata,
            "splits": evaluate_splits(model, self.tokenizer, {"train": TRAIN, "validation": VALIDATION, "test": TEST}),
            "domain_suite": run_domain_suite(model, self.tokenizer, suite, device="cpu", max_new_tokens=2, seed=3),
        }
        self.assertIn("not evidence of acquired specialization", report["domain_suite"]["disclaimer"])
        for domain in ("software_engineering", "cybersecurity_defensive", "reasoning"):
            self.assertEqual(report["domain_suite"]["domains"][domain]["count"], 1)
        out = write_evaluation_report(os.path.join(self.td.name, "report.json"), report)
        self.assertTrue(os.path.exists(out))
        self.assertTrue(compare_checkpoints({"loss": 1.0}, {"loss": 1.5})["regression"])

    def test_invalid_suites_are_rejected(self):
        bad_domain = os.path.join(self.td.name, "bad-domain.jsonl")
        with open(bad_domain, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"id": "x", "domain": "unknown", "prompt": "p", "completion": "c"}) + "\n")
        with self.assertRaisesRegex(ValueError, "unsupported_eval_domain"):
            load_eval_suite(bad_domain)
        missing = os.path.join(self.td.name, "missing.jsonl")
        with open(missing, "w", encoding="utf-8") as handle:
            handle.write(json.dumps({"id": "x", "domain": "reasoning", "prompt": "p"}) + "\n")
        with self.assertRaisesRegex(ValueError, "eval_row_missing_completion"):
            load_eval_suite(missing)


if __name__ == "__main__":
    unittest.main()
