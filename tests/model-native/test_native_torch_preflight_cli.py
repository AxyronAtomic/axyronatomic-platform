from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.torch_cli import main


class NativeTorchPreflightCliTests(unittest.TestCase):
    def test_preflight_only_cli_emits_report_and_never_trains(self):
        with tempfile.TemporaryDirectory() as td:
            manifest = build_manifest([
                CorpusDocument(
                    id=f"doc-{i}",
                    text=f"Authorized CLI preflight corpus record {i}.",
                    source=f"source-{i}",
                    license="CC-BY-4.0",
                    provenance=f"archive-record-{i}",
                    authorization=f"permission:grant-record-{i}",
                )
                for i in range(20)
            ], seed=9)
            manifest_path = os.path.join(td, "manifest.json")
            save_manifest(manifest, manifest_path)
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                result = main([
                    "--manifest", manifest_path,
                    "--preflight-only",
                    "--vocab-size", "256",
                    "--context-length", "16",
                    "--layers", "1",
                    "--width", "16",
                    "--heads", "2",
                    "--ff-width", "32",
                    "--batch-size", "1",
                ])
            printed = json.loads(output.getvalue())
            self.assertEqual(json.loads(json.dumps(result)), printed)
            self.assertTrue(printed["ok"])
            self.assertEqual(printed["mode"], "preflight_only_no_training")
            self.assertFalse(printed["training_started"])
            self.assertFalse(printed["weights_modified"])

    def test_preflight_memory_arguments_must_be_paired(self):
        with tempfile.TemporaryDirectory() as td:
            manifest = build_manifest([
                CorpusDocument(
                    id=f"doc-{i}", text=f"Authorized CLI preflight corpus record {i}.",
                    source=f"source-{i}", license="CC-BY-4.0",
                    provenance=f"archive-record-{i}",
                    authorization=f"permission:grant-record-{i}",
                )
                for i in range(20)
            ], seed=9)
            manifest_path = os.path.join(td, "manifest.json")
            save_manifest(manifest, manifest_path)
            with self.assertRaisesRegex(ValueError, "total_and_free_memory_must_be_provided_together"):
                main(["--manifest", manifest_path, "--preflight-only", "--total-memory-gib", "8"])


if __name__ == "__main__":
    unittest.main()
