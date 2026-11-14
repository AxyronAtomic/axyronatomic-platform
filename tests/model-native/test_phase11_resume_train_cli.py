import os, subprocess, sys, tempfile, unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))

class LegacyResumeTrainCliDisabledTests(unittest.TestCase):
    def test_legacy_resume_training_cli_is_disabled(self):
        with tempfile.TemporaryDirectory() as td:
            txt = os.path.join(td, "t.txt")
            with open(txt, "w", encoding="utf-8") as handle:
                handle.write("AXYRON fixture from scratch\\n")
            env = dict(os.environ)
            env["PYTHONPATH"] = os.path.join(ROOT, "training", "native")
            result = subprocess.run([
                sys.executable, "-m", "atomic_native.cli", "resume-train",
                "--checkpoint", os.path.join(td, "missing.json"),
                "--tokenizer", os.path.join(td, "missing-tokenizer.json"),
                "--text-file", txt, "--out-dir", os.path.join(td, "out"), "--steps", "2",
            ], cwd=ROOT, env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("legacy_training_and_tokenizer_cli_disabled", result.stderr)
            self.assertFalse(os.path.exists(os.path.join(td, "out")))

if __name__ == "__main__":
    unittest.main()
