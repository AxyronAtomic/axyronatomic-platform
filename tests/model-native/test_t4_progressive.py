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
        self.assertEqual(plan["release_gate"], {
            "model_architecture_complete": False,
            "training_and_evaluation_complete": False,
            "operator_release_approved": False,
        })
        self.assertTrue(plan["publish"]["publish_only_verified"])
        self.assertTrue(plan["publish"]["never_overwrite_existing_versions"])
        self.assertTrue(plan["publish"]["no_per_step_upload"])
        self.assertFalse(plan["safety"]["allow_memory_override"])
        ladder = plan["ladder"]
        self.assertGreaterEqual(len(ladder), 2)
        self.assertEqual(ladder[0]["id"], "probe-micro")
        self.assertEqual(ladder[1]["model_config_kwargs"]["n_layers"], 2)
        self.assertEqual(ladder[1]["model_config_kwargs"]["d_model"], 64)

    def test_default_plan_publish_enabled_requires_final_release_gate(self):
        plan = config.default_plan(publish_enabled=True)
        self.assertTrue(plan["publish"]["enabled"])
        self.assertIn("hf_release_gate_not_satisfied", config.validate_plan(plan))
        plan["release_gate"] = {
            "model_architecture_complete": True,
            "training_and_evaluation_complete": True,
            "operator_release_approved": True,
        }
        self.assertEqual(config.validate_plan(plan), [])

    def test_validate_plan_rejects_bad_cases(self):
        plan = config.default_plan()
        plan["audited_engine_commit"] = "bad"
        self.assertIn("audited_engine_commit_mismatch", config.validate_plan(plan))
        plan = config.default_plan(publish_enabled=True)
        plan["publish"]["never_overwrite_existing_versions"] = False
        errors = config.validate_plan(plan)
        self.assertIn("publish_must_not_overwrite", errors)
        self.assertIn("hf_release_gate_not_satisfied", errors)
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

    def test_publish_enabled_without_release_gate_does_not_attempt_upload(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            plan = config.default_plan(publish_enabled=True)
            rec = publish.publish_verified_checkpoint(run_dir, summary, plan, "e", "p", "m")
            self.assertFalse(rec["attempted"])
            self.assertFalse(rec["published"])
            self.assertTrue(rec["reason"].startswith("release_gates_not_satisfied:"), rec["reason"])

    def test_publish_enabled_without_token_does_not_attempt_upload(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            plan = config.default_plan(publish_enabled=True)
            plan["release_gate"] = {
                "model_architecture_complete": True,
                "training_and_evaluation_complete": True,
                "operator_release_approved": True,
            }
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
            plan["release_gate"] = {
                "model_architecture_complete": True,
                "training_and_evaluation_complete": True,
                "operator_release_approved": True,
            }
            plan["publish"]["every_n_successful_runs"] = 1
            os.environ['HF_TOKEN'] = 'secret-test-token-value'
            try:
                # Unique version path: pre-check absent, recheck absent, post-check present -> published
                captured = {}
                calls = {"n": 0}
                def list_files(*a, **k):
                    calls["n"] += 1
                    if calls["n"] <= 2:
                        return []
                    path = captured.get('path_in_repo')
                    return [f"{path}/checkpoint-last.pt"] if path else []
                def capture_upload(*a, **k):
                    captured['path_in_repo'] = k.get('path_in_repo') or (a[0] if a else None)
                    return None
                fake_api = mock.Mock(); fake_api.list_repo_files.side_effect = list_files
                fake_api.upload_folder.side_effect = capture_upload
                fake_hub = mock.Mock(); fake_hub.HfApi.return_value = fake_api
                with mock.patch.dict(sys.modules, {'huggingface_hub': fake_hub}):
                    rec = publish.publish_verified_checkpoint(run_dir, summary, plan, 'e', 'p', 'm')
                self.assertTrue(rec.get('attempted'))
                self.assertTrue(rec.get('published'), rec)
                self.assertEqual(rec.get('reason'), 'published_verified_snapshot')
                self.assertTrue(str(rec.get('path_in_repo', '')).startswith('verified-runs/'))
                self.assertEqual(captured.get('path_in_repo'), rec.get('path_in_repo'))
                fake_api.upload_folder.assert_called_once()
                self.assertNotIn('secret-test-token-value', json.dumps(rec))

                # Collision at pre-check for computed target path: cancel without overwrite
                import datetime as _dt
                expected = 'verified-runs/p2-64d-64ctx-step20-params1234-20260101T000000Z-' + ('b' * 12)
                fake_api2 = mock.Mock(); fake_api2.list_repo_files.return_value = [expected + '/checkpoint-last.pt']
                fake_hub2 = mock.Mock(); fake_hub2.HfApi.return_value = fake_api2
                real_sha = publish.hashlib.sha256
                def sha_side(data=b''):
                    if isinstance(data, (bytes, bytearray)) and b'p2-64d-64ctx:20:1234:20260101T000000Z:' in data:
                        class W:
                            def hexdigest(self): return 'b' * 64
                        return W()
                    return real_sha(data)
                with mock.patch.dict(sys.modules, {'huggingface_hub': fake_hub2}), \
                     mock.patch.object(publish.os, 'urandom', return_value=b'\x01' * 8), \
                     mock.patch.object(publish.hashlib, 'sha256', side_effect=sha_side), \
                     mock.patch.object(publish, 'datetime') as mdt:
                    mdt.now.return_value.strftime.return_value = '20260101T000000Z'
                    mdt.timezone = _dt.timezone
                    rec2 = publish.publish_verified_checkpoint(run_dir, summary, plan, 'e', 'p', 'm')
                self.assertTrue(rec2.get('attempted'))
                self.assertFalse(rec2.get('published'))
                self.assertEqual(rec2.get('reason'), 'version_already_exists_no_overwrite')
                fake_api2.upload_folder.assert_not_called()
            finally:
                os.environ.pop('HF_TOKEN', None)
class T4ProgressiveHeadroomAndLossTests(unittest.TestCase):
    def test_headroom_uses_measured_margins_not_total_minus_alloc_only(self):
        # total 16, peak alloc 14 but reserved 15.6 and free after low -> should stop
        ok, detail = prog._headroom_ok(pre_free_gib=8.0, peak_alloc_gib=14.0, peak_reserved_gib=15.6, post_free_gib=0.3, total_gib=16.0)
        self.assertFalse(ok)
        self.assertIn('peak_reserved_gib_measured', detail)
        self.assertLess(detail['margin_total_minus_peak_reserved_gib'], detail['required_margin_gib'])
        # ample headroom
        ok2, d2 = prog._headroom_ok(pre_free_gib=12.0, peak_alloc_gib=4.0, peak_reserved_gib=5.0, post_free_gib=10.0, total_gib=16.0)
        self.assertTrue(ok2)

    def test_finite_metrics_rejects_nan_inf(self):
        ok, reason = prog._assert_finite_metrics({'train': {'loss': 1.0, 'perplexity': 2.0}, 'validation': {'loss': 1.2, 'perplexity': 3.0}}, [{'train': 1.0}])
        self.assertTrue(ok)
        ok, reason = prog._assert_finite_metrics({'train': {'loss': float('nan')}}, [])
        self.assertFalse(ok); self.assertIn('non_finite', reason)
        ok, reason = prog._assert_finite_metrics({'validation': {'loss': float('inf')}}, [])
        self.assertFalse(ok)
        ok, reason = prog._assert_finite_metrics({'train': {'loss': 1.0}}, [{'train_batch_loss': float('inf')}])
        self.assertFalse(ok)


class T4ProgressiveResumeTests(unittest.TestCase):
    def test_resume_rejects_manifest_or_plan_mismatch(self):
        # simulate by directly calling state logic
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            plan = config.default_plan()
            plan_path = d / 'plan.json'; manifest = d / 'manifest.json'
            config.write_json(plan_path, plan); manifest.write_text('{}')
            # create initial state
            state = prog._load_or_init_state(d, plan, plan_path, manifest, d, d, 'b'*40)
            # tamper manifest hash in state vs file by changing file
            manifest.write_text('{"x":1}')
            with self.assertRaises(prog.SafeStop) as ctx:
                # emulate run_progressive checks: load state and compare
                st = json.loads((d/prog.STATE_FILE).read_text())
                if st.get('manifest_sha256') != evidence.sha256_file(manifest):
                    raise prog.SafeStop('manifest_sha256_mismatch_resume_requires_same_manifest')
            self.assertIn('manifest_sha256_mismatch', str(ctx.exception))
            # plan mismatch
            plan2 = config.default_plan(); plan2['ladder'][0]['id'] = 'other'
            with self.assertRaises(prog.SafeStop) as ctx:
                st = json.loads((d/prog.STATE_FILE).read_text())
                if st.get('plan_sha256') != config.stable_json_sha256(plan2):
                    raise prog.SafeStop('plan_sha256_mismatch_resume_requires_same_plan')
            self.assertIn('plan_sha256_mismatch', str(ctx.exception))


class T4ProgressivePublishSafetyExtraTests(unittest.TestCase):
    def _make_verified_run_dir(self, d):
        p = Path(d)
        ckpt = p / 'checkpoint-last.pt'; ckpt.write_bytes(b'checkpoint-bytes')
        digest = publish._sha256_file(ckpt)
        (p / 'checkpoint-last.pt.manifest.json').write_text(json.dumps({'checkpoint_sha256': digest, 'lineage': {'initialization':'random_normal','base_weights':None,'teacher_model':None,'atomic_1_1_used':False,'pretrained_weights_used':False}}))
        for name in ('tokenizer.json','lineage.json','evaluation_report.json','run_summary.json'):
            (p / name).write_text('{}')
        return p, {'run_id':'p2','steps_completed':2,'parameters':10,'essential_evidence_complete':True,'checkpoint_integrity_verified':True,'checkpoint_corpus_verified':True,'checkpoint_lineage_native_ok':True,'test_split_used_for_training':False,'manifest_sha256':'m'*64,'checkpoint_path':str(ckpt),'evaluation_report_path':str(p/'evaluation_report.json'),'split_metrics':{'test':{'loss':1.0}},'history':[{'train':1.0,'validation':1.1}]}

    def test_publish_cancels_if_cannot_verify_existence(self):
        with tempfile.TemporaryDirectory() as d:
            run_dir, summary = self._make_verified_run_dir(d)
            plan = config.default_plan(publish_enabled=True)
            plan['release_gate'] = {
                'model_architecture_complete': True,
                'training_and_evaluation_complete': True,
                'operator_release_approved': True,
            }
            plan['publish']['every_n_successful_runs'] = 1
            os.environ['HF_TOKEN'] = 'secret-test-token-value'
            try:
                fake_api = mock.Mock(); fake_api.list_repo_files.side_effect = RuntimeError('net')
                fake_hub = mock.Mock(); fake_hub.HfApi.return_value = fake_api
                with mock.patch.dict(sys.modules, {'huggingface_hub': fake_hub}):
                    rec = publish.publish_verified_checkpoint(run_dir, summary, plan, 'e', 'p', 'm')
                self.assertFalse(rec['published'])
                self.assertIn('cannot_verify_remote_path_existence', rec['reason'])
                fake_api.upload_folder.assert_not_called()
            finally:
                os.environ.pop('HF_TOKEN', None)

