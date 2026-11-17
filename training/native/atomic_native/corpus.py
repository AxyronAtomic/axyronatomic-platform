from __future__ import annotations
import json, os, random, re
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


GENERIC_AUTHORIZATION_VALUES = {
    "", "none", "public", "public-domain", "license", "licence", "mit", "apache",
    "cc-by", "cc-by-4.0", "open", "authorization", "permission", "written permission",
}
AUTHORIZATION_SCHEMES = {
    "record", "contract", "permission", "grant", "license-grant", "evidence", "owner-decision", "owner-approval",
    "https", "http", "urn", "mailto", "doi",
}
AUTHORIZATION_REFERENCE = re.compile(r"^(?P<scheme>[a-zA-Z][a-zA-Z0-9+.-]*):(?P<reference>\S.*)$")


def normalize_text(text: str) -> str:
    if not isinstance(text, str):
        raise ValueError("corpus_text_must_be_string")
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip()
    return "\n".join(line.rstrip() for line in text.split("\n"))


def validate_authorization(license_name: str, authorization: str, source: str | None = None,
                           provenance: str | None = None) -> None:
    """Validate the shape and separation of a permission reference.

    This is not a legal sufficiency check. The operator must retain the referenced
    permission, contract, or written authorization and verify its scope.
    """
    if not authorization or not str(authorization).strip():
        raise ValueError("authorization_record_required")
    value = str(authorization).strip()
    normalized = value.lower()
    if normalized in GENERIC_AUTHORIZATION_VALUES or normalized == str(license_name).strip().lower():
        raise ValueError("authorization_must_not_be_a_license_label")
    match = AUTHORIZATION_REFERENCE.match(value)
    if not match or match.group("scheme").lower() not in AUTHORIZATION_SCHEMES or len(match.group("reference").strip()) < 3:
        raise ValueError("invalid_authorization_reference")
    if match.group("scheme").lower() not in ("https", "http"):
        for field, other in (("license", license_name), ("source", source), ("provenance", provenance)):
            if other and normalized == str(other).strip().lower():
                raise ValueError(f"authorization_must_not_repeat_{field}")


def validate_corpus_metadata(record: dict) -> None:
    for field in ("id", "text", "source", "license", "provenance", "authorization"):
        if not record.get(field):
            raise ValueError(f"corpus_record_missing_{field}:{record.get('id', 'unknown')}")
    license_name = str(record["license"]).strip().lower()
    source = str(record["source"]).strip().lower()
    provenance = str(record["provenance"]).strip().lower()
    if license_name == source:
        raise ValueError("license_and_source_must_be_distinct")
    if license_name == provenance:
        raise ValueError("license_and_provenance_must_be_distinct")
    if source == provenance:
        raise ValueError("source_and_provenance_must_be_distinct")
    validate_authorization(record["license"], record["authorization"], record["source"], record["provenance"])


def build_manifest(docs: list[CorpusDocument], seed=42, split=(0.8, 0.1, 0.1)):
    if not docs:
        raise ValueError("docs_required")
    if len(split) != 3 or any(value < 0 for value in split) or round(sum(split), 6) != 1.0:
        raise ValueError("split_must_contain_three_non_negative_values_summing_to_1")
    cleaned = []
    seen_hashes = set()
    seen_ids = set()
    for doc in docs:
        validate_corpus_metadata({
            "id": doc.id, "text": doc.text, "source": doc.source,
            "license": doc.license, "provenance": doc.provenance,
            "authorization": doc.authorization,
        })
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
            validate_corpus_metadata(row)
            if not row.get("sha256"):
                raise ValueError(f"corpus_record_missing_sha256:{row.get('id', 'unknown')}")
            if sha256_text(normalize_text(row["text"])) != row["sha256"]:
                raise ValueError(f"corpus_record_hash_mismatch:{row['id']}")
    ids = [row["id"] for row in all_rows]
    hashes = [row["sha256"] for row in all_rows]
    if len(ids) != len(set(ids)) or len(hashes) != len(set(hashes)):
        raise ValueError("duplicate_corpus_id_or_document_across_splits")
    counts = manifest.get("counts")
    if not isinstance(counts, dict):
        raise ValueError("corpus_counts_required")
    for field in ("input", "cleaned", "train", "validation", "test"):
        value = counts.get(field)
        if not isinstance(value, int) or isinstance(value, bool) or value < 0:
            raise ValueError(f"invalid_corpus_count:{field}")
    if counts["input"] < counts["cleaned"]:
        raise ValueError("corpus_input_count_below_cleaned")
    for split in ("train", "validation", "test"):
        if counts[split] != len(manifest.get(split, [])):
            raise ValueError(f"corpus_split_count_mismatch:{split}")
    if counts["cleaned"] != len(all_rows):
        raise ValueError("corpus_cleaned_count_mismatch")
    if counts["train"] + counts["validation"] + counts["test"] != counts["cleaned"]:
        raise ValueError("corpus_split_counts_do_not_sum_to_cleaned")
    if counts["train"] < 1 or counts["validation"] < 1:
        raise ValueError("corpus_train_and_validation_must_be_non_empty")
    if not isinstance(manifest.get("seed"), int) or isinstance(manifest.get("seed"), bool):
        raise ValueError("corpus_seed_must_be_integer")
    return expected


def save_manifest(manifest, path):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2, sort_keys=True)
    return manifest["manifest_sha256"]


def load_manifest(path):
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)
