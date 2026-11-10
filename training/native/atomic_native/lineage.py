from __future__ import annotations
import json, os
from .config import stable_json, sha256_text


def write_lineage(path: str, *, config_hash: str, tokenizer_hash: str, corpus_manifest_hash: str,
                  checkpoint_hash: str | None = None, corpus_verified: bool | None = None,
                  corpus_api: str | None = None, notes: str = ""):
    payload = {
        "model_name": "AXYRON ATOMIC — Autonomous Evolution Engine",
        "lineage_version": "1",
        "base_weights": None,
        "teacher_model": None,
        "atomic_1_1_used": False,
        "pretrained_weights_used": False,
        "config_hash": config_hash,
        "tokenizer_hash": tokenizer_hash,
        "corpus_manifest_hash": corpus_manifest_hash,
        "corpus_verified": corpus_verified,
        "corpus_api": corpus_api,
        "checkpoint_hash": checkpoint_hash,
        "notes": notes,
    }
    payload["lineage_sha256"] = sha256_text(stable_json({k: v for k, v in payload.items() if k != "lineage_sha256"}))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, indent=2, sort_keys=True)
    return payload
