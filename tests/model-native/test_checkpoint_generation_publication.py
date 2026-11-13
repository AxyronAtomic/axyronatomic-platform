import os
import sys
import multiprocessing
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch
from atomic_native.config import AtomicModelConfig
from atomic_native import torch_train



def _hold_shared_checkpoint_lock(path, ready, release):
    with torch_train._checkpoint_store_lock(path):
        ready.set()
        release.wait(10)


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

    def _point_to_generation(self, generation_path):
        relative_target = os.path.relpath(generation_path, self.temp_dir.name)
        os.symlink(relative_target, self.path)

    def test_reader_rejects_symlinked_generation_payload(self):
        generation_dir = os.path.join(self.temp_dir.name, ".checkpoint.pt.generations")
        os.makedirs(generation_dir)
        outside_payload = os.path.join(self.temp_dir.name, "outside.pt")
        with open(outside_payload, "wb") as handle:
            handle.write(b"outside")
        generation_path = os.path.join(generation_dir, "checkpoint.pt.attack.pt")
        os.symlink(os.path.relpath(outside_payload, generation_dir), generation_path)
        with open(generation_path + ".manifest.json", "w", encoding="utf-8") as handle:
            handle.write("{}")
        self._point_to_generation(generation_path)

        with self.assertRaisesRegex(ValueError, "checkpoint_generation_artifact_not_regular"):
            torch_train._read_verified_payload(self.path)

    def test_reader_rejects_symlinked_generation_manifest(self):
        generation_dir = os.path.join(self.temp_dir.name, ".checkpoint.pt.generations")
        os.makedirs(generation_dir)
        generation_path = os.path.join(generation_dir, "checkpoint.pt.attack.pt")
        with open(generation_path, "wb") as handle:
            handle.write(b"payload")
        outside_manifest = os.path.join(self.temp_dir.name, "outside.manifest.json")
        with open(outside_manifest, "w", encoding="utf-8") as handle:
            handle.write("{}")
        os.symlink(os.path.relpath(outside_manifest, generation_dir), generation_path + ".manifest.json")
        self._point_to_generation(generation_path)

        with self.assertRaisesRegex(ValueError, "checkpoint_generation_artifact_not_regular"):
            torch_train._read_verified_payload(self.path)

    def test_reader_rejects_symlinked_generation_store_directory(self):
        outside_dir = os.path.join(self.temp_dir.name, "outside-generations")
        os.makedirs(outside_dir)
        generation_path = os.path.join(outside_dir, "checkpoint.pt.attack.pt")
        with open(generation_path, "wb") as handle:
            handle.write(b"payload")
        with open(generation_path + ".manifest.json", "w", encoding="utf-8") as handle:
            handle.write("{}")
        generation_dir = os.path.join(self.temp_dir.name, ".checkpoint.pt.generations")
        os.symlink(outside_dir, generation_dir)
        self._point_to_generation(os.path.join(generation_dir, "checkpoint.pt.attack.pt"))

        with self.assertRaisesRegex(ValueError, "checkpoint_generation_store_must_be_directory"):
            torch_train._read_verified_payload(self.path)

    def test_directory_fsync_errors_are_not_silently_ignored(self):
        with mock.patch.object(torch_train.os, "fsync", side_effect=OSError("simulated_fsync_failure")):
            with self.assertRaisesRegex(OSError, "simulated_fsync_failure"):
                torch_train._fsync_directory(self.temp_dir.name)


    @unittest.skipUnless(sys.platform.startswith("linux"), "flock process semantics require Linux")
    def test_shared_reader_lock_blocks_exclusive_cleaner_lock(self):
        context = multiprocessing.get_context("fork")
        ready = context.Event()
        release = context.Event()
        process = context.Process(
            target=_hold_shared_checkpoint_lock,
            args=(self.path, ready, release),
        )
        process.start()
        try:
            self.assertTrue(ready.wait(5), "reader process did not acquire its lock")
            with self.assertRaises(BlockingIOError):
                with torch_train._checkpoint_store_lock(
                    self.path, exclusive=True, nonblocking=True,
                ):
                    pass
        finally:
            release.set()
            process.join(5)
            if process.is_alive():
                process.terminate()
                process.join(5)
        self.assertEqual(process.exitcode, 0)

    @unittest.skipUnless(sys.platform.startswith("linux"), "flock process semantics require Linux")
    def test_kernel_releases_shared_lock_after_reader_process_exit(self):
        context = multiprocessing.get_context("fork")
        ready = context.Event()
        release = context.Event()
        process = context.Process(
            target=_hold_shared_checkpoint_lock,
            args=(self.path, ready, release),
        )
        process.start()
        self.assertTrue(ready.wait(5), "reader process did not acquire its lock")
        process.terminate()
        process.join(5)
        self.assertFalse(process.is_alive())
        with torch_train._checkpoint_store_lock(
            self.path, exclusive=True, nonblocking=True,
        ):
            self.assertTrue(os.path.exists(self.path + ".lock"))


    def test_checkpoint_records_sparse_moe_architecture_metadata(self):
        config = AtomicModelConfig(
            vocab_size=16, context_length=4, n_layers=1,
            d_model=4, n_heads=1, d_ff=8,
            n_routed_experts=2, n_shared_experts=1,
            n_activated_experts=1,
        )
        model = torch.nn.Linear(4, 3)
        optimizer = torch.optim.AdamW(model.parameters(), lr=0.01)
        torch_train.save_training_checkpoint(
            self.path, model, optimizer, step=3, config=config,
            tokenizer_hash="3" * 64, corpus_hash="4" * 64,
            metrics={"step": 3},
        )
        payload, _, _ = torch_train._read_verified_payload(self.path)
        self.assertEqual(payload["architecture"], config.architecture)
        self.assertEqual(payload["architecture_family"], "sparse_moe")
        self.assertEqual(payload["moe"], {
            "enabled": True,
            "routed_experts": 2,
            "shared_experts": 1,
            "activated_routed_experts_per_token": 1,
        })
        self.assertEqual(payload["config"]["n_routed_experts"], 2)


if __name__ == "__main__":
    unittest.main()
