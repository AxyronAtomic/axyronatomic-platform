from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.config import MODEL_NAME
from atomic_native.first_training import (
    DEFAULT_CONFIG, DEFAULT_OUTPUT, ROOT, _plan, _preflight, _read_json,
    _require_training_authorization, run,
)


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
            self.assertTrue(result["corpus"]["authorization_basis_present"])
            self.assertTrue(result["corpus"]["authorization_claims_match"])
            self.assertFalse(result["corpus"]["authorization_verified"])
            self.assertEqual(
                result["corpus"]["authorization_verification_scope"],
                "self_declared_fixture_metadata_only_no_external_rights_check",
            )
            self.assertFalse(result["safety"]["training_started"])
            self.assertFalse(result["safety"]["training_execution_authorized"])
            self.assertTrue(result["safety"]["read_only"])
            self.assertFalse(output_path.exists())


    def test_dry_run_does_not_recommend_immediate_execution(self):
        config = _read_json(DEFAULT_CONFIG)
        corpus_path = ROOT / config["data"]["source"]
        result = _plan(config, DEFAULT_CONFIG, corpus_path, DEFAULT_OUTPUT, "cpu")
        self.assertEqual(result["status"], "DRY_RUN_NO_TRAINING_STARTED")
        self.assertIn("No training action permitted", result["next_action"])
        self.assertNotIn("--execute", result["next_action"])

    def test_execution_is_locked_without_separately_approved_window(self):
        config = _read_json(DEFAULT_CONFIG)
        self.assertFalse(config["execution_authorization"]["authorized"])
        with self.assertRaisesRegex(
            RuntimeError, "training_execution_locked_no_approved_training_window"
        ):
            _require_training_authorization(config, confirm_training_window=True)

    def test_execute_is_rejected_before_creating_artifacts(self):
        with tempfile.TemporaryDirectory() as directory:
            output_path = Path(directory) / "must-not-be-created"
            with self.assertRaisesRegex(
                RuntimeError, "training_execution_locked_no_approved_training_window"
            ):
                run(
                    DEFAULT_CONFIG, output_path,
                    execute=True, device="cpu",
                    confirm_training_window=True,
                )
            self.assertFalse(output_path.exists())

    def test_execution_requires_explicit_confirmation_even_when_config_is_authorized(self):
        config = {
            "execution_authorization": {
                "authorized": True,
                "authorization_reference": "owner-approved-window-2026-12",
            }
        }
        with self.assertRaisesRegex(
            RuntimeError, "training_execution_requires_explicit_window_confirmation"
        ):
            _require_training_authorization(config, confirm_training_window=False)
        _require_training_authorization(config, confirm_training_window=True)

    def test_preflight_rejects_invalid_authorization_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config_path = root / "config.json"
            corpus_path = root / "corpus.jsonl"
            config_path.write_text("{}", encoding="utf-8")
            rows = [
                {
                    "id": f"fixture-{index}",
                    "text": f"synthetic authorized fixture record {index}",
                    "source": "repository-test-fixture",
                    "license": "test-only",
                    "provenance": f"fixture-record-{index}",
                    "authorization": "public",
                }
                for index in range(3)
            ]
            corpus_path.write_text(
                "".join(json.dumps(row) + "\n" for row in rows),
                encoding="utf-8",
            )
            config = {
                "official_name": MODEL_NAME,
                "data": {"authorization_basis": "public"},
            }
            with self.assertRaisesRegex(ValueError, "authorization_must_not_be_a_license_label"):
                _preflight(config, config_path, corpus_path, root / "out", "cpu")

    def test_preflight_rejects_duplicate_normalized_document_text(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config_path = root / "config.json"
            corpus_path = root / "corpus.jsonl"
            config_path.write_text("{}", encoding="utf-8")
            rows = [
                {
                    "id": f"fixture-{index}",
                    "text": "same synthetic document text" if index < 2 else f"unique fixture document {index}",
                    "source": "repository-test-fixture",
                    "license": "test-only",
                    "provenance": f"fixture-record-{index}",
                    "authorization": "record:test-authorization",
                }
                for index in range(3)
            ]
            rows[1]["text"] = "  same synthetic document text  "
            corpus_path.write_text(
                "".join(json.dumps(row) + "\n" for row in rows),
                encoding="utf-8",
            )
            config = {
                "official_name": MODEL_NAME,
                "data": {"authorization_basis": "record:test-authorization"},
            }
            with self.assertRaisesRegex(ValueError, "duplicate_corpus_document_text"):
                _preflight(config, config_path, corpus_path, root / "out", "cpu")

    def test_missing_fixture_authorization_basis_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config_path = root / "config.json"
            corpus_path = root / "corpus.jsonl"
            output_path = root / "runs" / "first-training"
            config_path.write_text("{}", encoding="utf-8")
            row = {
                "id": "fixture-1",
                "text": "synthetic authorized fixture record",
                "source": "repository-test-fixture",
                "license": "test-only",
                "provenance": "fixture-record-1",
                "authorization": "record:test-authorization",
            }
            corpus_path.write_text(json.dumps(row) + "\n", encoding="utf-8")
            config = {
                "official_name": MODEL_NAME,
                "data": {},
            }

            with patch("atomic_native.first_training.importlib.util.find_spec", return_value=None):
                with self.assertRaisesRegex(ValueError, "corpus_authorization_basis_missing"):
                    _preflight(config, config_path, corpus_path, output_path, "cpu")


if __name__ == "__main__":
    unittest.main()
