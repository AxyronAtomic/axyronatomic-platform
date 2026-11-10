import json, os, tempfile, unittest, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))
from atomic_native.config import AtomicModelConfig
from atomic_native.model import AtomicNativeDecoder
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.corpus import CorpusDocument, build_manifest, save_manifest
from atomic_native.train import save_checkpoint, load_checkpoint, train_tiny
from atomic_native.evaluate import perplexity, compare_checkpoints
from atomic_native.lineage import write_lineage

class Phase11NativeTests(unittest.TestCase):
    def sample_texts(self):
        return ["AXYRON ATOMIC 2 aprende desde cero.", "Modelo nativo con tokenizer propio.", "Datos con licencia y procedencia verificable."]

    def test_random_init_reproducible_and_different_seeds(self):
        c1 = AtomicModelConfig(seed=123, vocab_size=128, context_length=16, n_layers=1, d_model=8, n_heads=2, d_ff=16)
        c2 = AtomicModelConfig(seed=123, vocab_size=128, context_length=16, n_layers=1, d_model=8, n_heads=2, d_ff=16)
        c3 = AtomicModelConfig(seed=124, vocab_size=128, context_length=16, n_layers=1, d_model=8, n_heads=2, d_ff=16)
        m1, m2, m3 = AtomicNativeDecoder(c1), AtomicNativeDecoder(c2), AtomicNativeDecoder(c3)
        self.assertEqual(m1.tok_emb[0][:4], m2.tok_emb[0][:4])
        self.assertNotEqual(m1.tok_emb[0][:4], m3.tok_emb[0][:4])

    def test_invalid_config_and_no_pretrained_marker(self):
        with self.assertRaises(Exception):
            AtomicModelConfig(d_model=9, n_heads=2).validate()
        with self.assertRaises(Exception):
            AtomicModelConfig(init="pretrained").validate()

    def test_tokenizer_train_encode_decode(self):
        tok = ByteBPETokenizer.train(self.sample_texts(), vocab_size=270)
        s = "AXYRON nativo"
        ids = tok.encode(s)
        self.assertTrue(ids)
        dec = tok.decode(ids)
        self.assertIn("AXYRON", dec)

    def test_corpus_manifest_requires_provenance_and_dedupes(self):
        docs = [
            CorpusDocument("1", "texto uno", "src", "CC-BY-4.0", "authorized://1", "record:fixture-permission"),
            CorpusDocument("2", "texto uno", "src", "CC-BY-4.0", "authorized://2", "record:fixture-permission"),
            CorpusDocument("3", "texto dos distinto", "src", "CC-BY-4.0", "authorized://3", "record:fixture-permission"),
        ]
        m = build_manifest(docs, seed=7)
        self.assertEqual(m["counts"]["cleaned"], 2)
        self.assertTrue(m["manifest_sha256"])
        with self.assertRaises(Exception):
            build_manifest([CorpusDocument("x", "abcde", "s", "", "p", "record:fixture-permission")])

    def test_checkpoint_save_load_and_lineage(self):
        cfg = AtomicModelConfig(seed=5, vocab_size=128, context_length=16, n_layers=1, d_model=8, n_heads=2, d_ff=16)
        tok = ByteBPETokenizer.train(self.sample_texts(), vocab_size=265)
        with tempfile.TemporaryDirectory() as td:
            r = train_tiny(cfg, tok, self.sample_texts(), steps=3, checkpoint_dir=td, corpus_hash="corpushash")
            ck = os.path.join(td, "checkpoint-last.json")
            model2, payload = load_checkpoint(ck)
            self.assertEqual(payload["model_name"], "AXYRON ATOMIC — Autonomous Evolution Engine")
            self.assertTrue(payload["no_pretrained_weights"])
            self.assertTrue(payload["no_atomic_1_1_dependency"])
            lin = write_lineage(os.path.join(td, "lineage.json"), config_hash=cfg.config_hash(), tokenizer_hash=tok.hash(), corpus_manifest_hash="m", checkpoint_hash="c")
            self.assertFalse(lin["atomic_1_1_used"])
            self.assertIsNone(lin["base_weights"])

    def test_tiny_train_and_eval_metrics(self):
        cfg = AtomicModelConfig(seed=9, vocab_size=128, context_length=16, n_layers=1, d_model=8, n_heads=2, d_ff=16)
        tok = ByteBPETokenizer.train(self.sample_texts(), vocab_size=265)
        r = train_tiny(cfg, tok, self.sample_texts(), steps=4)
        self.assertIsNotNone(r["final_loss"])
        ppl = perplexity(r["model"], tok, self.sample_texts()[:1])
        self.assertTrue(ppl > 0)
        cmp = compare_checkpoints({"loss": 2.0}, {"loss": 2.5})
        self.assertTrue(cmp["regression"])

if __name__ == "__main__":
    unittest.main()
