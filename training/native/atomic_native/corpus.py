from __future__ import annotations
import json, os, random
from dataclasses import dataclass
from .config import sha256_text, stable_json


@dataclass
class CorpusDocument:
    id: str
    text: str
    source: str
    license: str
    provenance: str
    authorization: str = ""


GENERIC_AUTHORIZATION_VALUES = {"", "none", "public", "public-domain", "license", "licence", "mit", "apache", "cc-by", "cc-by-4.0", "open"}


def normalize_text(text: str) -> str:
    if not isinstance(text, str):
        raise ValueError("corpus_text_must_be_string")
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    return "\n".join(line.rstrip() for line in text.split("\n"))


def validate_authorization(license_name: str, authorization: str) -> None:
    if not authorization or not str(authorization).strip():
        raise ValueError("authorization_record_required")
    normalized = str(authorization).strip().lower()
    if normalized in GENERIC_AUTHORIZATION_VALUES or normalized == str(license_name).strip().lower():
        raise ValueError("authorization_must_not_be_a_license_label")


def build_manifest(docs: list[CorpusDocument], seed=42, split=(0.8, 0.1, 0.1)):
    if not docs:
        raise ValueError("docs_required")
    if len(split) != 3 or any(value < 0 for value in split) or round(sum(split), 6) != 1.0:
        raise ValueError("split_must_contain_three_non_negative_values_summing_to_1")
    cleaned = []
    seen_hashes = set()
    seen_ids = set()
    for doc in docs:
        if not doc.id or not doc.source or not doc.license or not doc.provenance or not doc.authorization:
            raise ValueError(f"missing_id_source_license_provenance_or_authorization:{doc.id}")
        validate_authorization(doc.license, doc.authorization)
        if doc.id in seen_ids:
            raise ValueError(f"duplicate_corpus_document_id:{doc.id}")
        seen_ids.add(doc.id)
        text = normalize_text(doc.text)
        if len(text) < 4:
            continue
        digest = sha256_text(text)
        if digest in seen_hashes:
            continue
        seen_hashes.add(digest)
        cleaned.append({"id": doc.id, "text": text, "source": doc.source, "license": doc.license, "provenance": doc.provenance, "authorization": doc.authorization, "sha256": digest})
    if len(cleaned) < 2:
        raise ValueError("at_least_two_unique_authorized_documents_required")
    rnd = random.Random(seed)
    rnd.shuffle(cleaned)
    count = len(cleaned)
    train_count = max(1, int(count * split[0]))
    validation_count = max(1, int(count * split[1]))
    if train_count + validation_count > count:
        train_count, validation_count = count - 1, 1
    train = cleaned[:train_count]
    validation = cleaned[train_count:train_count + validation_count]
    test = cleaned[train_count + validation_count:]
    manifest = {
        "version": "atomic-corpus-manifest-v1",
        "seed": seed,
        "counts": {"input": len(docs), "cleaned": count, "train": len(train), "validation": len(validation), "test": len(test)},
        "train": train, "validation": validation, "test": test,
    }
    manifest["manifest_sha256"] = sha256_text(stable_json(manifest))
    return manifest


def verify_manifest(manifest):
    if manifest.get("version") != "atomic-corpus-manifest-v1":
        raise ValueError("unsupported_corpus_manifest")
    expected = sha256_text(stable_json({key: value for key, value in manifest.items() if key != "manifest_sha256"}))
    if manifest.get("manifest_sha256") != expected:
        raise ValueError("corpus_manifest_hash_mismatch")
    if not isinstance(manifest.get("train"), list) or not manifest["train"]:
        raise ValueError("train_split_required")
    if not isinstance(manifest.get("validation"), list) or not manifest["validation"]:
        raise ValueError("validation_split_required")
    all_rows = []
    for split in ("train", "validation", "test"):
        rows = manifest.get(split, [])
        if not isinstance(rows, list):
            raise ValueError(f"invalid_corpus_split:{split}")
        all_rows.extend(rows)
        for row in rows:
            for field in ("id", "text", "source", "license", "provenance", "authorization", "sha256"):
                if not row.get(field):
                    raise ValueError(f"corpus_record_missing_{field}:{row.get('id', 'unknown')}")
            validate_authorization(row["license"], row["authorization"])
            if sha256_text(normalize_text(row["text"])) != row["sha256"]:
                raise ValueError(f"corpus_record_hash_mismatch:{row['id']}")
    ids = [row["id"] for row in all_rows]
    hashes = [row["sha256"] for row in all_rows]
    if len(ids) != len(set(ids)) or len(hashes) != len(set(hashes)):
        raise ValueError("duplicate_corpus_id_or_document_across_splits")
    counts = manifest.get("counts", {})
    for split in ("train", "validation", "test"):
        if counts.get(split) != len(manifest.get(split, [])):
            raise ValueError(f"corpus_split_count_mismatch:{split}")
    if counts.get("cleaned") != len(all_rows):
        raise ValueError("corpus_cleaned_count_mismatch")
    return expected


def save_manifest(manifest, path):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2, sort_keys=True)
    return manifest["manifest_sha256"]


def load_manifest(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)
