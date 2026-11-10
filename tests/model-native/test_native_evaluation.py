import json
import os
import sys
import tempfile
import unittest
from types import SimpleNamespace

import torch

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.evaluate import (
    compare_checkpoints,
    completion_loss,
    evaluate_splits,
    load_eval_suite,
    run_domain_suite,
    write_evaluation_report,
)
from atomic_native.inference import load_inference_checkpoint
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import train_native


TRAIN = [f"software engineering training sample {i} " * 8 for i in range(4)]
VALIDATION = [f"validation reasoning sample {i} " * 8 for i in range(3)]
TEST = [f"held out cybersecurity sample {i} " * 8 for i in range(3)]


class NativeEvaluationTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.tokenizer = ByteBPETokenizer.train(TRAIN, vocab_size=300)
        self.config = AtomicModelConfig(vocab_size=len(self.tokenizer), context_length=16,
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
            {"id": "s1", "domain": "software_engineering", "prompt": "Write safe:", "completion": " validate"},
            {"id": "c1", "domain": "cybersecurity_defensive", "prompt": "Review defense:", "completion": " least privilege"},
            {"id": "r1", "domain": "reasoning", "prompt": "Steps:", "completion": " assumptions"},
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
        self.assertEqual(report["domain_suite"]["metric"], "completion_token_cross_entropy")
        self.assertFalse(report["domain_suite"]["prompt_tokens_included_in_loss"])
        for domain in ("software_engineering", "cybersecurity_defensive", "reasoning"):
            aggregate = report["domain_suite"]["domains"][domain]
            self.assertEqual(aggregate["count"], 1)
            self.assertEqual(aggregate["metric"], "completion_token_cross_entropy")
            self.assertGreater(aggregate["mean_loss"], 0.0)
        for sample in report["domain_suite"]["samples"]:
            self.assertEqual(sample["evaluated_completion_tokens"], sample["completion_tokens"])
            self.assertEqual(sample["metric"], "completion_token_cross_entropy")
            self.assertGreater(sample["prompt_tokens"], 0)
        out = write_evaluation_report(os.path.join(self.td.name, "report.json"), report)
        self.assertTrue(os.path.exists(out))
        self.assertTrue(compare_checkpoints({"loss": 1.0}, {"loss": 1.5})["regression"])

    def test_completion_loss_excludes_prompt_tokens(self):
        class DigitTokenizer:
            def encode(self, text):
                return [int(character) for character in text]

        class ConstantNextTokenModel:
            def __init__(self, context_length=8):
                self.config = SimpleNamespace(context_length=context_length)
                self.training = True

            def eval(self):
                self.training = False
                return self

            def train(self, mode=True):
                self.training = mode
                return self

            def __call__(self, input_ids):
                logits = torch.zeros(input_ids.shape[0], input_ids.shape[1], 10)
                logits[..., 1] = 10.0
                return logits, None

        model = ConstantNextTokenModel(context_length=8)
        tokenizer = DigitTokenizer()
        score = completion_loss(model, tokenizer, "011", "23", context_length=8)
        self.assertEqual(score["metric"], "completion_token_cross_entropy")
        self.assertEqual(score["prompt_tokens"], 3)
        self.assertEqual(score["completion_tokens"], 2)
        self.assertEqual(score["evaluated_completion_tokens"], 2)
        self.assertFalse(score["prompt_truncated"])
        self.assertFalse(score["completion_truncated"])

        sequence = [0, 1, 1, 2, 3]
        logits, _ = model(torch.tensor([sequence[:-1]], dtype=torch.long))
        full_sequence_loss = float(torch.nn.functional.cross_entropy(
            logits[0], torch.tensor(sequence[1:], dtype=torch.long)))
        self.assertGreater(score["loss"], full_sequence_loss)

    def test_completion_loss_validates_context_and_completion_length(self):
        class DigitTokenizer:
            def encode(self, text):
                return [int(character) for character in text]

        class ConstantNextTokenModel:
            config = SimpleNamespace(context_length=8)
            training = True

            def eval(self):
                self.training = False
                return self

            def train(self, mode=True):
                self.training = mode
                return self

            def __call__(self, input_ids):
                return torch.zeros(input_ids.shape[0], input_ids.shape[1], 10), None

        model = ConstantNextTokenModel()
        tokenizer = DigitTokenizer()
        with self.assertRaisesRegex(ValueError, "evaluation_prompt_exceeds_context_limit"):
            completion_loss(model, tokenizer, "012345678", "2", context_length=8)
        with self.assertRaisesRegex(ValueError, "evaluation_completion_exceeds_limit"):
            completion_loss(model, tokenizer, "0", "23", context_length=8, max_completion_tokens=1)
        with self.assertRaisesRegex(ValueError, "evaluation_completion_must_be_nonempty_string"):
            completion_loss(model, tokenizer, "0", "", context_length=8)
        with self.assertRaisesRegex(ValueError, "evaluation_prompt_must_be_nonempty_string"):
            completion_loss(model, tokenizer, "", "2", context_length=8)
        with self.assertRaisesRegex(ValueError, "evaluation_context_length_must_be_at_least_two"):
            completion_loss(model, tokenizer, "0", "2", context_length=1)
        with self.assertRaisesRegex(ValueError, "evaluation_context_exceeds_model_context"):
            completion_loss(model, tokenizer, "0", "2", context_length=9)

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
