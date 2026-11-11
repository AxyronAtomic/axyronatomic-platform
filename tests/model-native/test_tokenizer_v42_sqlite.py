import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.tokenizer_v42_sqlite import learn_merges_sqlite

sys.path.insert(0, os.path.join(ROOT, "tests", "fixtures"))
from tokenizer_v2_reference import ByteBPETokenizer as V2ByteBPETokenizer


class TokenizerV42SQLitePrototypeTests(unittest.TestCase):
    def test_matches_v2_on_adversarial_document_sets(self):
        corpora = [
            ["aaaaaa"] * 5,
            ["a", "a", "a", "a", "a", "a"],
            ["ab", "cd"] * 8,
            ["", "ñ", "", "✓", "ñ", "✓"],
            ["abc", "def"] * 8,
            ["日本語", "emoji 😀🚀", "кириллица", "العربية"] * 2,
            ["AXYRON", "ATOMIC", "AXYRON ATOMIC", ""] * 3,
        ]
        for docs in corpora:
            for vocab_size, max_tokens, special in (
                (256, None, ()), (270, None, ()), (300, None, ()),
                (280, 17, ()), (300, None, ("bos", "eos", "pad")),
            ):
                with self.subTest(docs=docs[:2], vocab=vocab_size, limit=max_tokens, special=special):
                    expected = V2ByteBPETokenizer.train(
                        iter(docs), vocab_size=vocab_size,
                        max_tokens=max_tokens, special_tokens=special,
                    )
                    merges = learn_merges_sqlite(
                        iter(docs), vocab_size=vocab_size,
                        max_tokens=max_tokens, special_tokens=special, verify_each_merge=True,
                    )
                    actual = ByteBPETokenizer(merges, special_tokens=special)
                    self.assertEqual(actual.merges, expected.merges)
                    self.assertEqual(actual.hash(), expected.hash())
                    self.assertEqual(actual.vocab, expected.vocab)
                    for sample in docs + ["", "aaaaabbbbb", "ñ ✓", "日本語 😀"]:
                        self.assertEqual(actual.encode(sample), expected.encode(sample))
                        self.assertEqual(actual.decode(actual.encode(sample)), sample)

    def test_chunked_document_ingest_does_not_join_documents(self):
        # A long document forces multiple 4096-row insert batches; the next
        # document must remain disconnected from its predecessor.
        docs = ["x" * 4097 + "a", "b"] * 3
        expected = V2ByteBPETokenizer.train(docs, vocab_size=300)
        merges = learn_merges_sqlite(docs, vocab_size=300, verify_each_merge=True)
        self.assertEqual(merges, expected.merges)
        self.assertNotIn((b"a", b"b"), merges)

    def test_failure_rolls_back_and_cleans_temporary_directory(self):
        before = set(os.listdir(tempfile.gettempdir()))
        def fail(stage, merge_number, node):
            raise RuntimeError("injected_failure")
        with self.assertRaisesRegex(RuntimeError, "injected_failure"):
            learn_merges_sqlite(["aaaaaa"] * 8, vocab_size=280, fault_hook=fail)
        after = set(os.listdir(tempfile.gettempdir()))
        leaked = [name for name in after - before if name.startswith("atomic-bpe-v42-")]
        self.assertEqual(leaked, [])

    def test_failure_after_several_merges_rolls_back_and_cleans(self):
        before = set(os.listdir(tempfile.gettempdir()))

        def fail(stage, merge_number, node):
            if merge_number == 3:
                raise RuntimeError("injected_failure_after_three_merges")

        with self.assertRaisesRegex(RuntimeError, "injected_failure_after_three_merges"):
            learn_merges_sqlite(["aaaaaaaaab"] * 12, vocab_size=300, fault_hook=fail)
        after = set(os.listdir(tempfile.gettempdir()))
        leaked = [name for name in after - before if name.startswith("atomic-bpe-v42-")]
        self.assertEqual(leaked, [])

    def test_input_iterator_failure_cleans_temporary_directory(self):
        before = set(os.listdir(tempfile.gettempdir()))

        def broken_documents():
            yield "first document " * 20
            raise RuntimeError("injected_iterator_failure")

        with self.assertRaisesRegex(RuntimeError, "injected_iterator_failure"):
            learn_merges_sqlite(broken_documents(), vocab_size=280)

        after = set(os.listdir(tempfile.gettempdir()))
        leaked = [name for name in after - before if name.startswith("atomic-bpe-v42-")]
        self.assertEqual(leaked, [])

    def test_one_shot_generator_matches_v2_without_reiteration(self):
        class OneShot:
            def __init__(self, values):
                self.values = values
                self.iterations = 0

            def __iter__(self):
                self.iterations += 1
                if self.iterations > 1:
                    raise AssertionError("document_iterated_more_than_once")
                yield from self.values

        values = ["ab" * 40, "", "cd" * 35, "ñ✓" * 12]
        expected_input = OneShot(values)
        expected = V2ByteBPETokenizer.train(expected_input, vocab_size=300)
        self.assertEqual(expected_input.iterations, 1)

        actual_input = OneShot(values)
        merges = learn_merges_sqlite(
            actual_input, vocab_size=300, verify_each_merge=True,
        )
        self.assertEqual(actual_input.iterations, 1)
        self.assertEqual(merges, expected.merges)
        actual = ByteBPETokenizer(merges)
        self.assertEqual(actual.hash(), expected.hash())
        for sample in values + ["", "ab cd ñ✓"]:
            self.assertEqual(actual.decode(actual.encode(sample)), sample)

    def test_invalid_documents_and_options(self):
        with self.assertRaisesRegex(ValueError, "texts_must_be_a_sequence_of_strings"):
            learn_merges_sqlite("not-documents")
        with self.assertRaisesRegex(ValueError, "tokenizer_training_texts_must_be_strings"):
            learn_merges_sqlite(["ok", 123])
        with self.assertRaises(ValueError):
            learn_merges_sqlite(["x"], vocab_size=255)
        with self.assertRaises(ValueError):
            learn_merges_sqlite(["x"], max_tokens=0)
        with self.assertRaisesRegex(ValueError, "cache_kib_must_be_positive_integer"):
            learn_merges_sqlite(["x"], cache_kib=0)
        with self.assertRaisesRegex(ValueError, "cache_kib_must_be_positive_integer"):
            learn_merges_sqlite(["x"], cache_kib=True)


if __name__ == "__main__":
    unittest.main()
