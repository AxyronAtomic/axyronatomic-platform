import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch
from atomic_native.config import AtomicModelConfig
from atomic_native import torch_train


class CheckpointGenerationPublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.temp_dir.name, "checkpoint.pt")
        self.config = AtomicModelConfig(
            vocab_size=16, context_length=4, n_layers=1,
            d_model=4, n_heads=1, d_ff=8, seed=123,
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def _save(self, step):
        torch.manual_seed(100 + step)
        model = torch.nn.Linear(4, 3)
        optimizer = torch.optim.AdamW(model.parameters(), lr=0.01)
        return torch_train.save_training_checkpoint(
            self.path, model, optimizer, step=step, config=self.config,
            tokenizer_hash="1" * 64, corpus_hash="2" * 64,
            metrics={"step": step},
        )

    def _read_step(self):
        payload, manifest, _ = torch_train._read_verified_payload(self.path)
        return payload["step"], manifest

    def test_failure_before_pointer_switch_keeps_previous_generation_readable(self):
        self._save(1)
        self.assertTrue(os.path.islink(self.path))
        previous_target = os.readlink(self.path)

        with mock.patch.object(
            torch_train, "_publish_checkpoint_pointer",
            side_effect=RuntimeError("simulated_pre_publish_crash"),
        ):
            with self.assertRaisesRegex(RuntimeError, "simulated_pre_publish_crash"):
                self._save(2)

        step, manifest = self._read_step()
        self.assertEqual(step, 1)
        self.assertEqual(os.readlink(self.path), previous_target)
        self.assertEqual(manifest["publication_format"], "atomic-checkpoint-generation-v1")

    def test_failure_immediately_after_pointer_switch_exposes_complete_new_generation(self):
        self._save(1)
        publish = torch_train._publish_checkpoint_pointer

        def publish_then_crash(path, generation_path):
            publish(path, generation_path)
            raise RuntimeError("simulated_post_publish_crash")

        with mock.patch.object(
            torch_train, "_publish_checkpoint_pointer",
            side_effect=publish_then_crash,
        ):
            with self.assertRaisesRegex(RuntimeError, "simulated_post_publish_crash"):
                self._save(2)

        step, manifest = self._read_step()
        self.assertEqual(step, 2)
        self.assertEqual(
            manifest["checkpoint_file"],
            os.readlink(self.path),
        )

    def test_reader_rejects_generation_pointer_outside_checkpoint_store(self):
        os.symlink("../../outside.pt", self.path)
        with self.assertRaisesRegex(ValueError, "checkpoint_generation_pointer_invalid"):
            torch_train._read_verified_payload(self.path)


if __name__ == "__main__":
    unittest.main()
