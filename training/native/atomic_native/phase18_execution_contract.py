"""Phase 18: reproducible execution contract (PREPARATION ONLY, NO EXECUTION).

Validates and binds a future run contract to F14 evidence records. Never grants or infers
authorization, never activates training, and keeps execution_allowed=false.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from pathlib import Path
from typing import Any, Mapping

from .config import AtomicModelConfig
from .phase13_launch_protocol import CANONICAL_CONFIG, MIN_TRAINING_DATE
from .phase14_evidence_registry import (
    EvidenceRegistry,
    evaluate_evidence_for_phase13,
    validate_budget_evidence,
    validate_evidence_record,
    validate_hardware_evidence,
    validate_owner_authorization_evidence,
)
from .phase17_integration import EXPECTED_CANONICAL_CONFIG_SHA256, can_evidence_satisfy, validate_canonical_contract
from .phase18_portability import _is_within, environment_versions, resolve_portable_paths

CONTRACT_FORMAT = "axyron-phase18-execution-contract-v1"
EXPECTED_MODEL_IDENTITY = "AXYRON ATOMIC — Autonomous Evolution Engine"
EXPECTED_MODEL_VERSION = "AxyronAtomic-v1.0-APEX-AEE"
EXPECTED_MODEL_ORGANIZATION = "AxyronAtomic"
EXPECTED_ARCHITECTURE = "decoder-only transformer with sparse MoE (first_training_moe canonical)"
EXPECTED_PROVIDER = "OnlineGPU"
REQUIRED_FIELDS = (
    "model_identity",
    "model_version",
    "model_organization",
    "canonical_config_hash",
    "canonical_config_path",
    "architecture",
    "architecture_parameters",
    "parameter_accounting",
    "training_parameters",
    "context_length",
    "corpus_identity",
    "corpus_hash",
    "tokenizer_identity",
    "tokenizer_hash",
    "seed",
    "random_initialization_method",
    "python_version",
    "torch_version",
    "cuda_version",
    "dependency_versions",
    "provider",
    "hardware_evidence_id",
    "budget_evidence_id",
    "execution_context",
    "storage_directories",
    "authorized_budget",
    "spend_limit",
    "onlinegpu_real_price_confirmed",
    "onlinegpu_price_per_hour",
    "estimated_total_cost",
    "owner_authorization_id",
    "owner_authorization_evidence_id",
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


def _canonical_details(root: str | Path) -> dict[str, Any]:
    """Load the canonical architecture/training parameters without initializing a model."""
    path = Path(root) / CANONICAL_CONFIG
    cfg = json.loads(path.read_text(encoding="utf-8"))
    arch_params = dict((cfg.get("architecture") or {}).get("config") or {})
    model_cfg = AtomicModelConfig.from_dict(arch_params)
    return {
        "architecture_parameters": arch_params,
        "parameter_accounting": model_cfg.parameter_accounting(),
        "training_parameters": dict(cfg.get("training") or {}),
        "reproducibility": dict(cfg.get("reproducibility") or {}),
        "model_identity": dict(cfg.get("model_identity") or {}),
    }


def _safe_absolute_path(value: Any) -> bool:
    if not isinstance(value, str) or not value.strip():
        return False
    p = Path(value)
    if ".." in p.parts:
        return False
    return p.is_absolute()


def build_contract_template(repo_root: str | Path = ".", env: Mapping[str, str] | None = None) -> dict[str, Any]:
    paths = resolve_portable_paths(repo_root, env)
    vers = environment_versions()
    details = _canonical_details(paths.repo_root)
    arch_params = details["architecture_parameters"]
    return {
        "format": CONTRACT_FORMAT,
        "status": "TEMPLATE_PREPARATION_ONLY",
        "execution_allowed": False,
        "activates_training": False,
        "model_identity": EXPECTED_MODEL_IDENTITY,
        "model_version": EXPECTED_MODEL_VERSION,
        "model_organization": EXPECTED_MODEL_ORGANIZATION,
        "huggingface_repository_id": details["model_identity"].get("huggingface_repository_id"),
        "canonical_config_path": CANONICAL_CONFIG,
        "canonical_config_hash": EXPECTED_CANONICAL_CONFIG_SHA256,
        "corpus_identity": None,
        "corpus_hash": None,
        "tokenizer_identity": None,
        "tokenizer_hash": None,
        "seed": arch_params.get("seed", details["reproducibility"].get("global_seed")),
        "random_initialization_method": "random_from_scratch",
        "architecture": EXPECTED_ARCHITECTURE,
        "architecture_parameters": arch_params,
        "parameter_accounting": details["parameter_accounting"],
        "training_parameters": details["training_parameters"],
        "context_length": arch_params.get("context_length"),
        "python_version": vers.get("python_version"),
        "torch_version": vers.get("torch_version"),
        "cuda_version": vers.get("torch_cuda_version"),
        "dependency_versions": {"numpy": vers.get("numpy_version")},
        "provider": EXPECTED_PROVIDER,
        "instance": None,
        "hardware_evidence_id": None,
        "budget_evidence_id": None,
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
        "onlinegpu_price_per_hour": None,
        "estimated_total_cost": None,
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
    # exact model identity/version/organization and architecture
    if contract.get("model_identity") != EXPECTED_MODEL_IDENTITY:
        blockers.append("model_identity_mismatch")
    if contract.get("model_version") != EXPECTED_MODEL_VERSION:
        blockers.append("model_version_mismatch")
    if contract.get("model_organization") != EXPECTED_MODEL_ORGANIZATION:
        blockers.append("model_organization_mismatch")
    if contract.get("architecture") != EXPECTED_ARCHITECTURE:
        blockers.append("architecture_mismatch")
    if contract.get("provider") != EXPECTED_PROVIDER:
        blockers.append("provider_must_be_onlinegpu_only")
    # canonical config hash and separation of states
    canon = validate_canonical_contract(root)
    cfg_hash = contract.get("canonical_config_hash")
    if cfg_hash != EXPECTED_CANONICAL_CONFIG_SHA256:
        blockers.append("canonical_config_hash_mismatch_vs_expected")
    if contract.get("canonical_config_path") != CANONICAL_CONFIG:
        blockers.append("canonical_config_path_mismatch")
    if not canon["states"].get("hash_matches_expected") or not canon["states"].get("structure_valid"):
        blockers.append("canonical_config_not_valid_or_not_matching")
    # must not infer owner approval from contract/hash
    if canon["states"].get("approved_by_owner") is False:
        warnings.append("canonical_config_not_owner_approved")
    # architecture/parameters must exactly match the canonical (immutable) config
    try:
        details = _canonical_details(root)
    except Exception:
        details = None
        blockers.append("canonical_config_details_unavailable")
    if details is not None:
        if contract.get("architecture_parameters") != details["architecture_parameters"]:
            blockers.append("architecture_parameters_mismatch_vs_canonical")
        if contract.get("parameter_accounting") != details["parameter_accounting"]:
            blockers.append("parameter_accounting_mismatch_vs_canonical")
        if contract.get("training_parameters") != details["training_parameters"]:
            blockers.append("training_parameters_mismatch_vs_canonical")
        expected_seed = details["architecture_parameters"].get("seed", details["reproducibility"].get("global_seed"))
        if contract.get("seed") != expected_seed:
            blockers.append("seed_mismatch_vs_canonical")
        if contract.get("context_length") != details["architecture_parameters"].get("context_length"):
            blockers.append("context_length_mismatch_vs_canonical")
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
    # versions (Python/PyTorch/CUDA/dependencies)
    if not isinstance(contract.get("python_version"), str) or not contract.get("python_version"):
        blockers.append("python_version_missing")
    if contract.get("torch_version") in (None, ""):
        blockers.append("torch_version_missing_or_unknown")
    if contract.get("cuda_version") in (None, ""):
        blockers.append("cuda_version_missing_or_unknown")
    deps = contract.get("dependency_versions")
    if not isinstance(deps, dict) or not deps:
        blockers.append("dependency_versions_missing")
    # storage separation and path safety
    storage = contract.get("storage_directories") if isinstance(contract.get("storage_directories"), dict) else {}
    for k in ("temporary", "persistent_volume", "artifacts", "runs", "logs", "metrics"):
        if not storage.get(k):
            blockers.append(f"storage_missing_{k}")
        elif not _safe_absolute_path(storage.get(k)):
            blockers.append(f"storage_path_unsafe_or_not_absolute_{k}")
    if all(isinstance(storage.get(k), str) and storage.get(k) for k in ("temporary", "persistent_volume", "artifacts")):
        temp, persistent, artifacts = storage["temporary"], storage["persistent_volume"], storage["artifacts"]
        if _is_within(temp, persistent) or _is_within(persistent, temp) or temp == persistent:
            blockers.append("temporary_and_persistent_storage_not_separated")
        if _is_within(artifacts, temp) or _is_within(temp, artifacts) or artifacts == temp:
            blockers.append("artifact_and_temporary_storage_not_separated")
        if _is_within(artifacts, persistent) or artifacts == persistent:
            blockers.append("artifact_storage_must_not_be_inside_persistent_volume")
        if isinstance(storage.get("runs"), str) and not _is_within(storage["runs"], persistent):
            blockers.append("runs_not_within_persistent_volume")
        for k in ("logs", "metrics"):
            if isinstance(storage.get(k), str) and not _is_within(storage[k], artifacts):
                blockers.append(f"{k}_not_within_artifact_dir")
    # execution context must be explicit and compatible with declared hashes
    ctx = contract.get("execution_context")
    if not isinstance(ctx, dict) or not ctx.get("run_id"):
        blockers.append("execution_context_missing_run_id")
    elif isinstance(ctx, dict):
        for field, cfield in (("corpus_hash", "corpus_hash"), ("tokenizer_hash", "tokenizer_hash")):
            if ctx.get(field) not in (None, contract.get(cfield)):
                blockers.append(f"execution_context_{field}_mismatch")
    # date/window
    w = contract.get("authorized_window") if isinstance(contract.get("authorized_window"), dict) else {}
    nb = _parse_date(w.get("not_before"))
    na = _parse_date(w.get("not_after"))
    ed = _parse_date(contract.get("execution_date"))
    if nb is None:
        blockers.append("authorized_window_not_before_missing")
    elif nb < MIN_TRAINING_DATE:
        blockers.append("authorized_window_or_date_before_2026_12_01")
    if ed is None:
        blockers.append("execution_date_missing_or_invalid")
    else:
        if ed < MIN_TRAINING_DATE:
            blockers.append("authorized_window_or_date_before_2026_12_01")
        if nb is not None and ed < nb:
            blockers.append("execution_date_before_authorized_window")
        if na is not None and ed > na:
            blockers.append("execution_date_after_authorized_window")
        if ed < today:
            blockers.append("execution_date_in_past")
    if na is not None:
        if nb is not None and na < nb:
            blockers.append("authorized_window_inverted")
        if na < today:
            blockers.append("authorized_window_expired")
    # budget/price - block acquisition/execution if price unknown
    if contract.get("onlinegpu_real_price_confirmed") is not True:
        blockers.append("onlinegpu_real_price_not_confirmed_cost_unknown")
        blockers.append("acquisition_blocked_cost_unknown")
    budget = contract.get("authorized_budget")
    spend = contract.get("spend_limit")
    if not isinstance(budget, (int, float)) or isinstance(budget, bool) or budget <= 0:
        blockers.append("authorized_budget_missing_or_invalid")
    if not isinstance(spend, (int, float)) or isinstance(spend, bool) or spend <= 0:
        blockers.append("spend_limit_missing_or_invalid")
    if isinstance(budget, (int, float)) and isinstance(spend, (int, float)) and spend > budget:
        blockers.append("spend_limit_exceeds_budget")
    price = contract.get("onlinegpu_price_per_hour")
    estimated = contract.get("estimated_total_cost")
    if contract.get("onlinegpu_real_price_confirmed") is True:
        if not isinstance(price, (int, float)) or isinstance(price, bool) or price <= 0:
            blockers.append("onlinegpu_price_per_hour_missing_or_invalid")
        if not isinstance(estimated, (int, float)) or isinstance(estimated, bool) or estimated < 0:
            blockers.append("estimated_total_cost_missing_or_invalid")
        elif isinstance(spend, (int, float)) and estimated > spend:
            blockers.append("estimated_total_cost_exceeds_spend_limit")
    # F14 linkage
    linked = contract.get("linked_evidence_ids") if isinstance(contract.get("linked_evidence_ids"), list) else []
    if not linked:
        blockers.append("f14_linked_evidence_ids_missing")
    if len(linked) != len(set(str(x) for x in linked)):
        blockers.append("f14_linked_evidence_ids_duplicated")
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
        linked_set = set(str(x) for x in linked)
        for eid in linked:
            rec = _find_evidence(reg, str(eid))
            if not rec:
                lblock.append(f"linked_evidence_not_found:{eid}")
                continue
            found += 1
            v = validate_evidence_record(rec, today=today)
            if not v.get("valid"):
                lblock.extend([f"{eid}:{b}" for b in v.get("blockers") or []])
            else:
                valid += 1
        # owner authorization must be explicit, verifiable, valid and linked
        owner_eid = contract.get("owner_authorization_evidence_id")
        if not owner_eid:
            lblock.append("owner_authorization_evidence_id_missing")
        else:
            rec = _find_evidence(reg, str(owner_eid))
            if not rec:
                lblock.append("owner_authorization_evidence_not_found")
            else:
                if str(owner_eid) not in linked_set:
                    lblock.append("owner_authorization_evidence_not_linked")
                vowner = validate_owner_authorization_evidence(rec.get("payload") or {}, rec.get("provenance"))
                lblock.extend([f"owner_auth_payload:{b}" for b in vowner.get("blockers") or []])
                sat = can_evidence_satisfy(rec, operation="training_execution")
                lblock.extend([f"owner_auth:{b}" for b in sat.get("blockers") or []])
                payload_auth_id = (rec.get("payload") or {}).get("authorization_id") if isinstance(rec.get("payload"), dict) else None
                if contract.get("owner_authorization_id") and payload_auth_id and contract.get("owner_authorization_id") != payload_auth_id:
                    lblock.append("owner_authorization_id_mismatch_vs_evidence")
        # hardware must be a real OnlineGPU measurement and linked
        hw_eid = contract.get("hardware_evidence_id")
        if not hw_eid:
            lblock.append("hardware_evidence_id_missing")
        else:
            rec = _find_evidence(reg, str(hw_eid))
            if not rec:
                lblock.append("hardware_evidence_not_found")
            else:
                if str(hw_eid) not in linked_set:
                    lblock.append("hardware_evidence_not_linked")
                if rec.get("evidence_type") != "hardware_evidence":
                    lblock.append("hardware_evidence_type_mismatch")
                hw_payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
                hw_eval = validate_hardware_evidence(hw_payload, require_real_measurement=True)
                lblock.extend([f"hardware:{b}" for b in hw_eval.get("blockers") or []])
                if hw_payload.get("provider") != EXPECTED_PROVIDER:
                    lblock.append("hardware_provider_not_onlinegpu")
                if contract.get("instance") and hw_payload.get("instance_reference") not in (None, contract.get("instance")):
                    lblock.append("hardware_instance_mismatch")
        # budget must be approved/verified and linked; contract limits cannot exceed it
        budget_eid = contract.get("budget_evidence_id")
        if not budget_eid:
            lblock.append("budget_evidence_id_missing")
        else:
            rec = _find_evidence(reg, str(budget_eid))
            if not rec:
                lblock.append("budget_evidence_not_found")
            else:
                if str(budget_eid) not in linked_set:
                    lblock.append("budget_evidence_not_linked")
                if rec.get("evidence_type") != "budget_approval":
                    lblock.append("budget_evidence_type_mismatch")
                b_payload = rec.get("payload") if isinstance(rec.get("payload"), dict) else {}
                b_eval = validate_budget_evidence(b_payload)
                lblock.extend([f"budget:{b}" for b in b_eval.get("blockers") or []])
                max_budget = b_payload.get("max_budget_authorized")
                approved_spend = b_payload.get("spend_limit")
                if isinstance(max_budget, (int, float)) and isinstance(budget, (int, float)) and budget > max_budget:
                    lblock.append("authorized_budget_exceeds_approved_max_budget")
                if isinstance(approved_spend, (int, float)) and isinstance(spend, (int, float)) and spend > approved_spend:
                    lblock.append("spend_limit_exceeds_approved_budget_evidence")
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
