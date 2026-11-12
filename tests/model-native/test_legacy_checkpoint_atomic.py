import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.checkpoint import inspect_checkpoint, resume_from
from atomic_native.config import AtomicModelConfig
from atomic_native.model import AtomicNativeDecoder
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.train import _atomic_write_json, save_checkpoint


class LegacyCheckpointAtomicTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.temp_dir.name, "checkpoint.json")
        self.model = AtomicNativeDecoder(AtomicModelConfig(
            vocab_size=256, context_length=8, n_layers=1,
            d_model=8, n_heads=2, d_ff=16,
        ))
        self.tokenizer = ByteBPETokenizer()

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_checkpoint_and_manifest_are_written_and_resume_verifies_them(self):
        digest = save_checkpoint(
            self.model, self.tokenizer.hash(), "fixture-corpus-hash",
            3, {"loss": 1.25}, self.path,
        )
        self.assertTrue(os.path.isfile(self.path))
        self.assertTrue(os.path.isfile(self.path + ".manifest.json"))
        inspected = inspect_checkpoint(self.path)
        self.assertTrue(inspected["integrity_verified"])
        self.assertFalse(inspected["authenticity_verified"])
        self.assertEqual(resume_from(self.path)["step"], 3)
        with open(self.path + ".manifest.json", encoding="utf-8") as stream:
            self.assertEqual(json.load(stream)["checkpoint_sha256"], digest)

    def test_resume_rejects_missing_manifest(self):
        save_checkpoint(
            self.model, self.tokenizer.hash(), "fixture-corpus-hash",
            3, {"loss": 1.25}, self.path,
        )
        os.unlink(self.path + ".manifest.json")
        with self.assertRaisesRegex(ValueError, "checkpoint_integrity_or_lineage_verification_failed"):
            resume_from(self.path)

    def test_atomic_json_write_preserves_previous_file_if_replace_fails(self):
        with open(self.path, "w", encoding="utf-8") as stream:
            stream.write('{"previous":true}')
        with mock.patch("atomic_native.train.os.replace", side_effect=OSError("simulated_replace_failure")):
            with self.assertRaisesRegex(OSError, "simulated_replace_failure"):
                _atomic_write_json(self.path, {"replacement": True})
        with open(self.path, encoding="utf-8") as stream:
            self.assertEqual(json.load(stream), {"previous": True})
        self.assertEqual(
            [name for name in os.listdir(self.temp_dir.name) if name.endswith(".tmp")],
            [],
        )


if __name__ == "__main__":
    unittest.main()
