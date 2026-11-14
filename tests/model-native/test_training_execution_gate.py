from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from datetime import date
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native import train_cli
from atomic_native.execution_gate import evaluate_training_gate
from atomic_native.launch import build_profile, build_train_command


def _gate(**overrides):
    values = {
        "profile_name": "first_training_moe",
        "authorization_reference": "record:owner-training-approval-2026-11",
        "confirmed_window": "2026-11-14",
        "budget_approved_usd": 100.0,
        "gpu_hourly_cost": 2.0,
        "max_wall_clock_seconds": 3600.0,
        "world_size": 1,
        "today": date(2026, 11, 14),
    }
    values.update(overrides)
    return evaluate_training_gate(**values)


class TrainingExecutionGateTests(unittest.TestCase):
    def test_smoke_test_is_not_an_authorized_training_profile(self):
        report = _gate(profile_name="smoke_test")
        self.assertEqual(report["status"], "BLOCKED")
        self.assertFalse(report["exempt"])
        self.assertIn("smoke_test_profile_is_not_an_authorized_training_profile",
                      report["blockers"])

    def test_real_training_requires_every_authorization_field(self):
        report = _gate(authorization_reference=None, confirmed_window=None,
                       budget_approved_usd=None, gpu_hourly_cost=None,
                       max_wall_clock_seconds=None)
        self.assertEqual(report["status"], "BLOCKED")
        for blocker in (
            "authorization_reference_missing_or_generic",
            "training_window_confirmation_missing",
            "budget_approved_usd_missing_or_invalid",
            "budget_cost_bound_missing",
        ):
            self.assertIn(blocker, report["blockers"])

    def test_window_cannot_precede_owner_selected_date(self):
        report = _gate(confirmed_window="2026-11-13")
        self.assertIn("training_window_before_2026_11_14", report["blockers"])

    def test_future_window_cannot_be_used_early(self):
        report = _gate(confirmed_window="2026-11-15", today=date(2026, 11, 14))
        self.assertIn("training_window_not_yet_open", report["blockers"])

    def test_estimated_cost_must_fit_approved_budget(self):
        report = _gate(budget_approved_usd=1.0, gpu_hourly_cost=2.0,
                       max_wall_clock_seconds=3600.0)
        self.assertEqual(report["status"], "BLOCKED")
        self.assertIn("estimated_cost_exceeds_approved_budget", report["blockers"])
        self.assertEqual(report["estimated_max_cost_usd"], 2.0)

    def test_complete_authorization_passes(self):
        report = _gate()
        self.assertEqual(report["status"], "PASS")
        self.assertFalse(report["exempt"])

    def test_generated_command_carries_authorization_flags(self):
        command = build_train_command(
            build_profile("first_training_moe"), manifest_path="m.json",
            tokenizer_path="t.json", output_dir="out",
            authorization_reference="record:owner-training-approval-2026-11",
            confirm_training_window="2026-11-14", budget_approved_usd=100.0,
            gpu_hourly_cost=2.0, max_wall_clock_seconds=3600.0,
        )
        self.assertIn("--authorization-reference", command)
        self.assertIn("record:owner-training-approval-2026-11", command)
        self.assertIn("--confirm-training-window", command)
        self.assertIn("--budget-approved-usd", command)


class TrainCliExecutionGateTests(unittest.TestCase):
    def _write_authorized_fixture(self, root):
        manifest = os.path.join(root, "manifest.json")
        with open(manifest, "w", encoding="utf-8") as handle:
            json.dump({
                "version": "atomic-corpus-manifest-v1",
                "train": [{"id": "r1", "source_id": "fixture-source", "text": "authorized fixture text"}],
                "validation": [{"id": "r2", "source_id": "fixture-source", "text": "validation fixture text"}],
                "test": [{"id": "r3", "source_id": "fixture-source", "text": "test fixture text"}],
                "counts": {"train": 1, "validation": 1, "test": 1},
            }, handle)
        status = os.path.join(root, "authorization.json")
        entry = {
            "source_id": "fixture-source", "domain": "software_engineering",
            "investigation_completed": True, "legal_review_completed": True,
            "technical_review_completed": True, "owner_authorization": True,
            "snapshot_verified": True, "incorporation_authorized": True,
            "hard_block": False, "block_reason": None, "owner_decision": "APPROVED",
            "owner_authorization_reference": "record:fixture-owner-approval",
            "training_execution_authorized": True,
            "training_execution_authorization_reference": "record:fixture-training-grant",
        }
        with open(status, "w", encoding="utf-8") as handle:
            json.dump({"format": "axyron-source-authorization-status-v1",
                       "execution_allowed": True, "sources": {"fixture-source": entry}}, handle)
        return manifest, status

    def _pass_report(self):
        return {"format": "atomic-preflight-report-v1", "status": "PASS",
                "blockers": [], "not_verifiable": []}

    def test_real_profile_without_authorization_never_trains(self):
        with mock.patch.object(train_cli, "run_preflight", return_value=self._pass_report()), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "training_authorization_failed"):
                train_cli.main([
                    "--profile", "first_training_moe", "--manifest", "m.json",
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                    "--out-dir", tempfile.mkdtemp(),
                ])
        training.assert_not_called()

    def test_real_training_writes_metadata_and_releases_lock(self):
        with tempfile.TemporaryDirectory() as td:
            manifest, authorization_status = self._write_authorized_fixture(td)
            def fake_train(*args, **kwargs):
                return {"step": 1, "history": [], "checkpoint": None}

            with mock.patch.object(train_cli, "run_preflight", return_value=self._pass_report()), \
                 mock.patch.object(train_cli, "evaluate_training_gate",
                                   return_value={"status": "PASS", "blockers": [],
                                                 "authorization_reference": "record:owner-training-approval-2026-11",
                                                 "confirmed_training_window": "2026-11-14",
                                                 "budget_approved_usd": 100.0,
                                                 "estimated_max_cost_usd": 2.0}), \
                 mock.patch.object(train_cli, "train_from_manifest", side_effect=fake_train), \
                 contextlib.redirect_stdout(io.StringIO()):
                train_cli.main([
                    "--profile", "first_training_moe", "--manifest", manifest,
                    "--authorization-status", authorization_status,
                    "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                    "--out-dir", td,
                ])
            metadata_path = os.path.join(td, "run_metadata.json")
            self.assertTrue(os.path.exists(metadata_path))
            metadata = json.load(open(metadata_path, encoding="utf-8"))
            self.assertEqual(metadata["status"], "COMPLETED")
            self.assertEqual(metadata["authorization_reference"],
                             "record:owner-training-approval-2026-11")
            self.assertFalse(os.path.exists(os.path.join(td, ".training-run.lock")))

    def test_existing_run_lock_blocks_second_execution(self):
        with tempfile.TemporaryDirectory() as td:
            manifest, authorization_status = self._write_authorized_fixture(td)
            with open(os.path.join(td, ".training-run.lock"), "w", encoding="utf-8") as handle:
                handle.write("{}\n")
            with mock.patch.object(train_cli, "run_preflight", return_value=self._pass_report()), \
                 mock.patch.object(train_cli, "evaluate_training_gate",
                                   return_value={"status": "PASS", "blockers": []}), \
                 mock.patch.object(train_cli, "train_from_manifest") as training, \
                 contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(SystemExit, "training_run_lock_exists"):
                    train_cli.main([
                        "--profile", "first_training_moe", "--manifest", manifest,
                        "--authorization-status", authorization_status,
                        "--tokenizer", "t.json", "--steps", "1", "--device", "cpu",
                        "--out-dir", td,
                    ])
            training.assert_not_called()


if __name__ == "__main__":
    unittest.main()
