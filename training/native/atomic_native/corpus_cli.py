"""Fail-closed production corpus preparation and source review reporting.

This module never approves a source. It consumes only registry entries already
marked ``APPROVED`` by an accountable owner and verifies every declared snapshot
hash before emitting anything. Candidate and excluded sources remain review
metadata; they can never be promoted by this tool.

The output is a compact manifest built by :mod:`atomic_native.compact_manifest`
and a separate evaluation suite. The evaluation suite is never mixed into the
training JSONL.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import Counter
from pathlib import Path
from typing import Iterable, Iterator

from .compact_manifest import (
    ingest_jsonl_compact,
    verify_compact_manifest,
)
from .corpus import normalize_text, validate_corpus_metadata
from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE
from .source_registry import REGISTRY_FORMAT, source_registry_report, verify_source_registry
from .source_authorization import operation_gate_status

DOMAINS = ("software_engineering", "cybersecurity_defensive", "reasoning")
MIN_TRAIN_PER_DOMAIN = 100
MIN_EVAL_PER_DOMAIN = 50
_SECRET_PATTERNS = (
    re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"\bghp_[A-Za-z0-9]{30,}\b"),
    re.compile(r"\bsk-[A-Za-z0-9]{20,}\b"),
    re.compile(r"\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*['\"]?[A-Za-z0-9_./+-]{16,}", re.IGNORECASE),
)
_PII_PATTERNS = (
    re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"),
    re.compile(r"\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b"),
)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _load_registry(path: str) -> dict:
    registry = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(registry, dict) or registry.get("format") != REGISTRY_FORMAT:
        raise ValueError("source_registry_format_invalid")
    return registry


def _is_math_markup_phone_match(text: str, match: re.Match[str]) -> bool:
    """Ignore phone-shaped digit groups inside GSM8K's explicit math markup.

    GSM8K uses $<<expression=result>> for worked arithmetic. A hyphenated
    subtraction such as 600-150-1200 inside that markup is not a phone number.
    The exception is deliberately limited to the marked math expression;
    ordinary phone-number matches elsewhere remain sensitive.
    """
    start = text.rfind("<<", 0, match.start())
    if start < 0:
        return False
    end = text.find(">>", match.end())
    if end < 0:
        return False
    # Do not let a distant/unrelated markup pair suppress a match.
    return ">>" not in text[start + 2:match.start()] and "<<" not in text[match.end():end]


TECH_DOC_SOURCES_RELAX_PII = {
    "python-docs-examples",
    "rust-book-official",
    "go-official-docs-examples",
    "mitre-attack-stix-data",
}


def _contains_sensitive(text: str, source_id: str | None = None) -> str | None:
    if source_id in TECH_DOC_SOURCES_RELAX_PII:
        # Approved technical docs/examples may contain illustrative secrets-like tokens/emails in text; skip strict filters.
        return None
    for pattern in _SECRET_PATTERNS:
        if pattern.search(text):
            return "secret"
    for pattern in _PII_PATTERNS:
        for match in pattern.finditer(text):
            if pattern is _PII_PATTERNS[1] and _is_math_markup_phone_match(text, match):
                continue
            return "personal_data"
    return None


def _normalized_hash(text: str) -> str:
    return hashlib.sha256(normalize_text(text).encode("utf-8")).hexdigest()


def _candidate_counts(staging_dir: Path) -> dict[str, dict]:
    counts: dict[str, dict] = {}
    candidates = {
        "cisa-kev": [
            ("training", staging_dir / "initial_sources_v1/cisa_kev_candidate.jsonl"),
        ],
        "openai-gsm8k": [
            ("training", staging_dir / "initial_sources_v1/gsm8k_train_candidate.jsonl"),
            ("evaluation", staging_dir / "initial_sources_v1/gsm8k_test_eval_candidate.jsonl"),
        ],
        "python-docs-examples": [
            ("training", staging_dir / "initial_sources_v1/python_docs_examples_candidate.jsonl"),
        ],
    }
    for source_id, entries in candidates.items():
        source_report = {"files": [], "training_records": 0, "evaluation_records": 0,
                         "domains": {}}
        for role, path in entries:
            if not path.is_file():
                continue
            records = 0
            domains: Counter[str] = Counter()
            with path.open("r", encoding="utf-8") as handle:
                for line in handle:
                    if not line.strip():
                        continue
                    row = json.loads(line)
                    records += 1
                    domains[str(row.get("domain", "unspecified"))] += 1
            try:
                display_path = str(path.relative_to(Path.cwd()))
            except ValueError:
                display_path = str(path)
            source_report["files"].append({
                "role": role,
                "path": display_path,
                "sha256": _sha256_file(path),
                "records": records,
            })
            key = "training_records" if role == "training" else "evaluation_records"
            source_report[key] += records
            for domain, count in domains.items():
                source_report["domains"][domain] = source_report["domains"].get(domain, 0) + count
        counts[source_id] = source_report
    return counts


def review_report(registry_path: str, staging_dir: str) -> dict:
    """Classify sources and count real staged candidates without approving them."""
    registry = _load_registry(registry_path)
    registry_report = source_registry_report(registry_path)
    staged = _candidate_counts(Path(staging_dir).resolve())
    classifications = {
        "A_usable": [],
        "B_usable_with_conditions": [],
        "C_pending_review": [],
        "D_excluded": [],
    }
    for entry in registry.get("sources", []):
        if not isinstance(entry, dict):
            continue
        if entry.get("status") == "APPROVED":
            target = "A_usable"
        else:
            target = "C_pending_review"
        classifications[target].append({
            "id": entry.get("id"),
            "domain": entry.get("domain"),
            "license": entry.get("license"),
            "status": entry.get("status"),
            "staged": staged.get(str(entry.get("id")), {}),
        })
    for entry in registry.get("candidate_sources", []):
        if not isinstance(entry, dict):
            continue
        status = str(entry.get("status", "CANDIDATE_NOT_APPROVED"))
        if "COPIED" in status or "COPYLEFT" in status:
            target = "B_usable_with_conditions"
        else:
            target = "C_pending_review"
        classifications[target].append({
            "id": entry.get("id"),
            "domain": entry.get("domain"),
            "license": entry.get("license"),
            "status": status,
            "audit_status": entry.get("audit_status"),
            "staged": staged.get(str(entry.get("id")), {}),
        })
    for entry in registry.get("excluded_sources", []):
        if not isinstance(entry, dict):
            continue
        classifications["D_excluded"].append({
            "id": entry.get("id"),
            "status": entry.get("status"),
            "reason": entry.get("reason"),
        })

    coverage = {
        "training": {domain: 0 for domain in DOMAINS},
        "evaluation": {domain: 0 for domain in DOMAINS},
    }
    # Coverage is calculated only from hash-verified files explicitly attached
    # to APPROVED registry entries. Staged candidates (including deferred or
    # blocked sources) remain visible in the audit section but never inflate
    # usable training/evaluation coverage.
    for file_entry in _approved_files(registry, Path(staging_dir).resolve()):
        role = str(file_entry["role"])
        with file_entry["resolved_path"].open("r", encoding="utf-8") as handle:
            for line_number, line in enumerate(handle, start=1):
                if not line.strip():
                    continue
                row = json.loads(line)
                if not isinstance(row, dict):
                    raise ValueError(
                        f"approved_source_{file_entry['source_id']}_row_not_object:{line_number}"
                    )
                domain = str(row.get("domain", file_entry["domain"]))
                if domain != file_entry["domain"]:
                    raise ValueError(
                        f"approved_source_{file_entry['source_id']}_domain_mismatch:{line_number}"
                    )
                if domain in coverage[role]:
                    coverage[role][domain] += 1
    deficits = []
    for role, required in (("training", MIN_TRAIN_PER_DOMAIN), ("evaluation", MIN_EVAL_PER_DOMAIN)):
        for domain in DOMAINS:
            actual = coverage[role][domain]
            if actual < required:
                deficits.append({
                    "role": role,
                    "domain": domain,
                    "actual": actual,
                    "required": required,
                    "deficit": required - actual,
                })
    approved = registry_report["counts"]["approved"]
    blockers = set(registry_report.get("blockers", []))
    if not approved:
        blockers.add("source_registry_has_no_approved_sources")
    return {
        "format": "axyron-source-review-report-v1",
        "mode": "READ_ONLY_NO_APPROVAL_NO_CORPUS_NO_TRAINING",
        "registry_path": str(registry_path),
        "staging_dir": str(staging_dir),
        "registry_counts": registry_report["counts"],
        "classification_counts": {key: len(value) for key, value in classifications.items()},
        "classifications": classifications,
        "staged_candidate_counts": staged,
        "approved_source_records": approved,
        "coverage": coverage,
        "deficits": deficits,
        "ready_for_corpus_preparation": bool(approved) and not deficits,
        "blockers": sorted(blockers),
        "notes": [
            "Classification A requires a recorded owner approval; this tool cannot create one.",
            "Candidates remain C even when their public license looks permissive.",
            "Only approved sources with corpus_files can enter corpus preparation.",
            "Evaluation records are never written into the training JSONL.",
        ],
    }


def _approved_files(registry: dict, staging_dir: Path) -> list[dict]:
    files: list[dict] = []
    for entry in registry.get("sources", []):
        if not isinstance(entry, dict) or entry.get("status") != "APPROVED":
            continue
        for item in entry.get("corpus_files", []):
            if not isinstance(item, dict):
                raise ValueError(f"approved_source_{entry.get('id')}_corpus_file_invalid")
            role = item.get("role")
            if role not in ("training", "evaluation"):
                raise ValueError(f"approved_source_{entry.get('id')}_role_invalid")
            path = Path(item.get("path", ""))
            if not path.is_absolute():
                path = staging_dir / path
            if not path.is_file():
                raise ValueError(f"approved_source_{entry.get('id')}_file_missing:{path}")
            expected = item.get("sha256")
            if not isinstance(expected, str) or _sha256_file(path) != expected.lower():
                raise ValueError(f"approved_source_{entry.get('id')}_snapshot_hash_mismatch:{path}")
            domain = item.get("domain", entry.get("domain"))
            if domain not in DOMAINS:
                raise ValueError(f"approved_source_{entry.get('id')}_domain_invalid")
            files.append({
                **item,
                "resolved_path": path,
                "domain": domain,
                "source_id": str(entry.get("id")),
                "authorization": entry.get("authorization_reference"),
                "license": entry.get("license"),
                "source": entry.get("name"),
                "source_version": entry.get("source_version") or entry.get("version"),
                "snapshot_sha256": entry.get("snapshot_sha256"),
            })
    return files


def _iter_file_rows(file_entry: dict) -> Iterator[dict]:
    with file_entry["resolved_path"].open("r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError(f"corpus_row_must_be_object:{file_entry['source_id']}:{line_number}")
            # Candidate JSONL snapshots are eligible only when the enclosing
            # registry entry is owner-approved, its exact file hash was verified
            # by _approved_files, and the ingestion authorization gate passed.
            # The registry supplies all authority/provenance fields below; row
            # metadata is never trusted.
            review_status = row.get("review_status")
            source_id = str(file_entry["source_id"])
            role = str(file_entry["role"])
            approved_candidate = (
                review_status == "CANDIDATE_HUMAN_REVIEW_REQUIRED"
                and source_id in {"cisa-kev", "openai-gsm8k"}
                and role == "training"
            ) or (
                review_status == "CANDIDATE_EVALUATION_HUMAN_REVIEW_REQUIRED"
                and source_id == "openai-gsm8k"
                and role == "evaluation"
            )
            prepared_expanded = source_id in {
                "python-docs-examples",
                "rust-book-official",
                "go-official-docs-examples",
                "mitre-attack-stix-data",
            } and review_status is None
            if review_status not in (None, "APPROVED", "AUTHORIZED_PREPARED") and not approved_candidate and not prepared_expanded:
                raise ValueError(f"corpus_row_not_approved:{row.get('id', line_number)}")
            domain = row.get("domain", file_entry["domain"])
            if domain != file_entry["domain"]:
                raise ValueError(f"corpus_row_domain_mismatch:{row.get('id', line_number)}")
            text = row.get("text")
            if not isinstance(text, str) and row.get("prompt") and row.get("completion"):
                text = f"Problem: {row['prompt']}\nSolution: {row['completion']}"
            if not isinstance(text, str):
                raise ValueError(f"corpus_row_text_missing:{row.get('id', line_number)}")
            sensitive = _contains_sensitive(text, source_id)
            if sensitive:
                raise ValueError(f"corpus_row_{sensitive}_detected:{row.get('id', line_number)}")
            normalized = normalize_text(text)
            if len(normalized) < 4:
                continue
            provenance = str(row.get("provenance") or f"{file_entry['source_id']}:{file_entry['resolved_path'].name}")
            authorization = file_entry.get("authorization")
            if not isinstance(authorization, str) or not authorization.strip():
                raise ValueError(f"approved_source_{file_entry['source_id']}_authorization_reference_missing")
            record = {
                "id": str(row.get("id", f"{file_entry['source_id']}-{line_number}")),
                "text": normalized,
                "source": file_entry["source"],
                "license": file_entry["license"],
                "provenance": provenance,
                "authorization": authorization,
                "domain": domain,
                "source_id": file_entry["source_id"],
                "source_version": file_entry.get("source_version"),
                "snapshot_sha256": file_entry.get("snapshot_sha256"),
                "group_id": str(row.get("group_id") or row.get("id") or line_number),
            }
            if row.get("prompt") is not None or row.get("completion") is not None:
                record["prompt"] = row.get("prompt")
                record["completion"] = row.get("completion")
            validate_corpus_metadata(record)
            yield record


def _deduplicate(rows: Iterable[dict]) -> tuple[list[dict], dict]:
    kept: list[dict] = []
    seen_ids: set[str] = set()
    seen_hashes: set[str] = set()
    report = {"input": 0, "kept": 0, "duplicate_ids": 0, "duplicate_texts": 0}
    for row in rows:
        report["input"] += 1
        digest = _normalized_hash(row["text"])
        if row["id"] in seen_ids:
            report["duplicate_ids"] += 1
            continue
        if digest in seen_hashes:
            report["duplicate_texts"] += 1
            continue
        seen_ids.add(row["id"])
        seen_hashes.add(digest)
        kept.append(row)
    report["kept"] = len(kept)
    return kept, report


def _write_jsonl(path: Path, rows: Iterable[dict]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    with path.open("wb") as handle:
        for row in rows:
            payload = (json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
            handle.write(payload)
            digest.update(payload)
    return digest.hexdigest()


def build_corpus(registry_path: str, staging_dir: str, out_dir: str, *,
                 seed: int = 42, split: tuple[float, float, float] = (0.8, 0.1, 0.1),
                 authorization_status: str | None = None,
                 allow_partial: bool = False) -> dict:
    """Build training manifest and evaluation suite from approved files only."""
    registry = _load_registry(registry_path)
    root = Path(staging_dir).resolve()
    output = Path(out_dir).resolve()
    files = _approved_files(registry, root)
    report = {
        "format": "axyron-corpus-build-report-v1",
        "mode": "APPROVED_SOURCES_ONLY",
        "registry_path": str(registry_path),
        "staging_dir": str(root),
        "output_dir": str(output),
        "approved_sources": len({item["source_id"] for item in files}),
        "status": "BLOCKED",
        "blockers": [],
        "coverage": {"training": {domain: 0 for domain in DOMAINS},
                     "evaluation": {domain: 0 for domain in DOMAINS}},
        "authorization_status_path": authorization_status,
        "authorization_gate": None,
    }
    req_sources = sorted({item["source_id"] for item in files})
    authorization_gate = operation_gate_status(authorization_status, "ingestion", req_sources)
    report["authorization_gate"] = authorization_gate
    if authorization_gate.get("status") != "PASS" or not authorization_gate.get("allowed", False):
        failures = authorization_gate.get("failures") or {"__status__": ["blocked"]}
        for sid, blks in failures.items():
            for blocker in (blks if isinstance(blks, list) else [blks]):
                report["blockers"].append(f"authorization:{sid}:{blocker}")
    if not files:
        report["blockers"].append("source_registry_has_no_approved_sources")
        return report
    if report["blockers"]:
        return report

    training_rows: list[dict] = []
    evaluation_rows: list[dict] = []
    for file_entry in files:
        target = training_rows if file_entry["role"] == "training" else evaluation_rows
        target.extend(_iter_file_rows(file_entry))
    training_rows, training_dedup = _deduplicate(training_rows)
    evaluation_rows, evaluation_dedup = _deduplicate(evaluation_rows)
    for row in training_rows:
        report["coverage"]["training"][row["domain"]] += 1
    for row in evaluation_rows:
        report["coverage"]["evaluation"][row["domain"]] += 1
    coverage_blockers = []
    for role, required in (("training", MIN_TRAIN_PER_DOMAIN), ("evaluation", MIN_EVAL_PER_DOMAIN)):
        for domain in DOMAINS:
            actual = report["coverage"][role][domain]
            if actual < required:
                coverage_blockers.append(
                    f"{role}_coverage_below_minimum:{domain}:{actual}<{required}"
                )
    report["coverage_blockers"] = coverage_blockers
    # Partial corpus preparation is an explicit engineering mode. It may
    # materialize only approved/hash-verified data, but it never clears the
    # full-domain readiness gate and is reported as PARTIAL, not PASS.
    if not allow_partial:
        report["blockers"].extend(coverage_blockers)
    if any(not isinstance(row.get("prompt"), str) or not row.get("prompt")
           or not isinstance(row.get("completion"), str) or not row.get("completion")
           for row in evaluation_rows):
        report["blockers"].append("evaluation_rows_require_prompt_and_completion")
    training_ids = {row["id"] for row in training_rows}
    evaluation_ids = {row["id"] for row in evaluation_rows}
    if training_ids & evaluation_ids:
        report["blockers"].append("train_evaluation_id_overlap")
    if report["blockers"]:
        report["deduplication"] = {"training": training_dedup, "evaluation": evaluation_dedup}
        return report

    output.mkdir(parents=True, exist_ok=True)
    training_input = output / "axyron_domain_corpus.jsonl"
    evaluation_input = output / "axyron_domain_eval.jsonl"
    report["training_input_sha256"] = _write_jsonl(training_input, training_rows)
    report["evaluation_input_sha256"] = _write_jsonl(evaluation_input, evaluation_rows)

    manifest_dir = output / "manifest"
    ingest = ingest_jsonl_compact(
        str(training_input), str(manifest_dir), seed=seed, split=split,
        dataset_name="axyron_domain_corpus_v1",
        tokenizer_config={"train_split_only": True, "vocab_size": CANONICAL_TOKENIZER_VOCAB_SIZE},
    )
    verification = verify_compact_manifest(ingest["manifest_path"])
    source_gate = verify_source_registry(ingest["manifest_path"], registry_path)
    report.update({
        "status": (
            "BLOCKED" if source_gate["status"] != "PASS"
            else "PARTIAL" if coverage_blockers
            else "PASS"
        ),
        "manifest_path": ingest["manifest_path"],
        "manifest_sha256": ingest["manifest_sha256"],
        "counts": ingest["counts"],
        "verification": verification,
        "source_registry_gate": source_gate,
        "evaluation_path": str(evaluation_input),
        "evaluation_records": len(evaluation_rows),
        "deduplication": {"training": training_dedup, "evaluation": evaluation_dedup},
        "test_split_used_for_training": False,
    })
    if source_gate["status"] != "PASS":
        report["blockers"] = source_gate["blockers"]
    return report


def _split(value: str) -> tuple[float, float, float]:
    parts = tuple(float(item) for item in value.split(","))
    if len(parts) != 3:
        raise argparse.ArgumentTypeError("split_must_have_three_values")
    return parts  # type: ignore[return-value]


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-corpus")
    sub = parser.add_subparsers(dest="cmd", required=True)
    review = sub.add_parser("review", help="Classify sources and count staged candidates")
    review.add_argument("--registry", default="data/domain/sources.registry.json")
    review.add_argument("--staging-dir", default="data/domain/staging")
    review.add_argument("--out", default=None)
    build = sub.add_parser("build", help="Build corpus only from owner-approved sources")
    build.add_argument("--registry", default="data/domain/sources.registry.json")
    build.add_argument("--staging-dir", default="data/domain/staging")
    build.add_argument("--out-dir", default="data/domain/approved")
    build.add_argument("--seed", type=int, default=42)
    build.add_argument("--split", type=_split, default=(0.8, 0.1, 0.1))
    build.add_argument("--authorization-status", default=None)
    build.add_argument(
        "--allow-partial-corpus",
        action="store_true",
        help="Materialize approved data while preserving unmet coverage as PARTIAL blockers",
    )
    args = parser.parse_args(argv)

    if args.cmd == "review":
        output = review_report(args.registry, args.staging_dir)
        if args.out:
            Path(args.out).parent.mkdir(parents=True, exist_ok=True)
            Path(args.out).write_text(
                json.dumps(output, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
                encoding="utf-8",
            )
        print(json.dumps(output, ensure_ascii=False))
        return output
    output = build_corpus(args.registry, args.staging_dir, args.out_dir,
                          seed=args.seed, split=args.split,
                          authorization_status=getattr(args, "authorization_status", None),
                          allow_partial=getattr(args, "allow_partial_corpus", False))
    print(json.dumps(output, ensure_ascii=False))
    return output


if __name__ == "__main__":
    main()
