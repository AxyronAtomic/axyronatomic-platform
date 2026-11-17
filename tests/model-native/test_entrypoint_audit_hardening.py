from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native import train_cli
from atomic_native import torch_train
from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.config import AtomicModelConfig
from atomic_native.execution_gate import evaluate_training_gate
from atomic_native.first_training import DEFAULT_CONFIG, run as run_first_training
from atomic_native.launch import build_profile, build_train_command
from atomic_native.preventive_stop import (
    authorize_checkpoint_resume,
    authorize_training_start,
    marker_path,
    read_marker,
    write_preventive_stop_marker,
)
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import discover_latest_checkpoint, train_from_manifest
from atomic_native.training_budget import BudgetController, BudgetState


def _rows(prefix, count):
    return [
        {
            "id": f"{prefix}-{i}",
            "text": f"{prefix} audit hardening document {i} with stable fixture content. " * 10,
            "source": "fixture-source",
            "license": "CC-BY-4.0",
            "provenance": f"fixture://{prefix}",
            "authorization": "record:fixture-permission",
        }
        for i in range(count)
    ]


class AuditStateValidationTests(unittest.TestCase):
    def test_incomplete_budget_state_is_not_treated_as_absent(self):
        for index, payload in enumerate((
            {},
            {"last_step": 0, "estimated_spent_usd": 0.0},
            {"status": "running", "estimated_spent_usd": 0.0},
            {"status": "running", "last_step": "3", "estimated_spent_usd": 0.0},
            {"status": "running", "last_step": 0, "estimated_spent_usd": "0.1"},
        )):
            with tempfile.TemporaryDirectory() as td:
                with open(os.path.join(td, "budget_session_state.json"), "w", encoding="utf-8") as handle:
                    json.dump(payload, handle)
                with self.subTest(payload=payload):
                    with self.assertRaisesRegex(RuntimeError, "budget_state_"):
                        authorize_training_start(td)
                    with self.assertRaisesRegex(RuntimeError, "budget_state_"):
                        authorize_training_start(
                            td, allow_resume_after_preventive_stop=True,
                            override_reference="owner-ticket-AX-2026-11-17-30",
                        )

    def test_stopped_budget_state_without_last_step_still_blocks(self):
        with tempfile.TemporaryDirectory() as td:
            with open(os.path.join(td, "budget_session_state.json"), "w", encoding="utf-8") as handle:
                json.dump({"status": "stopped_preventive",
                           "stop_reason": "session_budget_preventive_limit_reached"}, handle)
            with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
                authorize_training_start(td)

    def test_marker_timestamp_must_be_timezone_aware_iso(self):
        for timestamp in ("not-a-timestamp", "2026-11-17T10:00:00"):
            with tempfile.TemporaryDirectory() as td:
                path = marker_path(td)
                with open(path, "w", encoding="utf-8") as handle:
                    json.dump({"format": "axyron-training-preventive-stop-v1",
                               "reason": "session_budget_preventive_limit_reached",
                               "step": 1, "timestamp": timestamp}, handle)
                with self.subTest(timestamp=timestamp):
                    with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker_timestamp"):
                        read_marker(td)
                    with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker_timestamp"):
                        authorize_training_start(td)

    def test_marker_directory_fails_closed(self):
        with tempfile.TemporaryDirectory() as td:
            os.makedirs(marker_path(td))
            with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker_unreadable"):
                authorize_training_start(td)

    def test_dangling_marker_symlink_fails_closed(self):
        with tempfile.TemporaryDirectory() as td:
            os.symlink(os.path.join(td, "missing-target.json"), marker_path(td))
            with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker_vanished_after_stat"):
                authorize_training_start(td)


class EntrypointArgumentAuditTests(unittest.TestCase):
    def test_cli_rejects_resume_and_auto_resume_together(self):
        with tempfile.TemporaryDirectory() as td:
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    train_cli.main([
                        "--profile", "first_training_moe", "--manifest", "m.json",
                        "--out-dir", td, "--resume", "checkpoint-last.pt",
                        "--auto-resume",
                    ])

    def test_launch_builder_rejects_resume_and_auto_resume_together(self):
        profile = build_profile("first_training_moe")
        with self.assertRaisesRegex(ValueError, "resume_and_auto_resume_are_mutually_exclusive"):
            build_train_command(
                profile, manifest_path="m.json", tokenizer_path="t.json",
                output_dir="out", resume="checkpoint-last.pt", auto_resume=True,
            )

    def test_cli_marker_stop_happens_before_preflight(self):
        with tempfile.TemporaryDirectory() as td:
            write_preventive_stop_marker(
                td, reason="session_budget_preventive_limit_reached",
                step=1, session_id="cli-early",
            )
            with mock.patch.object(train_cli, "run_preflight") as preflight, \
                 contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(SystemExit, "training_stopped_preventive_resume_blocked"):
                    train_cli.main([
                        "--profile", "first_training_moe", "--manifest", "m.json",
                        "--out-dir", td,
                    ])
            preflight.assert_not_called()

    def test_checkpoint_embedded_stop_requires_override_even_in_clean_directory(self):
        checkpoint = {"step": 4, "metrics": {
            "budget_preventive": True,
            "reason": "session_budget_preventive_limit_reached",
        }}
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
                authorize_checkpoint_resume(td, checkpoint=checkpoint)
            info = authorize_checkpoint_resume(
                td, checkpoint=checkpoint, allow_resume_after_preventive_stop=True,
                override_reference="owner-ticket-AX-2026-11-17-30",
            )
            self.assertTrue(info["recorded"])
            self.assertEqual(info["prior_stop_source"], "checkpoint")
            with open(info["journal"], "r", encoding="utf-8") as handle:
                records = [json.loads(line) for line in handle if line.strip()]
            self.assertEqual(records[0]["prior_stop"]["checkpoint_step"], 4)

    def test_negative_or_non_finite_budget_arguments_are_rejected(self):
        for flag, value in (
            ("--session-budget-usd", "nan"),
            ("--project-budget-usd", "-1"),
            ("--budget-margin-ratio", "inf"),
            ("--budget-margin-usd", "-0.5"),
        ):
            with tempfile.TemporaryDirectory() as td, contextlib.redirect_stderr(io.StringIO()):
                with self.subTest(flag=flag, value=value):
                    with self.assertRaises(SystemExit):
                        train_cli.main([
                            "--profile", "first_training_moe", "--manifest", "m.json",
                            "--out-dir", td, flag, value,
                        ])

    def test_legacy_fixture_programmatic_execute_is_disabled(self):
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "must-not-exist")
            with mock.patch("atomic_native.first_training._require_training_authorization"):
                with self.assertRaisesRegex(RuntimeError, "legacy_fixture_training_disabled"):
                    run_first_training(
                        DEFAULT_CONFIG, Path(out),
                        execute=True, device="cpu", confirm_training_window=True,
                    )
            self.assertFalse(os.path.exists(out))


class CheckpointSelectionAndBudgetAlignmentTests(unittest.TestCase):
    def test_discovery_prefers_highest_verified_step_over_newer_mtime(self):
        with tempfile.TemporaryDirectory() as td:
            older = os.path.join(td, "checkpoint-9.pt")
            newer = os.path.join(td, "checkpoint-5.pt")
            for path in (older, newer):
                with open(path, "wb") as handle:
                    handle.write(b"placeholder")
            os.utime(newer, (2000, 2000))
            os.utime(older, (1000, 1000))

            def fake_read(path):
                step = int(os.path.basename(path)[len("checkpoint-"):-3])
                return {"payload": {"step": step}}

            with mock.patch.object(torch_train, "read_training_checkpoint", side_effect=fake_read):
                self.assertEqual(discover_latest_checkpoint(td), older)

    def test_discovery_skips_incomplete_highest_step(self):
        with tempfile.TemporaryDirectory() as td:
            valid = os.path.join(td, "checkpoint-3.pt")
            broken = os.path.join(td, "checkpoint-7.pt")
            for path in (valid, broken):
                with open(path, "wb") as handle:
                    handle.write(b"placeholder")

            def fake_read(path):
                if path == broken:
                    raise ValueError("checkpoint_digest_mismatch")
                return {"payload": {"step": 3}}

            with mock.patch.object(torch_train, "read_training_checkpoint", side_effect=fake_read):
                self.assertEqual(discover_latest_checkpoint(td), valid)


class ResumeBudgetAlignmentFixtureTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.td = self._td.name
        rows = os.path.join(self.td, "docs.jsonl")
        with open(rows, "w", encoding="utf-8") as handle:
            for row in _rows("train", 20) + _rows("validation", 6):
                handle.write(json.dumps(row) + "\n")
        self.manifest = ingest_jsonl_compact(rows, os.path.join(self.td, "corpus"), seed=5)["manifest_path"]
        texts = [row["text"] for row in iter_compact_split(self.manifest, "train")]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        self.tokenizer_path = os.path.join(self.td, "tokenizer.json")
        tokenizer.save(self.tokenizer_path)
        self.config = AtomicModelConfig(
            vocab_size=len(tokenizer), context_length=8, n_layers=1,
            d_model=16, n_heads=2, d_ff=32, seed=11,
        )

    def tearDown(self):
        self._td.cleanup()

    def _train(self, out, **kwargs):
        values = dict(
            manifest_path=self.manifest, output_dir=out, config=self.config,
            tokenizer_path=self.tokenizer_path, streaming=True, steps=2,
            batch_size=2, eval_interval=10, eval_batches=1,
            checkpoint_interval=1, device="cpu", scheduler_total_steps=10,
        )
        values.update(kwargs)
        return train_from_manifest(**values)

    def test_checkpoint_copied_without_marker_or_budget_state_is_still_blocked(self):
        source = os.path.join(self.td, "stopped")
        result = self._train(
            source, steps=5, session_budget_usd=0.0, gpu_hourly_cost=1000.0,
        )
        self.assertTrue(result.get("interrupted"), result)
        checkpoint = discover_latest_checkpoint(source)
        target = os.path.join(self.td, "copied")
        shutil.copytree(source, target, symlinks=True)
        for name in ("TRAINING_PREVENTIVE_STOP.json", "budget_session_state.json",
                     "preventive_stop_override.jsonl"):
            path = os.path.join(target, name)
            if os.path.exists(path):
                os.remove(path)
        copied_checkpoint = os.path.join(target, os.path.basename(checkpoint))
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked:.*source=checkpoint"):
            self._train(target, steps=1, resume=copied_checkpoint,
                        session_budget_usd=10.0, gpu_hourly_cost=0.0)

    def test_resume_source_budget_state_must_not_lag_checkpoint(self):
        source = os.path.join(self.td, "source")
        result = self._train(source)
        self.assertFalse(result.get("interrupted"), result)
        checkpoint = discover_latest_checkpoint(source)
        self.assertIsNotNone(checkpoint)
        with open(os.path.join(source, "budget_session_state.json"), "w", encoding="utf-8") as handle:
            json.dump({"status": "running", "last_step": 0, "estimated_spent_usd": 0.01}, handle)
        target = os.path.join(self.td, "target")
        with self.assertRaisesRegex(
            ValueError, "resume_source.*budget_state_last_step"
        ):
            self._train(target, steps=1, resume=checkpoint)

    def test_resume_target_budget_state_must_not_lag_checkpoint(self):
        source = os.path.join(self.td, "source2")
        result = self._train(source)
        self.assertFalse(result.get("interrupted"), result)
        checkpoint = discover_latest_checkpoint(source)
        target = os.path.join(self.td, "target2")
        os.makedirs(target)
        with open(os.path.join(target, "budget_session_state.json"), "w", encoding="utf-8") as handle:
            json.dump({"status": "running", "last_step": 0, "estimated_spent_usd": 0.01}, handle)
        with self.assertRaisesRegex(
            ValueError, "resume_checkpoint_step_exceeds_budget_state_last_step"
        ):
            self._train(target, steps=1, resume=checkpoint)


class NonFiniteBudgetFailClosedTests(unittest.TestCase):
    def test_execution_gate_rejects_nan_cost_bound(self):
        for rate in (float("nan"), float("inf")):
            report = evaluate_training_gate(
                profile_name="first_training_moe",
                authorization_reference="record:owner-approved-training-execution",
                budget_approved_usd=25.0, gpu_hourly_cost=rate,
                max_wall_clock_seconds=3600.0, world_size=1,
            )
            with self.subTest(rate=rate):
                self.assertEqual(report["status"], "BLOCKED")
                self.assertIn("budget_cost_bound_missing", report["blockers"])

    def test_execution_gate_rejects_nan_wall_clock(self):
        report = evaluate_training_gate(
            profile_name="first_training_moe",
            authorization_reference="record:owner-approved-training-execution",
            budget_approved_usd=25.0, gpu_hourly_cost=2.0,
            max_wall_clock_seconds=float("nan"), world_size=1,
        )
        self.assertEqual(report["status"], "BLOCKED")
        self.assertIn("budget_cost_bound_missing", report["blockers"])

    def test_budget_state_rejects_non_finite_accounting(self):
        for field, value in (
            ("gpu_hourly_cost_usd", float("nan")),
            ("session_budget_usd", float("inf")),
            ("project_budget_usd", float("nan")),
            ("preventive_margin_ratio", float("nan")),
            ("estimated_spent_usd", float("inf")),
        ):
            with self.subTest(field=field):
                with self.assertRaisesRegex(ValueError, "invalid_budget_state_"):
                    BudgetState(**{field: value})

    def test_budget_controller_rejects_non_finite_elapsed_and_spend(self):
        with tempfile.TemporaryDirectory() as td:
            state = BudgetState(session_budget_usd=1.0, gpu_hourly_cost_usd=2.0, world_size=1)
            controller = BudgetController(td, state)
            with self.assertRaisesRegex(ValueError, "invalid_budget_elapsed_seconds"):
                controller.estimate_cost_usd(float("nan"))
            with self.assertRaisesRegex(ValueError, "invalid_budget_estimated_spend"):
                controller.should_stop(float("nan"))
            with self.assertRaisesRegex(ValueError, "invalid_budget_estimated_spend"):
                controller.record_stop(estimated_spent_usd=float("inf"))

    def test_programmatic_training_rejects_non_finite_cost_bounds(self):
        with tempfile.TemporaryDirectory() as td:
            for kwargs in (
                {"gpu_hourly_cost": float("nan")},
                {"gpu_hourly_cost": float("inf")},
                {"max_wall_clock_seconds": float("nan")},
                {"session_budget_usd": float("nan")},
                {"project_budget_usd": float("inf")},
                {"budget_margin_ratio": float("nan")},
                {"budget_margin_usd": float("inf")},
            ):
                with self.subTest(kwargs=kwargs):
                    with self.assertRaisesRegex(ValueError, "invalid_"):
                        torch_train._train_native_impl(
                            config=None, tokenizer=None, train_texts=[],
                            validation_texts=[], output_dir=td, **kwargs,
                        )


if __name__ == "__main__":
    unittest.main()
