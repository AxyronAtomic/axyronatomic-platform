import json
import os
import tempfile
import unittest
from unittest import mock

from atomic_native.config import AtomicModelConfig
from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.preventive_stop import (
    OVERRIDE_JOURNAL_FILENAME,
    authorize_training_start,
    detect_prior_preventive_stop,
    marker_path,
    override_journal_path,
    read_marker,
    write_preventive_stop_marker,
)
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import discover_latest_checkpoint, train_from_manifest


def _row(i):
    return {
        "id": f"d{i}",
        "text": f"atomic stop doc {i} " * 12,
        "source": "fixture",
        "license": "CC-BY-4.0",
        "provenance": "https://example.org/src",
        "authorization": "record:fixture-permission",
    }


class PreventiveStopResumeBlockTests(unittest.TestCase):
    def setUp(self):
        self._td = tempfile.TemporaryDirectory()
        td = self._td.name
        path = os.path.join(td, "d.jsonl")
        with open(path, "w", encoding="utf-8") as f:
            for i in range(40):
                f.write(json.dumps(_row(i)) + "\n")
        corpus = os.path.join(td, "c")
        ingest_jsonl_compact(path, corpus, seed=5)
        self.mpth = os.path.join(corpus, "manifest.json")
        texts = [r["text"] for r in iter_compact_split(self.mpth, "train")]
        self.tok = ByteBPETokenizer.train(texts, vocab_size=260)
        self.tpth = os.path.join(td, "t.json")
        self.tok.save(self.tpth)
        self.cfg = AtomicModelConfig(vocab_size=len(self.tok), context_length=8, n_layers=1,
                                     d_model=16, n_heads=2, d_ff=32, seed=7)

    def tearDown(self):
        self._td.cleanup()

    def _train(self, out, **kw):
        args = dict(
            manifest_path=self.mpth, output_dir=out, config=self.cfg,
            tokenizer_path=self.tpth, streaming=True, steps=1, batch_size=2,
            eval_interval=10, eval_batches=1, checkpoint_interval=1,
            device="cpu", scheduler_total_steps=10,
        )
        args.update(kw)
        return train_from_manifest(**args)

    def test_budget_preventive_stop_writes_marker_and_blocks_accidental_resume(self):
        out = os.path.join(self._td.name, "o")
        r = self._train(out, steps=5, session_budget_usd=0.0, gpu_hourly_cost=1000.0)
        self.assertTrue(r.get("interrupted"), r)
        marker = os.path.join(out, "TRAINING_PREVENTIVE_STOP.json")
        self.assertTrue(os.path.exists(marker), os.listdir(out))
        with open(marker, "r", encoding="utf-8") as f:
            m = json.load(f)
        self.assertIn("reason", m)
        self.assertEqual(m.get("format"), "axyron-training-preventive-stop-v1")
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            self._train(out, steps=1, session_budget_usd=10.0, gpu_hourly_cost=0.0)
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            self._train(out, steps=1, session_budget_usd=10.0, gpu_hourly_cost=0.0,
                        auto_resume=True)

    def test_override_requires_explicit_non_generic_reference(self):
        out = os.path.join(self._td.name, "override")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached", step=2,
                                     session_id="s1")
        for reference in (None, "", "approved", "yes", "override", "short"):
            with self.assertRaisesRegex(RuntimeError, "explicit_override_reference_required"):
                authorize_training_start(
                    out, allow_resume_after_preventive_stop=True,
                    override_reference=reference,
                )
        self.assertFalse(os.path.exists(override_journal_path(out)))

    def test_explicit_override_is_recorded_marker_survives_and_budget_not_bypassed(self):
        out = os.path.join(self._td.name, "override-ok")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached", step=2,
                                     session_id="s1")
        before = open(marker_path(out), "rb").read()
        info = authorize_training_start(
            out, allow_resume_after_preventive_stop=True,
            override_reference="owner-ticket-AX-2026-11-17-01",
        )
        self.assertTrue(info["acknowledged"])
        self.assertTrue(os.path.exists(marker_path(out)))
        self.assertEqual(open(marker_path(out), "rb").read(), before)
        journal = os.path.join(out, OVERRIDE_JOURNAL_FILENAME)
        self.assertTrue(os.path.exists(journal))
        with open(journal, "r", encoding="utf-8") as f:
            records = [json.loads(line) for line in f if line.strip()]
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]["reference"], "owner-ticket-AX-2026-11-17-01")
        self.assertEqual(records[0]["prior_stop_reason"], "session_budget_preventive_limit_reached")
        # Override only bypasses the marker; a still-exhausted session budget stops again.
        r = self._train(out, steps=1, session_budget_usd=0.0, gpu_hourly_cost=1000.0,
                        allow_resume_after_preventive_stop=True,
                        preventive_stop_override_reference="owner-ticket-AX-2026-11-17-01")
        self.assertTrue(r.get("interrupted"), r)

    def test_environment_variable_cannot_enable_override(self):
        out = os.path.join(self._td.name, "env")
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached", step=1,
                                     session_id="s1")
        env = {
            "ALLOW_RESUME_AFTER_PREVENTIVE_STOP": "1",
            "AXYRON_ALLOW_RESUME_AFTER_PREVENTIVE_STOP": "true",
            "TRAINING_PREVENTIVE_STOP_OVERRIDE": "yes",
        }
        with mock.patch.dict(os.environ, env, clear=False):
            with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
                authorize_training_start(out)

    def test_corrupt_or_incomplete_marker_always_fails_closed(self):
        for index, payload in enumerate((
            "{not-json",
            "[]",
            json.dumps({"format": "axyron-training-preventive-stop-v1"}),
            json.dumps({"format": "wrong", "reason": "budget", "step": 1, "timestamp": "t"}),
            json.dumps({"format": "axyron-training-preventive-stop-v1", "reason": "", "step": 1, "timestamp": "t"}),
            json.dumps({"format": "axyron-training-preventive-stop-v1", "reason": "budget", "step": "x", "timestamp": "t"}),
        )):
            out = os.path.join(self._td.name, f"corrupt-{index}")
            os.makedirs(out)
            with open(marker_path(out), "w", encoding="utf-8") as f:
                f.write(payload)
            with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker|marker_"):
                authorize_training_start(out)
            with self.assertRaisesRegex(RuntimeError, "preventive_stop_marker|marker_"):
                authorize_training_start(
                    out, allow_resume_after_preventive_stop=True,
                    override_reference="owner-ticket-AX-2026-11-17-02",
                )

    def test_unreadable_budget_state_fails_closed_even_without_marker(self):
        out = os.path.join(self._td.name, "badstate")
        os.makedirs(out)
        with open(os.path.join(out, "budget_session_state.json"), "w", encoding="utf-8") as f:
            f.write("{truncated")
        with self.assertRaisesRegex(RuntimeError, "budget_state_unreadable"):
            authorize_training_start(out)
        with self.assertRaisesRegex(RuntimeError, "budget_state_unreadable"):
            self._train(out)

    def test_deleted_marker_but_stopped_budget_state_still_blocks(self):
        out = os.path.join(self._td.name, "history")
        os.makedirs(out)
        with open(os.path.join(out, "budget_session_state.json"), "w", encoding="utf-8") as f:
            json.dump({"status": "stopped_preventive",
                       "stop_reason": "session_budget_preventive_limit_reached"}, f)
        prior = detect_prior_preventive_stop(out)
        self.assertEqual(prior["source"], "budget_state")
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            authorize_training_start(out)

    def test_valid_checkpoint_does_not_bypass_preventive_stop(self):
        out = os.path.join(self._td.name, "ckpt-bypass")
        r = self._train(out, steps=2)
        self.assertIsNotNone(discover_latest_checkpoint(out))
        self.assertFalse(r.get("interrupted"), r)
        write_preventive_stop_marker(out, reason="session_budget_preventive_limit_reached", step=2,
                                     session_id="s-after")
        with self.assertRaisesRegex(RuntimeError, "training_stopped_preventive_resume_blocked"):
            self._train(out, steps=1, auto_resume=True)
        self.assertTrue(os.path.exists(marker_path(out)))

    def test_marker_validation_accepts_written_marker(self):
        out = os.path.join(self._td.name, "valid")
        write_preventive_stop_marker(out, reason="project_budget_preventive_limit_reached", step=3,
                                     session_id="s3")
        marker = read_marker(out)
        self.assertEqual(marker["step"], 3)
        self.assertEqual(marker["session_id"], "s3")


if __name__ == "__main__":
    unittest.main()
