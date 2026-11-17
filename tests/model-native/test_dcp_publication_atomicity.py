import json
import os
import tempfile
import unittest

import torch

from atomic_native import dcp_experimental
from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.config import AtomicModelConfig
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import read_training_checkpoint, train_from_manifest


def _row(i):
    return {
        "id": f"d{i}",
        "text": f"atomic publication document {i} " * 12,
        "source": "fixture",
        "license": "CC-BY-4.0",
        "provenance": "https://example.org/src",
        "authorization": "record:fixture-permission",
    }


class DcpPublicationAtomicityTests(unittest.TestCase):
    def _setup_run(self, td):
        path = os.path.join(td, "d.jsonl")
        with open(path, "w", encoding="utf-8") as f:
            for i in range(40):
                f.write(json.dumps(_row(i)) + "\n")
        corpus = os.path.join(td, "c")
        ingest_jsonl_compact(path, corpus, seed=5)
        mpth = os.path.join(corpus, "manifest.json")
        texts = [r["text"] for r in iter_compact_split(mpth, "train")]
        tok = ByteBPETokenizer.train(texts, vocab_size=260)
        tpth = os.path.join(td, "t.json")
        tok.save(tpth)
        cfg = AtomicModelConfig(vocab_size=len(tok), context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=7)
        out = os.path.join(td, "o")
        return mpth, tpth, cfg, tok, out

    def test_interrupted_publication_before_latest_commit_does_not_promote_partial_generation(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, cfg, tok, out = self._setup_run(td)
            r1 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True,
                                     steps=1, batch_size=2, eval_interval=10, eval_batches=1, checkpoint_interval=1,
                                     device="cpu", scheduler_total_steps=3, checkpoint_backend="dcp")
            ckpt = r1["checkpoint"]
            ptr = ckpt + ".dcp.json"
            meta = json.load(open(ptr, "r", encoding="utf-8"))
            old_gen = meta["generation_id"]
            pub = os.path.join(out, ".dcp_train_published")
            # simulate interruption during publication/final commit of a newer generation:
            # directory is copied but manifest invalid/incomplete and latest_verified not updated.
            new_id = "newincomplete00000000000000000000"
            new_dir = os.path.join(pub, new_id)
            os.makedirs(new_dir, exist_ok=True)
            # copy payload but corrupt manifest to make generation incomplete/unverified
            with open(os.path.join(meta["dcp_dir"], "train_payload.json"), "rb") as sf, open(os.path.join(new_dir, "train_payload.json"), "wb") as df:
                df.write(sf.read())
            with open(os.path.join(new_dir, "dcp_experimental_manifest.json"), "w", encoding="utf-8") as f:
                json.dump({"format": "axyron-dcp-experimental-staging-v1", "generation_id": new_id, "world_size": 1, "files": []}, f)
            # pointer still points to old committed generation; read must remain valid and not select incomplete one
            rd = read_training_checkpoint(ckpt)
            self.assertEqual(rd["payload"]["step"], 1)
            self.assertFalse(any(c.get("generation_id") == new_id for c in dcp_experimental.list_complete_dcp_generations(pub)))
            latest = dcp_experimental.resolve_latest_complete_dcp_generation(pub)
            self.assertIsNotNone(latest)
            self.assertEqual(latest["generation_id"], old_gen)

    def test_corrupt_generation_manifest_hash_fails_closed(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, cfg, tok, out = self._setup_run(td)
            r1 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True,
                                     steps=1, batch_size=2, eval_interval=10, eval_batches=1, checkpoint_interval=1,
                                     device="cpu", scheduler_total_steps=2, checkpoint_backend="dcp")
            ckpt = r1["checkpoint"]
            ptr = ckpt + ".dcp.json"
            meta = json.load(open(ptr, "r", encoding="utf-8"))
            d = meta["dcp_dir"]
            man_path = os.path.join(d, "dcp_experimental_manifest.json")
            man = json.load(open(man_path, "r", encoding="utf-8"))
            # tamper a file without updating manifest hash
            target = os.path.join(d, "train_payload.json")
            with open(target, "ab") as f:
                f.write(b"\n")
            with self.assertRaisesRegex(ValueError, "dcp_integrity_verification_failed|dcp_manifest_sha_mismatch|dcp_manifest_size_mismatch"):
                read_training_checkpoint(ckpt)

    def test_retention_keeps_latest_and_previous_recoverable(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, cfg, tok, out = self._setup_run(td)
            ckpt_path = None
            for i in range(4):
                kw = dict(streaming=True, steps=1, batch_size=2, eval_interval=10, eval_batches=1, checkpoint_interval=1,
                          device="cpu", scheduler_total_steps=6, checkpoint_backend="dcp")
                if ckpt_path:
                    kw["resume"] = ckpt_path
                r = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, **kw)
                ckpt_path = r["checkpoint"]
            pub = os.path.join(out, ".dcp_train_published")
            complete = dcp_experimental.list_complete_dcp_generations(pub)
            self.assertGreaterEqual(len(complete), 3)
            latest = complete[-1]["generation_id"]
            prev = complete[-2]["generation_id"]
            rep = dcp_experimental.prune_dcp_generations(pub, keep_last_complete=2)
            self.assertTrue(rep.get("ok"), rep)
            remaining = {c["generation_id"] for c in dcp_experimental.list_complete_dcp_generations(pub)}
            self.assertIn(latest, remaining)
            self.assertIn(prev, remaining)
            self.assertLessEqual(len(remaining), 2)
            # latest checkpoint still readable
            rd = read_training_checkpoint(ckpt_path)
            self.assertEqual(rd["payload"]["step"], 4)


if __name__ == "__main__":
    unittest.main()
