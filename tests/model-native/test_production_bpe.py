import os
import sys
import tempfile
import tracemalloc
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.tokenizer import ByteBPETokenizer

TEXTS = [
    "AXYRON ATOMIC 2: modelo nativo en español, ñandú y pingüino.",
    "Multilingual: 中文测试, العربية, русский, 日本語のテキスト。",
    "def train(model, optimizer):\n    return model.fit(optimizer)\n",
    "Numbers 0123456789 and symbols !@#$%^&*()_+-=[]{};:'\",.<>/?\\|`~",
]


class ProductionTokenizerTests(unittest.TestCase):
    def test_incremental_training_is_deterministic_and_roundtrips(self):
        first = ByteBPETokenizer.train(TEXTS, vocab_size=400)
        second = ByteBPETokenizer.train(iter(TEXTS), vocab_size=400)
        self.assertEqual(first.merges, second.merges)
        self.assertEqual(first.hash(), second.hash())
        for text in TEXTS + ["texto nuevo con ñ 中", ""]:
            encoded = first.encode(text)
            self.assertEqual(first.decode(encoded), text)

    def test_special_token_contract_is_explicit_and_persistent(self):
        tokenizer = ByteBPETokenizer.train(
            TEXTS, vocab_size=320, special_tokens=("bos", "eos", "pad"),
        )
        self.assertLessEqual(len(tokenizer), 320)
        self.assertEqual(len(tokenizer), 256 + len(tokenizer.merges) + 3)
        self.assertEqual(tokenizer.bos_id, 256 + len(tokenizer.merges))
        self.assertEqual(tokenizer.eos_id, tokenizer.bos_id + 1)
        self.assertEqual(tokenizer.pad_id, tokenizer.bos_id + 2)
        ids = tokenizer.encode_with_special("hola", add_bos=True, add_eos=True)
        self.assertEqual(ids[0], tokenizer.bos_id)
        self.assertEqual(ids[-1], tokenizer.eos_id)
        self.assertEqual(tokenizer.decode(ids, skip_special_tokens=True), "hola")
        self.assertIn("<|bos|>", tokenizer.decode([tokenizer.bos_id]))
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "tokenizer.json")
            tokenizer.save(path)
            loaded = ByteBPETokenizer.load(path)
            self.assertEqual(loaded.hash(), tokenizer.hash())
            self.assertEqual(loaded.bos_id, tokenizer.bos_id)
            self.assertEqual(loaded.special_tokens, ("bos", "eos", "pad"))

    def test_without_specials_preserves_legacy_contract(self):
        tokenizer = ByteBPETokenizer.train(TEXTS, vocab_size=300)
        self.assertEqual(tokenizer.special_tokens, ())
        self.assertFalse(any(name in ("bos", "eos", "pad") for name in tokenizer.special_tokens))
        with self.assertRaisesRegex(ValueError, "bos_token_not_configured"):
            _ = tokenizer.bos_id

    def test_coverage_fertility_and_code_are_exact(self):
        tokenizer = ByteBPETokenizer.train(TEXTS, vocab_size=400)
        stats = tokenizer.stats(TEXTS)
        self.assertEqual(stats["documents"], len(TEXTS))
        self.assertTrue(stats["roundtrip_exact"])
        self.assertGreater(stats["tokens"], 0)
        self.assertGreater(stats["utf8_bytes"], 0)
        self.assertGreater(stats["tokens_per_byte"], 0)
        self.assertEqual(tokenizer.decode(tokenizer.encode("if x <= 42:\n\tprint(x)\n")),
                         "if x <= 42:\n\tprint(x)\n")

    def test_large_vocab_target_is_supported_without_claiming_production_corpus(self):
        tokenizer = ByteBPETokenizer.train(TEXTS, vocab_size=65_536)
        self.assertLessEqual(len(tokenizer), 65_536)
        self.assertGreaterEqual(len(tokenizer), 256)
        self.assertTrue(tokenizer.stats(TEXTS)["roundtrip_exact"])

    def test_max_tokens_caps_corpus_and_bounds_memory(self):
        consumed = []

        def documents():
            for index in range(10):
                consumed.append(index)
                yield "abcdefghijklmnopqrstuvwxyz" * 100

        tokenizer = ByteBPETokenizer.train(documents(), vocab_size=400, max_tokens=50)
        self.assertEqual(consumed, [0])
        self.assertTrue(tokenizer.stats(["hola mundo"])["roundtrip_exact"])

        peaks = {}
        for size in (20_000, 80_000):
            text = ("abcdefghijklmnopqrstuvwxyz" * ((size // 26) + 1))[:size]
            tracemalloc.start()
            ByteBPETokenizer.train([text], vocab_size=600, max_tokens=20_000)
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            peaks[size] = peak
        self.assertLess(peaks[80_000], peaks[20_000] * 1.5)
        with self.assertRaisesRegex(ValueError, "max_tokens_must_be_positive_integer_or_none"):
            ByteBPETokenizer.train(TEXTS, max_tokens=0)

    def test_invalid_special_configuration_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "vocab_size_too_small_for_special_tokens"):
            ByteBPETokenizer.train(TEXTS, vocab_size=256, special_tokens=("bos",))
        with self.assertRaisesRegex(ValueError, "special_tokens_must_be_unique"):
            ByteBPETokenizer.train(TEXTS, vocab_size=300, special_tokens=("bos", "bos"))


if __name__ == "__main__":
    unittest.main()
