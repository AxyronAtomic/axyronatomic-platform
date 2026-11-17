"""Contracts binding canonical config, manifests and tokenizer artifacts.

Validation-only helpers for Fase 26. No real corpus, tokenizer build or training.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .compact_manifest import is_compact_manifest, load_compact_manifest
from .corpus import load_manifest
from .tokenizer_cli import SIDECAR_FORMAT

CONTRACT_FORMAT = "axyron-data-contract-report-v1"
CANONICAL_TOKENIZER_VOCAB_SIZE = 32768
HISTORICAL_APPROVED_TOKENIZER_VOCAB_SIZE = 8192
PRODUCTION_VOCAB_ARTIFACT = "data/domain/production_vocab/axyron_byte_bpe_32768.json"
PRODUCTION_VOCAB_REGISTRY = "data/domain/reviews/phase11/PRODUCTION_VOCAB_ARTIFACT_32768.json"
HISTORICAL_APPROVED_MANIFEST = "data/domain/approved/manifest/manifest.json"


def load_canonical_config(path: str | Path) -> dict[str, Any]:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("canonical_config_must_be_object")
    return payload


def tokenizer_contract(config: dict[str, Any]) -> dict[str, Any]:
    tokenizer = config.get("tokenizer") or {}
    architecture = (config.get("architecture") or {}).get("config") or {}
    return {
        "type": tokenizer.get("type"),
        "format": tokenizer.get("format"),
        "vocab_size": tokenizer.get("vocab_size"),
        "train_split_only": tokenizer.get("train_split_only"),
        "production_vocab_target": tokenizer.get("production_vocab_target"),
        "production_vocab_validated": tokenizer.get("production_vocab_validated"),
        "context_length": architecture.get("context_length"),
        "max_context_length": architecture.get("max_context_length"),
        "model_vocab_size": architecture.get("vocab_size"),
        "execution_allowed": ((config.get("execution_authorization") or {}).get("authorized")),
    }


def validate_canonical_tokenizer_contract(config: dict[str, Any]) -> dict[str, Any]:
    expected = tokenizer_contract(config)
    blockers = []
    if expected["type"] != "native_byte_bpe":
        blockers.append("tokenizer_type_mismatch")
    if expected["format"] != "atomic-byte-bpe-v1":
        blockers.append("tokenizer_format_mismatch")
    if expected["vocab_size"] != CANONICAL_TOKENIZER_VOCAB_SIZE:
        blockers.append("tokenizer_vocab_size_mismatch")
    if expected["model_vocab_size"] != CANONICAL_TOKENIZER_VOCAB_SIZE:
        blockers.append("model_vocab_size_mismatch")
    if expected["production_vocab_target"] != CANONICAL_TOKENIZER_VOCAB_SIZE:
        blockers.append("production_vocab_target_mismatch")
    if expected["production_vocab_validated"] is not True:
        blockers.append("production_vocab_not_validated")
    if expected["train_split_only"] is not True:
        blockers.append("tokenizer_train_split_only_required")
    if expected["context_length"] != 512:
        blockers.append("context_length_mismatch")
    if expected["max_context_length"] != 8192:
        blockers.append("max_context_length_mismatch")
    if expected["execution_allowed"] is not False:
        blockers.append("execution_allowed_must_be_false")
    return {
        "status": "PASS" if not blockers else "FAIL",
        "blockers": blockers,
        "contract": expected,
    }


def validate_manifest_tokenizer_config_contract(manifest_path: str, config: dict[str, Any]) -> dict[str, Any]:
    blockers = []
    details: dict[str, Any] = {"manifest_path": manifest_path}
    try:
        if is_compact_manifest(manifest_path):
            manifest = load_compact_manifest(manifest_path)
            details["manifest_format"] = manifest.get("format")
            details["counts"] = manifest.get("counts")
            details["seed"] = manifest.get("seed")
            details["split_ratios"] = manifest.get("split_ratios")
            tokenizer_cfg = manifest.get("tokenizer") or {}
            details["manifest_tokenizer"] = tokenizer_cfg
            if tokenizer_cfg.get("train_split_only") is not True:
                blockers.append("manifest_tokenizer_train_split_only_required")
            if tokenizer_cfg.get("vocab_size") not in (None, CANONICAL_TOKENIZER_VOCAB_SIZE):
                blockers.append("manifest_tokenizer_vocab_size_mismatch")
            counts = manifest.get("counts") or {}
            if counts.get("validation", 0) < 1 or counts.get("test", 0) < 1:
                blockers.append("manifest_missing_validation_or_test_split")
            cfg_ratios = (config.get("data") or {}).get("split_ratios")
            if cfg_ratios and list(manifest.get("split_ratios") or []) != list(cfg_ratios):
                blockers.append("manifest_split_ratios_do_not_match_canonical_config")
        else:
            manifest = load_manifest(manifest_path)
            details["manifest_format"] = manifest.get("version")
            details["counts"] = manifest.get("counts")
            blockers.append("compact_manifest_required_for_canonical_pipeline")
    except Exception as exc:
        blockers.append(f"manifest_contract_error:{exc}")
    return {
        "status": "PASS" if not blockers else "FAIL",
        "blockers": blockers,
        **details,
    }


def validate_tokenizer_sidecar_contract(sidecar_path: str, config: dict[str, Any]) -> dict[str, Any]:
    blockers = []
    payload = json.loads(Path(sidecar_path).read_text(encoding="utf-8"))
    if payload.get("format") != SIDECAR_FORMAT:
        blockers.append("tokenizer_sidecar_format_invalid")
    if payload.get("vocab_size") != CANONICAL_TOKENIZER_VOCAB_SIZE:
        blockers.append("tokenizer_vocab_size_mismatch")
    if payload.get("trained_on") != ["train"]:
        blockers.append("tokenizer_not_trained_only_on_train")
    if payload.get("train_only") is not True:
        blockers.append("tokenizer_train_only_flag_missing")
    if payload.get("validation_used") is not False or payload.get("test_used") is not False:
        blockers.append("tokenizer_used_non_train_split")
    gate = payload.get("training_document_gate") or {}
    if gate.get("status") not in ("PASS", None):
        blockers.append("tokenizer_training_document_gate_not_pass")
    return {
        "status": "PASS" if not blockers else "FAIL",
        "blockers": blockers,
        "vocab_size": payload.get("vocab_size"),
        "trained_on": payload.get("trained_on"),
    }


def build_data_contract_report(*, config_path: str, manifest_path: str | None = None,
                               tokenizer_sidecar_path: str | None = None) -> dict[str, Any]:
    config = load_canonical_config(config_path)
    report = {
        "format": CONTRACT_FORMAT,
        "config_path": str(config_path),
        "canonical": validate_canonical_tokenizer_contract(config),
        "manifest": None,
        "tokenizer_sidecar": None,
        "ready_for_future_authorized_build": False,
        "notes": [
            "Validation-only report; no corpus or tokenizer built.",
            "execution_allowed must remain false until separate authorization.",
        ],
    }
    if manifest_path:
        report["manifest"] = validate_manifest_tokenizer_config_contract(manifest_path, config)
    if tokenizer_sidecar_path:
        report["tokenizer_sidecar"] = validate_tokenizer_sidecar_contract(tokenizer_sidecar_path, config)
    checks = [report["canonical"]]
    if report["manifest"]:
        checks.append(report["manifest"])
    if report["tokenizer_sidecar"]:
        checks.append(report["tokenizer_sidecar"])
    report["ready_for_future_authorized_build"] = all(c.get("status") == "PASS" for c in checks)
    return report
