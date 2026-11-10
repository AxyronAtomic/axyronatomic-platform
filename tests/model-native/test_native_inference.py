import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.inference import generate_text, load_inference_checkpoint
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import train_native


TEXTS = ["native inference checkpoint sample " * 8 for _ in range(4)]
VALIDATION = ["native inference validation sample " * 8 for _ in range(3)]


class NativeInferenceTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.tokenizer = ByteBPETokenizer.train(TEXTS, vocab_size=280)
        self.config = AtomicModelConfig(vocab_size=len(self.tokenizer), context_length=8,
                                        n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=13)
        train_native(self.config, self.tokenizer, TEXTS, VALIDATION,
                     output_dir=self.td.name, steps=1, batch_size=2, eval_interval=1,
                     eval_batches=1, checkpoint_interval=1, device="cpu",
                     corpus_manifest_hash="inference-test")
        self.checkpoint = os.path.join(self.td.name, "checkpoint-last.pt")

    def tearDown(self):
        self.td.cleanup()

    def test_load_and_generate_with_sampling_controls(self):
        model, metadata = load_inference_checkpoint(self.checkpoint, self.tokenizer, device="cpu")
        self.assertTrue(metadata["integrity_verified"])
        self.assertFalse(metadata["authenticity_verified"])
        first = generate_text(model, self.tokenizer, "native", max_new_tokens=4,
                              temperature=0.8, top_k=8, top_p=0.9, seed=7)
        second = generate_text(model, self.tokenizer, "native", max_new_tokens=4,
                               temperature=0.8, top_k=8, top_p=0.9, seed=7)
        self.assertEqual(first["generated_tokens"], second["generated_tokens"])
        self.assertLessEqual(len(first["generated_tokens"]), 4)
        self.assertIsInstance(first["text"], str)

    def test_context_is_truncated_and_invalid_inputs_are_rejected(self):
        model, _ = load_inference_checkpoint(self.checkpoint, self.tokenizer, device="cpu")
        long_prompt = "native " * 100
        result = generate_text(model, self.tokenizer, long_prompt, max_new_tokens=2, seed=1)
        self.assertLessEqual(result["prompt_tokens"], self.config.context_length)
        with self.assertRaisesRegex(ValueError, "prompt_must_be_nonempty_string"):
            generate_text(model, self.tokenizer, "", max_new_tokens=1)
        with self.assertRaisesRegex(ValueError, "temperature_must_be_finite_and_positive"):
            generate_text(model, self.tokenizer, "native", temperature=0)
        with self.assertRaisesRegex(ValueError, "top_p_must_be_in_open_closed_unit_interval"):
            generate_text(model, self.tokenizer, "native", top_p=0)

    def test_tokenizer_mismatch_and_tampered_checkpoint_are_rejected(self):
        other = ByteBPETokenizer.train(["different authorized text " * 8], vocab_size=260)
        with self.assertRaisesRegex(ValueError, "inference_tokenizer_hash_mismatch"):
            load_inference_checkpoint(self.checkpoint, other, device="cpu")
        with open(self.checkpoint, "r+b") as handle:
            handle.seek(0)
            first = handle.read(1)
            handle.seek(0)
            handle.write(bytes([first[0] ^ 0xFF]))
        with self.assertRaisesRegex(ValueError, "checkpoint_digest_mismatch"):
            load_inference_checkpoint(self.checkpoint, self.tokenizer, device="cpu")


if __name__ == "__main__":
    unittest.main()
