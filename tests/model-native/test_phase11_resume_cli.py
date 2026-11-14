import os, subprocess, sys, tempfile, unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

class LegacyResumeCliDisabledTests(unittest.TestCase):
    def test_legacy_tokenizer_and_resume_training_are_disabled(self):
        with tempfile.TemporaryDirectory() as td:
            txt = os.path.join(td, "t.txt")
            with open(txt, "w", encoding="utf-8") as handle:
                handle.write("AXYRON fixture\\n")
            env = dict(os.environ)
            env["PYTHONPATH"] = os.path.join(ROOT, "training", "native")
            tokenizer = os.path.join(td, "tok.json")
            result = subprocess.run([
                sys.executable, "-m", "atomic_native.cli", "train-tokenizer",
                "--text-file", txt, "--out", tokenizer, "--vocab-size", "260",
            ], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("legacy_training_and_tokenizer_cli_disabled", result.stderr)
            self.assertFalse(os.path.exists(tokenizer))

if __name__ == "__main__":
    unittest.main()
