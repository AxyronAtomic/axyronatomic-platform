from __future__ import annotations
import json, os
from .corpus import build_manifest, save_manifest, load_manifest
from .config import sha256_text, stable_json

def write_split_files(manifest: dict, out_dir: str):
    os.makedirs(out_dir, exist_ok=True)
    paths = {}
    for split in ("train","validation","test"):
        p = os.path.join(out_dir, f"{split}.jsonl")
        with open(p, "w", encoding="utf-8") as f:
            for row in manifest.get(split, []):
                f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
        with open(p, "rb") as handle:
            paths[split] = {"path": p, "sha256": sha256_text(handle.read().decode("utf-8", "ignore"))}
    meta = {"manifest_sha256": manifest.get("manifest_sha256"), "counts": manifest.get("counts"), "splits": paths}
    with open(os.path.join(out_dir, "splits.meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2, sort_keys=True)
    return meta
