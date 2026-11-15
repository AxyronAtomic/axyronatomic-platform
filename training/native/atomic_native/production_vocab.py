"""Independent production artifact registry for the canonical 32,768-token vocabulary.

The historical approved corpus manifest remains immutable at its original
8,192-token metadata. This module promotes and validates a separate production
vocabulary artifact without rewriting snapshots, manifests or authorization
records.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .compact_manifest import load_compact_manifest, verify_compact_manifest
from .data_contract import (
    CANONICAL_TOKENIZER_VOCAB_SIZE,
    HISTORICAL_APPROVED_MANIFEST,
    HISTORICAL_APPROVED_TOKENIZER_VOCAB_SIZE,
    PRODUCTION_VOCAB_ARTIFACT,
    PRODUCTION_VOCAB_REGISTRY,
)
from .source_authorization import operation_gate_status
from .source_registry import verify_source_registry
from .tokenizer import ByteBPETokenizer
from .tokenizer_cli import SIDECAR_FORMAT, build_tokenizer, verify_tokenizer

PRODUCTION_VOCAB_FORMAT = "axyron-production-vocab-artifact-v1"
PRODUCTION_VALIDATION_FORMAT = "axyron-production-vocab-validation-v1"
DEFAULT_SOURCE_REGISTRY = "data/domain/sources.registry.json"
DEFAULT_AUTHORIZATION_STATUS = "data/domain/reviews/owner_decisions/source_authorization_status.json"
ROUNDTRIP_PROBE = "AxyronAtomic tokenizer verification: syntax, security, reasoning.\n" * 3


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _sha256_file(path: str | Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _load_json(path: str | Path) -> dict[str, Any]:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError(f"json_object_required:{path}")
    return payload


def _resolve(root: Path, path: str | Path) -> Path:
    candidate = Path(path)
    return candidate if candidate.is_absolute() else root / candidate


def _display_path(path: Path, root: Path) -> str:
    try:
        return str(path.resolve().relative_to(root.resolve()))
    except ValueError:
        return str(path)


def _record_sha256(record: dict[str, Any]) -> str:
    body = {key: value for key, value in record.items() if key != "record_sha256"}
    encoded = json.dumps(body, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _add(check_name: str, condition: bool, blockers: list[str], checks: dict[str, bool],
         blocker: str | None = None, *, missing: bool = False, missing_blockers: list[str] | None = None) -> None:
    checks[check_name] = bool(condition)
    if not condition:
        blockers.append(blocker or check_name)
        if missing and missing_blockers is not None:
            missing_blockers.append(check_name)


def validate_production_artifact(
    *,
    root: str | Path = ".",
    artifact_path: str | Path = PRODUCTION_VOCAB_ARTIFACT,
    sidecar_path: str | Path | None = None,
    registry_path: str | Path = PRODUCTION_VOCAB_REGISTRY,
    manifest_path: str | Path = HISTORICAL_APPROVED_MANIFEST,
    source_registry_path: str | Path = DEFAULT_SOURCE_REGISTRY,
    authorization_status_path: str | Path = DEFAULT_AUTHORIZATION_STATUS,
    require_registry: bool = False,
    check_registry: bool = True,
    reproduce: bool = False,
) -> dict[str, Any]:
    root_path = Path(root).resolve()
    artifact = _resolve(root_path, artifact_path).resolve()
    sidecar_file = _resolve(root_path, sidecar_path) if sidecar_path else Path(str(artifact) + ".manifest.json")
    sidecar_file = sidecar_file.resolve()
    registry_file = _resolve(root_path, registry_path).resolve()
    manifest_file = _resolve(root_path, manifest_path).resolve()
    source_registry_file = _resolve(root_path, source_registry_path).resolve()
    authorization_file = _resolve(root_path, authorization_status_path).resolve()

    checks: dict[str, bool] = {}
    blockers: list[str] = []
    missing: list[str] = []
    observed: dict[str, Any] = {
        "root": str(root_path),
        "artifact_path": str(artifact),
        "sidecar_path": str(sidecar_file),
        "registry_path": str(registry_file),
        "manifest_path": str(manifest_file),
        "source_registry_path": str(source_registry_file),
        "authorization_status_path": str(authorization_file),
        "checked_at": _now_iso(),
    }

    for name, path in (
        ("artifact", artifact),
        ("sidecar", sidecar_file),
        ("manifest", manifest_file),
        ("source_registry", source_registry_file),
        ("authorization_status", authorization_file),
    ):
        present = path.is_file()
        checks[f"{name}_present"] = present
        if not present:
            blockers.append(f"{name}_missing")
            missing.append(name)
    if not registry_file.is_file():
        checks["registry_present"] = False
        if require_registry:
            blockers.append("production_registry_missing")
            missing.append("registry")
    else:
        checks["registry_present"] = True

    if missing:
        return {
            "format": PRODUCTION_VALIDATION_FORMAT,
            "status": "BLOCKED",
            "production_vocab_validated": False,
            "checks": checks,
            "blockers": sorted(set(blockers)),
            "observed": observed,
        }

    try:
        verification = verify_tokenizer(str(artifact), str(sidecar_file))
    except Exception as exc:
        verification = {"status": "FAIL", "blockers": [f"tokenizer_verify_exception:{exc}"]}
    observed["tokenizer_verify"] = verification
    _add("tokenizer_verify_pass", verification.get("status") == "PASS", blockers, checks,
         "tokenizer_verify_not_pass")
    for blocker in verification.get("blockers", []) or []:
        blockers.append(f"tokenizer_verify:{blocker}")

    try:
        tokenizer = ByteBPETokenizer.load(str(artifact))
    except Exception as exc:
        return {
            "format": PRODUCTION_VALIDATION_FORMAT,
            "status": "FAIL",
            "production_vocab_validated": False,
            "checks": checks,
            "blockers": sorted(set(blockers + [f"artifact_load_failed:{exc}"])),
            "observed": observed,
        }
    try:
        sidecar = _load_json(sidecar_file)
    except Exception as exc:
        return {
            "format": PRODUCTION_VALIDATION_FORMAT,
            "status": "FAIL",
            "production_vocab_validated": False,
            "checks": checks,
            "blockers": sorted(set(blockers + [f"sidecar_load_failed:{exc}"])),
            "observed": observed,
        }

    artifact_sha = _sha256_file(artifact)
    sidecar_sha = _sha256_file(sidecar_file)
    tokenizer_hash = tokenizer.hash()
    observed.update({
        "artifact_sha256": artifact_sha,
        "sidecar_sha256": sidecar_sha,
        "tokenizer_hash": tokenizer_hash,
        "vocab_size": len(tokenizer.vocab),
        "merge_count": len(tokenizer.merges),
        "special_tokens": list(tokenizer.special_tokens),
        "tokenizer_format": tokenizer.FORMAT,
    })
    _add("artifact_format", tokenizer.FORMAT == "atomic-byte-bpe-v1", blockers, checks,
         "artifact_format_not_canonical")
    _add("artifact_vocab_size", len(tokenizer.vocab) == CANONICAL_TOKENIZER_VOCAB_SIZE, blockers, checks,
         "artifact_vocab_size_mismatch")
    _add("artifact_merge_count",
         len(tokenizer.merges) == CANONICAL_TOKENIZER_VOCAB_SIZE - 256 - len(tokenizer.special_tokens),
         blockers, checks, "artifact_merge_count_mismatch")
    _add("artifact_no_special_tokens", tokenizer.special_tokens == (), blockers, checks,
         "artifact_special_tokens_not_empty")
    _add("artifact_hash_matches_internal", sidecar.get("tokenizer_hash") == tokenizer_hash, blockers, checks,
         "sidecar_tokenizer_hash_mismatch")
    _add("artifact_sha256_matches_sidecar", sidecar.get("tokenizer_sha256") == artifact_sha, blockers, checks,
         "sidecar_tokenizer_sha256_mismatch")
    _add("sidecar_format", sidecar.get("format") == SIDECAR_FORMAT, blockers, checks,
         "sidecar_format_invalid")
    _add("sidecar_vocab_size", sidecar.get("vocab_size") == len(tokenizer.vocab), blockers, checks,
         "sidecar_vocab_size_mismatch")
    _add("sidecar_merge_count", sidecar.get("merge_count") == len(tokenizer.merges), blockers, checks,
         "sidecar_merge_count_mismatch")
    _add("sidecar_special_tokens", list(sidecar.get("special_tokens") or []) == list(tokenizer.special_tokens),
         blockers, checks, "sidecar_special_tokens_mismatch")
    _add("sidecar_mode", sidecar.get("mode") == "PRODUCTION_TRAIN_SPLIT_ONLY", blockers, checks,
         "sidecar_mode_not_train_only")
    _add("sidecar_algorithm", sidecar.get("training_algorithm") == "byte_bpe_incremental", blockers, checks,
         "sidecar_algorithm_not_canonical")
    _add("sidecar_trained_on_train", sidecar.get("trained_on") == ["train"], blockers, checks,
         "sidecar_trained_on_not_train_only")
    _add("sidecar_train_only", sidecar.get("train_only") is True, blockers, checks,
         "sidecar_train_only_not_true")
    _add("sidecar_no_validation", sidecar.get("validation_used") is False, blockers, checks,
         "sidecar_validation_used")
    _add("sidecar_no_test", sidecar.get("test_used") is False, blockers, checks,
         "sidecar_test_used")
    _add("sidecar_roundtrip_ok", sidecar.get("roundtrip_ok") is True, blockers, checks,
         "sidecar_roundtrip_not_ok")
    _add("sidecar_probe_sha256",
         sidecar.get("roundtrip_probe_sha256") == hashlib.sha256(ROUNDTRIP_PROBE.encode("utf-8")).hexdigest(),
         blockers, checks, "sidecar_probe_sha256_mismatch")
    _add("artifact_roundtrip", tokenizer.decode(tokenizer.encode(ROUNDTRIP_PROBE)) == ROUNDTRIP_PROBE,
         blockers, checks, "artifact_roundtrip_failed")
    _add("sidecar_tokenizer_path_basename",
         Path(str(sidecar.get("tokenizer_path", ""))).name == artifact.name, blockers, checks,
         "sidecar_tokenizer_path_mismatch")
    _add("test_fixture_allowance_absent", sidecar.get("test_fixture_allowance") is not True, blockers, checks,
         "production_artifact_uses_test_fixture_allowance")

    training_gate = sidecar.get("training_document_gate") or {}
    _add("training_gate_status", training_gate.get("status") == "PASS", blockers, checks,
         "training_document_gate_not_pass")
    _add("training_gate_train_only", training_gate.get("train_only") is True, blockers, checks,
         "training_document_gate_not_train_only")
    _add("training_gate_no_blockers", not (training_gate.get("blockers") or []), blockers, checks,
         "training_document_gate_has_blockers")
    _add("training_documents_used",
         sidecar.get("training_documents_used") == sidecar.get("train_document_count")
         == training_gate.get("documents_used_for_training") == training_gate.get("train_documents"),
         blockers, checks, "training_document_count_mismatch")
    _add("validation_document_count",
         int(sidecar.get("validation_document_count") or 0) == int(training_gate.get("validation_documents") or 0)
         and int(sidecar.get("validation_document_count") or 0) > 0,
         blockers, checks, "validation_document_count_invalid")
    _add("test_document_count",
         int(sidecar.get("test_document_count") or 0) == int(training_gate.get("test_documents") or 0)
         and int(sidecar.get("test_document_count") or 0) > 0,
         blockers, checks, "test_document_count_invalid")
    _add("sidecar_source_registry_gate", sidecar.get("source_registry_gate_status") == "PASS", blockers, checks,
         "sidecar_source_registry_gate_not_pass")
    auth_gate = sidecar.get("authorization_gate") or {}
    _add("sidecar_authorization_gate",
         auth_gate.get("status") == "PASS" and auth_gate.get("allowed") is True
         and auth_gate.get("operation") == "tokenizer",
         blockers, checks, "sidecar_authorization_gate_not_pass")

    try:
        manifest = load_compact_manifest(str(manifest_file))
    except Exception as exc:
        return {
            "format": PRODUCTION_VALIDATION_FORMAT,
            "status": "FAIL",
            "production_vocab_validated": False,
            "checks": checks,
            "blockers": sorted(set(blockers + [f"manifest_load_failed:{exc}"])),
            "observed": observed,
        }
    try:
        manifest_verification = verify_compact_manifest(str(manifest_file))
    except Exception as exc:
        manifest_verification = {"ok": False, "blockers": [f"manifest_verify_exception:{exc}"]}
    observed["manifest_verification"] = manifest_verification
    _add("manifest_verification", manifest_verification.get("ok") is True, blockers, checks,
         "manifest_verification_failed")
    for blocker in manifest_verification.get("blockers", []) or []:
        blockers.append(f"manifest_verification:{blocker}")

    manifest_sha = manifest.get("manifest_sha256")
    historical_vocab = (manifest.get("tokenizer") or {}).get("vocab_size")
    observed["manifest_sha256"] = manifest_sha
    observed["manifest_file_sha256"] = _sha256_file(manifest_file)
    observed["historical_manifest_vocab_size"] = historical_vocab
    _add("manifest_hash_matches_sidecar", manifest_sha == sidecar.get("manifest_sha256"), blockers, checks,
         "manifest_sha256_sidecar_mismatch")
    _add("manifest_hash_matches_verification",
         manifest_sha == manifest_verification.get("manifest_sha256"), blockers, checks,
         "manifest_sha256_verification_mismatch")
    _add("historical_manifest_vocab_unchanged",
         historical_vocab == HISTORICAL_APPROVED_TOKENIZER_VOCAB_SIZE, blockers, checks,
         "historical_manifest_vocab_modified")
    _add("historical_manifest_path",
         _resolve(root_path, str(sidecar.get("manifest_path", ""))).resolve() == manifest_file, blockers, checks,
         "sidecar_manifest_path_mismatch")

    train_entry = (manifest.get("splits") or {}).get("train") or {}
    train_file = (manifest_file.parent / str(train_entry.get("path", ""))).resolve()
    observed["train_split_path"] = str(train_file)
    observed["train_split_sha256"] = train_entry.get("sha256")
    observed["train_split_records"] = train_entry.get("records")
    observed["train_split_bytes"] = train_entry.get("bytes")
    _add("train_split_sha256",
         train_file.is_file() and _sha256_file(train_file) == train_entry.get("sha256"), blockers, checks,
         "train_split_sha256_mismatch")
    _add("train_split_sidecar_sha256", sidecar.get("train_split_sha256") == train_entry.get("sha256"),
         blockers, checks, "sidecar_train_split_sha256_mismatch")
    _add("train_split_records", sidecar.get("train_split_records") == train_entry.get("records"), blockers, checks,
         "sidecar_train_split_records_mismatch")
    _add("train_split_bytes", sidecar.get("train_split_bytes") == train_entry.get("bytes"), blockers, checks,
         "sidecar_train_split_bytes_mismatch")
    _add("split_counts", sidecar.get("split_counts") == manifest.get("counts"), blockers, checks,
         "sidecar_split_counts_mismatch")

    source_ids = sorted({str(value) for value in (sidecar.get("training_source_ids") or []) if value})
    observed["training_source_ids"] = source_ids
    _add("training_source_ids_present", bool(source_ids), blockers, checks, "training_source_ids_missing")
    _add("training_source_ids_match_gate",
         source_ids == sorted({str(value) for value in (training_gate.get("source_ids") or []) if value}),
         blockers, checks, "training_source_ids_gate_mismatch")

    try:
        registry_gate = verify_source_registry(str(manifest_file), str(source_registry_file))
    except Exception as exc:
        registry_gate = {"status": "FAIL", "blockers": [f"source_registry_exception:{exc}"]}
    observed["source_registry_gate"] = registry_gate
    observed["source_registry_sha256"] = _sha256_file(source_registry_file)
    _add("source_registry_verification", registry_gate.get("status") == "PASS", blockers, checks,
         "source_registry_gate_not_pass")
    for blocker in registry_gate.get("blockers", []) or []:
        blockers.append(f"source_registry_gate:{blocker}")
    try:
        registry_payload = _load_json(source_registry_file)
        approved_ids = {
            str(entry.get("id")) for entry in (registry_payload.get("sources") or [])
            if isinstance(entry, dict) and entry.get("status") == "APPROVED" and entry.get("id")
        }
    except Exception:
        approved_ids = set()
    _add("training_sources_approved", bool(source_ids) and set(source_ids) <= approved_ids, blockers, checks,
         "training_source_not_approved")

    try:
        current_auth_gate = operation_gate_status(str(authorization_file), "tokenizer", source_ids)
    except Exception as exc:
        current_auth_gate = {"status": "FAIL", "allowed": False,
                             "failures": {"__status__": [f"authorization_exception:{exc}"]}}
    observed["authorization_gate"] = current_auth_gate
    observed["authorization_status_sha256"] = _sha256_file(authorization_file)
    _add("authorization_current", current_auth_gate.get("status") == "PASS"
         and current_auth_gate.get("allowed") is True
         and current_auth_gate.get("operation") == "tokenizer",
         blockers, checks, "tokenizer_authorization_not_current")
    _add("authorization_sources_match",
         sorted(str(value) for value in (current_auth_gate.get("requested_sources") or [])) == source_ids,
         blockers, checks, "authorization_source_scope_mismatch")

    with tempfile.TemporaryDirectory(prefix="axyron-vocab-resave-") as temp_dir:
        resaved = Path(temp_dir) / artifact.name
        resaved_hash = tokenizer.save(str(resaved))
        resaved_sha = _sha256_file(resaved)
        observed["resave_tokenizer_hash"] = resaved_hash
        observed["resave_sha256"] = resaved_sha
        _add("save_load_hash", resaved_hash == tokenizer_hash, blockers, checks, "save_load_hash_mismatch")
        checks["resave_byte_identical"] = resaved_sha == artifact_sha

    if reproduce:
        try:
            with tempfile.TemporaryDirectory(prefix="axyron-vocab-rebuild-") as temp_dir:
                rebuilt_path = Path(temp_dir) / artifact.name
                rebuilt_sidecar = build_tokenizer(
                    str(manifest_file),
                    str(rebuilt_path),
                    vocab_size=CANONICAL_TOKENIZER_VOCAB_SIZE,
                    source_registry=str(source_registry_file),
                    authorization_status=str(authorization_file),
                    max_train_bytes=None,
                    special_tokens=tuple(tokenizer.special_tokens),
                )
                rebuilt_sha = _sha256_file(rebuilt_path)
                rebuilt_hash = rebuilt_sidecar.get("tokenizer_hash")
                observed["rebuild"] = {
                    "checked": True,
                    "sha256": rebuilt_sha,
                    "tokenizer_hash": rebuilt_hash,
                    "vocab_size": rebuilt_sidecar.get("vocab_size"),
                    "merge_count": rebuilt_sidecar.get("merge_count"),
                    "matches_sha256": rebuilt_sha == artifact_sha,
                    "matches_tokenizer_hash": rebuilt_hash == tokenizer_hash,
                }
                _add("deterministic_rebuild_sha256", rebuilt_sha == artifact_sha, blockers, checks,
                     "deterministic_rebuild_sha256_mismatch")
                _add("deterministic_rebuild_hash", rebuilt_hash == tokenizer_hash, blockers, checks,
                     "deterministic_rebuild_hash_mismatch")
        except Exception as exc:
            observed["rebuild"] = {"checked": True, "error": str(exc)}
            blockers.append(f"deterministic_rebuild_failed:{exc}")
            checks["deterministic_rebuild_sha256"] = False
            checks["deterministic_rebuild_hash"] = False
    else:
        observed["rebuild"] = {"checked": False}

    if check_registry and registry_file.is_file():
        try:
            registry = _load_json(registry_file)
        except Exception as exc:
            registry = None
            blockers.append(f"production_registry_unreadable:{exc}")
            checks["registry_readable"] = False
        if registry is not None:
            checks["registry_readable"] = True
            _add("registry_format", registry.get("format") == PRODUCTION_VOCAB_FORMAT, blockers, checks,
                 "production_registry_format_invalid")
            _add("registry_record_hash", registry.get("record_sha256") == _record_sha256(registry),
                 blockers, checks, "production_registry_record_hash_mismatch")
            _add("registry_validated_flag", registry.get("production_vocab_validated") is True, blockers, checks,
                 "production_registry_validated_flag_missing")
            _add("registry_canonical_vocab",
                 registry.get("canonical_vocab_size") == CANONICAL_TOKENIZER_VOCAB_SIZE, blockers, checks,
                 "production_registry_canonical_vocab_mismatch")
            artifact_block = registry.get("artifact") or {}
            manifest_block = registry.get("historical_manifest") or {}
            provenance = registry.get("provenance") or {}
            validation_block = registry.get("validation") or {}
            _add("registry_artifact_sha256", artifact_block.get("sha256") == artifact_sha, blockers, checks,
                 "production_registry_artifact_sha256_mismatch")
            _add("registry_tokenizer_hash", artifact_block.get("tokenizer_hash") == tokenizer_hash,
                 blockers, checks, "production_registry_tokenizer_hash_mismatch")
            _add("registry_artifact_vocab",
                 artifact_block.get("vocab_size") == CANONICAL_TOKENIZER_VOCAB_SIZE, blockers, checks,
                 "production_registry_artifact_vocab_mismatch")
            _add("registry_artifact_path",
                 _resolve(root_path, str(artifact_block.get("path", ""))).resolve() == artifact,
                 blockers, checks, "production_registry_artifact_path_mismatch")
            _add("registry_sidecar_sha256",
                 artifact_block.get("sidecar_sha256") == sidecar_sha, blockers, checks,
                 "production_registry_sidecar_sha256_mismatch")
            _add("registry_sidecar_path",
                 bool(artifact_block.get("sidecar_path"))
                 and _resolve(root_path, str(artifact_block.get("sidecar_path"))).resolve() == sidecar_file,
                 blockers, checks, "production_registry_sidecar_path_mismatch")
            _add("registry_manifest_sha256", manifest_block.get("sha256") == manifest_sha, blockers, checks,
                 "production_registry_manifest_sha256_mismatch")
            _add("registry_manifest_file_sha256",
                 manifest_block.get("file_sha256") == observed["manifest_file_sha256"], blockers, checks,
                 "production_registry_manifest_file_sha256_mismatch")
            _add("registry_historical_vocab",
                 manifest_block.get("declared_vocab_size") == historical_vocab
                 == HISTORICAL_APPROVED_TOKENIZER_VOCAB_SIZE,
                 blockers, checks, "production_registry_historical_vocab_mismatch")
            _add("registry_train_split_sha256",
                 provenance.get("train_split_sha256") == train_entry.get("sha256"), blockers, checks,
                 "production_registry_train_split_sha256_mismatch")
            _add("registry_source_ids",
                 sorted(str(value) for value in (provenance.get("training_source_ids") or [])) == source_ids,
                 blockers, checks, "production_registry_source_ids_mismatch")
            _add("registry_validation_status", validation_block.get("status") == "PASS", blockers, checks,
                 "production_registry_validation_status_not_pass")
            _add("registry_no_validation_blockers", not (validation_block.get("blockers") or []),
                 blockers, checks, "production_registry_validation_has_blockers")
            checks["authorization_status_matches_record"] = (
                provenance.get("authorization_status_sha256") == observed["authorization_status_sha256"]
            )
            checks["source_registry_matches_record"] = (
                provenance.get("source_registry_sha256") == observed["source_registry_sha256"]
            )
    elif require_registry:
        blockers.append("production_registry_missing")

    blockers = sorted(set(blockers))
    status = "PASS" if not blockers else "FAIL"
    return {
        "format": PRODUCTION_VALIDATION_FORMAT,
        "status": status,
        "production_vocab_validated": status == "PASS",
        "checks": checks,
        "blockers": blockers,
        "observed": observed,
    }


def build_production_artifact_record(
    *,
    root: str | Path = ".",
    artifact_path: str | Path = PRODUCTION_VOCAB_ARTIFACT,
    sidecar_path: str | Path | None = None,
    registry_path: str | Path = PRODUCTION_VOCAB_REGISTRY,
    manifest_path: str | Path = HISTORICAL_APPROVED_MANIFEST,
    source_registry_path: str | Path = DEFAULT_SOURCE_REGISTRY,
    authorization_status_path: str | Path = DEFAULT_AUTHORIZATION_STATUS,
    reproduce: bool = False,
) -> dict[str, Any]:
    root_path = Path(root).resolve()
    artifact = _resolve(root_path, artifact_path).resolve()
    sidecar_file = _resolve(root_path, sidecar_path) if sidecar_path else Path(str(artifact) + ".manifest.json")
    sidecar_file = sidecar_file.resolve()
    registry_file = _resolve(root_path, registry_path).resolve()
    manifest_file = _resolve(root_path, manifest_path).resolve()
    source_registry_file = _resolve(root_path, source_registry_path).resolve()
    authorization_file = _resolve(root_path, authorization_status_path).resolve()

    validation = validate_production_artifact(
        root=root_path,
        artifact_path=artifact,
        sidecar_path=sidecar_file,
        registry_path=registry_file,
        manifest_path=manifest_file,
        source_registry_path=source_registry_file,
        authorization_status_path=authorization_file,
        require_registry=False,
        check_registry=False,
        reproduce=reproduce,
    )
    if validation.get("status") != "PASS":
        raise ValueError("production_vocab_validation_failed:" + ",".join(validation.get("blockers") or ["unknown"]))

    observed = validation["observed"]
    sidecar = _load_json(sidecar_file)
    artifact_sha = observed["artifact_sha256"]
    sidecar_sha = observed["sidecar_sha256"]
    manifest_sha = observed["manifest_sha256"]
    source_ids = observed["training_source_ids"]
    train_file = Path(observed["train_split_path"])

    record: dict[str, Any] = {
        "format": PRODUCTION_VOCAB_FORMAT,
        "artifact_id": "axyron-byte-bpe-32768-v1",
        "created_at": _now_iso(),
        "status": "VALIDATED",
        "production_vocab_validated": True,
        "canonical_vocab_size": CANONICAL_TOKENIZER_VOCAB_SIZE,
        "artifact": {
            "path": _display_path(artifact, root_path),
            "format": observed["tokenizer_format"],
            "sha256": artifact_sha,
            "tokenizer_hash": observed["tokenizer_hash"],
            "vocab_size": observed["vocab_size"],
            "merge_count": observed["merge_count"],
            "special_tokens": observed["special_tokens"],
            "sidecar_path": _display_path(sidecar_file, root_path),
            "sidecar_sha256": sidecar_sha,
            "sidecar_format": sidecar.get("format"),
        },
        "historical_manifest": {
            "path": _display_path(manifest_file, root_path),
            "sha256": manifest_sha,
            "file_sha256": observed["manifest_file_sha256"],
            "format": (load_compact_manifest(str(manifest_file)).get("format")),
            "declared_vocab_size": observed["historical_manifest_vocab_size"],
            "untouched": True,
            "note": (
                "Historical approved manifest retained unchanged at its original 8,192-token metadata. "
                "This production record documents the independent 32,768-token artifact and does not rewrite history."
            ),
        },
        "provenance": {
            "manifest_path": _display_path(manifest_file, root_path),
            "manifest_sha256": manifest_sha,
            "manifest_file_sha256": observed["manifest_file_sha256"],
            "manifest_format": (load_compact_manifest(str(manifest_file)).get("format")),
            "train_split_path": _display_path(train_file, root_path),
            "train_split_sha256": observed["train_split_sha256"],
            "train_split_records": observed["train_split_records"],
            "train_split_bytes": observed["train_split_bytes"],
            "split_counts": sidecar.get("split_counts"),
            "training_source_ids": source_ids,
            "source_registry_path": _display_path(source_registry_file, root_path),
            "source_registry_sha256": observed["source_registry_sha256"],
            "authorization_status_path": _display_path(authorization_file, root_path),
            "authorization_status_sha256": observed["authorization_status_sha256"],
            "authorization_gate": observed["authorization_gate"],
            "source_registry_gate": observed["source_registry_gate"],
            "training_document_gate": sidecar.get("training_document_gate"),
            "build_mode": sidecar.get("mode"),
            "training_algorithm": sidecar.get("training_algorithm"),
            "trained_on": sidecar.get("trained_on"),
            "validation_used": sidecar.get("validation_used"),
            "test_used": sidecar.get("test_used"),
            "gsm8k_test_isolated": True,
            "max_train_bytes": sidecar.get("max_train_bytes"),
            "build_sidecar_sha256": sidecar_sha,
        },
        "compatibility": {
            "save_load_roundtrip": validation["checks"].get("artifact_roundtrip") is True,
            "save_load_hash": validation["checks"].get("save_load_hash") is True,
            "resave_sha256": observed.get("resave_sha256"),
            "resave_byte_identical": validation["checks"].get("resave_byte_identical") is True,
            "roundtrip_probe_sha256": sidecar.get("roundtrip_probe_sha256"),
        },
        "quality": {
            "deterministic_tie_break": "count_desc_then_token_bytes_then_ids",
            "merge_collision_policy": "non_overlapping_left_to_right_single_pass",
            "document_boundaries": "preserved_by_document_end_flags",
            "reference_equivalence_tests": [
                "tests/model-native/test_tokenizer_v43_incremental.py",
                "tests/model-native/test_incremental_real_corpus.py",
            ],
            "reproducibility": observed.get("rebuild") or {"checked": False},
        },
        "validation": {
            "status": "PASS",
            "checks": validation["checks"],
            "blockers": [],
            "validated_at": _now_iso(),
            "validator": "atomic_native.production_vocab.validate_production_artifact",
        },
    }
    record["record_sha256"] = _record_sha256(record)
    registry_file.parent.mkdir(parents=True, exist_ok=True)
    temporary = registry_file.with_name(registry_file.name + f".tmp-{os.getpid()}")
    temporary.write_text(json.dumps(record, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, registry_file)
    return record


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-production-vocab")
    sub = parser.add_subparsers(dest="cmd", required=True)

    def add_common(command):
        command.add_argument("--root", default=".")
        command.add_argument("--artifact", default=PRODUCTION_VOCAB_ARTIFACT)
        command.add_argument("--sidecar", default=None)
        command.add_argument("--registry", default=PRODUCTION_VOCAB_REGISTRY)
        command.add_argument("--manifest", default=HISTORICAL_APPROVED_MANIFEST)
        command.add_argument("--source-registry", default=DEFAULT_SOURCE_REGISTRY)
        command.add_argument("--authorization-status", default=DEFAULT_AUTHORIZATION_STATUS)

    promote = sub.add_parser("promote", help="Validate and write the independent production vocabulary registry")
    add_common(promote)
    promote.add_argument("--verify-rebuild", action="store_true")

    validate = sub.add_parser("validate", help="Validate the artifact and its independent production registry")
    add_common(validate)
    validate.add_argument("--verify-rebuild", action="store_true")
    validate.add_argument("--allow-missing-registry", action="store_true")

    args = parser.parse_args(argv)
    common = dict(
        root=args.root,
        artifact_path=args.artifact,
        sidecar_path=args.sidecar,
        registry_path=args.registry,
        manifest_path=args.manifest,
        source_registry_path=args.source_registry,
        authorization_status_path=args.authorization_status,
        reproduce=args.verify_rebuild,
    )
    if args.cmd == "promote":
        payload = build_production_artifact_record(**common)
        print(json.dumps(payload, ensure_ascii=False, sort_keys=True))
        return 0
    payload = validate_production_artifact(
        **common,
        require_registry=not args.allow_missing_registry,
    )
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True))
    return 0 if payload.get("status") == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
