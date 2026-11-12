from __future__ import annotations
import json, os
from .config import AtomicModelConfig, sha256_text, stable_json
from .train import load_checkpoint, save_checkpoint

def resume_from(path: str):
    # Resume is a state-changing training operation: fail closed unless the
    # checkpoint has a matching integrity manifest and native lineage.
    if not verify_checkpoint_manifest(path):
        raise ValueError("checkpoint_integrity_or_lineage_verification_failed")
    model, payload = load_checkpoint(path)
    return {"model": model, "step": int(payload.get("step") or 0), "metrics": payload.get("metrics") or {}, "payload": payload}

def verify_checkpoint_lineage(payload: dict) -> bool:
    return (
        payload.get("no_pretrained_weights") is True
        and payload.get("no_atomic_1_1_dependency") is True
        and payload.get("format") == "atomic-native-checkpoint-v1"
    )

def verify_checkpoint_manifest(checkpoint_path: str) -> bool:
    mf = checkpoint_path + ".manifest.json"
    if not os.path.exists(mf): return False
    with open(mf, "r", encoding="utf-8") as f: m = json.load(f)
    with open(checkpoint_path, "r", encoding="utf-8") as f: p = json.load(f)
    if not verify_checkpoint_lineage(p): return False
    calc = sha256_text(stable_json({k: v for k, v in p.items() if k != "checkpoint_sha256"}))
    if m.get("checkpoint_sha256") != calc: return False
    try:
        config = AtomicModelConfig(**p["state"]["config"])
        if config.config_hash() != p.get("config_hash"): return False
    except Exception:
        return False
    return True

def inspect_checkpoint(checkpoint_path: str) -> dict:
    with open(checkpoint_path, "r", encoding="utf-8") as f:
        payload = json.load(f)
    integrity = verify_checkpoint_manifest(checkpoint_path)
    return {
        "integrity_verified": integrity,
        "authenticity_verified": False,
        "authenticity_note": "A hash proves byte integrity, not who created the checkpoint. No signing key is configured.",
        "lineage_native": verify_checkpoint_lineage(payload),
        "step": int(payload.get("step") or 0),
        "tokenizer_hash": payload.get("tokenizer_hash"),
        "corpus_hash": payload.get("corpus_hash"),
    }
