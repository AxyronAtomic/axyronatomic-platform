import contextlib
import io
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native import train_cli
from atomic_native.torch_train import train_from_manifest


def _report(status, *, blockers=(), not_verifiable=()):
    return {
        "format": "atomic-preflight-report-v1",
        "status": status,
        "blockers": list(blockers),
        "not_verifiable": list(not_verifiable),
    }


class PreflightGateTests(unittest.TestCase):
    def test_smoke_training_is_rejected_before_preflight(self):
        with mock.patch.object(train_cli, "run_preflight") as preflight, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "smoke_training_prohibited"):
                train_cli.main([
                    "--profile", "smoke_test", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                ])
        preflight.assert_not_called()

    def test_blocker_override_flag_is_gone(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit):
                train_cli.main([
                    "--profile", "first_training_moe", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--allow-preflight-blockers",
                ])

    def test_failed_preflight_cannot_reach_training(self):
        with mock.patch.object(train_cli, "run_preflight", return_value=_report("FAIL", blockers=("tokenizer",))), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "preflight_failed:tokenizer"):
                train_cli.main([
                    "--profile", "first_training_moe", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                ])
        training.assert_not_called()

    def test_blocked_preflight_cannot_reach_training(self):
        with mock.patch.object(train_cli, "run_preflight", return_value=_report("BLOCKED", blockers=("evaluation",))), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "preflight_failed:evaluation"):
                train_cli.main([
                    "--profile", "first_training_moe", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                ])
        training.assert_not_called()

    def test_cuda_run_requires_verifiable_gpu_execution(self):
        with mock.patch.object(train_cli, "run_preflight",
                               return_value=_report("PASS", not_verifiable=("real_gpu_execution",))), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "real_gpu_execution_not_verifiable"):
                train_cli.main([
                    "--profile", "first_training_moe", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cuda",
                ])
        training.assert_not_called()

    def test_250b_lock_cannot_be_bypassed_by_preflight_pass(self):
        fake = _report("PASS")
        with mock.patch.object(train_cli, "run_preflight", return_value=fake), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(
                SystemExit,
                "locked_250b|distributed_strategy_not_runtime_validated",
            ):
                train_cli.main([
                    "--profile", "250B", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cuda",
                ])
        training.assert_not_called()

    def test_streaming_flag_is_default_and_can_be_disabled(self):
        captured = {}

        def fake_train(*args, **kwargs):
            captured.update(kwargs)
            return {}

        with mock.patch.object(train_cli, "run_preflight", return_value=_report("PASS")), \
             mock.patch.object(train_cli, "evaluate_training_gate",
                               return_value={"status": "PASS", "blockers": []}), \
             mock.patch.object(train_cli, "_iter_split_rows", return_value=[{"source_id": "fixture-source"}]), \
             mock.patch.object(train_cli, "operation_gate_status",
                               return_value={"status": "PASS", "allowed": True, "failures": {}}), \
             mock.patch.object(train_cli, "train_from_manifest", side_effect=fake_train), \
             contextlib.redirect_stdout(io.StringIO()):
            train_cli.main([
                "--profile", "first_training_moe", "--manifest", "m.json",
                "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                "--out-dir", tempfile.mkdtemp(),
            ])
            self.assertTrue(captured["streaming"])
            train_cli.main([
                "--profile", "first_training_moe", "--manifest", "m.json",
                "--tokenizer", "t.json", "--steps", "1", "--device", "cpu", "--no-streaming",
                "--out-dir", tempfile.mkdtemp(),
            ])
            self.assertFalse(captured["streaming"])


    def test_30b_rejects_context_override_below_128k_before_preflight(self):
        with mock.patch.object(train_cli, "run_preflight") as preflight, \
             contextlib.redirect_stdout(io.StringIO()), \
             contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "30b_training_plan_mismatch:context_length"):
                train_cli.main([
                    "--profile", "30B", "--manifest", "m.json",
                    "--confirm-training-window", "2026-11-18",
                    "--tokenizer", "t.json", "--context-length", "8192",
                    "--device", "cuda", "--world-size", "4",
                    "--strategy", "fsdp", "--backend", "nccl",
                    "--checkpoint-backend", "dcp",
                ])
        preflight.assert_not_called()

    def test_30b_rejects_step_override_from_approved_10000_steps(self):
        with mock.patch.object(train_cli, "run_preflight") as preflight, \
             contextlib.redirect_stdout(io.StringIO()), \
             contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "30b_training_plan_mismatch:steps"):
                train_cli.main([
                    "--profile", "30B", "--manifest", "m.json",
                    "--confirm-training-window", "2026-11-18",
                    "--tokenizer", "t.json", "--steps", "100000",
                    "--device", "cuda", "--world-size", "4",
                    "--strategy", "fsdp", "--backend", "nccl",
                    "--checkpoint-backend", "dcp",
                ])
        preflight.assert_not_called()


if __name__ == "__main__":
    unittest.main()
