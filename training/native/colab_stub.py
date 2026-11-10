"""AXYRON ATOMIC 2 - Colab/CPU small-run stub (NO execution performed by repo CI).
- Detects device optionally if torch installed; otherwise CPU reference mode.
- Trains tiny steps only; saves checkpoints; preserves native lineage (no pretrained, no ATOMIC 1.1).
- Do NOT run long jobs or paid resources without authorization.
"""
import os, sys
ROOT = os.path.dirname(__file__)
sys.path.insert(0, ROOT)
from atomic_native.config import AtomicModelConfig
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.corpus import CorpusDocument, build_manifest
from atomic_native.train import train_tiny
from atomic_native.lineage import write_lineage

def device_name():
    try:
        import torch
        return "cuda" if torch.cuda.is_available() else "cpu-torch"
    except Exception:
        return "cpu-reference"

def main():
    texts = ["AXYRON ATOMIC 2 desde cero","tokenizer propio","corpus autorizado con procedencia"]
    docs = [CorpusDocument(str(i), t, "colab-stub", "CC-BY-4.0", "authorized://stub",
                           "colab stub written authorization record") for i,t in enumerate(texts)]
    manifest = build_manifest(docs)
    tok = ByteBPETokenizer.train(texts, vocab_size=270)
    cfg = AtomicModelConfig(seed=42, vocab_size=max(256,len(tok.vocab)), context_length=32, n_layers=1, d_model=16, n_heads=2, d_ff=32)
    out = os.environ.get("ATOMIC_OUT", "./out-atomic2-stub")
    os.makedirs(out, exist_ok=True)
    tok.save(os.path.join(out, "tokenizer.json"))
    r = train_tiny(cfg, tok, texts, steps=int(os.environ.get("ATOMIC_STEPS","5")), checkpoint_dir=out, corpus_hash=manifest["manifest_sha256"])
    write_lineage(os.path.join(out,"lineage.json"), config_hash=cfg.config_hash(), tokenizer_hash=tok.hash(), corpus_manifest_hash=manifest["manifest_sha256"], notes=f"device={device_name()} tiny-stub")
    print({"ok":True,"device":device_name(),"final_loss":r["final_loss"],"out":out,"no_pretrained":True,"no_atomic_1_1":True})

if __name__ == "__main__":
    main()
