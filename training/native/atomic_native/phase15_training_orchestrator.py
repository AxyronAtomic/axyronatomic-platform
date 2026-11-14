"""Phase 15: training orchestration planner/validator (PREPARATION ONLY, NO EXECUTION)."""
from __future__ import annotations

import json
from dataclasses import asdict
from datetime import date
from pathlib import Path
from typing import Any

from .execution_gate import MIN_TRAINING_DATE
from .phase13_launch_protocol import CANONICAL_CONFIG, evaluate_launch_gates
from .phase14_evidence_registry import (
    EvidenceRegistry,
    evaluate_evidence_for_phase13,
    validate_budget_evidence,
    validate_corpus_tokenizer_evidence,
    validate_hardware_evidence,
    validate_owner_authorization_evidence,
)

ORCHESTRATION_FORMAT = "axyron-phase15-orchestration-plan-v1"

STAGES = [
    ("date_allowed", "Fecha permitida >= 2026-12-01"),
    ("authorizations_independent", "Autorizaciones independientes y verificables"),
    ("budget_approved", "Presupuesto aprobado y compatible"),
    ("onlinegpu_verified", "OnlineGPU verificado como proveedor autorizado"),
    ("hardware_preflight_real", "Hardware y preflight reales medidos"),
    ("corpus_authorized_validated", "Corpus autorizado y validado"),
    ("tokenizer_authorized_validated", "Tokenizer autorizado y validado (ByteBPE 8192 train-only)"),
    ("canonical_config", "Configuración canónica intacta"),
    ("random_initialization", "Inicialización aleatoria desde cero (planificada)"),
    ("training_real", "Entrenamiento real (planificado, no ejecutado)"),
    ("evaluation_authorized", "Evaluación autorizada (planificada)"),
    ("recovery_consolidation", "Recuperación y consolidación (planificada)"),
    ("publication_independent_approval", "Aprobación/publicación independiente (planificada)"),
]


def _stage(status: str, blockers: list[str] | None = None, deps_ok: bool = True, details: dict[str, Any] | None = None):
    blockers = sorted(set(blockers or []))
    if not deps_ok:
        blockers = sorted(set(blockers + ["dependencies_not_satisfied"]))
    if blockers or status != "PASS":
        status = "BLOCKED"
    return {"status": status, "blockers": blockers, "details": details or {}, "execution_allowed": False}


def plan_training_orchestration(root: str | Path = ".", *, today: date | None = None, context: dict[str, Any] | None = None, registry: EvidenceRegistry | None = None) -> dict[str, Any]:
    root = Path(root)
    today = today or date.today()
    context = context or {}
    registry = registry or (context.get("evidence_registry") if isinstance(context.get("evidence_registry"), EvidenceRegistry) else EvidenceRegistry.from_dict(context.get("evidence_registry") or {}, root=root) if isinstance(context.get("evidence_registry"), dict) else EvidenceRegistry(root))

    gates = evaluate_launch_gates(root, context={"evidence_registry": registry, **{k: v for k, v in context.items() if k != "evidence_registry"}, "today": today})
    ev = evaluate_evidence_for_phase13(registry, today=today)

    stage_results = {}
    deps_ok = True

    # 1 date
    target = context.get("target_launch_date")
    date_ok = today >= MIN_TRAINING_DATE and (target is None or (isinstance(target, str) and len(target) >= 10 and target[:10] >= MIN_TRAINING_DATE.isoformat()))
    # stricter: explicit target required for orchestration readiness
    target_ok = isinstance(target, str) and _safe_date(target) is not None and _safe_date(target) >= MIN_TRAINING_DATE and today >= MIN_TRAINING_DATE
    b = [] if target_ok else ["date_before_2026_12_01_or_unverified"]
    stage_results["date_allowed"] = _stage("PASS" if target_ok else "BLOCKED", b, deps_ok, {"today": today.isoformat(), "target_launch_date": target, "min_date": MIN_TRAINING_DATE.isoformat()})
    deps_ok = deps_ok and stage_results["date_allowed"]["status"] == "PASS"

    # 2 authorizations
    owner_recs = [r for r in registry.get_valid("owner_authorization", today=today) if validate_owner_authorization_evidence(r.get("payload") or {}, r.get("provenance"))["valid"]]
    req_ops = {"training_execution", "gpu_acquisition_use", "source_incorporation_corpus_build", "tokenizer_build"}
    present_ops = { (r.get("payload") or {}).get("authorized_operation") or r.get("operation") for r in owner_recs }
    auth_blockers = []
    if ev["findings"].get("authorizations"):
        auth_blockers.extend(ev["findings"]["authorizations"])
    missing = sorted([o for o in req_ops if o not in present_ops])
    if missing:
        auth_blockers.extend([f"missing_independent_authorization:{o}" for o in missing])
    stage_results["authorizations_independent"] = _stage("PASS" if not auth_blockers else "BLOCKED", auth_blockers, deps_ok, {"valid_owner_authorizations": len(owner_recs), "operations_present": sorted([o for o in present_ops if o])})
    deps_ok = deps_ok and stage_results["authorizations_independent"]["status"] == "PASS"

    # 3 budget
    budget_recs = [r for r in registry.get_valid("budget_approval", today=today) if validate_budget_evidence(r.get("payload") or {})["valid"]]
    bblock = list(ev["findings"].get("budget") or [])
    if not budget_recs:
        bblock.append("no_valid_budget_approval")
    stage_results["budget_approved"] = _stage("PASS" if not bblock else "BLOCKED", bblock, deps_ok, {"valid_budget_evidences": len(budget_recs)})
    deps_ok = deps_ok and stage_results["budget_approved"]["status"] == "PASS"

    # 4 onlinegpu verified (identity/provider)
    hw_recs = [r for r in registry.get_valid("hardware_evidence", today=today) if validate_hardware_evidence(r.get("payload") or {}, require_real_measurement=True)["valid"]]
    provider_ok = any(((r.get("payload") or {}).get("provider") in ("OnlineGPU", "onlinegpu")) for r in hw_recs)
    pblock = [] if provider_ok else ["onlinegpu_not_verified"]
    stage_results["onlinegpu_verified"] = _stage("PASS" if provider_ok else "BLOCKED", pblock, deps_ok, {"valid_real_hardware_evidences": len(hw_recs)})
    deps_ok = deps_ok and stage_results["onlinegpu_verified"]["status"] == "PASS"

    # 5 hardware+preflight real
    pf_recs = [r for r in registry.get_valid("preflight_real", today=today) if validate_hardware_evidence(r.get("payload") or {}, require_real_measurement=True)["valid"]]
    hp_block = list(ev["findings"].get("hardware") or []) + list(ev["findings"].get("preflight") or [])
    if not hw_recs:
        hp_block.append("real_hardware_evidence_missing")
    if not pf_recs:
        hp_block.append("real_preflight_evidence_missing")
    stage_results["hardware_preflight_real"] = _stage("PASS" if not hp_block else "BLOCKED", hp_block, deps_ok, {"hardware_valid": len(hw_recs), "preflight_valid": len(pf_recs)})
    deps_ok = deps_ok and stage_results["hardware_preflight_real"]["status"] == "PASS"

    # 6 corpus
    corpus_recs = [r for r in registry.get_valid("corpus_integrity", today=today) if validate_corpus_tokenizer_evidence(r.get("payload") or {}, root=root, evidence_type="corpus_integrity")["valid"]]
    corpus_exec = [r for r in corpus_recs if (r.get("payload") or {}).get("evidence_stage") == "executed_build_verified" and (r.get("payload") or {}).get("corpus_built") is True]
    cblock = [b for b in (ev["findings"].get("corpus_tokenizer") or []) if "tokenizer" not in b]
    if not corpus_exec:
        cblock.append("authorized_validated_corpus_build_missing")
    stage_results["corpus_authorized_validated"] = _stage("PASS" if not cblock else "BLOCKED", cblock, deps_ok, {"valid_corpus_evidences": len(corpus_recs), "executed_verified": len(corpus_exec)})
    deps_ok = deps_ok and stage_results["corpus_authorized_validated"]["status"] == "PASS"

    # 7 tokenizer
    tok_recs = [r for r in registry.get_valid("tokenizer_integrity", today=today) if validate_corpus_tokenizer_evidence(r.get("payload") or {}, root=root, evidence_type="tokenizer_integrity")["valid"]]
    tok_exec = [r for r in tok_recs if (r.get("payload") or {}).get("evidence_stage") == "executed_build_verified" and (r.get("payload") or {}).get("tokenizer_built") is True]
    tblock = [b for b in (ev["findings"].get("corpus_tokenizer") or []) if "corpus" not in b]
    if not tok_exec:
        tblock.append("authorized_validated_tokenizer_build_missing")
    stage_results["tokenizer_authorized_validated"] = _stage("PASS" if not tblock else "BLOCKED", tblock, deps_ok, {"valid_tokenizer_evidences": len(tok_recs), "executed_verified": len(tok_exec)})
    deps_ok = deps_ok and stage_results["tokenizer_authorized_validated"]["status"] == "PASS"

    # 8 canonical config
    cfg = root / CANONICAL_CONFIG
    cfg_ok = cfg.exists() and ev.get("canonical_config_sha256") == context.get("expected_canonical_config_sha256", ev.get("canonical_config_sha256"))
    cfg_block = [] if cfg.exists() else ["canonical_config_missing"]
    stage_results["canonical_config"] = _stage("PASS" if cfg_ok else "BLOCKED", cfg_block, deps_ok, {"config_path": CANONICAL_CONFIG, "sha256": ev.get("canonical_config_sha256")})
    deps_ok = deps_ok and stage_results["canonical_config"]["status"] == "PASS"

    # 9-13 planned only, never auto-activated
    for sid in ["random_initialization", "training_real", "evaluation_authorized", "recovery_consolidation", "publication_independent_approval"]:
        stage_results[sid] = _stage("BLOCKED", ["preparation_only_no_execution"], deps_ok, {"planned": True, "executed": False})
        deps_ok = False  # cannot pass into execution in this phase

    ordered = [{"id": sid, "description": desc, **stage_results[sid]} for sid, desc in STAGES]
    return {
        "format": ORCHESTRATION_FORMAT,
        "generated_at": __import__('datetime').datetime.now(__import__('datetime').timezone.utc).replace(microsecond=0).isoformat(),
        "execution_allowed": False,
        "activates_next_stage_automatically": False,
        "mode": "PLANNING_AND_VALIDATION_ONLY",
        "ordered_stages": ordered,
        "stages": stage_results,
        "phase13_gate_summary": {"all_gates_pass": gates.get("all_gates_pass"), "execution_allowed": gates.get("execution_allowed")},
        "evidence_findings": ev.get("findings"),
        "prohibitions_confirmed": {"training_executed": False, "gpu_used": False, "credits_spent": False, "corpus_built": False, "tokenizer_built": False, "weights_generated": False, "checkpoints_generated": False},
    }


def _safe_date(value: str):
    try:
        return date.fromisoformat(value[:10])
    except Exception:
        return None
