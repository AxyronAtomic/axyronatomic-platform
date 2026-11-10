import json, os, subprocess, sys, tempfile, unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
class Phase11CliTests(unittest.TestCase):
    def test_cli_manifest_tokenizer_train_tiny(self):
        with tempfile.TemporaryDirectory() as td:
            txt = os.path.join(td, "t.txt")
            with open(txt,"w",encoding="utf-8") as f: f.write("AXYRON ATOMIC 2 nativo\ntexto autorizado\n")
            env = dict(os.environ); env["PYTHONPATH"] = os.path.join(ROOT,"training","native")
            r = subprocess.run([sys.executable, "-m", "atomic_native.cli", "manifest", "--text-file", txt, "--license", "MIT-test-fixture", "--provenance", "test://fixture", "--authorization", "synthetic test fixture", "--out", os.path.join(td,"m.json")], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr+r.stdout)
            r = subprocess.run([sys.executable, "-m", "atomic_native.cli", "train-tokenizer", "--text-file", txt, "--out", os.path.join(td,"tok.json"), "--vocab-size", "265"], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr+r.stdout)
            r = subprocess.run([sys.executable, "-m", "atomic_native.cli", "train-tiny", "--text-file", txt, "--tokenizer", os.path.join(td,"tok.json"), "--out-dir", os.path.join(td,"out"), "--steps", "2"], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr+r.stdout)
            self.assertTrue(os.path.exists(os.path.join(td,"out","checkpoint-last.json")))
if __name__ == "__main__": unittest.main()
