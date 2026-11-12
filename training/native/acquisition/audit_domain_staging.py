#!/usr/bin/env python3
"""Read-only integrity and coverage audit for AXYRON domain-source staging.

This command never approves, promotes, edits, or trains on candidate records.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

DOMAINS = ("software_engineering", "cybersecurity_defensive", "reasoning")
MIN_TRAIN_PER_DOMAIN = 100
MIN_EVAL_PER_DOMAIN = 50
MIN_TRAIN_TOTAL = 1000
MIN_EVAL_TOTAL = 150


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def count_jsonl(path: Path) -> tuple[int, Counter, Counter]:
    total = 0
    domains: Counter = Counter()
    approvals: Counter = Counter()
    with path.open(encoding="utf-8") as stream:
        for line_no, line in enumerate(stream, 1):
            if not line.strip():
                raise ValueError(f"blank_jsonl_line:{path.name}:{line_no}")
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError(f"jsonl_record_not_object:{path.name}:{line_no}")
            total += 1
            domains[str(row.get("domain", "MISSING"))] += 1
            approvals[str(row.get("human_approval_status", "MISSING"))] += 1
    return total, domains, approvals


def check_file(root: Path, filename: str, expected_hash: str | None) -> dict:
    path = root / filename
    if not path.is_file():
        return {"file": filename, "exists": False, "hash_ok": False}
    actual = sha256_file(path)
    return {
        "file": filename,
        "exists": True,
        "sha256": actual,
        "expected_sha256": expected_hash,
        "hash_ok": actual == expected_hash if expected_hash else None,
    }


def inspect_candidate(root: Path, filename: str, expected_hash: str | None, role: str) -> dict:
    integrity = check_file(root, filename, expected_hash)
    result = {"role": role, **integrity, "records": 0, "domain_counts": {}, "approval_counts": {}}
    if not integrity["exists"] or integrity["hash_ok"] is False:
        return result
    total, domains, approvals = count_jsonl(root / filename)
    result.update({
        "records": total,
        "domain_counts": dict(domains),
        "approval_counts": dict(approvals),
    })
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--staging-dir", required=True, type=Path)
    parser.add_argument("--report", type=Path, default=None)
    args = parser.parse_args()
    root = args.staging_dir.expanduser().resolve(strict=True)
    manifest_path = root / "acquisition_manifest.json"
    if not manifest_path.is_file():
        raise SystemExit(f"acquisition_manifest_missing:{manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != "axyron-domain-source-staging-v1":
        raise SystemExit("unsupported_staging_manifest_format")

    inspected = []
    for source in manifest.get("sources", []):
        source_id = source.get("source")
        if source_id == "cisa-kev":
            inspected.append(inspect_candidate(root, source["candidate_jsonl"], source.get("candidate_sha256"), "train_candidate"))
            inspected.append({"role": "raw_snapshot", **check_file(root, source["raw_file"], source.get("raw_sha256"))})
        elif source_id == "openai/gsm8k":
            inspected.append(inspect_candidate(root, source["train_candidate"], source.get("train_sha256"), "train_candidate"))
            inspected.append(inspect_candidate(root, source["test_evaluation_candidate"], source.get("test_sha256"), "evaluation_candidate"))
        elif source_id == "python/cpython Doc/**/*.rst":
            inspected.append(inspect_candidate(root, source["candidate_jsonl"], source.get("candidate_sha256"), "train_candidate"))
        else:
            inspected.append({"role": "unknown_source", "source": source_id, "status": "UNRECOGNIZED_SOURCE"})

    train_domains: Counter = Counter()
    eval_domains: Counter = Counter()
    train_total = eval_total = 0
    hash_failures = []
    missing_approval = []
    for item in inspected:
        if item.get("exists") is False or item.get("hash_ok") is False:
            hash_failures.append(item.get("file", "unknown"))
        if item.get("role") == "train_candidate":
            train_total += item.get("records", 0)
            train_domains.update(item.get("domain_counts", {}))
        elif item.get("role") == "evaluation_candidate":
            eval_total += item.get("records", 0)
            eval_domains.update(item.get("domain_counts", {}))
        if item.get("records", 0) and item.get("approval_counts", {}).get("APPROVED", 0) != item["records"]:
            missing_approval.append(item.get("file", "unknown"))

    blockers = []
    if hash_failures:
        blockers.append({"code": "STAGING_FILE_INTEGRITY_FAILURE", "files": hash_failures})
    if missing_approval:
        blockers.append({"code": "HUMAN_APPROVAL_NOT_PRESENT", "files": missing_approval})
    if train_total < MIN_TRAIN_TOTAL:
        blockers.append({"code": "TRAIN_CORPUS_BELOW_MINIMUM", "actual": train_total, "required": MIN_TRAIN_TOTAL})
    for domain in DOMAINS:
        if train_domains[domain] < MIN_TRAIN_PER_DOMAIN:
            blockers.append({"code": "TRAIN_DOMAIN_COVERAGE_BELOW_MINIMUM", "domain": domain,
                             "actual": train_domains[domain], "required": MIN_TRAIN_PER_DOMAIN})
    if eval_total < MIN_EVAL_TOTAL:
        blockers.append({"code": "EVALUATION_BELOW_MINIMUM", "actual": eval_total, "required": MIN_EVAL_TOTAL})
    for domain in DOMAINS:
        if eval_domains[domain] < MIN_EVAL_PER_DOMAIN:
            blockers.append({"code": "EVALUATION_DOMAIN_COVERAGE_BELOW_MINIMUM", "domain": domain,
                             "actual": eval_domains[domain], "required": MIN_EVAL_PER_DOMAIN})

    report = {
        "format": "axyron-domain-staging-audit-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "mode": "READ_ONLY_NO_APPROVAL_NO_PROMOTION_NO_TRAINING",
        "staging_dir": str(root),
        "source_snapshot_checks": inspected,
        "candidate_totals": {
            "training_candidates": train_total,
            "training_domain_counts": {domain: train_domains[domain] for domain in DOMAINS},
            "evaluation_candidates": eval_total,
            "evaluation_domain_counts": {domain: eval_domains[domain] for domain in DOMAINS},
        },
        "blockers": blockers,
        "ready_for_corpus_preparation": not blockers,
        "notes": [
            "Candidate records are not approved merely because their source has a public license.",
            "Human approval and its evidence reference must be recorded before preparation.",
            "GSM8K test candidates remain evaluation-only and must not be copied into training.",
            "Missing evaluation domains require independently authored or cleared evaluation cases; do not derive them from training candidates.",
            "This report does not certify legal rights, privacy, technical correctness, or dataset quality.",
        ],
    }
    report_path = (args.report.expanduser().resolve() if args.report else root / "staging_readiness_audit.json")
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"STAGING_AUDIT_REPORT: {report_path}")
    return 0 if not blockers else 2


if __name__ == "__main__":
    raise SystemExit(main())
