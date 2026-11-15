"""Reproducible corpus pipeline preparation for authorized sources.

Provides deterministic normalization, provenance validation, exact/near
duplicate detection, domain validation, strict split isolation, rejection logs,
resumable checkpoints and compact-manifest-compatible outputs. No network
access, no real corpus build side effects outside explicit output directories.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import sqlite3
import tempfile
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Iterator

from .compact_manifest import (
    COMPACT_MANIFEST_FORMAT,
    COMPACT_FORMAT_VERSION,
    SPLITS,
    _assign_split,
    save_compact_manifest,
    verify_compact_manifest,
)
from .config import sha256_text, stable_json
from .corpus import normalize_text, validate_corpus_metadata
from .cross_split_audit import DataPipelineConfig, jaccard
from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE
from .source_adapters import SourceSpec, adapt_source, source_snapshot_hash
from .source_authorization import operation_gate_status
from .storage import ArtifactStorage

PIPELINE_STATE_FORMAT = "axyron-corpus-pipeline-state-v1"
REJECTION_LOG_FORMAT = "axyron-corpus-rejection-log-v1"
PLAN_FORMAT = "axyron-corpus-pipeline-plan-v1"
BUILD_REPORT_FORMAT = "axyron-corpus-pipeline-build-report-v1"

ALLOWED_DOMAINS = {
    "cybersecurity_defensive",
    "software_engineering",
    "advanced_reasoning",
    "reasoning",
}
DOMAIN_ALIASES = {"reasoning": "advanced_reasoning"}


@dataclass
class PipelineConfig:
    seed: int = 42
    split_ratios: tuple[float, float, float] = (0.8, 0.1, 0.1)
    min_chars: int = 4
    max_chars: int | None = None
    near_dup_shingle_size: int = 5
    near_dup_jaccard_threshold: float = 0.9
    max_near_dup_candidates: int = 128
    reject_invalid: bool = True

    def validate(self) -> None:
        if not isinstance(self.seed, int) or isinstance(self.seed, bool):
            raise ValueError("pipeline_seed_must_be_integer")
        ratios = self.split_ratios
        if (
            len(ratios) != 3
            or any(not isinstance(v, (int, float)) or isinstance(v, bool) or not math.isfinite(v) or v < 0 for v in ratios)
            or round(sum(ratios), 6) != 1.0
            or ratios[0] <= 0 or ratios[1] <= 0
        ):
            raise ValueError("pipeline_split_ratios_invalid")
        if not isinstance(self.min_chars, int) or isinstance(self.min_chars, bool) or self.min_chars < 1:
            raise ValueError("pipeline_min_chars_invalid")
        if self.max_chars is not None and (not isinstance(self.max_chars, int) or isinstance(self.max_chars, bool) or self.max_chars < self.min_chars):
            raise ValueError("pipeline_max_chars_invalid")


def canonical_domain(domain: str) -> str:
    if not isinstance(domain, str) or not domain.strip():
        raise ValueError("domain_required")
    normalized = domain.strip()
    return DOMAIN_ALIASES.get(normalized, normalized)


def deterministic_normalize(text: str) -> str:
    value = unicodedata.normalize("NFC", str(text).replace("\r\n", "\n").replace("\r", "\n"))
    lines = [line.rstrip() for line in value.strip().split("\n")]
    return "\n".join(lines)


def validate_record_schema(record: dict, spec: SourceSpec) -> dict:
    required = ("id", "text", "source", "license", "provenance", "authorization", "domain", "group_id")
    normalized = dict(record)
    missing = [field for field in required if not normalized.get(field)]
    if missing:
        raise ValueError(f"missing_required_fields:{','.join(sorted(missing))}")
    normalized["id"] = str(normalized["id"])
    normalized["source"] = str(normalized["source"])
    normalized["license"] = str(normalized["license"])
    normalized["provenance"] = str(normalized["provenance"])
    normalized["authorization"] = str(normalized["authorization"])
    normalized["source_id"] = str(normalized.get("source_id") or spec.source_id)
    normalized["domain"] = canonical_domain(str(normalized["domain"]))
    normalized["group_id"] = str(normalized["group_id"]).strip() or normalized["id"]
    normalized["source_version"] = str(normalized.get("source_version") or spec.version)
    normalized["capture_date"] = str(normalized.get("capture_date") or spec.captured_at)
    if normalized["domain"] not in ALLOWED_DOMAINS and normalized["domain"] != "advanced_reasoning":
        raise ValueError(f"domain_not_allowed:{normalized['domain']}")
    text = deterministic_normalize(normalized["text"])
    normalized["text"] = text
    validate_corpus_metadata({
        "id": normalized["id"], "text": normalized["text"], "source": normalized["source"],
        "license": normalized["license"], "provenance": normalized["provenance"],
        "authorization": normalized["authorization"],
    })
    return normalized


def is_gsm8k_test_record(record: dict, spec: SourceSpec) -> bool:
    return spec.source_id == "openai-gsm8k" and (
        spec.destination == "evaluation_isolated"
        or "test" in str(record.get("id", ""))
        or "/main/test" in str(record.get("provenance", ""))
        or record.get("review_status") == "CANDIDATE_EVALUATION_HUMAN_REVIEW_REQUIRED"
    )


def assert_no_eval_leakage(record: dict, spec: SourceSpec, *, destination: str) -> None:
    if is_gsm8k_test_record(record, spec):
        if destination != "evaluation_isolated":
            raise ValueError("gsm8k_test_forbidden_outside_evaluation_isolated")
        if spec.allow_in_training or spec.allow_in_validation or spec.allow_in_test or spec.allow_in_tokenizer or spec.allow_in_vocab_selection or spec.allow_in_hyperparameter_tuning:
            raise ValueError("gsm8k_test_permissions_must_be_false")
    if destination in ("train", "validation", "test", "training_pool") and is_gsm8k_test_record(record, spec):
        raise ValueError("gsm8k_test_cannot_enter_corpus_splits")


@dataclass
class RejectionLogger:
    path: Path
    count: int = 0

    def log(self, *, source_id: str, reason: str, record_id: str | None = None,
            line_number: int | None = None, details: dict | None = None) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "format": REJECTION_LOG_FORMAT,
            "source_id": source_id,
            "record_id": record_id,
            "line_number": line_number,
            "reason": reason,
            "details": details or {},
        }
        with self.path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n")
        self.count += 1


class PipelineState:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(self.path))
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.execute("CREATE TABLE IF NOT EXISTS seen (kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,value))")
        self.conn.execute("CREATE TABLE IF NOT EXISTS source_progress (source_id TEXT PRIMARY KEY, records_seen INTEGER NOT NULL, records_accepted INTEGER NOT NULL, records_rejected INTEGER NOT NULL, completed INTEGER NOT NULL)")
        self.conn.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def set_meta(self, key: str, value) -> None:
        self.conn.execute("INSERT OR REPLACE INTO meta(key,value) VALUES(?,?)", (key, json.dumps(value, sort_keys=True)))
        self.conn.commit()

    def get_meta(self, key: str, default=None):
        row = self.conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return default if row is None else json.loads(row[0])

    def seen(self, kind: str, value: str) -> bool:
        row = self.conn.execute("SELECT 1 FROM seen WHERE kind=? AND value=?", (kind, value)).fetchone()
        return row is not None

    def remember(self, kind: str, value: str) -> bool:
        try:
            self.conn.execute("INSERT INTO seen(kind,value) VALUES(?,?)", (kind, value))
            return True
        except sqlite3.IntegrityError:
            return False

    def get_progress(self, source_id: str) -> dict:
        row = self.conn.execute("SELECT records_seen,records_accepted,records_rejected,completed FROM source_progress WHERE source_id=?", (source_id,)).fetchone()
        if row is None:
            return {"records_seen": 0, "records_accepted": 0, "records_rejected": 0, "completed": 0}
        return {"records_seen": row[0], "records_accepted": row[1], "records_rejected": row[2], "completed": row[3]}

    def save_progress(self, source_id: str, progress: dict) -> None:
        self.conn.execute(
            "INSERT OR REPLACE INTO source_progress(source_id,records_seen,records_accepted,records_rejected,completed) VALUES(?,?,?,?,?)",
            (source_id, int(progress["records_seen"]), int(progress["records_accepted"]), int(progress["records_rejected"]), int(progress["completed"])),
        )
        self.conn.commit()


def _near_dup_signature(text: str, shingle_size: int) -> set[str]:
    from .cross_split_audit import _bounded_shingles
    return _bounded_shingles(text, shingle_size, 1024)


class NearDuplicateIndex:
    def __init__(self, shingle_size: int, threshold: float, max_candidates: int):
        self.shingle_size = shingle_size
        self.threshold = threshold
        self.max_candidates = max_candidates
        self.buckets: dict[str, list[tuple[int, set[str]]]] = {}
        self.signatures: list[set[str]] = []

    def _keys(self, signature: set[str]) -> tuple[str, ...]:
        return tuple(sorted(signature)[:8]) or ("empty",)

    def check(self, text: str) -> bool:
        signature = _near_dup_signature(text, self.shingle_size)
        candidate_map = {}
        for key in self._keys(signature):
            for index, prior in self.buckets.get(key, [])[-self.max_candidates:]:
                candidate_map[index] = prior
        for _, prior in sorted(candidate_map.items()):
            if jaccard(signature, prior) >= self.threshold:
                return True
        index = len(self.signatures)
        self.signatures.append(signature)
        for key in self._keys(signature):
            bucket = self.buckets.setdefault(key, [])
            bucket.append((index, signature))
            if len(bucket) > self.max_candidates:
                del bucket[:-self.max_candidates]
        return False


def build_pipeline_plan(*, sources: list[SourceSpec], config: PipelineConfig,
                        canonical_config_path: str | None = None) -> dict:
    config.validate()
    plan_sources = []
    for spec in sources:
        plan_sources.append({
            "source_id": spec.source_id,
            "domain": spec.domain,
            "license": spec.license,
            "adapter": spec.adapter,
            "input_path": spec.input_path,
            "destination": spec.destination,
            "allow_in_tokenizer": spec.allow_in_tokenizer,
            "allow_in_training": spec.allow_in_training,
            "allow_in_validation": spec.allow_in_validation,
            "allow_in_test": spec.allow_in_test,
            "snapshot_sha256": source_snapshot_hash(spec) if Path(spec.input_path).is_file() else None,
            "version": spec.version,
            "capture_date": spec.captured_at,
            "notes": list(spec.notes),
        })
    return {
        "format": PLAN_FORMAT,
        "execution_allowed": False,
        "canonical_config_path": canonical_config_path,
        "seed": config.seed,
        "split_ratios": list(config.split_ratios),
        "sources": plan_sources,
        "controls": {
            "deterministic_normalization": "unicode_nfc_newline_trim",
            "exact_deduplication": "sqlite_text_sha256_and_id",
            "near_duplicate_detection": "bounded_bottom_k_shingle_jaccard",
            "split_isolation": "group_hash_deterministic_train_validation_test",
            "gsm8k_test_protection": "evaluation_isolated_only_never_train_validation_test_tokenizer_vocab_hyperparams",
            "rejection_log": True,
            "resumable_checkpoint": True,
            "external_storage": "ArtifactStorage path relocation supported",
        },
    }


def _destination_split(spec: SourceSpec, record: dict, config: PipelineConfig) -> str:
    if spec.destination == "evaluation_isolated":
        return "evaluation_isolated"
    if spec.destination == "train_only":
        return "train"
    if spec.destination == "validation_only":
        return "validation"
    if spec.destination == "test_only":
        return "test"
    key = str(record.get("group_id") or record.get("id"))
    split = _assign_split(key, config.split_ratios, config.seed)
    if spec.destination == "train_validation_pool":
        if split == "test":
            split = "validation"
        if not spec.allow_in_test and split == "test":
            split = "validation"
    if not spec.allow_in_test and split == "test":
        split = "validation"
    if not spec.allow_in_validation and split == "validation":
        split = "train"
    return split


def run_corpus_pipeline(*, sources: list[SourceSpec], output_dir: str, config: PipelineConfig,
                        canonical_config_path: str | None = None,
                        tokenizer_config: dict | None = None,
                        dataset_name: str = "axyron_phase26_prepared",
                        resume: bool = True,
                        authorization_status_path: str | None = None) -> dict:
    """Build split files/manifests from authorized local inputs.

    This function is intended for future authorized execution or synthetic tests.
    It does not download data and does not train models or tokenizers.
    """
    config.validate()
    requested_source_ids = sorted({spec.source_id for spec in sources})
    authorization_gate = operation_gate_status(
        authorization_status_path, "ingestion", requested_source_ids
    )
    if authorization_gate.get("status") != "PASS" or not authorization_gate.get("allowed"):
        blockers = [
            f"{source_id}:{reason}"
            for source_id, reasons in authorization_gate.get("failures", {}).items()
            for reason in reasons
        ]
        return {
            "format": BUILD_REPORT_FORMAT,
            "mode": "BLOCKED_BEFORE_INGESTION",
            "execution_allowed": False,
            "status": "BLOCKED",
            "blockers": blockers or ["ingestion_execution_authorization_required"],
            "authorization_gate": authorization_gate,
            "sources": [],
            "counts": {"input": 0, "cleaned": 0, "train": 0, "validation": 0,
                       "test": 0, "evaluation_isolated": 0},
        }
    storage = ArtifactStorage(output_dir)
    storage.ensure_dir("")
    storage.ensure_dir("splits")
    storage.ensure_dir("state")
    rejection_path = Path(storage.path("rejections.jsonl"))
    state_path = storage.path("state/pipeline.sqlite3")
    state = PipelineState(state_path)
    near_dup = NearDuplicateIndex(config.near_dup_shingle_size, config.near_dup_jaccard_threshold, config.max_near_dup_candidates)
    rejects = RejectionLogger(rejection_path)
    if not resume:
        state.close()
        try:
            os.unlink(state_path)
        except FileNotFoundError:
            pass
        state = PipelineState(state_path)
        try:
            rejection_path.unlink()
        except FileNotFoundError:
            pass
        rejects = RejectionLogger(rejection_path)
    state.set_meta("format", PIPELINE_STATE_FORMAT)
    state.set_meta("config", {"seed": config.seed, "split_ratios": list(config.split_ratios)})

    split_paths = {name: Path(storage.path(f"splits/{name}.jsonl")) for name in (*SPLITS, "evaluation_isolated")}
    handles = {name: open(path, "ab") for name, path in split_paths.items()}
    split_hashes = {name: hashlib.sha256() for name in split_paths}
    split_counts = {name: 0 for name in split_paths}
    split_bytes = {name: 0 for name in split_paths}
    # Reconstruct counts/hashes for resumable/idempotent runs.
    for name, split_path in split_paths.items():
        if split_path.exists():
            with split_path.open("rb") as existing:
                for chunk in iter(lambda: existing.read(1024 * 1024), b""):
                    split_hashes[name].update(chunk)
                    split_bytes[name] += len(chunk)
            with split_path.open("r", encoding="utf-8") as existing:
                split_counts[name] = sum(1 for line in existing if line.strip())
    input_records = 0
    accepted = split_counts["train"] + split_counts["validation"] + split_counts["test"] + split_counts["evaluation_isolated"]
    eval_records = split_counts["evaluation_isolated"]
    source_reports = []

    try:
        for spec in sources:
            spec_progress_id = f"{spec.source_id}:{spec.destination}:{source_snapshot_hash(spec) if Path(spec.input_path).is_file() else spec.input_path}"
            progress = state.get_progress(spec_progress_id)
            if progress.get("completed") and resume:
                source_reports.append({"source_id": spec.source_id, "destination": spec.destination, "skipped": "completed", **progress})
                continue
            index = 0
            for raw in adapt_source(spec):
                index += 1
                input_records += 1
                progress["records_seen"] += 1
                record_id = str(raw.get("id") or f"{spec.source_id}-{index}")
                seen_key = f"{spec_progress_id}:{record_id}:{index}"
                if state.seen("record_seen", seen_key):
                    continue
                try:
                    record = validate_record_schema(raw, spec)
                    destination = _destination_split(spec, record, config)
                    # A train_validation_pool may not contribute to the test
                    # split. Preserve the deterministic original assignment so
                    # the compact verifier can distinguish this intentional
                    # test->validation remap from arbitrary split tampering.
                    original_split = _assign_split(
                        str(record.get("group_id") or record.get("id")),
                        config.split_ratios,
                        config.seed,
                    )
                    if (
                        spec.destination == "train_validation_pool"
                        and original_split == "test"
                        and destination == "validation"
                    ):
                        record["_split_override"] = "test_to_validation"
                    assert_no_eval_leakage(record, spec, destination=destination)
                    if len(record["text"]) < config.min_chars:
                        raise ValueError("text_too_short")
                    if config.max_chars is not None and len(record["text"]) > config.max_chars:
                        raise ValueError("text_too_long")
                    digest = sha256_text(record["text"])
                    record["sha256"] = digest
                    if not state.remember("id", record["id"]):
                        raise ValueError("duplicate_record_id")
                    if not state.remember("text", digest):
                        state.conn.execute("DELETE FROM seen WHERE kind='id' AND value=?", (record["id"],))
                        raise ValueError("duplicate_exact_text")
                    if config.near_dup_jaccard_threshold < 1.0 and near_dup.check(record["text"]):
                        state.conn.execute("DELETE FROM seen WHERE kind='id' AND value=?", (record["id"],))
                        state.conn.execute("DELETE FROM seen WHERE kind='text' AND value=?", (digest,))
                        raise ValueError("duplicate_near_text")
                    target = destination if destination == "evaluation_isolated" else destination
                    payload = (json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
                    handles[target].write(payload)
                    handles[target].flush()
                    split_hashes[target].update(payload)
                    split_counts[target] += 1
                    split_bytes[target] += len(payload)
                    state.remember("record_seen", seen_key)
                    progress["records_accepted"] += 1
                    accepted += 1
                    if target == "evaluation_isolated":
                        eval_records += 1
                except Exception as exc:
                    state.remember("record_seen", seen_key)
                    rejects.log(source_id=spec.source_id, reason=str(exc), record_id=record_id, line_number=index)
                    progress["records_rejected"] += 1
                if index % 200 == 0:
                    state.save_progress(spec_progress_id, progress)
            progress["completed"] = 1
            state.save_progress(spec_progress_id, progress)
            source_reports.append({
                "source_id": spec.source_id,
                "destination": spec.destination,
                "records_seen": progress["records_seen"],
                "records_accepted": progress["records_accepted"],
                "records_rejected": progress["records_rejected"],
                "snapshot_sha256": source_snapshot_hash(spec) if Path(spec.input_path).is_file() else None,
                "completed": True,
            })
        state.conn.commit()
    finally:
        for handle in handles.values():
            handle.close()
        state.close()

    if split_counts["train"] < 1 or split_counts["validation"] < 1:
        raise ValueError("pipeline_requires_non_empty_train_and_validation_splits")

    manifest = {
        "format": COMPACT_MANIFEST_FORMAT,
        "format_version": COMPACT_FORMAT_VERSION,
        "seed": config.seed,
        "split_ratios": list(config.split_ratios),
        "dataset": {
            "name": dataset_name,
            "input_sha256": sha256_text(stable_json([
                {"source_id": r["source_id"], "snapshot_sha256": r.get("snapshot_sha256"), "destination": r.get("destination")}
                for r in source_reports
            ])),
        },
        "provenance": {
            "ingest_tool": "atomic-native-corpus-pipeline",
            "split_policy": "sha256-seeded-group-id-or-document-id-threshold",
            "duplicate_policy": "reject-exact-id-text-and-near-duplicate",
            "rejection_log": "rejections.jsonl",
            "state_path": "state/pipeline.sqlite3",
            "sources": source_reports,
            "canonical_config_path": canonical_config_path,
        },
        "tokenizer": tokenizer_config or {"train_split_only": True, "vocab_size": CANONICAL_TOKENIZER_VOCAB_SIZE},
        "splits": {
            name: {
                "path": f"splits/{name}.jsonl",
                "sha256": split_hashes[name].hexdigest(),
                "records": split_counts[name],
                "bytes": split_bytes[name],
            }
            for name in SPLITS
        },
        "counts": {
            "input": max(input_records, split_counts["train"] + split_counts["validation"] + split_counts["test"]),
            "cleaned": split_counts["train"] + split_counts["validation"] + split_counts["test"],
            "train": split_counts["train"],
            "validation": split_counts["validation"],
            "test": split_counts["test"],
        },
        "evaluation_isolated": {
            "path": "splits/evaluation_isolated.jsonl",
            "sha256": split_hashes["evaluation_isolated"].hexdigest(),
            "records": split_counts["evaluation_isolated"],
            "bytes": split_bytes["evaluation_isolated"],
            "usage": "evaluation_only_never_train_never_tokenizer_never_vocab_selection_never_hyperparameters",
        },
    }
    manifest_path = storage.path("manifest.json")
    digest = save_compact_manifest(manifest, manifest_path)
    verification = verify_compact_manifest(manifest_path)
    contamination = {
        "exact_cross_split_overlap": False,
        "gsm8k_test_in_corpus_splits": False,
        "evaluation_isolated_separated": True,
    }
    # exact overlap check across produced split files and isolated eval
    seen_ids = {}
    seen_text = {}
    for split_name in (*SPLITS, "evaluation_isolated"):
        path = split_paths[split_name]
        if not path.exists():
            continue
        with path.open("r", encoding="utf-8") as handle:
            for line in handle:
                row = json.loads(line)
                rid = row.get("id")
                th = row.get("sha256")
                if rid in seen_ids and seen_ids[rid] != split_name:
                    contamination["exact_cross_split_overlap"] = True
                if th in seen_text and seen_text[th] != split_name:
                    contamination["exact_cross_split_overlap"] = True
                seen_ids.setdefault(rid, split_name)
                seen_text.setdefault(th, split_name)
                if split_name != "evaluation_isolated" and (str(row.get("source_id")) == "openai-gsm8k" and ("gsm8k-main-test" in str(rid) or "/main/test" in str(row.get("provenance", "")))):
                    contamination["gsm8k_test_in_corpus_splits"] = True
    report = {
        "format": BUILD_REPORT_FORMAT,
        "mode": "LOCAL_PIPELINE_EXECUTION_NO_TRAINING_NO_TOKENIZER",
        "execution_allowed": False,
        "manifest_path": manifest_path,
        "manifest_sha256": digest,
        "verification": verification,
        "counts": manifest["counts"],
        "evaluation_isolated": manifest["evaluation_isolated"],
        "rejections": rejects.count,
        "rejection_log": str(rejection_path),
        "state_path": state_path,
        "sources": source_reports,
        "contamination_checks": contamination,
        "blockers": [],
        "notes": [
            "Build output is local engineering artifact for validation/pipeline readiness only.",
            "No model/tokenizer trained and no weights/checkpoints produced.",
            "GSM8K test records remain evaluation-isolated only.",
        ],
    }
    if contamination["exact_cross_split_overlap"] or contamination["gsm8k_test_in_corpus_splits"]:
        report["blockers"].append("contamination_detected")
    return report
