from __future__ import annotations

import base64
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.training_worker import (
    GRANT_FORMAT, REQUIRED_PAYLOAD_FIELDS, _utc, _validate_child_command,
)


class TrainingWorkerGrantSchemaTests(unittest.TestCase):
    def test_grant_schema_is_explicit_and_scoped(self):
        self.assertEqual(
            REQUIRED_PAYLOAD_FIELDS,
            {
                "format", "grant_id", "issued_at", "not_before", "expires_at",
                "authorization_reference", "provider", "training_window",
                "manifest_sha256", "source_registry_sha256", "authorization_status_sha256",
                "model_config_sha256", "training_plan_sha256", "tokenizer_sha256", "source_ids", "budget_cap_usd",
                "gpu_hourly_cost_cap_usd", "max_wall_clock_seconds",
            },
        )
        self.assertEqual(GRANT_FORMAT, "axyron-training-worker-grant-v1")

    def test_timestamps_must_include_timezone(self):
        with self.assertRaisesRegex(ValueError, "timezone_aware"):
            _utc("2026-11-14T10:00:00", "not_before")

    def test_child_command_must_be_native_training_cli(self):
        args = mock.Mock(
            manifest="manifest.json", profile="first_training_moe",
            provider="gpuai", authorization_reference="owner-record-2026-11",
            budget_approved_usd=25.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        with self.assertRaisesRegex(ValueError, "only_allows_native_training_cli"):
            _validate_child_command(["python3", "-c", "print('bypass')"], args)

    def test_child_command_arguments_must_match_signed_scope(self):
        args = mock.Mock(
            manifest="manifest.json", profile="first_training_moe",
            provider="gpuai", authorization_reference="owner-record-2026-11",
            budget_approved_usd=25.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        command = [
            "python3", "-m", "atomic_native.train_cli",
            "--manifest", "other.json", "--profile", "first_training_moe",
            "--provider", "gpuai",
            "--authorization-reference", "owner-record-2026-11",
            "--budget-approved-usd", "25", "--gpu-hourly-cost", "1",
            "--max-wall-clock-seconds", "3600",
        ]
        with self.assertRaisesRegex(ValueError, "manifest_does_not_match"):
            _validate_child_command(command, args)


if __name__ == "__main__":
    unittest.main()
