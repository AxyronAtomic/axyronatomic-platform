from __future__ import annotations
import json, os
from .config import sha256_text, stable_json
from .train import load_checkpoint, save_checkpoint

def resume_from(path: str):
    model, payload = load_checkpoint(path)
    return {"model": model, "step": int(payload.get("step") or 0), "metrics": payload.get("metrics") or {}, "payload": payload}

def verify_checkpoint_manifest(checkpoint_path: str) -> bool:
    mf = checkpoint_path + ".manifest.json"
    if not os.path.exists(mf): return False
    with open(mf, "r", encoding="utf-8") as f: m = json.load(f)
    with open(checkpoint_path, "r", encoding="utf-8") as f: p = json.load(f)
    calc = sha256_text(stable_json({k: v for k, v in p.items() if k != "checkpoint_sha256"}))
    return m.get("checkpoint_sha256") == calc and p.get("no_pretrained_weights") is True and p.get("no_atomic_1_1_dependency") is True
