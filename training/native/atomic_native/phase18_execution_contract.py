"""Phase 18: reproducible execution contract (PREPARATION ONLY, NO EXECUTION).

Validates and binds a future run contract to F14 evidence records. Never grants or infers
authorization, never activates training, and keeps execution_allowed=false.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Mapping

from .phase13_launch_protocol import CANONICAL_CONFIG, MIN_TRAINING_DATE, _sha256_file
from .phase14_evidence_registry import EvidenceRegistry, evaluate_evidence_for_phase13, validate_evidence_record
from .phase17_integration import EXPECTED_CANONICAL_CONFIG_SHA256, can_evidence_satisfy, validate_canonical_contract
from .phase18_portability import environment_versions, resolve_portable_paths

CONTRACT_FORMAT = "axyron-phase18-execution-contract-v1"
REQUIRED_FIELDS = (
    "model_identity",
    "model_version",
    "canonical_config_hash",
    "corpus_identity",
    "corpus_hash",
    "tokenizer_identity",
    "tokenizer_hash",
    "seed",
    "random_initialization_method",
    "architecture",
    "python_version",
    "torch_version",
    "dependency_versions",
    "execution_context",
    "storage_directories",
    "authorized_budget",
    "spend_limit",
    "owner_authorization_id",
    "execution_date",
    "authorized_window",
)


def _parse_date(value: Any) -> date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except Exception:
        return None


def _is_hex64(v: Any) -> bool:
    return isinstance(v, str) and bool(re.fullmatch(r"[0-9a-f]{64}", v))


def build_contract_template(repo_root: str | Path = ".", env: Mapping[str, str] | None = None) -> dict[str, Any]:
    paths = resolve_portable_paths(repo_root, env)
    vers = environment_versions()
    return {
        "format": CONTRACT_FORMAT,
        "status": "TEMPLATE_PREPARATION_ONLY",
        "execution_allowed": False,
        "activates_training": False,
        "model_identity": "AXYRON ATOMIC — Autonomous Evolution Engine",
        "model_version": "AxyronAtomic-v1.0-APEX-AEE",
        "canonical_config_path": CANONICAL_CONFIG,
        "canonical_config_hash": EXPECTED_CANONICAL_CONFIG_SHA256,
        "corpus_identity": None,
        "corpus_hash": None,
        "tokenizer_identity": None,
        "tokenizer_hash": None,
        "seed": 7,
        "random_initialization_method": "random_from_scratch",
        "architecture": "decoder-only transformer with sparse MoE (first_training_moe canonical)",
        "python_version": vers.get("python_version"),
        "torch_version": vers.get("torch_version"),
        "dependency_versions": {"numpy": vers.get("numpy_version")},
        "provider": "OnlineGPU",
        "instance": None,
        "hardware_evidence_id": None,
        "execution_context": None,
        "storage_directories": {
            "temporary": paths.temp_dir,
            "persistent_volume": paths.persistent_volume,
            "artifacts": paths.artifact_dir,
            "runs": paths.persistent_runs_dir,
            "logs": paths.logs_dir,
            "metrics": paths.metrics_dir,
        },
        "authorized_budget": None,
        "spend_limit": None,
        "onlinegpu_real_price_confirmed": False,
        "owner_authorization_id": None,
        "owner_authorization_evidence_id": None,
        "execution_date": None,
        "authorized_window": {"not_before": MIN_TRAINING_DATE.isoformat(), "not_after": None},
        "f14_registry_path": None,
        "linked_evidence_ids": [],
        "notes": [
            "Contrato de preparación; no constituye autorización ni ejecución.",
            "Debe validarse y vincularse a evidencias F14 válidas, vigentes y no revocadas antes de cualquier ejecución futura.",
        ],
    }


def _find_evidence(registry: EvidenceRegistry, evidence_id: str | None) -> dict[str, Any] | None:
    if not evidence_id:
        return None
    return registry.records.get(evidence_id) or getattr(registry, "blocked_records", {}).get(evidence_id)


def validate_execution_contract(contract: dict[str, Any], root: str | Path = ".", registry: EvidenceRegistry | None = None, *, today: date | None = None) -> dict[str, Any]:
    root = Path(root)
    today = today or date.today()
    blockers: list[str] = []
    warnings: list[str] = []
    if not isinstance(contract, dict):
        return {"valid": False, "status": "BLOCKED", "blockers": ["contract_not_object"], "execution_allowed": False}
    if contract.get("format") != CONTRACT_FORMAT:
        blockers.append("contract_format_invalid")
    if contract.get("execution_allowed") is True or contract.get("activates_training") is True:
        blockers.append("contract_must_not_enable_execution")
    # required fields present
    for f in REQUIRED_FIELDS:
        if contract.get(f) in (None, "", [], {}):
            blockers.append(f"missing_{f}")
    # canonical config hash and separation of states
    canon = validate_canonical_contract(root)
    cfg_hash = contract.get("canonical_config_hash")
    if cfg_hash != EXPECTED_CANONICAL_CONFIG_SHA256:
        blockers.append("canonical_config_hash_mismatch_vs_expected")
    if not canon["states"].get("hash_matches_expected") or not canon["states"].get("structure_valid"):
        blockers.append("canonical_config_not_valid_or_not_matching")
    # must not infer owner approval from contract/hash
    if canon["states"].get("approved_by_owner") is False:
        warnings.append("canonical_config_not_owner_approved")
    # hashes
    if not _is_hex64(contract.get("corpus_hash")):
        blockers.append("corpus_hash_invalid")
    if not _is_hex64(contract.get("tokenizer_hash")):
        blockers.append("tokenizer_hash_invalid")
    # init
    if contract.get("random_initialization_method") != "random_from_scratch":
        blockers.append("initialization_must_be_random_from_scratch")
    if contract.get("seed") is None or not isinstance(contract.get("seed"), int):
        blockers.append("seed_missing_or_invalid")
    # versions
    if not isinstance(contract.get("python_version"), str) or not contract.get("python_version"):
        blockers.append("python_version_missing")
    if contract.get("torch_version") in (None, ""):
        blockers.append("torch_version_missing_or_unknown")
    # storage
    storage = contract.get("storage_directories") if isinstance(contract.get("storage_directories"), dict) else {}
    for k in ("persistent_volume", "artifacts", "runs"):
        if not storage.get(k):
            blockers.append(f"storage_missing_{k}")
    # window/date
    w = contract.get("authorized_window") if isinstance(contract.get("authorized_window"), dict) else {}
    nb = _parse_date(w.get("not_before")) or _parse_date(contract.get("execution_date"))
    if nb is None or nb < MIN_TRAINING_DATE:
        blockers.append("authorized_window_or_date_before_2026_12_01")
    # budget/price - block acquisition/execution if unknown price
    if contract.get("onlinegpu_real_price_confirmed") is not True:
        blockers.append("onlinegpu_real_price_not_confirmed_cost_unknown")
        blockers.append("acquisition_blocked_cost_unknown")
    budget = contract.get("authorized_budget")
    spend = contract.get("spend_limit")
    if not isinstance(budget, (int, float)) or budget <= 0:
        blockers.append("authorized_budget_missing_or_invalid")
    if not isinstance(spend, (int, float)) or spend <= 0:
        blockers.append("spend_limit_missing_or_invalid")
    if isinstance(budget, (int, float)) and isinstance(spend, (int, float)) and spend > budget:
        blockers.append("spend_limit_exceeds_budget")
    # F14 linkage
    linked = contract.get("linked_evidence_ids") if isinstance(contract.get("linked_evidence_ids"), list) else []
    if not linked:
        blockers.append("f14_linked_evidence_ids_missing")
    reg = registry
    if reg is None and isinstance(contract.get("f14_registry"), dict):
        reg = EvidenceRegistry.from_dict(contract.get("f14_registry"), root=root)
    if reg is None:
        blockers.append("f14_registry_not_provided_for_validation")
        ev_summary = {"linked_found": 0, "linked_valid": 0, "linked_blockers": ["registry_missing"]}
    else:
        ev_eval = evaluate_evidence_for_phase13(reg, today=today)
        found = valid = 0
        lblock = []
        for eid in linked:
            rec = _find_evidence(reg, eid)
            if not rec:
                lblock.append(f"linked_evidence_not_found:{eid}")
                continue
            found += 1
            v = validate_evidence_record(rec, today=today)
            if not v.get("valid"):
                lblock.extend([f"{eid}:{b}" for b in v.get("blockers") or []])
            else:
                valid += 1
        # owner auth linkage must be explicit and satisfiable
        owner_eid = contract.get("owner_authorization_evidence_id")
        if owner_eid:
            rec = _find_evidence(reg, owner_eid)
            if rec:
                sat = can_evidence_satisfy(rec, operation="training_execution")
                if not sat.get("ok"):
                    lblock.extend([f"owner_auth:{b}" for b in sat.get("blockers") or []])
            else:
                lblock.append("owner_authorization_evidence_not_found")
        if ev_eval.get("has_blockers"):
            lblock.append("f14_evidence_evaluation_has_blockers")
        blockers.extend(lblock)
        ev_summary = {"linked_found": found, "linked_valid": valid, "linked_blockers": sorted(set(lblock)), "f14_has_blockers": ev_eval.get("has_blockers")}
    # never infer authorization
    if contract.get("owner_authorization_id") and not contract.get("owner_authorization_evidence_id"):
        blockers.append("owner_authorization_id_without_verifiable_evidence_link")

    status = "VALID_FOR_PREPARATION" if not blockers else "BLOCKED"
    return {
        "valid": len(blockers) == 0,
        "status": status,
        "blockers": sorted(set(blockers)),
        "warnings": warnings,
        "canonical_contract": canon,
        "f14_linkage": ev_summary,
        "execution_allowed": False,
        "authorization_inferred": False,
    }


def contract_fingerprint(contract: dict[str, Any]) -> str:
    body = {k: v for k, v in contract.items() if k not in ("status", "validation", "fingerprint")}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
