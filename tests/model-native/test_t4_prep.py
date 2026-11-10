import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
ENGINE_COMMIT = "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20"


def load_t4_module(name, filename):
    path = REPO_ROOT / "training" / "native" / "t4_test" / filename
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


check_mod = load_t4_module("t4_check_t4_gpu", "check_t4_gpu.py")
make_mod = load_t4_module("t4_make_t4_experiment", "make_t4_experiment.py")
run_mod = load_t4_module("t4_run_t4_experiment", "run_t4_experiment.py")


class T4PrepCoherenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.engine_wt = Path(cls._tmp.name) / "engine-7046540"
        # Ensure audited engine commit objects and ancestry are available (CI shallow checkouts).
        have = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "cat-file", "-e", f"{ENGINE_COMMIT}^{{commit}}"],
            capture_output=True, text=True,
        )
        if have.returncode != 0:
            fetch = subprocess.run(
                ["git", "-C", str(REPO_ROOT), "fetch", "--no-tags", "origin", ENGINE_COMMIT],
                capture_output=True, text=True,
            )
            if fetch.returncode != 0:
                raise unittest.SkipTest(f"audited_engine_commit_unavailable:{fetch.stderr.strip() or fetch.stdout.strip()}")
        # Ensure enough history so merge-base ancestry checks are verifiable.
        is_shallow = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "--is-shallow-repository"],
            capture_output=True, text=True,
        )
        if is_shallow.stdout.strip() == "true":
            subprocess.run(["git", "-C", str(REPO_ROOT), "fetch", "--no-tags", "--unshallow", "origin"], capture_output=True, text=True)
            subprocess.run(["git", "-C", str(REPO_ROOT), "fetch", "--no-tags", "--deepen=200", "origin"], capture_output=True, text=True)
        add = subprocess.run(
            ["git", "-C", str(REPO_ROOT), "worktree", "add", "--detach", str(cls.engine_wt), ENGINE_COMMIT],
            capture_output=True, text=True,
        )
        if add.returncode != 0:
            raise unittest.SkipTest(f"engine_worktree_unavailable:{add.stderr.strip() or add.stdout.strip()}")
        cls.prep_head = subprocess.check_output(
            ["git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"], text=True
        ).strip()

    @classmethod
    def tearDownClass(cls):
        subprocess.run(
            ["git", "-C", str(REPO_ROOT), "worktree", "remove", "--force", str(cls.engine_wt)],
            capture_output=True, text=True,
        )
        cls._tmp.cleanup()

    def run_check(self, *extra):
        cmd = [
            sys.executable,
            str(REPO_ROOT / "training/native/t4_test/check_t4_gpu.py"),
            "--engine-repo-root", str(self.engine_wt),
            "--prep-repo-root", str(REPO_ROOT),
            "--scripts-dir", str(REPO_ROOT / "training/native/t4_test"),
            "--expected-engine-commit", ENGINE_COMMIT,
            "--expected-prep-commit", self.prep_head,
            *extra,
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        report = json.loads(proc.stdout)
        return proc.returncode, report

    def test_checkout_and_script_presence_coherent(self):
        _rc, report = self.run_check()
        self.assertEqual(report["engine_git_head"], ENGINE_COMMIT)
        self.assertEqual(report["prep_git_head"], self.prep_head)
        self.assertEqual(report["commit_relation"]["engine_is_ancestor_of_prep"], True)
        self.assertEqual(report["missing_t4_prep_files"] if "missing_t4_prep_files" in report else [], [])
        self.assertTrue(all(v["present"] for v in report["t4_scripts_present"].values()))
        self.assertTrue(report["engine_file_blobs_match_expected"])
        coherence_errors = [e for e in report["errors"] if not e.startswith("torch_import_failed") and "cuda" not in e]
        self.assertEqual(coherence_errors, [])

    def test_engine_commit_mismatch_stops(self):
        _rc, report = self.run_check("--expected-engine-commit", "0" * 40)
        self.assertTrue(any("engine_commit_mismatch" in e for e in report["errors"]))

    def test_prep_commit_mismatch_stops(self):
        _rc, report = self.run_check("--expected-prep-commit", "f" * 40)
        self.assertTrue(any("prep_commit_mismatch" in e for e in report["errors"]))

    def test_prep_must_not_equal_engine_commit(self):
        cmd = [
            sys.executable, str(REPO_ROOT / "training/native/t4_test/check_t4_gpu.py"),
            "--engine-repo-root", str(self.engine_wt),
            "--prep-repo-root", str(self.engine_wt),
            "--scripts-dir", str(self.engine_wt / "training/native/t4_test"),
            "--expected-engine-commit", ENGINE_COMMIT,
            "--expected-prep-commit", ENGINE_COMMIT,
            "--skip-engine-file-check",
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        report = json.loads(proc.stdout)
        self.assertTrue(any("prep_commit_must_differ_from_engine_commit" in e for e in report["errors"]))
        self.assertTrue(any("missing_t4_prep_files" in e for e in report["errors"]))

    def test_commit_relation_must_be_ancestor(self):
        # prep expected as 7046540 ancestor check against HEAD reversed via helper
        rel = check_mod.is_ancestor(REPO_ROOT, self.prep_head, ENGINE_COMMIT)
        self.assertEqual(rel, False)
        rel_ok = check_mod.is_ancestor(REPO_ROOT, ENGINE_COMMIT, self.prep_head)
        self.assertEqual(rel_ok, True)

    def test_persistent_out_dir_validation(self):
        ok_drive, reason_drive = check_mod.is_persistent_out_dir(Path("/content/drive/MyDrive/atomic2"))
        self.assertTrue(ok_drive)
        self.assertEqual(reason_drive, "google_drive_path")
        ok_content, reason_content = check_mod.is_persistent_out_dir(Path("/content/atomic2"))
        self.assertFalse(ok_content)
        self.assertEqual(reason_content, "out_dir_under_ephemeral_/content")
        ok_tmp, reason_tmp = check_mod.is_persistent_out_dir(Path("/tmp/atomic2"))
        self.assertFalse(ok_tmp)
        self.assertEqual(reason_tmp, "out_dir_under_tmp")
        _rc, report = self.run_check("--out-dir", "/tmp/atomic2-evidence", "--require-persistent-out-dir")
        self.assertTrue(any("out_dir_not_persistent" in e for e in report["errors"]))

    def test_make_experiment_rejects_engine_commit_mismatch(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(SystemExit) as ctx:
                make_mod.main([
                    "--engine-repo-root", str(self.engine_wt),
                    "--prep-repo-root", str(REPO_ROOT),
                    "--expected-engine-commit", "0" * 40,
                    "--expected-prep-commit", self.prep_head,
                    "--corpus-jsonl", "/tmp/nope.jsonl",
                    "--out-dir", d,
                ])
            self.assertIn("engine_commit_mismatch", str(ctx.exception))

    def test_run_experiment_rejects_ephemeral_out_dir(self):
        with tempfile.TemporaryDirectory() as d:
            cfg = Path(d) / "c.json"
            cfg.write_text("{}", encoding="utf-8")
            with self.assertRaises(SystemExit) as ctx:
                run_mod.main([
                    "--engine-repo-root", str(self.engine_wt),
                    "--prep-repo-root", str(REPO_ROOT),
                    "--expected-engine-commit", ENGINE_COMMIT,
                    "--expected-prep-commit", self.prep_head,
                    "--config", str(cfg),
                    "--manifest", str(cfg),
                    "--out-dir", "/tmp/ephemeral-evidence",
                ])
            self.assertIn("out_dir_must_be_persistent", str(ctx.exception))

    def test_notebook_has_required_coherence_and_manual_controls(self):
        nb = json.loads((REPO_ROOT / "training/native/t4_test/AXYRON_ATOMIC2_T4_manual_test.ipynb").read_text())
        src = "\n".join("".join(c.get("source", [])) for c in nb["cells"])
        for marker in [
            "AUDITED_ENGINE_COMMIT",
            "T4_PREP_COMMIT",
            "ENGINE_DIR",
            "PREP_DIR",
            "drive.mount('/content/drive')",
            "/content/drive/MyDrive",
            "--expected-engine-commit",
            "--expected-prep-commit",
            "--require-persistent-out-dir",
            "# rc = subprocess.call(cmd)",
        ]:
            self.assertIn(marker, src, marker)
        self.assertTrue("merge-base --is-ancestor" in src or ("merge-base" in src and "--is-ancestor" in src), "merge-base ancestor check")
        self.assertNotIn("\nrc = subprocess.call(cmd)\n# print", src)

    def test_runbook_documents_split_commits_and_drive(self):
        text = (REPO_ROOT / "docs/model-native/T4_GPU_TEST_PLAN.md").read_text()
        for marker in [
            "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20",
            "Commit auditado del motor",
            "Commit de preparación T4",
            "descendiente",
            "ENGINE_DIR",
            "PREP_DIR",
            "Google Drive",
            "/content/drive",
            "No depender de `/content` efímero",
            "train_from_manifest",
            "test_split_used_for_training=false",
            "peak_vram_allocated_gib",
            "No aprobado",
        ]:
            self.assertIn(marker, text, marker)


if __name__ == "__main__":
    unittest.main()
