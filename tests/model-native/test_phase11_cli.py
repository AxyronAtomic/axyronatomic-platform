import os, subprocess, sys, tempfile, unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

class Phase11CliTests(unittest.TestCase):
    def test_legacy_manifest_creation_remains_available_but_tokenizer_and_training_are_disabled(self):
        with tempfile.TemporaryDirectory() as td:
            txt = os.path.join(td, "t.txt")
            with open(txt, "w", encoding="utf-8") as handle:
                handle.write("AXYRON ATOMIC fixture text\\nSecond distinct authorized fixture document.\\n")
            env = dict(os.environ)
            env["PYTHONPATH"] = os.path.join(ROOT, "training", "native")
            manifest = os.path.join(td, "m.json")
            result = subprocess.run([
                sys.executable, "-m", "atomic_native.cli", "manifest",
                "--text-file", txt, "--license", "MIT-test-fixture",
                "--provenance", "test://fixture", "--authorization", "record:test-fixture",
                "--out", manifest,
            ], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
            self.assertTrue(os.path.isfile(manifest))

            tokenizer = os.path.join(td, "tok.json")
            result = subprocess.run([
                sys.executable, "-m", "atomic_native.cli", "train-tokenizer",
                "--text-file", txt, "--out", tokenizer, "--vocab-size", "265",
            ], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("legacy_training_and_tokenizer_cli_disabled", result.stderr)
            self.assertFalse(os.path.exists(tokenizer))

            result = subprocess.run([
                sys.executable, "-m", "atomic_native.cli", "train-tiny",
                "--text-file", txt, "--tokenizer", tokenizer,
                "--out-dir", os.path.join(td, "out"), "--steps", "2",
            ], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("legacy_training_and_tokenizer_cli_disabled", result.stderr)
            self.assertFalse(os.path.exists(os.path.join(td, "out")))

if __name__ == "__main__":
    unittest.main()
