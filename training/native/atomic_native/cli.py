from __future__ import annotations
import argparse, json, os
from .config import AtomicModelConfig
from .tokenizer import ByteBPETokenizer
from .corpus import CorpusDocument, build_manifest, save_manifest
from .train import train_tiny, save_checkpoint, load_checkpoint
from .checkpoint import resume_from, verify_checkpoint_manifest
from .evaluate import perplexity
from .lineage import write_lineage

def main(argv=None):
    p = argparse.ArgumentParser(prog="atomic-native")
    sub = p.add_subparsers(dest="cmd", required=True)
    t = sub.add_parser("train-tokenizer"); t.add_argument("--text-file", required=True); t.add_argument("--out", required=True); t.add_argument("--vocab-size", type=int, default=300)
    m = sub.add_parser("manifest"); m.add_argument("--text-file", required=True); m.add_argument("--out", required=True); m.add_argument("--license", default="authorized-internal"); m.add_argument("--provenance", default="local://authorized")
    tt = sub.add_parser("train-tiny"); tt.add_argument("--text-file", required=True); tt.add_argument("--tokenizer", required=True); tt.add_argument("--out-dir", required=True); tt.add_argument("--steps", type=int, default=10); tt.add_argument("--seed", type=int, default=42)
    rs = sub.add_parser("resume"); rs.add_argument("--checkpoint", required=True)
    a = p.parse_args(argv)
    if a.cmd == "train-tokenizer":
        texts = [l.rstrip("\n") for l in open(a.text_file, encoding="utf-8") if l.strip()]
        tok = ByteBPETokenizer.train(texts, vocab_size=a.vocab_size)
        h = tok.save(a.out)
        print(json.dumps({"ok": True, "tokenizer_hash": h, "path": a.out}, ensure_ascii=False))
    elif a.cmd == "manifest":
        texts = [l.rstrip("\n") for l in open(a.text_file, encoding="utf-8") if l.strip()]
        docs = [CorpusDocument(str(i), t, "text-file", a.license, a.provenance) for i, t in enumerate(texts)]
        man = build_manifest(docs); save_manifest(man, a.out)
        print(json.dumps({"ok": True, "manifest_sha256": man["manifest_sha256"], "counts": man["counts"]}, ensure_ascii=False))
    elif a.cmd == "train-tiny":
        texts = [l.rstrip("\n") for l in open(a.text_file, encoding="utf-8") if l.strip()]
        tok = ByteBPETokenizer.load(a.tokenizer)
        cfg = AtomicModelConfig(seed=a.seed, vocab_size=max(256, len(tok.vocab)), context_length=32, n_layers=1, d_model=16, n_heads=2, d_ff=32)
        os.makedirs(a.out_dir, exist_ok=True)
        r = train_tiny(cfg, tok, texts, steps=a.steps, checkpoint_dir=a.out_dir, corpus_hash="cli")
        write_lineage(os.path.join(a.out_dir, "lineage.json"), config_hash=cfg.config_hash(), tokenizer_hash=tok.hash(), corpus_manifest_hash="cli", checkpoint_hash=None)
        print(json.dumps({"ok": True, "final_loss": r["final_loss"], "perplexity_sample": perplexity(r["model"], tok, texts[:1])}, ensure_ascii=False))
    elif a.cmd == "resume":
        ok = verify_checkpoint_manifest(a.checkpoint)
        r = resume_from(a.checkpoint)
        print(json.dumps({"ok": ok, "step": r["step"], "model_name": r["model"].cfg.model_name, "no_pretrained": r["payload"].get("no_pretrained_weights")}, ensure_ascii=False))

if __name__ == "__main__":
    main()
