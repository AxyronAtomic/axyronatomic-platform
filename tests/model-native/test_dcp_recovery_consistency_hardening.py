import json
import multiprocessing as mp
import os
import tempfile
import unittest

import torch

from atomic_native import dcp_experimental
from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.config import AtomicModelConfig
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.torch_train import build_scheduler, load_training_checkpoint, read_training_checkpoint, train_from_manifest


def _row(i):
    return {
        "id": f"d{i}",
        "text": f"doc {i} secure sample " * 8,
        "source": "fixture",
        "license": "CC-BY-4.0",
        "provenance": "https://example.org/src",
        "authorization": "record:fixture-permission",
    }


def _make_base(td):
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
    out = os.path.join(td, "o")
    cfg = AtomicModelConfig(vocab_size=len(tok), context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=7)
    return mpth, tpth, out, cfg, tok


def _load(ckpt, cfg, tok, corpus_hash, training_config):
    m = AtomicTorchDecoder(cfg)
    o = torch.optim.AdamW(m.parameters(), lr=1e-3)
    sched = build_scheduler(o, training_config.get("total_steps", 3), training_config.get("warmup_steps", 0), training_config.get("scheduler_type", "cosine"), training_config.get("min_lr_ratio", 0.1))
    return load_training_checkpoint(ckpt, m, o, tokenizer_hash=tok.hash(), corpus_hash=corpus_hash, config=cfg, device="cpu", scheduler=sched, scaler=None, training_config=training_config, strict_resume=False, allow_legacy_incomplete=True)


def _reader(path, n, q):
    ok = 0
    err = None
    for _ in range(n):
        try:
            r = read_training_checkpoint(path)
            if r["payload"]["step"] >= 1:
                ok += 1
        except Exception as e:
            err = f"{type(e).__name__}:{e}"
            break
    q.put((ok, err))


class DcpRecoveryConsistencyHardeningTests(unittest.TestCase):
    def test_missing_target_recovers_consistently_for_read_and_load(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, out, cfg, tok = _make_base(td)
            r1 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu", scheduler_total_steps=3, checkpoint_backend="dcp")
            ckpt = r1["checkpoint"]; ptr = ckpt + ".dcp.json"
            r2 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu", scheduler_total_steps=3, checkpoint_backend="dcp", resume=ckpt)
            meta = json.load(open(ptr, "r", encoding="utf-8"))
            meta["dcp_dir"] = os.path.join(os.path.dirname(meta["dcp_dir"]), "missing-gen")
            json.dump(meta, open(ptr, "w", encoding="utf-8"))
            rd = read_training_checkpoint(ckpt)
            step, _metrics, recovery, _ds = _load(ckpt, cfg, tok, r2["corpus_hash"], r2["training_config"])
            self.assertEqual(rd["payload"]["step"], 2)
            self.assertEqual(step, 2)
            self.assertTrue(rd.get("dcp_recovery", {}).get("recovered"))
            self.assertTrue(any(str(w).startswith("dcp_generation_recovered:") for w in (recovery.get("warnings") or [])))

    def test_existing_target_corruption_fails_closed_for_read_and_load(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, out, cfg, tok = _make_base(td)
            r1 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu", scheduler_total_steps=2, checkpoint_backend="dcp")
            ckpt = r1["checkpoint"]; ptr = ckpt + ".dcp.json"
            meta = json.load(open(ptr, "r", encoding="utf-8"))
            payload_path = os.path.join(meta["dcp_dir"], "train_payload.json")
            with open(payload_path, "a", encoding="utf-8") as f:
                f.write(" ")
            with self.assertRaisesRegex(ValueError, "dcp_integrity_verification_failed"):
                read_training_checkpoint(ckpt)
            m = AtomicTorchDecoder(cfg); o = torch.optim.AdamW(m.parameters())
            tc = r1["training_config"]
            sched = build_scheduler(o, tc.get("total_steps", 2), tc.get("warmup_steps", 0), tc.get("scheduler_type", "cosine"), tc.get("min_lr_ratio", 0.1))
            with self.assertRaisesRegex(ValueError, "dcp_integrity_verification_failed"):
                load_training_checkpoint(ckpt, m, o, tokenizer_hash=tok.hash(), corpus_hash=r1["corpus_hash"], config=cfg, device="cpu", scheduler=sched, scaler=None, training_config=tc, strict_resume=False, allow_legacy_incomplete=True)

    def test_individual_shard_file_corruption_fails_closed(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, out, cfg, tok = _make_base(td)
            r1 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu", scheduler_total_steps=2, checkpoint_backend="dcp")
            ckpt = r1["checkpoint"]; ptr = ckpt + ".dcp.json"
            meta = json.load(open(ptr, "r", encoding="utf-8"))
            d = meta["dcp_dir"]
            man = json.load(open(os.path.join(d, "dcp_experimental_manifest.json"), "r", encoding="utf-8"))
            shard = next(f["path"] for f in man["files"] if f["path"] != "train_payload.json")
            with open(os.path.join(d, shard), "r+b") as f:
                b = bytearray(f.read())
                if not b:
                    self.skipTest("empty shard")
                b[0] ^= 0x01
                f.seek(0); f.write(bytes(b))
            with self.assertRaisesRegex(ValueError, "dcp_integrity_verification_failed"):
                read_training_checkpoint(ckpt)

    def test_invalid_pointer_and_no_recoverable_generation_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            _mpth, _tpth, out, _cfg, _tok = _make_base(td)
            os.makedirs(out, exist_ok=True)
            ckpt = os.path.join(out, "checkpoint-last.pt")
            ptr = ckpt + ".dcp.json"
            with open(ptr, "w", encoding="utf-8") as f:
                f.write("{bad")
            with self.assertRaisesRegex(ValueError, "dcp_pointer_invalid"):
                read_training_checkpoint(ckpt)
            json.dump({"format": "axyron-dcp-train-pointer-v1", "dcp_dir": os.path.join(out, ".dcp_train_published", "none")}, open(ptr, "w", encoding="utf-8"))
            with self.assertRaisesRegex(ValueError, "dcp_checkpoint_dir_missing_or_invalid"):
                read_training_checkpoint(ckpt)

    def test_incomplete_or_invalid_manifest_generations_not_selected(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, out, cfg, tok = _make_base(td)
            train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu", scheduler_total_steps=2, checkpoint_backend="dcp")
            pub = os.path.join(out, ".dcp_train_published")
            incomplete = os.path.join(pub, "incomplete-manual")
            os.makedirs(incomplete, exist_ok=True)
            open(os.path.join(incomplete, "train_payload.json"), "w", encoding="utf-8").write("{}")
            comp = dcp_experimental.list_complete_dcp_generations(pub)
            self.assertTrue(all(c["path"] != incomplete for c in comp))
            self.assertIsNotNone(dcp_experimental.resolve_latest_complete_dcp_generation(pub))

    def test_concurrent_reads_are_consistent(self):
        with tempfile.TemporaryDirectory() as td:
            mpth, tpth, out, cfg, tok = _make_base(td)
            r1 = train_from_manifest(mpth, output_dir=out, config=cfg, tokenizer_path=tpth, streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu", scheduler_total_steps=2, checkpoint_backend="dcp")
            ckpt = r1["checkpoint"]
            ctx = mp.get_context("spawn")
            q = ctx.Queue(); procs = []
            for _ in range(4):
                p = ctx.Process(target=_reader, args=(ckpt, 8, q)); p.start(); procs.append(p)
            for p in procs:
                p.join(60)
            errs = []; total = 0
            while not q.empty():
                ok, err = q.get(); total += ok
                if err:
                    errs.append(err)
            self.assertEqual(errs, [])
            self.assertEqual(total, 32)


if __name__ == "__main__":
    unittest.main()
