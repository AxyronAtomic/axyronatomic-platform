import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.tokenizer import ByteBPETokenizer


class TokenizerAtomicSaveTests(unittest.TestCase):
    def test_save_round_trip_publishes_complete_tokenizer(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "tokenizer.json")
            tokenizer = ByteBPETokenizer.train(
                ["atomic native tokenizer reproducibility " * 8,
                 "software engineering and defensive security " * 8],
                vocab_size=280,
                special_tokens=("bos", "eos"),
            )
            digest = tokenizer.save(path)
            restored = ByteBPETokenizer.load(path)
            self.assertEqual(restored.hash(), digest)
            self.assertEqual(restored.encode("atomic native"), tokenizer.encode("atomic native"))
            self.assertEqual(restored.special_tokens, ("bos", "eos"))
            self.assertEqual(
                [name for name in os.listdir(directory) if name.startswith(".atomic-tokenizer-")],
                [],
            )

    def test_replace_failure_preserves_previous_artifact_and_cleans_temporary(self):
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "tokenizer.json")
            original = b"previous valid artifact"
            with open(path, "wb") as handle:
                handle.write(original)
            tokenizer = ByteBPETokenizer.train(
                ["atomic tokenizer save failure safety " * 8], vocab_size=270,
            )
            with mock.patch(
                "atomic_native.tokenizer.os.replace",
                side_effect=OSError("simulated_atomic_publish_failure"),
            ):
                with self.assertRaisesRegex(OSError, "simulated_atomic_publish_failure"):
                    tokenizer.save(path)
            with open(path, "rb") as handle:
                self.assertEqual(handle.read(), original)
            self.assertEqual(
                [name for name in os.listdir(directory) if name.startswith(".atomic-tokenizer-")],
                [],
            )


if __name__ == "__main__":
    unittest.main()
