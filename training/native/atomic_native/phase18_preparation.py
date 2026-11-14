"""Phase 18: consolidation of data/storage/observability/cost/security preparation (NO EXECUTION).

Reuses existing corpus/manifest/tokenizer/metrics/checkpoint/recovery/security primitives;
adds deterministic validation helpers and execution-safe controls. No builds, no downloads,
no GPU, no spend, execution_allowed=false.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import date
from pathlib import Path
from typing import Any, Mapping

from .corpus import build_manifest, normalize_text, verify_manifest
from .phase11_pipeline_preparation import AUTHORIZED_SOURCES
from .phase13_launch_protocol import GSM8K_TEST_PATH, GSM8K_TEST_RECORDS, GSM8K_TEST_SHA256
from .phase15_checkpoint_integrity import _is_safe_rel_path, sha256_file
from .phase15_metrics import MEASUREMENT_CLASSES, METRIC_SPECS, validate_metric_record
from .phase18_portability import _is_within, assert_persistent_volume_ready, build_portability_report, check_persistent_volume, resolve_portable_paths

PHASE18_FORMAT = "axyron-phase18-preparation-v1"


def sha256_bytes_of_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def verify_corpus_determinism(rows: list[dict[str, str]], *, seed: int = 1779, split=(0.8, 0.1, 0.1)) -> dict[str, Any]:
    """Verify normalization/serialization/split determinism on provided in-memory rows (no file builds)."""
    if not rows:
        return {"ok": False, "blockers": ["rows_required"], "execution_allowed": False}
    # normalization idempotence
    norm_ok = True
    for r in rows:
        t = r.get("text", "")
        if normalize_text(normalize_text(t)) != normalize_text(t):
            norm_ok = False
            break
    ser1 = [json.dumps(r, sort_keys=True, ensure_ascii=False, separators=(",", ":")) for r in rows]
    ser2 = [json.dumps(json.loads(s), sort_keys=True, ensure_ascii=False, separators=(",", ":")) for s in ser1]
    serialization_ok = ser1 == ser2
    # determinism via build_manifest
    from .corpus import CorpusDocument
    docs = [CorpusDocument(id=r["id"], text=r["text"], source=r["source"], license=r["license"], provenance=r["provenance"], authorization=r.get("authorization", "record:test")) for r in rows]
    m1 = build_manifest(docs, seed=seed, split=split)
    m2 = build_manifest(docs, seed=seed, split=split)
    same = json.dumps(m1, sort_keys=True) == json.dumps(m2, sort_keys=True)
    v1 = verify_manifest(m1) == m1["manifest_sha256"]
    v2 = verify_manifest(m2) == m2["manifest_sha256"]
    return {
        "ok": norm_ok and serialization_ok and same and v1 and v2,
        "normalization_idempotent": norm_ok,
        "serialization_stable": serialization_ok,
        "split_deterministic": same,
        "manifest_hashes_equal": m1.get("manifest_sha256") == m2.get("manifest_sha256"),
        "manifest_verification_ok": v1 and v2,
        "blockers": ([] if norm_ok and serialization_ok and same and v1 and v2 else ["corpus_pipeline_not_deterministic"]),
        "execution_allowed": False,
    }


def validate_split_separation(manifest: dict[str, Any]) -> dict[str, Any]:
    """Ensure no overlap/duplication across splits and that GSM8K test never enters a corpus manifest."""
    if not isinstance(manifest, dict):
        return {"ok": False, "blockers": ["manifest_not_object"], "execution_allowed": False}
    splits = {s: manifest.get(s) or [] for s in ("train", "validation", "test")}
    blockers: list[str] = []
    # manifest integrity (when a manifest hash is declared)
    if not manifest.get("manifest_sha256"):
        blockers.append("manifest_sha256_missing")
    else:
        try:
            verify_manifest(manifest)
        except Exception:
            blockers.append("manifest_integrity_invalid")
    ids = {s: [r.get("id") for r in rows if isinstance(r, dict)] for s, rows in splits.items()}
    hashes = {s: [r.get("sha256") for r in rows if isinstance(r, dict)] for s, rows in splits.items()}
    for split in ("train", "validation", "test"):
        if len(ids[split]) != len(set(ids[split])):
            blockers.append(f"duplicate_id_within_{split}")
        if len(hashes[split]) != len(set(hashes[split])):
            blockers.append(f"duplicate_hash_within_{split}")
    for a, b in (("train", "validation"), ("train", "test"), ("validation", "test")):
        if set(ids[a]) & set(ids[b]):
            blockers.append(f"id_overlap_{a}_{b}")
        if set(hashes[a]) & set(hashes[b]):
            blockers.append(f"hash_overlap_{a}_{b}")
    # GSM8K test (1319) is evaluation-only and must never appear in any corpus manifest split.
    contaminated = set()
    for split, rows in splits.items():
        for r in rows:
            if not isinstance(r, dict):
                continue
            row_path = str(r.get("path") or r.get("source_path") or r.get("source") or "")
            if GSM8K_TEST_PATH in row_path or "gsm8k_test_eval_candidate.jsonl" in row_path or r.get("sha256") == GSM8K_TEST_SHA256:
                contaminated.add(split)
    for split in sorted(contaminated):
        blockers.append(f"gsm8k_test_contamination_{split}")
    return {
        "ok": not blockers,
        "blockers": sorted(set(blockers)),
        "gsm8k_test_excluded": not contaminated,
        "counts": {s: len(rows) for s, rows in splits.items()},
        "execution_allowed": False,
    }


def validate_gsm8k_test_isolation_strict(root: str | Path | None = None, *, verify_file: bool = True) -> dict[str, Any]:
    # verify authorized snapshot facts remain intact
    gsm = AUTHORIZED_SOURCES.get("openai-gsm8k", {})
    test = next((f for f in gsm.get("files", []) if f.get("role") == "test_eval_isolated"), None)
    blockers = []
    if not test:
        blockers.append("gsm8k_test_definition_missing")
    else:
        if test.get("records") != GSM8K_TEST_RECORDS:
            blockers.append("gsm8k_test_record_count_mismatch")
        if test.get("sha256") != GSM8K_TEST_SHA256:
            blockers.append("gsm8k_test_hash_mismatch")
        if test.get("training_allowed") is not False or test.get("tokenizer_allowed") is not False:
            blockers.append("gsm8k_test_policy_not_isolated")
        if test.get("vocab_selection_allowed") is not False or test.get("hyperparameter_tuning_allowed") is not False:
            blockers.append("gsm8k_test_policy_not_isolated")
    repo = Path(root) if root is not None else Path(__file__).resolve().parents[3]
    test_file = repo / GSM8K_TEST_PATH
    actual_sha = None
    file_present = test_file.is_file()
    if verify_file:
        if not file_present:
            blockers.append("gsm8k_test_file_missing")
        else:
            actual_sha = sha256_file(test_file)
            if actual_sha != GSM8K_TEST_SHA256:
                blockers.append("gsm8k_test_file_sha256_mismatch")
    return {
        "ok": not blockers,
        "path": GSM8K_TEST_PATH,
        "test_file_present": file_present,
        "actual_sha256": actual_sha,
        "records": GSM8K_TEST_RECORDS,
        "sha256": GSM8K_TEST_SHA256,
        "forbidden_uses": ["training", "tokenizer", "vocabulary", "hyperparameter_selection", "corpus_preparation", "checkpoint_selection"],
        "authorized_use": "final_evaluation_explicitly_authorized_only",
        "blockers": sorted(set(blockers)),
        "execution_allowed": False,
    }


def validate_source_hash_and_invalidate(
    evidence: dict[str, Any],
    *,
    current_hash: str | None,
    expected_hash: str | None,
    expected_revision: str | None = None,
    current_revision: str | None = None,
) -> dict[str, Any]:
    blockers = []
    if not expected_hash or not current_hash:
        blockers.append("source_hash_missing")
    elif expected_hash != current_hash:
        blockers.append("source_revision_or_hash_changed_evidence_invalidated")
    if expected_revision is not None or current_revision is not None:
        if not expected_revision or not current_revision:
            blockers.append("source_revision_missing")
        elif expected_revision != current_revision:
            blockers.append("source_revision_changed_evidence_invalidated")
    invalidated = any("changed_evidence_invalidated" in b for b in blockers)
    return {
        "ok": not blockers,
        "expected_hash": expected_hash,
        "current_hash": current_hash,
        "expected_revision": expected_revision,
        "current_revision": current_revision,
        "derived_evidence_invalidated": invalidated,
        "blockers": sorted(set(blockers)),
        "execution_allowed": False,
    }


def verify_storage_preconditions(
    target_dir: str | Path,
    *,
    require_persistent: bool = False,
    persistent_volume: str | Path = "/mnt/vol",
    min_free_bytes: int = 0,
    require_mount: bool | None = None,
) -> dict[str, Any]:
    target = Path(target_dir).expanduser()
    require_mount = require_persistent if require_mount is None else require_mount
    blockers = []
    info: dict[str, Any] = {"target": str(target), "require_persistent": require_persistent, "require_mount": bool(require_mount), "execution_allowed": False}
    if require_persistent:
        pv = check_persistent_volume(persistent_volume, min_free_bytes=min_free_bytes, require_verified=True, require_mount=require_mount)
        info["persistent_volume"] = pv
        try:
            # target must be within persistent volume when required; symlinks are resolved for containment
            if not _is_within(target, persistent_volume):
                blockers.append("target_not_within_persistent_volume")
        except Exception:
            blockers.append("target_path_resolution_failed")
        if pv["status"] != "PASS":
            blockers.extend([f"persistent_volume:{b}" for b in pv.get("blockers") or []])
    if target.is_symlink():
        blockers.append("target_symlink_not_allowed")
    if target.exists() and not target.is_dir():
        blockers.append("target_exists_not_directory")
    # best-effort writability check in existing parent
    parent = target if target.exists() else target.parent
    while not parent.exists() and parent != parent.parent:
        parent = parent.parent
    if parent.exists() and not os.access(parent, os.W_OK):
        blockers.append("storage_not_writable")
    info["blockers"] = sorted(set(blockers))
    info["ok"] = not blockers
    info["status"] = "PASS" if not blockers else "BLOCKED"
    return info


def compute_cost_state(*, onlinegpu_real_price_confirmed: bool, price_per_hour: Any = None, estimated_hours: Any = None, authorized_budget: Any = None, spent_so_far: float = 0.0) -> dict[str, Any]:
    blockers = []
    measurement_class = "UNKNOWN"
    estimated_cost = None
    remaining = None
    stop_required = False
    if not onlinegpu_real_price_confirmed or price_per_hour in (None, "", False):
        blockers.append("onlinegpu_real_price_not_confirmed")
        blockers.append("acquisition_blocked_cost_unknown")
        measurement_class = "UNKNOWN"
    else:
        try:
            p = float(price_per_hour)
            h = float(estimated_hours) if estimated_hours not in (None, "") else None
            if p < 0 or (h is not None and h < 0):
                raise ValueError
            if h is not None:
                estimated_cost = round(p * h, 6)
                measurement_class = "ESTIMATED"  # estimate derived from confirmed unit price but not incurred/verified spend
        except Exception:
            blockers.append("cost_inputs_invalid")
            measurement_class = "UNKNOWN"
    if not isinstance(authorized_budget, (int, float)) or authorized_budget <= 0:
        blockers.append("authorized_budget_unknown_or_invalid")
    else:
        if estimated_cost is not None:
            remaining = round(float(authorized_budget) - spent_so_far - estimated_cost, 6)
            if remaining < 0:
                blockers.append("budget_exceeded_or_would_exceed")
                stop_required = True
        elif spent_so_far > float(authorized_budget):
            blockers.append("budget_exceeded")
            stop_required = True
            remaining = round(float(authorized_budget) - spent_so_far, 6)
    return {
        "ok": not blockers,
        "measurement_class": measurement_class,
        "onlinegpu_real_price_confirmed": bool(onlinegpu_real_price_confirmed),
        "estimated_cost": estimated_cost,
        "authorized_budget": authorized_budget,
        "spent_so_far": spent_so_far,
        "remaining_budget_estimate": remaining,
        "stop_required": stop_required,
        "blockers": sorted(set(blockers)),
        "acquisition_allowed": False,  # preparation layer never allows acquisition
        "execution_allowed": False,
    }


def validate_execution_security_preconditions(contract_valid: bool, authorizations_valid: bool, not_revoked: bool, hashes_compatible: bool, contexts_compatible: bool, active_run_lock: bool = False) -> dict[str, Any]:
    blockers = []
    if not contract_valid:
        blockers.append("contract_invalid_or_incompatible")
    if not authorizations_valid:
        blockers.append("independent_authorizations_missing_or_invalid")
    if not not_revoked:
        blockers.append("authorization_revoked_or_expired")
    if not hashes_compatible:
        blockers.append("hashes_incompatible")
    if not contexts_compatible:
        blockers.append("contexts_incompatible")
    if active_run_lock:
        blockers.append("double_execution_prevented_active_lock")
    return {
        "allow_transition_to_execution_boundary": False,  # preparation never activates
        "preconditions_satisfied": not blockers,
        "blockers": blockers,
        "default_deny": True,
        "execution_allowed": False,
    }


def build_phase18_readiness(repo_root: str | Path = ".", registry=None, *, today: date | None = None, repository_typecheck_passed: bool = False) -> dict[str, Any]:
    """Build a non-double-counted, dimension-based readiness scorecard (no execution).

    The score covers four disjoint dimensions: software control plane, data
    preparation, operational availability and launch authorization. Operational
    and authorization blockers are reported as pending and are not promoted to
    completed technical work. Documentation or repeated validation adds no score.
    """
    from .phase13_launch_protocol import GATE_ORDER, evaluate_launch_gates
    from .phase14_evidence_registry import (
        OPERATIONS_REQUIRING_INDEPENDENT_OWNER_APPROVAL,
        EvidenceRegistry,
        evaluate_evidence_for_phase13,
        validate_budget_evidence,
        validate_corpus_tokenizer_evidence,
        validate_hardware_evidence,
        validate_owner_authorization_evidence,
    )
    from .phase15_training_orchestrator import plan_training_orchestration
    from .phase17_integration import integrated_readiness_assessment
    from .phase18_execution_contract import build_contract_template

    root = Path(repo_root)
    today = today or date.today()
    reg = registry if registry is not None else EvidenceRegistry(root)
    paths = resolve_portable_paths(root)
    p_report = build_portability_report(root)
    gsm = validate_gsm8k_test_isolation_strict(root)
    pv = check_persistent_volume(paths.persistent_volume, require_verified=True, require_mount=True)
    cost = compute_cost_state(onlinegpu_real_price_confirmed=False, authorized_budget=None)
    f17 = integrated_readiness_assessment(root, reg, today=today)
    matrix = f17.get("gate_dependency_matrix") or {}
    source_prot = f17.get("source_protection") or {}
    canon = f17.get("canonical_config_contract") or {}
    gates = evaluate_launch_gates(root, context={"evidence_registry": reg, "today": today})
    orchestration = plan_training_orchestration(root, today=today, registry=reg)
    contract_template = build_contract_template(root)

    valid_owner_ops = set()
    for rec in reg.get_valid("owner_authorization", today=today):
        payload = rec.get("payload") or {}
        op = payload.get("authorized_operation") or rec.get("operation")
        if op in OPERATIONS_REQUIRING_INDEPENDENT_OWNER_APPROVAL and rec.get("operation") == op:
            if validate_owner_authorization_evidence(payload, rec.get("provenance")).get("valid"):
                valid_owner_ops.add(op)

    def _valid_budget() -> bool:
        for rec in reg.get_valid("budget_approval", today=today):
            payload = rec.get("payload") or {}
            if validate_budget_evidence(payload).get("valid") and payload.get("real_price_confirmed_by_onlinegpu") is True:
                return True
        return False

    def _valid_hardware(etype: str) -> bool:
        for rec in reg.get_valid(etype, today=today):
            if validate_hardware_evidence(rec.get("payload") or {}, require_real_measurement=True).get("valid"):
                return True
        return False

    def _executed_build(etype: str, built_key: str) -> bool:
        for rec in reg.get_valid(etype, today=today):
            payload = rec.get("payload") or {}
            verified = validate_corpus_tokenizer_evidence(payload, root=root, evidence_type=etype)
            if verified.get("valid") and payload.get("evidence_stage") == "executed_build_verified" and payload.get(built_key) is True and payload.get("integrity_verified") is True:
                return True
        return False

    final_approval_ok = any(
        (rec.get("payload") or {}).get("owner_decision_explicit") is True
        and (rec.get("payload") or {}).get("authorized_operation") in ("training_execution", "final_launch_approval")
        for rec in reg.get_valid("final_launch_approval", today=today)
    )
    storage_ok = pv.get("status") == "PASS" and pv.get("verified") is True and pv.get("is_mount") is True

    components = {
        # Software control plane (40): one point per distinct control, not per phase.
        "software_canonical_config_identity": {
            "weight": 6, "ok": bool(canon.get("states", {}).get("file_exists") and canon.get("states", {}).get("structure_valid") and canon.get("states", {}).get("hash_matches_expected")),
        },
        "software_phase13_launch_gates": {
            "weight": 5, "ok": len(gates.get("ordered_gates") or []) == len(GATE_ORDER) and gates.get("execution_allowed") is False,
        },
        "software_phase14_evidence_registry": {
            "weight": 5, "ok": evaluate_evidence_for_phase13(reg, today=today).get("execution_allowed") is False,
        },
        "software_phase15_16_integrity_recovery_metrics": {
            "weight": 5, "ok": len(orchestration.get("ordered_stages") or []) > 0 and orchestration.get("execution_allowed") is False,
        },
        "software_phase17_dependency_traceability": {
            "weight": 5, "ok": len(matrix.get("rows") or []) == len(GATE_ORDER) and matrix.get("contradictions_detected") is False,
        },
        "software_phase18_portability_contract_storage": {
            "weight": 5, "ok": p_report.get("vps_home_dependency_eliminated") is True and contract_template.get("execution_allowed") is False and contract_template.get("parameter_accounting", {}).get("total_parameters") == 108040704,
        },
        "software_phase19_integration_tests": {
            "weight": 5, "ok": (root / "tests/model-native/test_phase19_integration.py").is_file(),
        },
        "software_repository_typecheck": {
            "weight": 4, "ok": bool(repository_typecheck_passed),
            "blockers": [] if repository_typecheck_passed else ["repository_typecheck_blocked:apps/api+packages/aee pre-existing errors; packages/db fixed in phase20"],
        },
        # Data preparation (25): sources/isolation are verified; builds remain absent.
        "data_authorized_source_snapshots": {
            "weight": 8, "ok": source_prot.get("blockers", []) == [] and source_prot.get("downloads_or_builds_performed") is False,
        },
        "data_gsm8k_test_isolation": {
            "weight": 7, "ok": gsm.get("ok") is True,
        },
        "data_corpus_built_verified": {
            "weight": 5, "ok": _executed_build("corpus_integrity", "corpus_built"),
        },
        "data_tokenizer_built_verified": {
            "weight": 5, "ok": _executed_build("tokenizer_integrity", "tokenizer_built"),
        },
        # Operational availability (25): owner/provider evidence still missing.
        "ops_budget_and_real_onlinegpu_price": {
            "weight": 8, "ok": _valid_budget(),
        },
        "ops_hardware_onlinegpu_identity": {
            "weight": 6, "ok": _valid_hardware("hardware_evidence"),
        },
        "ops_real_preflight": {
            "weight": 6, "ok": _valid_hardware("preflight_real"),
        },
        "ops_persistent_storage_mounted_verified": {
            "weight": 5, "ok": storage_ok,
        },
        # Launch authorization (10): independent owner grants, never inherited.
        "auth_independent_operations": {
            "weight": 6, "ok": len(valid_owner_ops) == len(OPERATIONS_REQUIRING_INDEPENDENT_OWNER_APPROVAL),
        },
        "auth_final_launch_approval": {
            "weight": 4, "ok": final_approval_ok,
        },
    }
    dimensions = {
        "software_control_plane": ("software_", 40),
        "data_preparation": ("data_", 25),
        "operational_availability": ("ops_", 25),
        "launch_authorization": ("auth_", 10),
    }
    dimension_scores = {}
    for dim, (prefix, maximum) in dimensions.items():
        earned = sum(v["weight"] for k, v in components.items() if k.startswith(prefix) and v["ok"])
        dimension_scores[dim] = {"score": earned, "max": maximum, "percent": round(100.0 * earned / maximum, 2)}
    score = round(sum(v["score"] for v in dimension_scores.values()), 2)
    software_data_score = dimension_scores["software_control_plane"]["score"] + dimension_scores["data_preparation"]["score"]

    return {
        "format": PHASE18_FORMAT,
        "execution_allowed": False,
        "training_completed_percent": 0,
        "technical_preparation_estimate_percent": score,
        "technical_preparation_scope": "global_authorized_launch_readiness (software + data + operational availability + authorization)",
        "software_data_preparation_percent": round(100.0 * software_data_score / 65.0, 2),
        "technical_preparation_note": "Puntuación verificable por dimensiones disjuntas; no suma fases que reutilizan el mismo trabajo. Los bloqueos operativos y de autorización siguen pendientes; no son preparación completada.",
        "readiness_scorecard": {
            "method": "Componentes disjuntos con peso máximo una sola vez: software 40, datos 25, operatividad 25, autorización 10. Sin puntos por documentación, repetición de validaciones ni fases que reutilizan trabajo. La integridad estática del repositorio (typecheck) se evalúa como un componente separado y falla cerrado.",
            "dimensions": dimension_scores,
            "components": components,
            "total": {"score": score, "max": 100},
            "no_double_counting": True,
            "training_percent": 0,
        },
        "component_checks": {k: v["ok"] for k, v in components.items()},
        "weights": {k: v["weight"] for k, v in components.items()},
        "portability": p_report,
        "persistent_volume": pv,
        "gsm8k_test_isolation": gsm,
        "cost_preparation": cost,
        "f17_integrated_contradictions_detected": matrix.get("contradictions_detected"),
    }
