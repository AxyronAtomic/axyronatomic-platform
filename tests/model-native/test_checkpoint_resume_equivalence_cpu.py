import os
import random
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch
from atomic_native.config import AtomicModelConfig
from atomic_native.torch_train import (
    _atomic_replace,
    _read_verified_payload,
    save_training_checkpoint,
)


class CheckpointResumeEquivalenceCpuTests(unittest.TestCase):
    """Small deterministic CPU experiment for checkpoint serialization/resume."""

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.temp_dir.name, "resume.pt")
        self.config = AtomicModelConfig(
            vocab_size=16, context_length=4, n_layers=1,
            d_model=4, n_heads=1, d_ff=8, seed=123,
        )
        self.tokenizer_hash = "1" * 64
        self.corpus_hash = "2" * 64

    def tearDown(self):
        self.temp_dir.cleanup()

    @staticmethod
    def _new_training_state():
        model = torch.nn.Linear(4, 3)
        optimizer = torch.optim.AdamW(model.parameters(), lr=0.01)
        scheduler = torch.optim.lr_scheduler.LambdaLR(
            optimizer, lambda step: max(0.2, 1.0 - step * 0.1),
        )
        return model, optimizer, scheduler

    @staticmethod
    def _train_steps(model, optimizer, scheduler, start, end):
        for step in range(start, end):
            # Random input makes RNG restoration observable, not just metadata.
            inputs = torch.rand(5, 4)
            targets = torch.rand(5, 3)
            optimizer.zero_grad(set_to_none=True)
            loss = torch.nn.functional.mse_loss(model(inputs), targets)
            loss.backward()
            optimizer.step()
            scheduler.step()

    def _save(self, path, model, optimizer, scheduler, step):
        return save_training_checkpoint(
            path, model, optimizer, step=step, config=self.config,
            tokenizer_hash=self.tokenizer_hash, corpus_hash=self.corpus_hash,
            metrics={"step": step}, scheduler=scheduler,
            scheduler_total_steps=5, dataset_state={
                "stream_plan_sha256": "3" * 64,
                "windows_consumed": step,
            },
        )

    def test_continuous_and_checkpoint_resumed_cpu_updates_match(self):
        torch.manual_seed(991)
        random.seed(992)
        continuous = self._new_training_state()
        self._train_steps(*continuous, 0, 5)
        continuous_model, continuous_optimizer, continuous_scheduler = continuous
        continuous_torch_rng = torch.random.get_rng_state().clone()
        continuous_python_rng = random.getstate()

        torch.manual_seed(991)
        random.seed(992)
        interrupted = self._new_training_state()
        self._train_steps(*interrupted, 0, 2)
        self._save(self.path, *interrupted, 2)
        payload, manifest, _ = _read_verified_payload(self.path)
        self.assertEqual(payload["dataset_state"]["windows_consumed"], 2)
        self.assertEqual(manifest["step"], 2)

        resumed = self._new_training_state()
        resumed_model, resumed_optimizer, resumed_scheduler = resumed
        resumed_model.load_state_dict(payload["model_state"])
        resumed_optimizer.load_state_dict(payload["optimizer_state"])
        resumed_scheduler.load_state_dict(payload["scheduler_state"])
        torch.random.set_rng_state(payload["rng_state"])
        random.setstate(payload["python_rng_state"])
        self._train_steps(*resumed, 2, 5)

        for key, expected in continuous_model.state_dict().items():
            torch.testing.assert_close(resumed_model.state_dict()[key], expected, rtol=0, atol=0)
        self.assertEqual(resumed_optimizer.state_dict()["param_groups"], continuous_optimizer.state_dict()["param_groups"])
        for param_id, expected_state in continuous_optimizer.state_dict()["state"].items():
            actual_state = resumed_optimizer.state_dict()["state"][param_id]
            for key, value in expected_state.items():
                if torch.is_tensor(value):
                    torch.testing.assert_close(actual_state[key], value, rtol=0, atol=0)
                else:
                    self.assertEqual(actual_state[key], value)
        self.assertEqual(resumed_scheduler.state_dict(), continuous_scheduler.state_dict())
        self.assertTrue(torch.equal(torch.random.get_rng_state(), continuous_torch_rng))
        self.assertEqual(random.getstate(), continuous_python_rng)

    def test_atomic_replace_writer_failure_preserves_previous_artifact(self):
        with open(self.path, "wb") as handle:
            handle.write(b"previous-durable-checkpoint")

        def fail_after_partial_write(handle):
            handle.write(b"partial-new-checkpoint")
            raise RuntimeError("simulated_writer_failure")

        with self.assertRaisesRegex(RuntimeError, "simulated_writer_failure"):
            _atomic_replace(self.path, fail_after_partial_write)

        with open(self.path, "rb") as handle:
            self.assertEqual(handle.read(), b"previous-durable-checkpoint")
        leftovers = [
            name for name in os.listdir(self.temp_dir.name)
            if name.startswith(".atomic-tmp-")
        ]
        self.assertEqual(leftovers, [])


if __name__ == "__main__":
    unittest.main()
