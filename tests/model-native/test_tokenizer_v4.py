import json
import os
import tempfile
import unittest
from unittest.mock import patch
import sys
import importlib.util

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.compact_manifest import ingest_jsonl_compact

# Frozen implementation from commit 1eb7a3a5: differential oracle for V4.1.
_REFERENCE_PATH = os.path.join(ROOT, "tests", "fixtures", "tokenizer_v2_reference.py")
_REFERENCE_SPEC = importlib.util.spec_from_file_location(
    "atomic_native._tokenizer_v2_reference", _REFERENCE_PATH
)
_V2_MODULE = importlib.util.module_from_spec(_REFERENCE_SPEC)
sys.modules[_REFERENCE_SPEC.name] = _V2_MODULE
_REFERENCE_SPEC.loader.exec_module(_V2_MODULE)
V2ByteBPETokenizer = _V2_MODULE.ByteBPETokenizer


def _texts(n, prefix="doc"):
    texts = []
    base = "AXYRON ATOMIC — Autonomous Evolution Engine. Ingeniería de software, ciberseguridad defensiva y razonamiento avanzado basado en evidencia. "
    for i in range(n):
        texts.append(f"{prefix}-{i} " + base + ("datos " * (i % 5 + 1)))
    return texts


class TokenizerV4BoundedMemoryTests(unittest.TestCase):
    def test_documents_never_form_cross_boundary_pairs(self):
        # Each document is a single byte: concatenating the inputs would create
        # repeated "ab" pairs, but independent documents must not.
        split = ByteBPETokenizer.train((item for item in ["a", "b"] * 4), vocab_size=257)
        joined = ByteBPETokenizer.train(["ab"] * 4, vocab_size=257)
        self.assertEqual(split.merges, [])
        self.assertEqual(joined.merges, [(b"a", b"b")])

    def test_document_suffix_prefix_pair_is_not_learned(self):
        docs = ["ab", "cd"] * 5
        tok = ByteBPETokenizer.train(docs, vocab_size=270)
        self.assertNotIn(b"bc", tok.vocab)
        self.assertNotIn((b"b", b"c"), tok.merges)
        self.assertIn((b"a", b"b"), tok.merges)
        self.assertIn((b"c", b"d"), tok.merges)

    def test_empty_duplicate_and_unicode_document_boundaries(self):
        docs = ["", "ñ", "", "✓", "ñ", "✓", ""]
        tok = ByteBPETokenizer.train(iter(docs), vocab_size=280)
        self.assertNotIn((b"\xb1", b"\xe2"), tok.merges)
        for value in ("ñ", "✓"):
            self.assertEqual(tok.decode(tok.encode(value)), value)

    def test_v4_1_matches_v2_reference_on_independent_document_corpora(self):
        corpora = [
            ["a", "b"] * 8,
            ["ab", "cd"] * 8,
            ["abc", "def"] * 8,
            ["", "ñ", "", "✓", "ñ", "✓", ""],
            ["aaaa", "aaa", "aa", "a"] * 4,
            ["AXYRON", "ATOMIC", "AXYRON ATOMIC", ""] * 3,
            ["日本語テスト", "emoji 😀🚀", "кириллица", "العربية"] * 2,
            _texts(17, "diff"),
        ]
        samples = ["", "a", "ab", "abc", "ñ ✓", "日本語 😀", "AXYRON ATOMIC", "prefix-suffix", "aaaaabbbbbcccc"]
        for corpus_index, docs in enumerate(corpora):
            for vocab_size, max_tokens, special in (
                (256, None, ()), (264, None, ()), (280, None, ()),
                (300, None, ()), (280, 37, ()), (300, 91, ("bos", "eos", "pad")),
            ):
                with self.subTest(corpus=corpus_index, vocab=vocab_size, max_tokens=max_tokens, special=special):
                    v2 = V2ByteBPETokenizer.train(iter(docs), vocab_size=vocab_size, max_tokens=max_tokens, special_tokens=special)
                    v41 = ByteBPETokenizer.train(iter(docs), vocab_size=vocab_size, max_tokens=max_tokens, special_tokens=special)
                    self.assertEqual(v41.merges, v2.merges)
                    self.assertEqual(v41.hash(), v2.hash())
                    self.assertEqual(v41.vocab, v2.vocab)
                    self.assertEqual(len(v41), len(v2))
                    for token_id in range(len(v41.vocab)):
                        self.assertEqual(v41.token_bytes(token_id), v2.token_bytes(token_id))
                    for sample in samples + docs:
                        self.assertEqual(v41.encode(sample), v2.encode(sample))
                        self.assertEqual(v41.decode(v41.encode(sample)), sample)
                    if special:
                        self.assertEqual(v41.bos_id, v2.bos_id)
                        self.assertEqual(v41.eos_id, v2.eos_id)
                        self.assertEqual(v41.pad_id, v2.pad_id)
                    with tempfile.TemporaryDirectory() as td:
                        v2_path = os.path.join(td, "v2.json")
                        v41_path = os.path.join(td, "v41.json")
                        v2.save(v2_path)
                        v41.save(v41_path)
                        loaded_v2 = V2ByteBPETokenizer.load(v2_path)
                        loaded_v41 = ByteBPETokenizer.load(v41_path)
                        self.assertEqual(loaded_v41.hash(), loaded_v2.hash())
                        self.assertEqual(loaded_v41.merges, loaded_v2.merges)
                        self.assertEqual(loaded_v41.encode("roundtrip ñ"), loaded_v2.encode("roundtrip ñ"))

    def test_v4_1_matches_v2_when_document_ends_at_chunk_boundary(self):
        # Shrink the internal chunk to exercise the exact flush-boundary path cheaply.
        docs = [("x" * 63) + "a", "b"] * 4
        v2 = V2ByteBPETokenizer.train(iter(docs), vocab_size=300)
        with patch.object(ByteBPETokenizer, "_INGEST_CHUNK_BYTES", 64):
            v41 = ByteBPETokenizer.train(iter(docs), vocab_size=300)
        self.assertEqual(v41.merges, v2.merges)
        self.assertEqual(v41.hash(), v2.hash())
        self.assertEqual(v41.vocab, v2.vocab)
        self.assertNotIn((b"a", b"b"), v41.merges)

    def test_small_medium_large_corpus_train_encode_decode(self):
        for texts in (_texts(3), _texts(80), _texts(400, "big")):
            tok = ByteBPETokenizer.train(texts, vocab_size=300)
            sample = texts[0] + " ñ ✓"
            ids = tok.encode(sample)
            self.assertEqual(tok.decode(ids), sample)
            self.assertGreaterEqual(len(tok), 256)

    def test_empty_corpus_and_empty_text_handling(self):
        tok = ByteBPETokenizer.train([], vocab_size=300)
        self.assertEqual(tok.merges, [])
        self.assertEqual(len(tok), 256)
        tok2 = ByteBPETokenizer.train(["", "abc", ""], vocab_size=270)
        self.assertGreaterEqual(len(tok2), 256)
        self.assertEqual(tok2.decode(tok2.encode("abc")), "abc")

    def test_duplicate_documents_deterministic(self):
        texts = _texts(30)
        dup = texts + texts[:10] + [texts[0]]
        a = ByteBPETokenizer.train(dup, vocab_size=300)
        b = ByteBPETokenizer.train(list(dup), vocab_size=300)
        self.assertEqual(a.hash(), b.hash())
        self.assertEqual(a.merges, b.merges)

    def test_unicode_roundtrip(self):
        texts = [
            "español ñ áéíóú ü",
            "日本語テスト and emoji 😀🚀",
            "кириллица и العربية",
            "math ∑∏√ and symbols — ©",
        ] * 5
        tok = ByteBPETokenizer.train(texts, vocab_size=300)
        for s in texts[:4]:
            self.assertEqual(tok.decode(tok.encode(s)), s)

    def test_invalid_inputs(self):
        with self.assertRaisesRegex(ValueError, "texts_must_be_a_sequence_of_strings"):
            ByteBPETokenizer.train("not-a-sequence", vocab_size=300)
        with self.assertRaisesRegex(ValueError, "texts_must_be_a_sequence_of_strings"):
            ByteBPETokenizer.train(123, vocab_size=300)
        with self.assertRaisesRegex(ValueError, "tokenizer_training_texts_must_be_strings"):
            ByteBPETokenizer.train(["ok", 123], vocab_size=300)
        with self.assertRaises(ValueError):
            ByteBPETokenizer.train(["a"], vocab_size=100)
        with self.assertRaises(ValueError):
            ByteBPETokenizer.train(["a"], vocab_size=512, special_tokens=["bos", "bos"])
        with self.assertRaises(ValueError):
            ByteBPETokenizer.train(["a"], vocab_size=512, max_tokens=0)

    def test_persistence_reload_and_determinism(self):
        texts = _texts(50)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "tok.json")
            a = ByteBPETokenizer.train(texts, vocab_size=300)
            b = ByteBPETokenizer.train(texts, vocab_size=300)
            self.assertEqual(a.hash(), b.hash())
            self.assertEqual(a.merges, b.merges)
            a.save(path)
            loaded = ByteBPETokenizer.load(path)
            self.assertEqual(loaded.hash(), a.hash())
            self.assertEqual(loaded.merges, a.merges)
            self.assertEqual(loaded.encode("prueba ñ"), a.encode("prueba ñ"))
            self.assertEqual(loaded.decode(loaded.encode("prueba ñ")), "prueba ñ")

    def test_save_load_with_special_tokens(self):
        texts = _texts(20)
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "tok.json")
            tok = ByteBPETokenizer.train(texts, vocab_size=300, special_tokens=("bos", "eos", "pad"))
            tok.save(path)
            loaded = ByteBPETokenizer.load(path)
            self.assertEqual(loaded.special_tokens, ("bos", "eos", "pad"))
            self.assertEqual(loaded.hash(), tok.hash())
            self.assertEqual(loaded.bos_id, tok.bos_id)

    def test_temp_files_cleaned_after_training(self):
        before = set(os.listdir(tempfile.gettempdir()))
        texts = _texts(120)
        tok = ByteBPETokenizer.train(texts, vocab_size=290)
        self.assertTrue(tok.hash())
        after = set(os.listdir(tempfile.gettempdir()))
        leaked = [name for name in (after - before) if name.startswith("atomic-bpe-train-")]
        self.assertEqual(leaked, [], leaked)

    def test_temp_files_cleaned_after_failure(self):
        before = set(os.listdir(tempfile.gettempdir()))
        with self.assertRaises(ValueError):
            ByteBPETokenizer.train(["ok", 123, "bad"], vocab_size=280)
        after = set(os.listdir(tempfile.gettempdir()))
        leaked = [name for name in (after - before) if name.startswith("atomic-bpe-train-")]
        self.assertEqual(leaked, [], leaked)

    def test_max_tokens_limit(self):
        texts = ["abcdefghij" * 50, "klmnopqrst" * 50]
        a = ByteBPETokenizer.train(texts, vocab_size=280, max_tokens=100)
        b = ByteBPETokenizer.train(texts, vocab_size=280, max_tokens=100)
        c = ByteBPETokenizer.train(texts, vocab_size=280, max_tokens=200)
        self.assertEqual(a.hash(), b.hash())
        self.assertNotEqual(a.hash(), c.hash())

    def test_train_from_manifest_integration_compact(self):
        # integration without torch: verify train-only iterable source compatible with API expectations
        with tempfile.TemporaryDirectory() as td:
            src = os.path.join(td, "docs.jsonl")
            with open(src, "w", encoding="utf-8") as h:
                for i in range(120):
                    h.write(json.dumps({
                        "id": f"d{i}", "text": f"document {i} authorized text for tokenizer " + "x" * 20,
                        "source": "s", "license": "CC-BY-4.0", "provenance": "p", "authorization": "record:fixture-permission"
                    }) + "\n")
            out = os.path.join(td, "corpus")
            ingested = ingest_jsonl_compact(src, out, seed=3)
            from atomic_native.compact_manifest import iter_compact_split
            train_iter = (r["text"] for r in iter_compact_split(ingested["manifest_path"], "train"))
            tok = ByteBPETokenizer.train(train_iter, vocab_size=280)
            self.assertGreater(len(tok), 256)
            # validation/test not consumed: iterable exhausted only for train source created above; ensure deterministic reloadable
            with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
                path = f.name
            try:
                tok.save(path)
                self.assertEqual(ByteBPETokenizer.load(path).hash(), tok.hash())
            finally:
                os.unlink(path)


if __name__ == "__main__":
    unittest.main()
