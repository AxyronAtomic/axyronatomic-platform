from __future__ import annotations
import json, os
from .config import AtomicModelConfig, stable_json, sha256_text
from .model import AtomicNativeDecoder
from .tokenizer import ByteBPETokenizer


def save_checkpoint(model: AtomicNativeDecoder, tokenizer_hash: str, corpus_hash: str, step: int, metrics: dict, path: str):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    state = model.state_dict()
    payload = {
        "format": "atomic-native-checkpoint-v1",
        "model_name": model.cfg.model_name,
        "architecture": model.cfg.architecture,
        "version": model.cfg.version,
        "config_hash": model.cfg.config_hash(),
        "tokenizer_hash": tokenizer_hash,
        "corpus_hash": corpus_hash,
        "step": step,
        "metrics": metrics,
        "state": state,
        "no_pretrained_weights": True,
        "no_atomic_1_1_dependency": True,
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    payload["checkpoint_sha256"] = sha256_text(stable_json({k: v for k, v in payload.items() if k != "checkpoint_sha256"}))
    with open(path + ".manifest.json", "w", encoding="utf-8") as f:
        json.dump({k: payload[k] for k in ["format","model_name","version","config_hash","tokenizer_hash","corpus_hash","step","metrics","checkpoint_sha256","no_pretrained_weights","no_atomic_1_1_dependency"]}, f, indent=2, sort_keys=True)
    return payload["checkpoint_sha256"]


def load_checkpoint(path: str):
    with open(path, "r", encoding="utf-8") as f:
        payload = json.load(f)
    if not payload.get("no_pretrained_weights"):
        raise ValueError("checkpoint_must_be_native_random_init_lineage")
    model = AtomicNativeDecoder.from_state_dict(payload["state"])
    return model, payload


def train_tiny(cfg: AtomicModelConfig, tokenizer: ByteBPETokenizer, texts: list[str], steps=10, lr=0.02, corpus_hash="untracked", checkpoint_dir=None):
    model = AtomicNativeDecoder(cfg)
    ids_all = []
    for t in texts:
        ids_all.extend(tokenizer.encode(t))
    if len(ids_all) < 3:
        ids_all = (ids_all + list(range(256)))[:256]
    losses = []
    for step in range(1, steps + 1):
        start = (step * 7) % max(1, len(ids_all) - 2)
        seq = ids_all[start:start + min(cfg.context_length, len(ids_all)-1)]
        if len(seq) < 2:
            seq = ids_all[:2]
        loss = model.sgd_step_last(seq[:-1], seq[-1], lr=lr)
        losses.append(loss)
        if checkpoint_dir and step == steps:
            save_checkpoint(model, tokenizer.hash(), corpus_hash, step, {"loss": loss, "losses": losses}, os.path.join(checkpoint_dir, "checkpoint-last.json"))
    return {"model": model, "losses": losses, "final_loss": losses[-1] if losses else None}
