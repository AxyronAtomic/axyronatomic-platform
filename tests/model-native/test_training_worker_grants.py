from __future__ import annotations

import base64
import importlib.util
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import stable_json
from atomic_native.training_worker import (
    GRANT_FORMAT, REQUIRED_PAYLOAD_FIELDS, _utc, _validate_child_command,
    _verify_ed25519_signature, _sha256_file, _estimate_max_run_cost, build_grant_revalidator,
    _assert_revalidation_environment, _build_child_environment, main,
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



    def test_grant_cost_ceiling_multiplies_per_gpu_rate_by_world_size(self):
        self.assertEqual(_estimate_max_run_cost(1.25, 3600, 8), 10.0)
        with self.assertRaisesRegex(ValueError, "world_size_invalid"):
            _estimate_max_run_cost(1.25, 3600, 0)

    def test_grant_schema_has_unique_required_fields(self):
        self.assertEqual(len(REQUIRED_PAYLOAD_FIELDS), len(set(REQUIRED_PAYLOAD_FIELDS)))
        self.assertIn("tokenizer_sidecar_sha256", REQUIRED_PAYLOAD_FIELDS)

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW") and os.geteuid() == 0, "requires root-owned temp directory and O_NOFOLLOW")
    def test_digest_reader_rejects_final_component_symlink(self):
        with tempfile.TemporaryDirectory() as directory:
            target = os.path.join(directory, "target")
            link = os.path.join(directory, "link")
            with open(target, "wb") as handle:
                handle.write(b"immutable")
            os.symlink(target, link)
            with self.assertRaises(OSError):
                _sha256_file(link)

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW") and os.geteuid() == 0, "requires root-owned temp directory and O_NOFOLLOW")
    def test_digest_reader_rejects_symlinked_parent_component(self):
        with tempfile.TemporaryDirectory() as directory:
            real_dir = os.path.join(directory, "real")
            os.mkdir(real_dir)
            target = os.path.join(real_dir, "artifact")
            with open(target, "wb") as handle:
                handle.write(b"immutable")
            alias = os.path.join(directory, "alias")
            os.symlink(real_dir, alias)
            with self.assertRaises(OSError):
                _sha256_file(os.path.join(alias, "artifact"))

    @unittest.skipUnless(hasattr(os, "O_NOFOLLOW") and os.geteuid() == 0, "requires root-owned temp directory and O_NOFOLLOW")
    def test_digest_reader_rejects_writable_non_sticky_ancestor(self):
        with tempfile.TemporaryDirectory() as directory:
            writable_dir = os.path.join(directory, "writable")
            os.mkdir(writable_dir, 0o777)
            artifact = os.path.join(writable_dir, "artifact")
            with open(artifact, "wb") as handle:
                handle.write(b"immutable")
            os.chmod(writable_dir, 0o777)
            with self.assertRaisesRegex(ValueError, "path_ancestor"):
                _sha256_file(artifact)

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

    def test_grant_revalidator_stops_when_grant_is_revoked_at_next_boundary(self):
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
        with mock.patch.dict(os.environ, env):
            with mock.patch("atomic_native.training_worker._source_ids", return_value=["source-a"]):
                with mock.patch(
                    "atomic_native.training_worker.verify_grant",
                    side_effect=[{"status": "PASS"}, ValueError("worker_grant_revoked_or_hash_changed")],
                ) as verify:
                    revalidate = build_grant_revalidator(args)
                    with self.assertRaisesRegex(ValueError, "revoked_or_hash_changed"):
                        revalidate()
                    self.assertEqual(verify.call_count, 2)

    def test_grant_revalidator_rejects_environment_scope_mismatch(self):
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
            "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": "different-owner-approval",
            "ATOMIC_TRAINING_BUDGET_USD": "20",
            "ATOMIC_TRAINING_GPU_HOURLY_COST": "1",
            "ATOMIC_TRAINING_MAX_WALL_SECONDS": "3600",
        }
        with mock.patch.dict(os.environ, env):
            with self.assertRaisesRegex(ValueError, "environment_scope_mismatch"):
                build_grant_revalidator(args)

    def test_worker_launch_binds_initial_grant_to_child_environment(self):
        args = mock.Mock(
            grant="/run/atomic/grant.json",
            public_key="/run/atomic/owner-ed25519-public.pem",
            authorization_reference="owner-approval-2026-11",
            budget_approved_usd=20.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        env = {
            "ATOMIC_TRAINING_GRANT": "/run/atomic/other-grant.json",
            "ATOMIC_TRAINING_PUBLIC_KEY": "/run/atomic/owner-ed25519-public.pem",
            "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": "owner-approval-2026-11",
            "ATOMIC_TRAINING_BUDGET_USD": "20.0",
            "ATOMIC_TRAINING_GPU_HOURLY_COST": "1.0",
            "ATOMIC_TRAINING_MAX_WALL_SECONDS": "3600.0",
        }
        with mock.patch.dict(os.environ, env):
            with self.assertRaisesRegex(ValueError, "environment_scope_mismatch"):
                _assert_revalidation_environment(args)

    def test_worker_launch_accepts_equivalent_numeric_environment_values(self):
        args = mock.Mock(
            grant="/run/atomic/grant.json",
            public_key="/run/atomic/owner-ed25519-public.pem",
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
        with mock.patch.dict(os.environ, env):
            _assert_revalidation_environment(args)

    def test_worker_never_launches_child_when_initial_grant_verification_fails(self):
        argv = [
            "--grant", "/run/atomic/grant.json",
            "--public-key", "/run/atomic/owner-ed25519-public.pem",
            "--manifest", "/workspace/input/manifest.json",
            "--profile", "first_training_moe",
            "--provider", "gpuai",
            "--authorization-reference", "owner-approval-2026-11",
            "--budget-approved-usd", "20",
            "--gpu-hourly-cost", "1",
            "--max-wall-clock-seconds", "3600",
            "--", "python3", "-m", "atomic_native.train_cli",
            "--profile", "first_training_moe",
        ]
        with mock.patch("atomic_native.training_worker._validate_child_command", return_value=object()):
            with mock.patch("atomic_native.training_worker._assert_revalidation_environment"):
                with mock.patch("atomic_native.training_worker._source_ids", return_value=["source-a"]):
                    with mock.patch(
                        "atomic_native.training_worker.verify_grant",
                        side_effect=ValueError("worker_grant_signature_invalid"),
                    ):
                        with mock.patch("atomic_native.training_worker.subprocess.run") as run:
                            with self.assertRaisesRegex(ValueError, "signature_invalid"):
                                main(argv)
                            run.assert_not_called()

    def test_worker_executes_validated_module_with_pinned_environment(self):
        argv = [
            "--grant", "/run/atomic/grant.json",
            "--public-key", "/run/atomic/owner-ed25519-public.pem",
            "--manifest", "/workspace/input/manifest.json",
            "--profile", "first_training_moe",
            "--provider", "gpuai",
            "--authorization-reference", "owner-approval-2026-11",
            "--budget-approved-usd", "20",
            "--gpu-hourly-cost", "1",
            "--max-wall-clock-seconds", "3600",
            "--", "python3", "-m", "atomic_native.train_cli",
            "--profile", "first_training_moe",
        ]
        with mock.patch("atomic_native.training_worker._validate_child_command", return_value=object()), \
             mock.patch("atomic_native.training_worker._assert_revalidation_environment"), \
             mock.patch("atomic_native.training_worker._source_ids", return_value=["source-a"]), \
             mock.patch("atomic_native.training_worker.verify_grant", return_value={"status": "PASS"}), \
             mock.patch("atomic_native.training_worker.subprocess.run", return_value=mock.Mock(returncode=0)) as run:
            self.assertEqual(main(argv), 0)
        command = run.call_args.args[0]
        child_env = run.call_args.kwargs["env"]
        self.assertEqual(command, [sys.executable, "-m", "atomic_native.train_cli", "--profile", "first_training_moe"])
        self.assertEqual(child_env["ATOMIC_TRAINING_GRANT"], "/run/atomic/grant.json")
        self.assertEqual(child_env["ATOMIC_TRAINING_PUBLIC_KEY"], "/run/atomic/owner-ed25519-public.pem")
        self.assertTrue(run.call_args.kwargs["close_fds"])

    def test_child_environment_pins_grant_scope_and_disables_python_startup_hooks(self):
        args = mock.Mock(
            grant="/run/atomic/grant.json",
            public_key="/run/atomic/owner-ed25519-public.pem",
            authorization_reference="owner-approval-2026-11",
            budget_approved_usd=20.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        inherited = {
            "ATOMIC_TRAINING_GRANT": "/tmp/attacker-grant.json",
            "ATOMIC_TRAINING_PUBLIC_KEY": "/tmp/attacker-key.pem",
            "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": "attacker-reference",
            "ATOMIC_TRAINING_BUDGET_USD": "999",
            "ATOMIC_TRAINING_GPU_HOURLY_COST": "999",
            "ATOMIC_TRAINING_MAX_WALL_SECONDS": "999",
            "PYTHONINSPECT": "1",
            "PYTHONSTARTUP": "/tmp/startup.py",
            "PYTHONPATH": "/tmp/attacker-modules",
            "PYTHONHOME": "/tmp/attacker-python",
            "LD_PRELOAD": "/tmp/attacker.so",
            "LD_AUDIT": "/tmp/attacker-audit.so",
            "AWS_ACCESS_KEY_ID": "secret-access-key",
            "HF_TOKEN": "secret-huggingface-token",
            "GITHUB_TOKEN": "secret-github-token",
            "CUDA_VISIBLE_DEVICES": "0",
            "LD_LIBRARY_PATH": "/opt/cuda/lib64",
            "AXYRON_GPU_PROVIDER": "gpuai",
            "AXYRON_PERSISTENT_VOLUME": "/workspace/persistent",
        }
        with mock.patch.dict(os.environ, inherited, clear=True):
            child_env = _build_child_environment(args)
        self.assertEqual(child_env["ATOMIC_TRAINING_GRANT"], args.grant)
        self.assertEqual(child_env["ATOMIC_TRAINING_PUBLIC_KEY"], args.public_key)
        self.assertEqual(child_env["ATOMIC_TRAINING_AUTHORIZATION_REFERENCE"], args.authorization_reference)
        self.assertEqual(child_env["ATOMIC_TRAINING_BUDGET_USD"], "20.0")
        self.assertEqual(child_env["ATOMIC_TRAINING_GPU_HOURLY_COST"], "1.0")
        self.assertEqual(child_env["ATOMIC_TRAINING_MAX_WALL_SECONDS"], "3600.0")
        self.assertEqual(child_env["PYTHONNOUSERSITE"], "1")
        self.assertEqual(child_env["PYTHONUNBUFFERED"], "1")
        self.assertEqual(child_env["CUDA_VISIBLE_DEVICES"], "0")
        self.assertEqual(child_env["LD_LIBRARY_PATH"], "/opt/cuda/lib64")
        self.assertEqual(child_env["AXYRON_GPU_PROVIDER"], "gpuai")
        self.assertEqual(child_env["AXYRON_PERSISTENT_VOLUME"], "/workspace/persistent")
        for name in ("AWS_ACCESS_KEY_ID", "HF_TOKEN", "GITHUB_TOKEN"):
            self.assertNotIn(name, child_env)
        for name in (
            "PYTHONINSPECT", "PYTHONSTARTUP", "PYTHONPATH", "PYTHONHOME",
            "LD_PRELOAD", "LD_AUDIT",
        ):
            self.assertNotIn(name, child_env)

    def test_worker_launch_rejects_missing_revalidation_environment(self):
        args = mock.Mock(
            grant="/run/atomic/grant.json",
            public_key="/run/atomic/owner-ed25519-public.pem",
            authorization_reference="owner-approval-2026-11",
            budget_approved_usd=20.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        with mock.patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(ValueError, "environment_missing"):
                _assert_revalidation_environment(args)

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


    def test_30b_worker_requires_multi_gpu_fsdp_nccl_and_dcp(self):
        worker_args = mock.Mock(
            manifest="/workspace/input/manifest.json", profile="30B",
            provider="gpuai", authorization_reference="owner-record-2026-11",
            budget_approved_usd=25.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        command = [
            "python3", "-m", "atomic_native.train_cli",
            "--manifest", "/workspace/input/manifest.json",
            "--profile", "30B", "--provider", "gpuai",
            "--authorization-reference", "owner-record-2026-11",
            "--confirm-training-window", "2026-11-18",
            "--budget-approved-usd", "25", "--gpu-hourly-cost", "1",
            "--max-wall-clock-seconds", "3600",
            "--tokenizer", "/workspace/tokenizer/tokenizer.json",
            "--out-dir", "/workspace/persistent/first-real-run",
            "--source-registry", "/run/atomic/sources.registry.json",
            "--authorization-status", "/run/atomic/source_authorization_status.json",
            "--device", "cuda", "--world-size", "4",
            "--strategy", "fsdp", "--backend", "nccl",
            "--checkpoint-backend", "dcp",
        ]
        parsed = _validate_child_command(command, worker_args)
        self.assertEqual(parsed.profile, "30B")
        self.assertEqual(parsed.world_size, 4)
        self.assertEqual(parsed.strategy, "fsdp")
        self.assertEqual(parsed.backend, "nccl")
        self.assertEqual(parsed.checkpoint_backend, "dcp")

    def test_30b_worker_rejects_single_gpu_world_size(self):
        worker_args = mock.Mock(
            manifest="/workspace/input/manifest.json", profile="30B",
            provider="gpuai", authorization_reference="owner-record-2026-11",
            budget_approved_usd=25.0, gpu_hourly_cost=1.0,
            max_wall_clock_seconds=3600.0,
        )
        command = [
            "python3", "-m", "atomic_native.train_cli",
            "--manifest", "/workspace/input/manifest.json",
            "--profile", "30B", "--provider", "gpuai",
            "--authorization-reference", "owner-record-2026-11",
            "--budget-approved-usd", "25", "--gpu-hourly-cost", "1",
            "--max-wall-clock-seconds", "3600",
            "--tokenizer", "/workspace/tokenizer/tokenizer.json",
            "--out-dir", "/workspace/persistent/first-real-run",
            "--source-registry", "/run/atomic/sources.registry.json",
            "--authorization-status", "/run/atomic/source_authorization_status.json",
            "--device", "cuda", "--world-size", "1",
            "--strategy", "fsdp", "--backend", "nccl",
            "--checkpoint-backend", "dcp",
        ]
        with self.assertRaisesRegex(ValueError, "requires_multi_gpu_world_size"):
            _validate_child_command(command, worker_args)

    def test_30b_worker_wraps_child_in_torchrun(self):
        argv = [
            "--grant", "/run/atomic/grant.json",
            "--public-key", "/run/atomic/owner-ed25519-public.pem",
            "--manifest", "/workspace/input/manifest.json",
            "--profile", "30B", "--provider", "gpuai",
            "--authorization-reference", "owner-approval-2026-11",
            "--confirm-training-window", "2026-11-18",
            "--budget-approved-usd", "20", "--gpu-hourly-cost", "1",
            "--max-wall-clock-seconds", "3600",
            "--", "python3", "-m", "atomic_native.train_cli", "--profile", "30B",
            "--confirm-training-window", "2026-11-18",
        ]
        parsed = mock.Mock(profile="30B", world_size=4)
        with mock.patch("atomic_native.training_worker._validate_child_command", return_value=parsed), \
             mock.patch("atomic_native.training_worker._assert_revalidation_environment"), \
             mock.patch("atomic_native.training_worker._source_ids", return_value=["source-a"]), \
             mock.patch("atomic_native.training_worker.verify_grant", return_value={"status": "PASS"}), \
             mock.patch("atomic_native.training_worker.subprocess.run", return_value=mock.Mock(returncode=0)) as run:
            self.assertEqual(main(argv), 0)
        command = run.call_args.args[0]
        self.assertEqual(command[:4], [
            sys.executable, "-m", "torch.distributed.run", "--standalone",
        ])
        self.assertIn("--nproc_per_node=4", command)
        self.assertEqual(command[-3:], ["-m", "atomic_native.train_cli", "--profile", "30B"][-3:])


if __name__ == "__main__":
    unittest.main()
