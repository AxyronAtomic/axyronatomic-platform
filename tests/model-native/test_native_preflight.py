from __future__ import annotations

import json
import os
import tempfile
import unittest

from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.preflight import preflight_manifest
from atomic_native.config import AtomicModelConfig
from atomic_native.tokenizer import ByteBPETokenizer


class NativePreflightTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.manifest_path = os.path.join(self.tmp.name, "manifest.json")
        self.tokenizer_path = os.path.join(self.tmp.name, "tokenizer.json")
        tokenizer = ByteBPETokenizer.train(["authorized preflight fixture text " * 8], vocab_size=256)
        tokenizer.save(self.tokenizer_path)
        docs = [
            CorpusDocument(
                id=f"doc-{i}",
                text=f"Authorized native training document number {i}.",
                source=f"source-{i}",
                license="CC-BY-4.0",
                provenance=f"archive-record-{i}",
                authorization=f"permission:grant-record-{i}",
            )
            for i in range(20)
        ]
        manifest = build_manifest(docs, seed=7, split=(0.8, 0.1, 0.1))
        save_manifest(manifest, self.manifest_path)

    def tearDown(self):
        self.tmp.cleanup()

    def test_preflight_verifies_manifest_and_estimates_without_training(self):
        result = preflight_manifest(
            self.manifest_path,
            tokenizer_vocab_size=256,
            tokenizer_path=self.tokenizer_path,
            config_kwargs={
                "context_length": 16, "n_layers": 2, "d_model": 32,
                "n_heads": 4, "d_ff": 64, "seed": 7,
            },
            batch_size=1,
        )
        self.assertTrue(result["ok"])
        self.assertEqual(result["mode"], "preflight_only_no_training")
        self.assertFalse(result["test_split_used"])
        self.assertFalse(result["training_started"])
        self.assertFalse(result["weights_modified"])
        self.assertGreater(result["resource_estimate"]["parameters"], 0)
        self.assertIsNone(result["memory_check"])
        self.assertGreater(result["corpus_counts"]["train"], 0)
        self.assertGreater(result["corpus_counts"]["validation"], 0)

    def test_preflight_checks_supplied_memory_headroom(self):
        result = preflight_manifest(
            self.manifest_path,
            tokenizer_vocab_size=256,
            config_kwargs={
                "context_length": 16, "n_layers": 1, "d_model": 16,
                "n_heads": 2, "d_ff": 32,
            },
            total_memory_gib=8.0,
            free_memory_gib=8.0,
        )
        self.assertTrue(result["memory_check"]["sufficient"])
        self.assertFalse(result["memory_check"]["activation_is_measured_peak"])

    def test_target_context_length_125k_is_accepted_by_config(self):
        config = AtomicModelConfig(context_length=125_000)
        config.validate()
        self.assertEqual(config.context_length, 125_000)

    def test_memory_values_must_be_supplied_as_a_pair(self):
        with self.assertRaisesRegex(ValueError, "total_and_free_memory_must_be_provided_together"):
            preflight_manifest(self.manifest_path, total_memory_gib=8.0)

    def test_preflight_does_not_modify_manifest(self):
        with open(self.manifest_path, "rb") as handle:
            before = handle.read()
        preflight_manifest(self.manifest_path, tokenizer_vocab_size=256, tokenizer_path=self.tokenizer_path)
        with open(self.manifest_path, "rb") as handle:
            after = handle.read()
        self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
