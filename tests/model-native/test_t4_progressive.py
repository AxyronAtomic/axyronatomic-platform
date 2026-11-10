import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[2]
PROG = REPO_ROOT / "training" / "native" / "t4_progressive"


def load_mod(name, filename):
    path = PROG / filename
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


config = load_mod("t4prog_config", "config.py")
evidence = load_mod("t4prog_evidence", "evidence.py")
publish = load_mod("t4prog_publish_hf", "publish_hf.py")
prog = load_mod("t4prog_progressive_train", "progressive_train.py")


class T4ProgressiveConfigTests(unittest.TestCase):
    def test_default_plan_valid_and_safe(self):
        plan = config.default_plan(publish_enabled=False)
        self.assertEqual(plan["audited_engine_commit"], config.AUDITED_ENGINE_COMMIT)
        self.assertEqual(plan["merge_commit_pr16"], config.MERGE_COMMIT_PR16)
        self.assertEqual(config.validate_plan(plan), [])
        self.assertFalse(plan["publish"]["enabled"])
        self.assertTrue(plan["publish"]["publish_only_verified"])
        self.assertTrue(plan["publish"]["never_overwrite_existing_versions"])
        self.assertTrue(plan["publish"]["no_per_step_upload"])
        self.assertFalse(plan["safety"]["allow_memory_override"])
        ladder = plan["ladder"]
        self.assertGreaterEqual(len(ladder), 2)
        self.assertEqual(ladder[0]["id"], "probe-micro")
        self.assertEqual(ladder[1]["model_config_kwargs"]["n_layers"], 2)
        self.assertEqual(ladder[1]["model_config_kwargs"]["d_model"], 64)

    def test_default_plan_publish_enabled_still_safe(self):
        plan = config.default_plan(publish_enabled=True)
        self.assertTrue(plan["publish"]["enabled"])
        self.assertEqual(config.validate_plan(plan), [])

    def test_validate_plan_rejects_bad_cases(self):
        plan = config.default_plan()
        plan["audited_engine_commit"] = "bad"
        self.assertIn("audited_engine_commit_mismatch", config.validate_plan(plan))
        plan = config.default_plan(publish_enabled=True)
        plan["publish"]["never_overwrite_existing_versions"] = False
        self.assertIn("publish_must_not_overwrite", config.validate_plan(plan))
        plan = config.default_plan()
        plan["ladder"][0]["model_config_kwargs"]["n_layers"] = 0
        self.assertTrue(any("invalid_model_config" in e for e in config.validate_plan(plan)))

    def test_init_plan_cli_writes_valid_json(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "plan.json"
            rc = prog.main(["init-plan", "--out", str(out)])
            self.assertEqual(rc, 0)
            plan = json.loads(out.read_text())
            self.assertEqual(config.validate_plan(plan), [])
            # hash stability and file written
            self.assertTrue(out.exists())
            self.assertEqual(config.stable_json_sha256(plan), config.stable_json_sha256(json.loads(out.read_text())))


class T4ProgressiveEvidenceTests(unittest.TestCase):
    def test_persistent_out_dir(self):
        ok, reason = evidence.is_persistent_out_dir(Path("/content/drive/MyDrive/x"))
        self.assertTrue(ok); self.assertEqual(reason, "google_drive_path")
        ok, reason = evidence.is_persistent_out_dir(Path("/content/x"))
        self.assertFalse(ok)
        ok, reason = evidence.is_persistent_out_dir(Path("/tmp/x"))
        self.assertFalse(ok)

    def test_checkpoint_inventory(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / "checkpoint-last.pt").write_bytes(b"abc")
            (p / "checkpoint-last.pt.manifest.json").write_text(json.dumps({"checkpoint_sha256": "x"}))
            inv = evidence.checkpoint_inventory(p)
            self.assertEqual(len(inv), 1)
            self.assertEqual(inv[0]["name"], "checkpoint-last.pt")
            self.assertIn("sha256", inv[0])
            self.assertEqual(inv[0]["manifest"]["checkpoint_sha256"], "x")


class T4ProgressivePublishTests(unittest.TestCase):
    def _make_verified_run_dir(self, d):
        p = Path(d)
        ckpt = p / "checkpoint-last.pt"
        ckpt.write_bytes(b"checkpoint-bytes")
        digest = publish._sha256_file(ckpt)
        (p / "checkpoint-last.pt.manifest.json").write_text(json.dumps({
            "checkpoint_sha256": digest,
            "lineage": {"initialization": "random_normal", "base_weights": None, "teacher_model": None, "atomic_1_1_used": False, "pretrained_weights_used": False},
        }))
        for name in ("tokenizer.json", "lineage.json", "evaluation_report.json", "run_summary.json"):
            (p / name).write_text("{}")
        summary = {
            "run_id": "p2-64d-64ctx", "steps_completed": 20, "parameters": 1234,
            "essential_evidence_complete": True,
            "checkpoint_integrity_verified": True,
            "checkpoint_corpus_verified": True,
            "checkpoint_lineage_native_ok": True,
            "test_split_used_for_training": False,
            "manifest_sha256": "m" * 64,
            "checkpoint_path": str(ckpt),
            "evaluation_report_path": str(p / "evaluation_report.json"),
            "split_metrics": {"test": {"loss": 1.0}},
        }
        return p, summary

    def test_verify_checkpoint_for_publish_ok(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            checks = publish.verify_checkpoint_for_publish(run_dir, summary)
            self.assertTrue(checks["ok"], checks)

    def test_verify_checkpoint_rejects_bad_digest_and_missing(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            (run_dir / "checkpoint-last.pt").write_bytes(b"tampered")
            checks = publish.verify_checkpoint_for_publish(run_dir, summary)
            self.assertFalse(checks["ok"])
            self.assertTrue(any("checkpoint_sha256_mismatch" in e or "mismatch" in e for e in checks["errors"]), checks)

    def test_publish_disabled_returns_no_attempt(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            plan = config.default_plan(publish_enabled=False)
            rec = publish.publish_verified_checkpoint(run_dir, summary, plan, "e", "p", "m")
            self.assertFalse(rec["attempted"])
            self.assertFalse(rec["published"])
            self.assertEqual(rec["reason"], "publish_disabled")

    def test_publish_enabled_without_token_does_not_attempt_upload(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            plan = config.default_plan(publish_enabled=True)
            plan["publish"]["every_n_successful_runs"] = 1
            for k in ("HF_TOKEN", "HUGGINGFACE_TOKEN", "HUGGINGFACE_HUB_TOKEN"):
                os.environ.pop(k, None)
            rec = publish.publish_verified_checkpoint(run_dir, summary, plan, "e", "p", "m")
            self.assertFalse(rec["published"])
            self.assertEqual(rec["reason"], "hf_token_not_found_in_safe_env")

    def test_publish_never_overwrites_existing_version(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            plan = config.default_plan(publish_enabled=True)
            plan["publish"]["every_n_successful_runs"] = 1
            os.environ["HF_TOKEN"] = "secret-test-token-value"
            try:
                fake_api = mock.Mock()
                fake_api.list_repo_files.return_value = ["verified-runs/p2-64d-64ctx-step20-params1234/checkpoint-last.pt"]
                fake_hub = mock.Mock()
                fake_hub.HfApi.return_value = fake_api
                with mock.patch.dict(sys.modules, {"huggingface_hub": fake_hub}):
                    rec = publish.publish_verified_checkpoint(run_dir, summary, plan, "e", "p", "m")
                self.assertTrue(rec["attempted"])
                self.assertFalse(rec["published"])
                self.assertEqual(rec["reason"], "version_already_exists_no_overwrite")
                fake_api.upload_folder.assert_not_called()
                # ensure token not in serialized record
                self.assertNotIn("secret-test-token-value", json.dumps(rec))
            finally:
                os.environ.pop("HF_TOKEN", None)


class T4ProgressiveRunnerSafetyTests(unittest.TestCase):
    def test_run_rejects_ephemeral_out_dir(self):
        with tempfile.TemporaryDirectory() as d:
            plan_path = Path(d) / "plan.json"
            manifest = Path(d) / "m.json"
            plan_path.write_text(json.dumps(config.default_plan()))
            manifest.write_text("{}")
            with self.assertRaises(prog.SafeStop) as ctx:
                prog.run_progressive(plan_path, manifest, Path("/tmp/ephemeral"), Path(d), Path(d), expected_prep="a"*40)
            self.assertIn("out_dir_must_be_persistent", str(ctx.exception))

    def test_run_rejects_invalid_plan(self):
        with tempfile.TemporaryDirectory() as d:
            plan_path = Path(d) / "plan.json"
            manifest = Path(d) / "m.json"
            bad = config.default_plan(); bad["audited_engine_commit"] = "x"
            plan_path.write_text(json.dumps(bad))
            manifest.write_text("{}")
            with self.assertRaises(prog.SafeStop) as ctx:
                prog.run_progressive(plan_path, manifest, Path(d)/"out", Path(d), Path(d), expected_prep="a"*40, require_persistent_out_dir=False)
            self.assertIn("invalid_plan", str(ctx.exception))

    def test_init_plan_via_module_main(self):
        # already covered but ensure callable
        self.assertTrue(callable(prog.main))


if __name__ == "__main__":
    unittest.main()
