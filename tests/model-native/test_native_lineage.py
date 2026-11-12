import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch

from atomic_native.checkpoint import verify_checkpoint_lineage
from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.torch_train import save_training_checkpoint


class NativeLineageTests(unittest.TestCase):
    def test_runtime_modules_do_not_import_pretrained_loaders(self):
        package = os.path.join(ROOT, "training", "native", "atomic_native")
        forbidden = ("from_pretrained", "torch.hub", "safetensors", "import transformers",
                     "import timm", "import vllm", "import peft", "load_state_dict_from_url")
        for name in sorted(os.listdir(package)):
            if not name.endswith(".py"):
                continue
            with open(os.path.join(package, name), encoding="utf-8") as handle:
                source = handle.read()
            for token in forbidden:
                with self.subTest(file=name, token=token):
                    self.assertNotIn(token, source)
        with open(os.path.join(package, "torch_model.py"), encoding="utf-8") as handle:
            model_source = handle.read()
        self.assertIn("manual_seed(config.seed)", model_source)
        self.assertIn("get_rng_state", model_source)
        self.assertIn("set_rng_state", model_source)
        self.assertIn("nn.init.normal_", model_source)
        self.assertIn("self.native_random_init = True", model_source)

    def test_model_and_checkpoint_lineage_are_native(self):
        config = AtomicModelConfig(vocab_size=260, context_length=8, n_layers=1,
                                   d_model=16, n_heads=2, d_ff=32, seed=5)
        model = AtomicTorchDecoder(config)
        self.assertTrue(model.native_random_init)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "checkpoint.pt")
            optimizer = torch.optim.AdamW(model.parameters())
            save_training_checkpoint(path, model, optimizer, step=1, config=config,
                                     tokenizer_hash="tokenizer", corpus_hash="corpus",
                                     metrics={"loss": 1.0})
            payload = torch.load(path, weights_only=True)
            self.assertEqual(payload["lineage"]["initialization"], "random")
            self.assertIsNone(payload["lineage"]["base_weights"])
            self.assertIsNone(payload["lineage"]["teacher_model"])
            self.assertFalse(payload["lineage"]["atomic_1_1_used"])
            self.assertFalse(payload["lineage"]["pretrained_weights_used"])

    def test_legacy_json_lineage_guard_rejects_foreign_weights(self):
        good = {
            "format": "atomic-native-checkpoint-v1",
            "no_pretrained_weights": True,
            "no_atomic_1_1_dependency": True,
        }
        self.assertTrue(verify_checkpoint_lineage(good))
        for key in ("no_pretrained_weights", "no_atomic_1_1_dependency"):
            altered = dict(good)
            altered[key] = False
            self.assertFalse(verify_checkpoint_lineage(altered))
        self.assertFalse(verify_checkpoint_lineage(dict(good, format="hf-checkpoint")))


if __name__ == "__main__":
    unittest.main()
