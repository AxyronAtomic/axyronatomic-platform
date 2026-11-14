from __future__ import annotations

import base64
import importlib.util
import os
import sys
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import stable_json
from atomic_native.training_worker import (
    GRANT_FORMAT, REQUIRED_PAYLOAD_FIELDS, _utc, _validate_child_command,
    _verify_ed25519_signature, build_grant_revalidator,
)


class TrainingWorkerGrantSchemaTests(unittest.TestCase):
    def test_grant_schema_is_explicit_and_scoped(self):
        self.assertEqual(
            REQUIRED_PAYLOAD_FIELDS,
            {
                "format", "grant_id", "issued_at", "not_before", "expires_at",
                "authorization_reference", "provider", "training_window",
                "manifest_sha256", "source_registry_sha256", "authorization_status_sha256",
                "model_config_sha256", "training_plan_sha256", "tokenizer_sha256",
                "tokenizer_sidecar_sha256", "source_ids", "budget_cap_usd",
                "gpu_hourly_cost_cap_usd", "max_wall_clock_seconds",
            },
        )
        self.assertEqual(GRANT_FORMAT, "axyron-training-worker-grant-v1")


    @unittest.skipUnless(importlib.util.find_spec("cryptography"), "cryptography is optional in CPU test environments")
    def test_ed25519_signature_accepts_exact_payload_and_rejects_tampering(self):
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

        private_key = Ed25519PrivateKey.generate()
        public_key = private_key.public_key().public_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PublicFormat.SubjectPublicKeyInfo,
        )
        payload = {"format": GRANT_FORMAT, "grant_id": "grant-unit-test-001"}
        signature = base64.b64encode(
            private_key.sign(stable_json(payload).encode("utf-8"))
        ).decode("ascii")
        _verify_ed25519_signature(payload, signature, public_key)
        with self.assertRaisesRegex(ValueError, "signature_invalid"):
            _verify_ed25519_signature(
                {**payload, "grant_id": "grant-tampered-001"}, signature, public_key
            )


    def test_grant_revalidator_rechecks_signed_scope_each_time(self):
        args = mock.Mock(
            manifest="/workspace/input/manifest.json",
            profile="first_training_moe", provider="gpuai",
            authorization_reference="owner-approval-2026-11",
            budget_approved_usd=20.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        env = {
            "ATOMIC_TRAINING_GRANT": "/run/atomic/grant.json",
            "ATOMIC_TRAINING_PUBLIC_KEY": "/run/atomic/owner-ed25519-public.pem",
            "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": "owner-approval-2026-11",
            "ATOMIC_TRAINING_BUDGET_USD": "20",
            "ATOMIC_TRAINING_GPU_HOURLY_COST": "1",
            "ATOMIC_TRAINING_MAX_WALL_SECONDS": "3600",
        }
        with mock.patch.dict(os.environ, env), \
             mock.patch("atomic_native.training_worker._source_ids", return_value=["source-a"]), \
             mock.patch("atomic_native.training_worker.verify_grant", return_value={"status": "PASS"}) as verify:
            revalidate = build_grant_revalidator(args)
            self.assertEqual(verify.call_count, 1)
            revalidate()
            self.assertEqual(verify.call_count, 2)
            self.assertEqual(verify.call_args.kwargs["source_ids"], ["source-a"])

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
