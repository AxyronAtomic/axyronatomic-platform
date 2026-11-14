"""Phase 15/16: training orchestration planner/validator (PREPARATION ONLY, NO EXECUTION)."""
from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Any

from .execution_gate import MIN_TRAINING_DATE
from .phase13_launch_protocol import CANONICAL_CONFIG, _sha256_file, evaluate_launch_gates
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

EXPECTED_PROVIDER = "OnlineGPU"
ALLOWED_PROVIDERS = {"OnlineGPU", "onlinegpu"}


def _stage(status: str, blockers: list[str] | None = None, deps_ok: bool = True, details: dict[str, Any] | None = None):
    blockers = sorted(set(blockers or []))
    if not deps_ok:
        blockers = sorted(set(blockers + ["dependencies_not_satisfied"]))
    if blockers or status != "PASS":
        status = "BLOCKED"
    return {"status": status, "blockers": blockers, "details": details or {}, "execution_allowed": False}


def _safe_date(value: str):
    try:
        return date.fromisoformat(value[:10])
    except Exception:
        return None


def plan_training_orchestration(root: str | Path = ".", *, today: date | None = None, context: dict[str, Any] | None = None, registry: EvidenceRegistry | None = None) -> dict[str, Any]:
    root = Path(root)
    today = today or date.today()
    context = context or {}
    registry = registry or (context.get("evidence_registry") if isinstance(context.get("evidence_registry"), EvidenceRegistry) else EvidenceRegistry.from_dict(context.get("evidence_registry") or {}, root=root) if isinstance(context.get("evidence_registry"), dict) else EvidenceRegistry(root))

    gates = evaluate_launch_gates(root, context={"evidence_registry": registry, **{k: v for k, v in context.items() if k != "evidence_registry"}, "today": today})
    ev = evaluate_evidence_for_phase13(registry, today=today)

    stage_results = {}
    deps_ok = True

    target = context.get("target_launch_date")
    target_ok = isinstance(target, str) and _safe_date(target) is not None and _safe_date(target) >= MIN_TRAINING_DATE and today >= MIN_TRAINING_DATE
    b = [] if target_ok else ["date_before_2026_12_01_or_unverified"]
    stage_results["date_allowed"] = _stage("PASS" if target_ok else "BLOCKED", b, deps_ok, {"today": today.isoformat(), "target_launch_date": target, "min_date": MIN_TRAINING_DATE.isoformat()})
    deps_ok = deps_ok and stage_results["date_allowed"]["status"] == "PASS"

    # 2 authorizations (per op/scope/vigencia/revoc; generic+specific)
    owner_recs = [r for r in registry.get_valid("owner_authorization", today=today) if validate_owner_authorization_evidence(r.get("payload") or {}, r.get("provenance"))["valid"]]
    req_ops = {"training_execution", "gpu_acquisition_use", "source_incorporation_corpus_build", "tokenizer_build"}
    present_ops = { (r.get("payload") or {}).get("authorized_operation") or r.get("operation") for r in owner_recs }
    auth_blockers = list(ev["findings"].get("authorizations") or [])
    missing = sorted([o for o in req_ops if o not in present_ops])
    if missing:
        auth_blockers.extend([f"missing_independent_authorization:{o}" for o in missing])
    stage_results["authorizations_independent"] = _stage("PASS" if not auth_blockers else "BLOCKED", auth_blockers, deps_ok, {"valid_owner_authorizations": len(owner_recs), "operations_present": sorted([o for o in present_ops if o])})
    deps_ok = deps_ok and stage_results["authorizations_independent"]["status"] == "PASS"

    # 3 budget corresponds to operation/provider allowed
    budget_recs = [r for r in registry.get_valid("budget_approval", today=today) if validate_budget_evidence(r.get("payload") or {})["valid"]]
    bblock = list(ev["findings"].get("budget") or [])
    if not budget_recs:
        bblock.append("no_valid_budget_approval")
    for r in budget_recs:
        p = r.get("payload") or {}
        prov = p.get("provider") or p.get("gpu_provider")
        if prov is not None and prov not in ALLOWED_PROVIDERS:
            bblock.append("budget_provider_not_allowed")
        bop = p.get("operation")
        if bop is not None and bop not in ("gpu_acquisition_use", "training_execution", "budget"):
            bblock.append("budget_operation_mismatch")
    stage_results["budget_approved"] = _stage("PASS" if not bblock else "BLOCKED", bblock, deps_ok, {"valid_budget_evidences": len(budget_recs)})
    deps_ok = deps_ok and stage_results["budget_approved"]["status"] == "PASS"

    # 4/5 hardware+preflight real, OnlineGPU, same operational evidence context
    hw_recs = [r for r in registry.get_valid("hardware_evidence", today=today) if validate_hardware_evidence(r.get("payload") or {}, require_real_measurement=True)["valid"]]
    pf_recs = [r for r in registry.get_valid("preflight_real", today=today) if validate_hardware_evidence(r.get("payload") or {}, require_real_measurement=True)["valid"]]
    hp_block = list(ev["findings"].get("hardware") or []) + list(ev["findings"].get("preflight") or [])
    if not hw_recs:
        hp_block.append("real_hardware_evidence_missing")
    if not pf_recs:
        hp_block.append("real_preflight_evidence_missing")
    # same context: match by instance_reference/operation_context when present
    def _ctx(r):
        p = r.get("payload") or {}
        return (p.get("instance_reference"), p.get("operation_context"), p.get("gpu_model_exact"))
    hw_ctx = {_ctx(r) for r in hw_recs}
    pf_ctx = {_ctx(r) for r in pf_recs}
    if hw_recs and pf_recs and hw_ctx.isdisjoint(pf_ctx):
        hp_block.append("hardware_preflight_context_mismatch")
    provider_ok = any(((r.get("payload") or {}).get("provider") in ALLOWED_PROVIDERS) for r in hw_recs) and any(((r.get("payload") or {}).get("provider") in ALLOWED_PROVIDERS) for r in pf_recs) if pf_recs else False
    pblock = [] if (provider_ok or not hw_recs) else ["onlinegpu_not_verified"]
    if hw_recs and not provider_ok:
        pblock.append("onlinegpu_not_verified")
    stage_results["onlinegpu_verified"] = _stage("PASS" if (hw_recs and pf_recs and provider_ok and not [b for b in pblock if b]) else "BLOCKED", pblock + ([] if provider_ok else []), deps_ok, {"valid_real_hardware_evidences": len(hw_recs)})
    stage_results["hardware_preflight_real"] = _stage("PASS" if not hp_block else "BLOCKED", hp_block, deps_ok and stage_results["onlinegpu_verified"]["status"] == "PASS", {"hardware_valid": len(hw_recs), "preflight_valid": len(pf_recs)})
    deps_ok = deps_ok and stage_results["onlinegpu_verified"]["status"] == "PASS" and stage_results["hardware_preflight_real"]["status"] == "PASS"

    # 6/7 corpus & tokenizer: independent auths + verifiable hashes/provenance in executed evidence
    corpus_recs = [r for r in registry.get_valid("corpus_integrity", today=today) if validate_corpus_tokenizer_evidence(r.get("payload") or {}, root=root, evidence_type="corpus_integrity")["valid"]]
    corpus_exec = [r for r in corpus_recs if (r.get("payload") or {}).get("evidence_stage") == "executed_build_verified" and (r.get("payload") or {}).get("corpus_built") is True]
    cblock = [b for b in (ev["findings"].get("corpus_tokenizer") or []) if "tokenizer" not in b]
    if not corpus_exec:
        cblock.append("authorized_validated_corpus_build_missing")
    stage_results["corpus_authorized_validated"] = _stage("PASS" if not cblock else "BLOCKED", cblock, deps_ok, {"valid_corpus_evidences": len(corpus_recs), "executed_verified": len(corpus_exec)})
    deps_ok = deps_ok and stage_results["corpus_authorized_validated"]["status"] == "PASS"

    tok_recs = [r for r in registry.get_valid("tokenizer_integrity", today=today) if validate_corpus_tokenizer_evidence(r.get("payload") or {}, root=root, evidence_type="tokenizer_integrity")["valid"]]
    tok_exec = [r for r in tok_recs if (r.get("payload") or {}).get("evidence_stage") == "executed_build_verified" and (r.get("payload") or {}).get("tokenizer_built") is True]
    tblock = [b for b in (ev["findings"].get("corpus_tokenizer") or []) if "corpus" not in b]
    if not tok_exec:
        tblock.append("authorized_validated_tokenizer_build_missing")
    stage_results["tokenizer_authorized_validated"] = _stage("PASS" if not tblock else "BLOCKED", tblock, deps_ok, {"valid_tokenizer_evidences": len(tok_recs), "executed_verified": len(tok_exec)})
    deps_ok = deps_ok and stage_results["tokenizer_authorized_validated"]["status"] == "PASS"

    # 8 canonical config: compare against expected canonical hash, not only current computed
    cfg = root / CANONICAL_CONFIG
    current_hash = _sha256_file(cfg) if cfg.exists() else None
    expected_hash = context.get("expected_canonical_config_sha256")
    cfg_block = [] if cfg.exists() else ["canonical_config_missing"]
    if expected_hash and current_hash != expected_hash:
        cfg_block.append("canonical_config_hash_mismatch_vs_expected")
    elif expected_hash is None:
        # require explicit expected hash for positive pass; no self-approval
        cfg_block.append("expected_canonical_config_sha256_required")
    stage_results["canonical_config"] = _stage("PASS" if not cfg_block else "BLOCKED", cfg_block, deps_ok, {"config_path": CANONICAL_CONFIG, "current_sha256": current_hash, "expected_sha256": expected_hash})
    deps_ok = deps_ok and stage_results["canonical_config"]["status"] == "PASS"

    # 9-13 planned only, never auto-activated or confusable with execution
    for sid in ["random_initialization", "training_real", "evaluation_authorized", "recovery_consolidation", "publication_independent_approval"]:
        stage_results[sid] = _stage("BLOCKED", ["preparation_only_no_execution"], deps_ok, {"planned": True, "executed": False, "real_operation_started": False})
        deps_ok = False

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
