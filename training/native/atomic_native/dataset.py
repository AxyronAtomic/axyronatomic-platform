"""Authorized corpus ingestion and split isolation for native AXYRON ATOMIC 2."""

from __future__ import annotations

import json
import os

from .config import sha256_text
from .corpus import (
    CorpusDocument,
    build_manifest,
    load_manifest,
    normalize_text,
    save_manifest,
    validate_corpus_metadata,
    verify_manifest,
)
from .manifest_io import write_split_files

REQUIRED_FIELDS = ("id", "text", "source", "license", "provenance", "authorization")


def load_jsonl_documents(path: str, defaults: dict | None = None) -> list[CorpusDocument]:
    defaults = defaults or {}
    documents = []
    with open(path, "r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid_jsonl_line:{line_number}") from exc
            if not isinstance(row, dict):
                raise ValueError(f"jsonl_line_must_be_object:{line_number}")
            merged = {**defaults, **row}
            missing = [field for field in REQUIRED_FIELDS if not merged.get(field)]
            if missing:
                raise ValueError(f"missing_corpus_fields:{line_number}:{','.join(missing)}")
            for field in REQUIRED_FIELDS:
                if not isinstance(merged[field], str):
                    raise ValueError(f"corpus_field_must_be_string:{line_number}:{field}")
            validate_corpus_metadata(merged)
            documents.append(CorpusDocument(
                id=merged["id"], text=merged["text"], source=merged["source"],
                license=merged["license"], provenance=merged["provenance"],
                authorization=merged["authorization"],
            ))
    if not documents:
        raise ValueError("no_authorized_documents_found")
    return documents


def ingest_jsonl(path: str, out_dir: str, *, seed: int = 42,
                 split: tuple[float, float, float] = (0.8, 0.1, 0.1),
                 defaults: dict | None = None, write_splits: bool = True) -> dict:
    documents = load_jsonl_documents(path, defaults=defaults)
    manifest = build_manifest(documents, seed=seed, split=split)
    verify_manifest(manifest)
    assert_no_contamination(manifest)
    os.makedirs(out_dir, exist_ok=True)
    manifest_path = os.path.join(out_dir, "manifest.json")
    save_manifest(manifest, manifest_path)
    split_meta = write_split_files(manifest, out_dir) if write_splits else None
    return {
        "manifest": manifest,
        "manifest_path": manifest_path,
        "split_meta": split_meta,
        "counts": manifest["counts"],
    }


def load_split_texts(manifest_path: str, split: str) -> list[str]:
    if split not in ("train", "validation", "test"):
        raise ValueError("invalid_corpus_split")
    manifest = load_manifest(manifest_path)
    verify_manifest(manifest)
    assert_no_contamination(manifest)
    rows = manifest.get(split, [])
    if not rows:
        raise ValueError(f"corpus_split_empty:{split}")
    return [row["text"] for row in rows]


def assert_no_contamination(manifest: dict) -> None:
    verify_manifest(manifest)
    split_ids = {split: {row["id"] for row in manifest.get(split, [])} for split in ("train", "validation", "test")}
    split_hashes = {split: {sha256_text(normalize_text(row["text"])) for row in manifest.get(split, [])} for split in ("train", "validation", "test")}
    for left, right in (("train", "validation"), ("train", "test"), ("validation", "test")):
        if split_ids[left] & split_ids[right]:
            raise ValueError(f"corpus_id_contamination:{left}:{right}")
        if split_hashes[left] & split_hashes[right]:
            raise ValueError(f"corpus_text_contamination:{left}:{right}")
