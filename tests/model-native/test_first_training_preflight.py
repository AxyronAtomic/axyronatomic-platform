from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.config import MODEL_NAME
from atomic_native.first_training import _preflight


class FirstTrainingPreflightTests(unittest.TestCase):
    def test_missing_pytorch_is_reported_as_blocked_without_writing_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config_path = root / "config.json"
            corpus_path = root / "corpus.jsonl"
            output_path = root / "runs" / "first-training"
            config_path.write_text("{}", encoding="utf-8")
            rows = [
                {
                    "id": f"fixture-{index}",
                    "text": f"synthetic authorized fixture record {index}",
                    "source": "repository-test-fixture",
                    "license": "test-only",
                    "provenance": f"fixture-record-{index}",
                    "authorization": "record:test-authorization",
                }
                for index in range(3)
            ]
            corpus_path.write_text(
                "".join(json.dumps(row) + "\n" for row in rows),
                encoding="utf-8",
            )
            config = {
                "official_name": MODEL_NAME,
                "data": {"authorization_basis": "record:test-authorization"},
            }

            with patch("atomic_native.first_training.importlib.util.find_spec", return_value=None):
                result = _preflight(config, config_path, corpus_path, output_path, "cpu")

            self.assertEqual(
                result["status"],
                "PREFLIGHT_BLOCKED_PYTORCH_OR_DEVICE_UNAVAILABLE",
            )
            self.assertFalse(result["pytorch_installed"])
            self.assertEqual(result["pytorch_error"], "pytorch_not_installed")
            self.assertFalse(result["safety"]["training_started"])
            self.assertFalse(result["safety"]["read_only"] is False)
            self.assertFalse(output_path.exists())


if __name__ == "__main__":
    unittest.main()
