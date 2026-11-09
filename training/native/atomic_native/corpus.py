from __future__ import annotations
import json, os, random
from dataclasses import dataclass, asdict
from .config import sha256_text, stable_json


@dataclass
class CorpusDocument:
    id: str
    text: str
    source: str
    license: str
    provenance: str


def normalize_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    return "\n".join(line.rstrip() for line in text.split("\n"))


def build_manifest(docs: list[CorpusDocument], seed=42, split=(0.8, 0.1, 0.1)):
    if not docs:
        raise ValueError("docs_required")
    if round(sum(split), 6) != 1.0:
        raise ValueError("split_must_sum_to_1")
    cleaned = []
    seen = set()
    for d in docs:
        if not d.license or not d.provenance:
            raise ValueError(f"missing_license_or_provenance:{d.id}")
        text = normalize_text(d.text)
        if len(text) < 4:
            continue
        h = sha256_text(text)
        if h in seen:
            continue
        seen.add(h)
        cleaned.append({"id": d.id, "text": text, "source": d.source, "license": d.license, "provenance": d.provenance, "sha256": h})
    rnd = random.Random(seed)
    rnd.shuffle(cleaned)
    n = len(cleaned)
    n_train = max(1, int(n * split[0])) if n else 0
    n_val = max(1, int(n * split[1])) if n > 2 else 0
    train = cleaned[:n_train]
    val = cleaned[n_train:n_train+n_val]
    test = cleaned[n_train+n_val:]
    manifest = {
        "version": "atomic-corpus-manifest-v1",
        "seed": seed,
        "counts": {"input": len(docs), "cleaned": n, "train": len(train), "validation": len(val), "test": len(test)},
        "train": train, "validation": val, "test": test,
    }
    manifest["manifest_sha256"] = sha256_text(stable_json({k: v for k, v in manifest.items() if k != "manifest_sha256"}))
    return manifest


def save_manifest(manifest, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2, sort_keys=True)
    return manifest["manifest_sha256"]


def load_manifest(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)
