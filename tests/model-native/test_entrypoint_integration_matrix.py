from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native import train_cli
from atomic_native.config import AtomicModelConfig
from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.launch import build_profile, build_train_command
from atomic_native.preventive_stop import (
    OVERRIDE_JOURNAL_FILENAME,
    authorize_training_start,
    marker_path,
    write_preventive_stop_marker,
)
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import train_from_manifest, train_native


def _rows(prefix, count):
    return [
        {
            "id": f"{prefix}-{i}",
            "text": f"{prefix} entrypoint matrix document {i} with stable fixture content. " * 10,
            "source": "fixture-source",
            "license": "CC-BY-4.0",
            "provenance": f"fixture://{prefix}",
            "authorization": "record:fixture-permission",
        }
        for i in range(count)
    ]


def _authorization_status(root):
    entry = {
        "source_id": "fixture-source",
        "domain": "software_engineering",
        "investigation_completed": True,
        "legal_review_completed": True,
        "technical_review_completed": True,
        "owner_authorization": True,
        "snapshot_verified": True,
        "incorporation_authorized": True,
        "hard_block": False,
        "block_reason": None,
        "owner_decision": "APPROVED",
        "owner_authorization_reference": "record:fixture-owner-approval",
        "training_execution_authorized": True,
        "training_execution_authorization_reference": "record:fixture-training-grant",
    }
    path = os.path.join(root, "authorization.json")
    with open(path, "w", encoding="utf-8") as handle:
        json.dump({"format": "axyron-source-authorization-status-v1",
                   "execution_allowed": True,
                   "sources": {"fixture-source": entry}}, handle)
    return path


def _pass_report():
    return {"format": "atomic-preflight-report-v1", "status": "PASS",
            "blockers": [], "not_verifiable": []}


def _pass_gate():
    return {"status": "PASS", "blockers": [],
            "authorization_reference": "record:owner-approved-training-execution",
            "budget_approved_usd": 25.0,
            "estimated_max_cost_usd": 0.0}


class EntryPointIntegrationMatrixTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        self.td = self._td.name
        rows = os.path.join(self.td, "docs.jsonl")
        with open(rows, "w", encoding="utf-8") as handle:
            for row in _rows("train", 20) + _rows("validation", 6):
                handle.write(json.dumps(row) + "\n")
        ingested = ingest_jsonl_compact(rows, os.path.join(self.td, "corpus"), seed=5)
        self.manifest = ingested["manifest_path"]
        texts = [row["text"] for row in iter_compact_split(self.manifest, "train")]
        self.tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        self.tokenizer_path = os.path.join(self.td, "tokenizer.json")
        self.tokenizer.save(self.tokenizer_path)
        self.config = AtomicModelConfig(vocab_size=len(self.tokenizer), context_length=8,
                                        n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)
        self.authorization = _authorization_status(self.td)

    def tearDown(self):
        self._td.cleanup()

    def _train(self, out, **kw):
        args = dict(
            manifest_path=self.manifest, output_dir=out, config=self.config,
            tokenizer_path=self.tokenizer_path, streaming=True, steps=1,
            batch_size=2, eval_interval=10, eval_batches=1, checkpoint_interval=1,
            device="cpu", scheduler_total_steps=10,
        )
        args.update(kw)
        return train_from_manifest(**args)

    def _cli(self, out, extra=()):
        argv = [
            "--profile", "first_training_moe", "--manifest", self.manifest,
            "--authorization-status", self.authorization, "--tokenizer", self.tokenizer_path,
            "--steps", "1", "--device", "cpu", "--out-dir", out, *extra,
        ]
        return train_cli.main(argv)

    def test_cli_normal_route_funnels_common_controls_and_defaults_override_off(self):
        out = os.path.join(self.td, "cli-normal")
        with mock.patch.object(train_cli, "run_preflight", return_value=_pass_report()), \
             mock.patch.object(train_cli, "evaluate_training_gate", return_value=_pass_gate()), \
             mock.patch.object(train_cli, "train_from_manifest",
                               return_value={"step": 1, "history": [], "checkpoint": None}) as training, \
             contextlib.redirect_stdout(io.StringIO()):
            self._cli(out)
        training.assert_called_once()
        kwargs = training.call_args.kwargs
        self.assertFalse(kwargs.get("allow_resume_after_preventive_stop"))
        self.assertIsNone(kwargs.get("preventive_stop_override_reference"))
        self.assertFalse(kwargs.get("auto_resume"))
        self.assertTrue(os.path.exists(os.path.join(out, "run_metadata.json")))

    def test_cli_blocks_marker_and_does_not_call_trainer(self):
        out = os.path.join(self.td, "cli-blocked")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached",
                                     step=1, session_id="cli-s")
        with mock.patch.object(train_cli, "run_preflight", return_value=_pass_report()), \
             mock.patch.object(train_cli, "evaluate_training_gate", return_value=_pass_gate()), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, "training_stopped_preventive_resume_blocked"):
                self._cli(out)
        training.assert_not_called()

    def test_cli_requires_and_forwards_explicit_override_reference(self):
        out = os.path.join(self.td, "cli-override")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached",
                                     step=1, session_id="cli-s2")
        with mock.patch.object(train_cli, "run_preflight", return_value=_pass_report()), \
             mock.patch.object(train_cli, "evaluate_training_gate", return_value=_pass_gate()), \
             mock.patch.object(train_cli, "train_from_manifest",
                               return_value={"step": 1, "history": [], "checkpoint": None}) as training, \
             contextlib.redirect_stdout(io.StringIO()) as stdout:
            self._cli(out, [
                "--allow-resume-after-preventive-stop",
                "--preventive-stop-override-reference", "owner-ticket-AX-2026-11-17-10",
            ])
        training.assert_called_once()
        kwargs = training.call_args.kwargs
        self.assertTrue(kwargs.get("allow_resume_after_preventive_stop"))
        self.assertEqual(kwargs.get("preventive_stop_override_reference"),
                         "owner-ticket-AX-2026-11-17-10")
        self.assertIn("preventive_stop_override_requested", stdout.getvalue())
        with mock.patch.object(train_cli, "run_preflight", return_value=_pass_report()), \
             mock.patch.object(train_cli, "evaluate_training_gate", return_value=_pass_gate()), \
             mock.patch.object(train_cli, "train_from_manifest") as training, \
             contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit):
                self._cli(out, ["--allow-resume-after-preventive-stop"])
        training.assert_not_called()

    def test_launch_command_does_not_enable_override_silently(self):
        profile = build_profile("first_training_moe")
        base = build_train_command(profile, manifest_path=self.manifest,
                                   tokenizer_path=self.tokenizer_path, output_dir="out")
        self.assertIn("atomic_native.train_cli", base)
        self.assertNotIn("--allow-resume-after-preventive-stop", base)
        self.assertNotIn("--preventive-stop-override-reference", base)
        resumed = build_train_command(profile, manifest_path=self.manifest,
                                      tokenizer_path=self.tokenizer_path, output_dir="out",
                                      auto_resume=True)
        self.assertIn("--auto-resume", resumed)
        with self.assertRaisesRegex(ValueError, "preventive_stop_override_reference_required"):
            build_train_command(profile, manifest_path=self.manifest,
                                tokenizer_path=self.tokenizer_path, output_dir="out",
                                allow_resume_after_preventive_stop=True)
        explicit = build_train_command(
            profile, manifest_path=self.manifest, tokenizer_path=self.tokenizer_path,
            output_dir="out", allow_resume_after_preventive_stop=True,
            preventive_stop_override_reference="owner-ticket-AX-2026-11-17-11",
        )
        self.assertIn("--allow-resume-after-preventive-stop", explicit)
        self.assertIn("owner-ticket-AX-2026-11-17-11", explicit)
        with self.assertRaisesRegex(ValueError, "without_allow_flag"):
            build_train_command(profile, manifest_path=self.manifest,
                                tokenizer_path=self.tokenizer_path, output_dir="out",
                                preventive_stop_override_reference="owner-ticket-AX-2026-11-17-12")

    def test_direct_train_native_respects_marker_and_marker_corruption(self):
        texts = [row["text"] for row in iter_compact_split(self.manifest, "train")]
        out = os.path.join(self.td, "direct-blocked")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached",
                                     step=1, session_id="direct-s")
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            train_native(self.config, self.tokenizer, texts, texts[:3], output_dir=out,
                         steps=1, batch_size=1, eval_interval=10, eval_batches=1,
                         checkpoint_interval=1, device="cpu")
        corrupt = os.path.join(self.td, "direct-corrupt")
        os.makedirs(corrupt)
        with open(marker_path(corrupt), "w", encoding="utf-8") as handle:
            handle.write("{broken")
        with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker_unreadable"):
            train_native(self.config, self.tokenizer, texts, texts[:3], output_dir=corrupt,
                         steps=1, batch_size=1, eval_interval=10, eval_batches=1,
                         checkpoint_interval=1, device="cpu")

    def test_auto_resume_requires_a_valid_checkpoint_when_candidates_exist(self):
        out = os.path.join(self.td, "corrupt-only")
        os.makedirs(out)
        with open(os.path.join(out, "checkpoint-7.pt"), "wb") as handle:
            handle.write(b"not-a-checkpoint")
        with self.assertRaisesRegex(ValueError, "auto_resume_no_valid_checkpoint"):
            self._train(out, auto_resume=True)

    def test_valid_checkpoint_auto_resume_continues_and_incompatible_config_fails(self):
        out = os.path.join(self.td, "resume-ok")
        first = self._train(out, steps=2)
        self.assertFalse(first.get("interrupted"), first)
        second = self._train(out, auto_resume=True)
        self.assertEqual(second["step"], 3)
        self.assertEqual(int(second["resumed_from_step"]), 2)
        incompatible = AtomicModelConfig(**{**self.config.to_dict(), "n_layers": 2})
        with self.assertRaises(ValueError):
            self._train(out, config=incompatible, auto_resume=True)

    def test_checkpoint_in_stopped_directory_cannot_be_resumed_into_clean_dir(self):
        from atomic_native.torch_train import discover_latest_checkpoint

        source = os.path.join(self.td, "stopped-source")
        first = self._train(source, steps=2)
        self.assertFalse(first.get("interrupted"), first)
        checkpoint = discover_latest_checkpoint(source)
        self.assertIsNotNone(checkpoint)
        write_preventive_stop_marker(source, reason="session_budget_preventive_limit_reached",
                                     step=2, session_id="src-s")
        clean = os.path.join(self.td, "clean-target")
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            self._train(clean, resume=checkpoint)
        explicit = self._train(
            clean, resume=checkpoint, allow_resume_after_preventive_stop=True,
            preventive_stop_override_reference="owner-ticket-AX-2026-11-17-15",
        )
        self.assertEqual(explicit["step"], 3)

    def test_resume_rejects_checkpoint_ahead_of_budget_state(self):
        out = os.path.join(self.td, "budget-skew")
        first = self._train(out, steps=2)
        self.assertFalse(first.get("interrupted"), first)
        with open(os.path.join(out, "budget_session_state.json"), "w", encoding="utf-8") as handle:
            json.dump({"status": "running", "last_step": 0, "estimated_spent_usd": 0.01}, handle)
        with self.assertRaisesRegex(ValueError, "resume_checkpoint_step_exceeds_budget_state_last_step"):
            self._train(out, auto_resume=True)

    def test_budget_exhaustion_writes_marker_and_records_state(self):
        out = os.path.join(self.td, "budget")
        result = self._train(out, steps=3, session_budget_usd=0.0, gpu_hourly_cost=1000.0)
        self.assertTrue(result.get("interrupted"), result)
        self.assertTrue(os.path.exists(marker_path(out)))
        with open(os.path.join(out, "budget_session_state.json"), "r", encoding="utf-8") as handle:
            state = json.load(handle)
        self.assertEqual(state.get("status"), "stopped_preventive")
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            self._train(out)
        explicit = self._train(
            out, allow_resume_after_preventive_stop=True,
            preventive_stop_override_reference="owner-ticket-AX-2026-11-17-13",
            session_budget_usd=0.0, gpu_hourly_cost=1000.0,
        )
        self.assertTrue(explicit.get("interrupted"), explicit)
        self.assertTrue(os.path.exists(marker_path(out)))
        journal = os.path.join(out, OVERRIDE_JOURNAL_FILENAME)
        self.assertTrue(os.path.exists(journal))
        self.assertGreaterEqual(len(open(journal, encoding="utf-8").read().splitlines()), 1)

    def test_override_journal_does_not_delete_previous_stop_history(self):
        out = os.path.join(self.td, "history")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached",
                                     step=4, session_id="old")
        before = open(marker_path(out), "rb").read()
        info = authorize_training_start(
            out, allow_resume_after_preventive_stop=True,
            override_reference="owner-ticket-AX-2026-11-17-14",
        )
        self.assertTrue(info["recorded"])
        self.assertEqual(open(marker_path(out), "rb").read(), before)


if __name__ == "__main__":
    unittest.main()
