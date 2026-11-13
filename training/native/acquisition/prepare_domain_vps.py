#!/usr/bin/env python3
"""Prepare the authorized AXYRON domain-training bundle on a CPU VPS.

This script never approves source rights and never starts model training.
It accepts only operator-reviewed corpus/evaluation JSONL files, validates
their metadata, builds/verifies the compact split manifest, trains the
ByteBPE tokenizer on train only, and emits a bundle for OnlineGPU.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import zipfile
from datetime import datetime
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from atomic_native.corpus import normalize_text, validate_corpus_metadata
from atomic_native.compact_manifest import (
    ingest_jsonl_compact,
    iter_compact_split,
    verify_compact_manifest,
)
from atomic_native.tokenizer import ByteBPETokenizer

DOMAINS = {"software_engineering", "cybersecurity_defensive", "reasoning"}
CORPUS_FIELDS = ("id", "text", "source", "license", "provenance", "authorization", "domain", "group_id", "human_approval_status", "approval_reference")
EVAL_FIELDS = ("id", "domain", "prompt", "completion", "source", "license", "provenance", "authorization", "group_id", "human_approval_status", "approval_reference")
SECRET_PATTERNS = (
    re.compile(r"(?i)api[_-]?key\s*[:=]\s*\S{12,}"),
    re.compile(r"(?i)-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    re.compile(r"(?i)gh[pousr]_[A-Za-z0-9]{20,}"),
    re.compile(r"(?i)sk-[A-Za-z0-9]{20,}"),
)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def rows(path: Path):
    with path.open(encoding="utf-8") as stream:
        for line_no, line in enumerate(stream, 1):
            if not line.strip():
                raise ValueError(f"blank_jsonl_line:{path.name}:{line_no}")
            try:
                value = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid_json:{path.name}:{line_no}") from exc
            if not isinstance(value, dict):
                raise ValueError(f"jsonl_record_must_be_object:{path.name}:{line_no}")
            yield line_no, value



def validate_approval_ledger(ledger_path: Path, corpus_path: Path, eval_path: Path) -> dict:
    """Validate per-record review linkage; this does not prove reviewer identity or legal sufficiency."""
    ledger = json.loads(ledger_path.read_text(encoding="utf-8"))
    if not isinstance(ledger, dict) or ledger.get("format") != "axyron-human-approval-ledger-v1":
        raise ValueError("unsupported_or_missing_approval_ledger_format")
    entries = ledger.get("entries")
    if not isinstance(entries, list):
        raise ValueError("approval_ledger_entries_must_be_list")
    indexed = {}
    for index, entry in enumerate(entries, 1):
        if not isinstance(entry, dict):
            raise ValueError(f"approval_ledger_entry_must_be_object:{index}")
        required = ("id", "role", "approval_reference", "decision", "reviewer", "reviewed_at",
                    "content_sha256", "source", "license", "provenance", "authorization",
                    "evidence_uri", "evidence_sha256")
        missing = [key for key in required if not isinstance(entry.get(key), str) or not entry[key].strip()]
        if missing:
            raise ValueError(f"approval_ledger_entry_missing_fields:{index}:{missing}")
        if entry["role"] not in {"training", "evaluation"} or entry["decision"] != "APPROVED":
            raise ValueError(f"approval_ledger_entry_not_approved_or_invalid_role:{index}")
        if not re.fullmatch(r"[a-f0-9]{64}", entry["content_sha256"]):
            raise ValueError(f"approval_ledger_invalid_content_sha256:{index}")
        if not re.fullmatch(r"[a-f0-9]{64}", entry["evidence_sha256"]):
            raise ValueError(f"approval_ledger_invalid_evidence_sha256:{index}")
        if not re.match(r"^(https://|urn:|record:)", entry["evidence_uri"], re.I):
            raise ValueError(f"approval_ledger_invalid_evidence_uri:{index}")
        try:
            reviewed_at = datetime.fromisoformat(entry["reviewed_at"].replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError(f"approval_ledger_invalid_reviewed_at:{index}") from exc
        if reviewed_at.tzinfo is None:
            raise ValueError(f"approval_ledger_reviewed_at_requires_timezone:{index}")
        key = (entry["role"], entry["id"])
        if key in indexed:
            raise ValueError(f"approval_ledger_duplicate_record:{entry['role']}:{entry['id']}")
        indexed[key] = entry

    expected = {}
    for role, input_path, text_field in (("training", corpus_path, "text"), ("evaluation", eval_path, None)):
        for line_no, row in rows(input_path):
            content = row[text_field] if text_field else row["prompt"] + "\n" + row["completion"]
            digest = hashlib.sha256(normalize_text(content).encode("utf-8")).hexdigest()
            key = (role, row.get("id"))
            entry = indexed.get(key)
            if entry is None:
                raise ValueError(f"approval_ledger_entry_missing:{role}:{row.get('id')}:line={line_no}")
            for field in ("approval_reference", "source", "license", "provenance", "authorization"):
                if entry[field] != row.get(field):
                    raise ValueError(f"approval_ledger_mismatch:{role}:{row.get('id')}:{field}")
            if entry["content_sha256"] != digest:
                raise ValueError(f"approval_ledger_content_hash_mismatch:{role}:{row.get('id')}")
            if row.get("human_approval_status") != "APPROVED":
                raise ValueError(f"row_approval_does_not_match_ledger:{role}:{row.get('id')}")
            expected[key] = True
    if set(indexed) != set(expected):
        extras = sorted(f"{role}:{record_id}" for role, record_id in set(indexed) - set(expected))
        raise ValueError(f"approval_ledger_contains_unmatched_entries:{extras[:10]}")
    return {"ledger_entries": len(indexed),
            "training_entries": sum(1 for role, _ in indexed if role == "training"),
            "evaluation_entries": sum(1 for role, _ in indexed if role == "evaluation"),
            "linkage": "RECORD_HASH_AND_METADATA_MATCHED",
            "reviewer_identity_and_legal_sufficiency": "NOT_VERIFIED"}


def validate_inputs(corpus_path: Path, eval_path: Path) -> dict:
    ids, hashes, groups = set(), set(), set()
    corpus_domains = Counter()
    corpus_count = 0
    for line_no, row in rows(corpus_path):
        missing = [field for field in CORPUS_FIELDS if not isinstance(row.get(field), str) or not row[field].strip()]
        if missing:
            raise ValueError(f"corpus_missing_fields:line={line_no}:fields={missing}")
        if row["human_approval_status"] != "APPROVED":
            raise ValueError(f"human_approval_required:corpus:line={line_no}")
        if len(row["approval_reference"].strip()) < 8:
            raise ValueError(f"approval_reference_invalid:corpus:line={line_no}")
        if row["domain"] not in DOMAINS:
            raise ValueError(f"invalid_corpus_domain:line={line_no}:{row['domain']}")
        validate_corpus_metadata(row)
        text = normalize_text(row["text"])
        if len(text) < 80:
            raise ValueError(f"corpus_document_too_short:line={line_no}")
        if any(pattern.search(text) for pattern in SECRET_PATTERNS):
            raise ValueError(f"possible_secret_in_corpus:line={line_no}")
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if row["id"] in ids or digest in hashes:
            raise ValueError(f"duplicate_corpus_id_or_text:line={line_no}")
        ids.add(row["id"])
        hashes.add(digest)
        groups.add(row["group_id"].strip())
        corpus_domains[row["domain"]] += 1
        corpus_count += 1

    if corpus_count < 1000:
        raise ValueError(f"corpus_too_small:{corpus_count}:minimum=1000")
    if any(corpus_domains[domain] < 100 for domain in DOMAINS):
        raise ValueError(f"corpus_domain_coverage_insufficient:{dict(corpus_domains)}")

    eval_ids, eval_groups, eval_hashes = set(), set(), set()
    eval_domains = Counter()
    eval_count = 0
    for line_no, row in rows(eval_path):
        missing = [field for field in EVAL_FIELDS if not isinstance(row.get(field), str) or not row[field].strip()]
        if missing:
            raise ValueError(f"evaluation_missing_fields:line={line_no}:fields={missing}")
        if row["human_approval_status"] != "APPROVED":
            raise ValueError(f"human_approval_required:evaluation:line={line_no}")
        if len(row["approval_reference"].strip()) < 8:
            raise ValueError(f"approval_reference_invalid:evaluation:line={line_no}")
        if row["domain"] not in DOMAINS:
            raise ValueError(f"invalid_evaluation_domain:line={line_no}:{row['domain']}")
        validate_corpus_metadata({
            "id": row["id"], "text": row["prompt"] + "\n" + row["completion"],
            "source": row["source"], "license": row["license"],
            "provenance": row["provenance"], "authorization": row["authorization"],
        })
        if len(row["prompt"]) < 20 or len(row["completion"]) < 20:
            raise ValueError(f"evaluation_case_too_short:line={line_no}")
        if row["group_id"] in groups or row["group_id"] in eval_groups:
            raise ValueError(f"evaluation_group_overlaps_training_or_duplicate:line={line_no}")
        if row["id"] in ids or row["id"] in eval_ids:
            raise ValueError(f"evaluation_id_overlap_or_duplicate:line={line_no}")
        combined = normalize_text(row["prompt"] + "\n" + row["completion"])
        digest = hashlib.sha256(combined.encode("utf-8")).hexdigest()
        if digest in hashes or digest in eval_hashes:
            raise ValueError(f"evaluation_content_overlap_or_duplicate:line={line_no}")
        if any(pattern.search(combined) for pattern in SECRET_PATTERNS):
            raise ValueError(f"possible_secret_in_evaluation:line={line_no}")
        eval_ids.add(row["id"])
        eval_groups.add(row["group_id"])
        eval_hashes.add(digest)
        eval_domains[row["domain"]] += 1
        eval_count += 1

    if eval_count < 150 or any(eval_domains[domain] < 50 for domain in DOMAINS):
        raise ValueError(f"evaluation_domain_coverage_insufficient:{dict(eval_domains)}")
    return {
        "corpus_documents": corpus_count,
        "corpus_domain_counts": dict(corpus_domains),
        "evaluation_cases": eval_count,
        "evaluation_domain_counts": dict(eval_domains),
        "training_groups": len(groups),
        "evaluation_groups": len(eval_groups),
        "rights_review": "HUMAN_REVIEW_REQUIRED_NOT_CERTIFIED_BY_SCRIPT",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corpus", required=True, type=Path, help="Human-reviewed authorized corpus JSONL")
    parser.add_argument("--evaluation", required=True, type=Path, help="Independent human-reviewed evaluation JSONL")
    parser.add_argument("--approval-ledger", required=True, type=Path, help="Per-record human approval evidence ledger JSON")
    parser.add_argument("--output", required=True, type=Path, help="New output directory; must not be input/corpus")
    parser.add_argument("--vocab-size", type=int, default=8192)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    corpus = args.corpus.expanduser().resolve(strict=True)
    evaluation = args.evaluation.expanduser().resolve(strict=True)
    approval_ledger = args.approval_ledger.expanduser().resolve(strict=True)
    output = args.output.expanduser().resolve()
    if not corpus.is_file() or not evaluation.is_file():
        raise SystemExit("corpus_and_evaluation_must_be_files")
    if not approval_ledger.is_file():
        raise SystemExit("approval_ledger_must_be_file")
    if corpus == evaluation:
        raise SystemExit("corpus_and_evaluation_must_be_separate")
    if output.exists() and any(output.iterdir()):
        raise SystemExit("output_directory_must_be_new_or_empty")
    if output.name.lower() in {"input", "approved", "corpus"}:
        raise SystemExit("refusing_ambiguous_or_approved_output_directory")
    report = {"format": "axyron-domain-vps-preparation-v1", "status": "PREPARING"}
    report["input_validation"] = validate_inputs(corpus, evaluation)
    report["approval_ledger_validation"] = validate_approval_ledger(approval_ledger, corpus, evaluation)
    report["input_sha256"] = {"corpus": sha256_file(corpus), "evaluation": sha256_file(evaluation),
                              "approval_ledger": sha256_file(approval_ledger)}

    # Do not create output artifacts or directories until all source and approval
    # gates have passed. A rejected input must leave the filesystem untouched.
    output.mkdir(parents=True, exist_ok=True)
    prepared = output / "prepared"
    prepared.mkdir()
    shutil.copy2(evaluation, prepared / "axyron_domain_eval.jsonl")
    compact_dir = prepared / "corpus"
    ingested = ingest_jsonl_compact(
        str(corpus), str(compact_dir), seed=args.seed,
        split=(0.90, 0.05, 0.05),
        dataset_name="axyron-atomic-authorized-domain-v1",
    )
    verification = verify_compact_manifest(ingested["manifest_path"])
    manifest_path = Path(ingested["manifest_path"])
    split_domain_counts = {}
    for split_name in ("train", "validation", "test"):
        counts = Counter()
        for record in iter_compact_split(str(manifest_path), split_name):
            domain = record.get("domain")
            if domain not in DOMAINS or not record.get("group_id"):
                raise ValueError(f"domain_or_group_id_missing:{split_name}:{record.get('id')}")
            counts[domain] += 1
        split_domain_counts[split_name] = dict(counts)
    if any(split_domain_counts["train"].get(domain, 0) < 70 for domain in DOMAINS):
        raise ValueError(f"train_split_domain_coverage_insufficient:{split_domain_counts}")
    if any(split_domain_counts[split].get(domain, 0) < 1 for split in ("validation", "test") for domain in DOMAINS):
        raise ValueError(f"validation_or_test_domain_missing:{split_domain_counts}")

    tokenizer = ByteBPETokenizer.train(
        (record["text"] for record in iter_compact_split(str(manifest_path), "train")),
        vocab_size=args.vocab_size,
        special_tokens=("<|bos|>", "<|eos|>", "<|pad|>"),
    )
    tokenizer_path = prepared / "tokenizer.json"
    tokenizer_hash = tokenizer.save(str(tokenizer_path))
    report.update({
        "status": "VPS_PREPARATION_COMPLETE_GPU_TRAINING_NOT_STARTED",
        "manifest": {"path": "corpus/manifest.json", "sha256": ingested["manifest_sha256"],
                     "counts": ingested["counts"], "verification": verification["verification"]},
        "split_domain_counts": split_domain_counts,
        "tokenizer": {"path": "tokenizer.json", "vocab_size": len(tokenizer), "sha256": tokenizer_hash,
                      "training_split": "train_only", "device": "cpu"},
        "gpu_training_started": False,
        "model_weights_created": False,
        "human_rights_review_still_required": True,
    })
    report["bundle_report_location"] = "output_root_external_report_not_in_archive_to_avoid_self_referential_hash"
    (prepared / "vps_preparation_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    bundle = output / "axyron_domain_vps_prepared.zip"
    with zipfile.ZipFile(bundle, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(prepared.rglob("*")):
            if path.is_file():
                archive.write(path, path.relative_to(prepared))
    report["bundle"] = {"path": bundle.name, "sha256": sha256_file(bundle), "bytes": bundle.stat().st_size}
    (output / "vps_preparation_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"VPS_BUNDLE_READY: {bundle}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
