import os
import random
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.tokenizer_v43_incremental import learn_merges_incremental

sys.path.insert(0, os.path.join(ROOT, "tests", "fixtures"))
from tokenizer_v2_reference import ByteBPETokenizer as V2ByteBPETokenizer


class TokenizerV43IncrementalTests(unittest.TestCase):
    def assert_matches_v2(self, docs, vocab_size, max_tokens=None, special=()):
        expected = V2ByteBPETokenizer.train(
            iter(docs), vocab_size=vocab_size,
            max_tokens=max_tokens, special_tokens=special,
        )
        merges = learn_merges_incremental(
            iter(docs), vocab_size=vocab_size,
            max_tokens=max_tokens, special_tokens=special,
        )
        actual = ByteBPETokenizer(merges, special_tokens=special)
        self.assertEqual(actual.merges, expected.merges)
        self.assertEqual(actual.hash(), expected.hash())
        self.assertEqual(actual.vocab, expected.vocab)
        for sample in docs + ["", "aaaaabbbbb", "ñ ✓", "日本語 😀"]:
            self.assertEqual(actual.encode(sample), expected.encode(sample))
            self.assertEqual(actual.decode(actual.encode(sample)), sample)

    def test_adversarial_corpora_match_v2(self):
        corpora = [
            ["aaaaaa"] * 5,
            ["a"] * 12,
            ["ab", "cd"] * 8,
            ["", "ñ", "", "✓", "ñ", "✓"],
            ["abc", "def"] * 8,
            ["日本語", "emoji 😀🚀", "кириллица", "العربية"] * 2,
            ["AXYRON", "ATOMIC", "AXYRON ATOMIC", ""] * 3,
            ["abababab", "babababa", "abababab"],
        ]
        for docs in corpora:
            for vocab_size, limit, special in (
                (256, None, ()), (270, None, ()), (300, None, ()),
                (280, 17, ()), (300, None, ("bos", "eos", "pad")),
            ):
                with self.subTest(docs=docs[:2], vocab=vocab_size, limit=limit, special=special):
                    self.assert_matches_v2(docs, vocab_size, limit, special)

    def test_overlapping_run_pair_revival_matches_v2(self):
        docs = ["a" * 21, "a" * 60, "a" * 63, "a" * 64, "a" * 56, "a" * 134]
        for vocab_size, limit in ((320, 300), (300, None), (512, None), (400, 257)):
            with self.subTest(vocab=vocab_size, limit=limit):
                self.assert_matches_v2(docs, vocab_size, limit)

    def test_deterministic_random_corpora_match_v2(self):
        rng = random.Random(20261115)
        for case in range(120):
            alphabet = rng.choice(("a", "ab", "abc", "abcd", "aab", "abcde"))
            docs = [
                "".join(rng.choice(alphabet) for _ in range(rng.randint(0, 180)))
                for _ in range(rng.randint(1, 12))
            ]
            vocab_size = rng.choice((256, 257, 260, 264, 270, 280, 300, 320))
            limit = rng.choice((None, None, 7, 17, 50, 120))
            special = rng.choice(((), (), ("bos",), ("bos", "eos", "pad")))
            vocab_size = max(vocab_size, 256 + len(special))
            with self.subTest(case=case):
                self.assert_matches_v2(docs, vocab_size, limit, special)

    def test_large_document_and_document_boundaries(self):
        docs = ["x" * 8193 + "a", "b", "ab" * 2048, "c"]
        self.assert_matches_v2(docs, 512)
        # The pair a+b is frequent inside the third document, so it is valid
        # there. Only assert that separate one-byte documents do not create it.
        boundary_only = learn_merges_incremental(["a", "b"], vocab_size=257)
        self.assertNotIn((b"a", b"b"), boundary_only)

    def test_one_shot_generator(self):
        class OneShot:
            def __init__(self, values):
                self.values = values
                self.calls = 0
            def __iter__(self):
                self.calls += 1
                if self.calls > 1:
                    raise AssertionError("iterated_more_than_once")
                yield from self.values

        docs = ["ab" * 100, "", "ñ✓" * 20]
        source = OneShot(docs)
        merges = learn_merges_incremental(source, vocab_size=300)
        self.assertEqual(source.calls, 1)
        expected = V2ByteBPETokenizer.train(docs, vocab_size=300)
        self.assertEqual(merges, expected.merges)

    def test_validation(self):
        with self.assertRaisesRegex(ValueError, "texts_must_be_a_sequence_of_strings"):
            learn_merges_incremental("not-documents")
        with self.assertRaisesRegex(ValueError, "tokenizer_training_texts_must_be_strings"):
            learn_merges_incremental(["ok", 123])
        with self.assertRaises(ValueError):
            learn_merges_incremental(["x"], vocab_size=255)
        with self.assertRaises(ValueError):
            learn_merges_incremental(["x"], max_tokens=0)
        with self.assertRaises(ValueError):
            learn_merges_incremental(["x"], special_tokens=("bos", "bos"))


if __name__ == "__main__":
    unittest.main()
