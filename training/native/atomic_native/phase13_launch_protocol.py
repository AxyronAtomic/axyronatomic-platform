"""Phase 13: launch protocol and prelaunch gates for first real training (PREPARATION ONLY).

Fail-closed validation/orchestration of prelaunch conditions. This module MUST NOT
acquire/incorporate/build corpus/build tokenizer/train/evaluate final test/rent
GPU/spend credits/generate weights or checkpoints/publish. It never grants
permissions by default and keeps execution_allowed false unless every required,
explicit, non-revoked authorization and every gate is independently verified.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .execution_gate import MIN_TRAINING_DATE
from .phase11_pipeline_preparation import (
    AUTHORIZED_SOURCES,
    CANONICAL_CONFIG,
    build_preparation_report,
)

try:  # optional integration; phase13 gates must remain functional without phase14
    from .phase14_evidence_registry import EvidenceRegistry, evaluate_evidence_for_phase13
except Exception:  # pragma: no cover
    EvidenceRegistry = None  # type: ignore
    evaluate_evidence_for_phase13 = None  # type: ignore

FORMAT_GATES = "axyron-phase13-launch-gates-v1"
FORMAT_PROTOCOL = "axyron-phase13-launch-protocol-v1"
FORMAT_AUDIT = "axyron-phase13-audit-event-v1"

OPERATIONS = ("acquisition", "incorporation", "corpus", "tokenizer", "training", "publication")
GSM8K_TEST_PATH = "data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl"
GSM8K_TEST_SHA256 = AUTHORIZED_SOURCES["openai-gsm8k"]["files"][1]["sha256"]
GSM8K_TEST_RECORDS = 1319
HF_DESTINATION = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE"

GATE_ORDER = [
    ("date_verification", "No antes del 1 de diciembre de 2026"),
    ("owner_execution_authorization", "Autorización expresa del propietario para ejecutar"),
    ("independent_acquisition_incorporation_authorization", "Verificación independiente de autorización de adquisición/incorporación"),
    ("budget_approved", "Verificación de presupuesto aprobado"),
    ("hardware_onlinegpu_verified", "Verificación del hardware OnlineGPU"),
    ("real_preflight", "Preflight real de CUDA, BF16, VRAM, RAM y almacenamiento"),
    ("source_snapshots_hashes", "Verificación de snapshots y hashes de las fuentes"),
    ("authorized_corpus_build", "Construcción autorizada del corpus"),
    ("splits_provenance_validation", "Validación de splits y procedencia"),
    ("authorized_tokenizer_build", "Construcción del tokenizer ByteBPE 8192 exclusivamente con train"),
    ("canonical_config_validation", "Validación de configuración canónica"),
    ("final_launch_approval", "Aprobación final del lanzamiento"),
    ("start_first_real_training", "Inicio del primer entrenamiento real"),
]


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _parse_date(value: str | None) -> date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return date.fromisoformat(value.strip()[:10])
    except Exception:
        return None


def _sha256_file(path: Path) -> str | None:
    if not path.exists() or not path.is_file():
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def audit_event(action: str, gate: str | None, status: str, details: dict[str, Any] | None = None) -> dict[str, Any]:
    return {
        "format": FORMAT_AUDIT,
        "timestamp": _now_iso(),
        "action": action,
        "gate": gate,
        "status": status,
        "details": details or {},
    }


def validate_operation_authorization(auth: Any, operation: str, *, today: date | None = None) -> dict[str, Any]:
    """Validate one explicit, non-inherited, revocable operation authorization.

    Expected shape (explicit): {operation, granted: bool, reference, date, scope,
    revoked: bool, revoked_at?, revocable_before_start: bool}
    No defaults enable execution.
    """
    today = today or date.today()
    blockers = []
    if not isinstance(auth, dict):
        return {"operation": operation, "valid": False, "blockers": ["authorization_missing_or_invalid"], "inherited": False}
    if auth.get("operation") != operation:
        blockers.append("operation_mismatch_or_not_explicit")
    if auth.get("granted") is not True:
        blockers.append("explicit_grant_missing")
    ref = auth.get("reference")
    if not isinstance(ref, str) or len(ref.strip()) < 8 or ref.strip().lower() in {"approved", "yes", "true", "pending", "none", "test"}:
        blockers.append("reference_missing_or_generic")
    d = _parse_date(auth.get("date"))
    if d is None:
        blockers.append("date_missing_or_invalid")
    scope = auth.get("scope")
    if not isinstance(scope, str) or len(scope.strip()) < 3:
        blockers.append("scope_missing_or_invalid")
    if "revoked" not in auth or not isinstance(auth.get("revoked"), bool):
        blockers.append("revocation_state_missing_or_invalid")
        revoked = True  # fail-closed
    else:
        revoked = auth.get("revoked") is True
    if revoked:
        blockers.append("authorization_revoked")
    if auth.get("revocable_before_start") is not True:
        blockers.append("revocation_control_missing")
    # prevent inheritance markers
    if auth.get("inherited_from") or auth.get("inherits_from_previous") is True:
        blockers.append("authorization_inheritance_forbidden")
    return {
        "operation": operation,
        "valid": len(blockers) == 0,
        "granted": auth.get("granted") is True and revoked is False,
        "revoked": revoked,
        "reference": ref,
        "date": auth.get("date"),
        "scope": scope,
        "blockers": blockers,
        "inherited": False,
    }


def check_gsm8k_test_isolation(inputs: dict[str, Any] | None = None) -> dict[str, Any]:
    """Fail if GSM8K test (1319) appears in any training/tokenizer/vocab/hparam/checkpoint-selection path."""
    inputs = inputs or {}
    forbidden_uses = ["training", "tokenizer", "vocab_selection", "hyperparameters", "preparation_decisions", "checkpoint_selection"]
    violations = []
    # explicit prohibited lists
    for use in forbidden_uses:
        vals = inputs.get(use) or inputs.get(f"{use}_paths") or []
        if isinstance(vals, str):
            vals = [vals]
        for v in vals:
            s = str(v)
            if GSM8K_TEST_PATH in s or "gsm8k_test_eval_candidate.jsonl" in s or s == GSM8K_TEST_SHA256:
                violations.append({"use": use, "value": s, "reason": "gsm8k_test_forbidden"})
    # explicit allow flags must not permit test
    flags = inputs.get("gsm8k_test_permissions") or {}
    if isinstance(flags, dict):
        for k in ["training_allowed", "tokenizer_allowed", "vocab_selection_allowed", "hyperparameter_tuning_allowed", "checkpoint_selection_allowed"]:
            if flags.get(k) is True:
                violations.append({"use": k, "value": True, "reason": "gsm8k_test_must_be_false"})
    # record count misuse
    if inputs.get("gsm8k_test_records_used") not in (None, 0, False):
        violations.append({"use": "records_used", "value": inputs.get("gsm8k_test_records_used"), "reason": "gsm8k_test_records_forbidden"})
    ok = len(violations) == 0
    return {
        "isolated": ok,
        "test_path": GSM8K_TEST_PATH,
        "test_sha256": GSM8K_TEST_SHA256,
        "test_records": GSM8K_TEST_RECORDS,
        "forbidden_uses": forbidden_uses,
        "violations": violations,
        "authorized_use": "evaluation_final_authorized_only",
    }


def _gate(status: str, blockers: list[str] | None = None, evidence: dict[str, Any] | None = None, notes: str = "") -> dict[str, Any]:
    blockers = [b for b in (blockers or []) if b]
    if status == "PASS" and blockers:
        status = "BLOCKED"
    if status not in ("PASS", "BLOCKED", "NOT_VERIFIED", "NOT_EXECUTED"):
        status = "BLOCKED"
    return {"status": status, "blockers": blockers, "evidence": evidence or {}, "notes": notes}


def evaluate_launch_gates(root: str | Path = ".", *, authorizations: dict[str, Any] | None = None,
                          context: dict[str, Any] | None = None) -> dict[str, Any]:
    """Evaluate ordered prelaunch gates. Default: all blocked, execution_allowed=false."""
    root = Path(root)
    authorizations = authorizations or {}
    context = context or {}
    today = context.get("today") or date.today()
    audit = []

    evidence_eval = None
    ev_findings: dict[str, list[str]] = {}
    reg = context.get("evidence_registry")
    if evaluate_evidence_for_phase13 is not None:
        try:
            if reg is not None and EvidenceRegistry is not None and isinstance(reg, EvidenceRegistry):
                evidence_eval = evaluate_evidence_for_phase13(reg, today=today)
            elif isinstance(reg, dict):
                if EvidenceRegistry is not None:
                    evidence_eval = evaluate_evidence_for_phase13(EvidenceRegistry.from_dict(reg, root=root), today=today)
            elif context.get("evidence_findings") is not None:
                evidence_eval = {"execution_allowed": False, "activates_operations": False, "findings": context.get("evidence_findings"), "has_blockers": True}
            if isinstance(evidence_eval, dict):
                ev_findings = evidence_eval.get("findings") or {}
                audit.append(audit_event("evidence_registry_evaluated", None, "BLOCKED" if evidence_eval.get("has_blockers") else "PASS", {"has_blockers": bool(evidence_eval.get("has_blockers"))}))
        except Exception as e:
            ev_findings = {"authorizations": [f"evidence_evaluation_error:{e}"], "budget": [], "hardware": [], "preflight": [], "corpus_tokenizer": [], "gsm8k": [], "hashes": []}
            audit.append(audit_event("evidence_registry_evaluated", None, "BLOCKED", {"error": str(e)}))

    # Gate 1: date
    target_date = _parse_date(context.get("target_launch_date") or context.get("current_date"))
    # by default use today check context; passing requires explicit target >= min and not before
    date_ok = target_date is not None and target_date >= MIN_TRAINING_DATE and today >= MIN_TRAINING_DATE and target_date >= today
    g1 = _gate("PASS" if date_ok else "BLOCKED",
               [] if date_ok else ["date_before_2026_12_01_or_unverified"],
               {"min_date": MIN_TRAINING_DATE.isoformat(), "today": today.isoformat(), "target_launch_date": context.get("target_launch_date")},
               "Date gate requires explicit verified target date on/after 2026-12-01 and current date/window open.")

    # Gate 2: owner execution authorization (explicit)
    exec_auth = validate_operation_authorization(authorizations.get("training_execution") or authorizations.get("execution"), "training", today=today)
    # also require generic owner execution decision flag explicit
    owner_exec = context.get("owner_execution_authorization_explicit") is True
    g2_blockers = list(exec_auth["blockers"])
    if not owner_exec:
        g2_blockers.append("owner_execution_authorization_not_explicit")
    g2_blockers.extend(ev_findings.get("authorizations") or [])
    g2 = _gate("PASS" if exec_auth["valid"] and owner_exec and not (ev_findings.get("authorizations") or []) else "BLOCKED", g2_blockers, {"authorization": exec_auth, "evidence_findings": ev_findings.get("authorizations") or []})

    # Gate 3: independent acquisition/incorporation authorization
    acq_auth = validate_operation_authorization(authorizations.get("acquisition"), "acquisition", today=today)
    inc_auth = validate_operation_authorization(authorizations.get("incorporation"), "incorporation", today=today)
    # verify incorporation state evidence (phase 10 applied for cisa/gsm8k) as baseline fact, but still require explicit execution-op auth
    p11 = build_preparation_report(root)
    inc_evidence_ok = p11.get("authorization_verification", {}).get("no_unauthorized_incorporation") is True
    g3_blockers = list(acq_auth["blockers"]) + list(inc_auth["blockers"])
    if not inc_evidence_ok:
        g3_blockers.append("independent_incorporation_state_evidence_missing_or_invalid")
    g3_blockers.extend(ev_findings.get("authorizations") or [])
    g3 = _gate("PASS" if acq_auth["valid"] and inc_auth["valid"] and inc_evidence_ok and not (ev_findings.get("authorizations") or []) else "BLOCKED", g3_blockers,
               {"acquisition": acq_auth, "incorporation": inc_auth, "incorporation_state_evidence": p11.get("authorization_verification"), "evidence_findings": ev_findings.get("authorizations") or []})

    # Gate 4: budget approved
    budget = context.get("budget") or {}
    budget_ok = (budget.get("approved") is True and isinstance(budget.get("amount_usd"), (int, float))
                 and not isinstance(budget.get("amount_usd"), bool) and budget.get("amount_usd") > 0
                 and isinstance(budget.get("reference"), str) and len(budget["reference"].strip()) >= 4
                 and budget.get("revoked") is not True)
    g4_blockers = [] if budget_ok else ["budget_not_approved_or_unverified"]
    g4_blockers.extend(ev_findings.get("budget") or [])
    g4 = _gate("PASS" if budget_ok and not (ev_findings.get("budget") or []) else "BLOCKED", g4_blockers, {"budget": budget, "evidence_findings": ev_findings.get("budget") or []})

    # Gate 5: hardware OnlineGPU verified (real)
    hw = context.get("hardware_verification") or {}
    hw_ok = (hw.get("provider") == "onlinegpu" and hw.get("verified") is True and hw.get("is_simulated") is False
             and hw.get("instance_reference") and hw.get("revoked") is not True)
    g5_blockers = [] if hw_ok else ["hardware_onlinegpu_not_verified_real"]
    g5_blockers.extend(ev_findings.get("hardware") or [])
    g5 = _gate("PASS" if hw_ok and not (ev_findings.get("hardware") or []) else "BLOCKED", g5_blockers, {"hardware": hw, "evidence_findings": ev_findings.get("hardware") or []})

    # Gate 6: real preflight CUDA/BF16/VRAM/RAM/storage
    pf = context.get("preflight") or {}
    pf_fields = ["cuda", "bf16", "vram", "ram", "storage"]
    pf_ok = (pf.get("real_measurement") is True and pf.get("is_simulated") is False
             and all(pf.get(f) is True for f in pf_fields))
    g6_blockers = [] if pf_ok else ["real_preflight_not_verified"]
    g6_blockers.extend(ev_findings.get("preflight") or [])
    g6 = _gate("PASS" if pf_ok and not (ev_findings.get("preflight") or []) else "BLOCKED", g6_blockers, {"preflight": pf, "required": pf_fields, "evidence_findings": ev_findings.get("preflight") or []})

    # Gate 7: snapshots and hashes
    files_ok = all(v.get("all_present") and v.get("all_hashes_match") for v in p11.get("file_verification", {}).values())
    g7_blockers = [] if files_ok else ["source_snapshot_hash_mismatch_or_missing"]
    g7_blockers.extend(ev_findings.get("hashes") or [])
    g7 = _gate("PASS" if files_ok and not (ev_findings.get("hashes") or []) else "BLOCKED", g7_blockers, {"file_verification": p11.get("file_verification"), "evidence_findings": ev_findings.get("hashes") or []})

    # Gate 8: authorized corpus build (must be explicitly authorized and completed+verified in future; now not executed)
    corpus_auth = validate_operation_authorization(authorizations.get("corpus"), "corpus", today=today)
    corpus_done = context.get("corpus_build") or {}
    corpus_ok = (corpus_auth["valid"] and corpus_done.get("completed") is True and corpus_done.get("verified") is True
                 and corpus_done.get("manifest_path") and corpus_done.get("manifest_sha256"))
    g8 = _gate("PASS" if corpus_ok else "BLOCKED",
               list(corpus_auth["blockers"]) + ([] if corpus_done.get("completed") else ["corpus_not_built_or_not_verified"]),
               {"authorization": corpus_auth, "corpus_build": corpus_done})

    # Gate 9: splits/provenance validation
    splits = context.get("splits_validation") or {}
    gsm_iso = check_gsm8k_test_isolation(context.get("isolation_inputs") or {})
    ev_gsm = ev_findings.get("gsm8k") or []
    ev_ct = ev_findings.get("corpus_tokenizer") or []
    splits_ok = (splits.get("validated") is True and splits.get("no_cross_split_overlap") is True
                 and splits.get("provenance_preserved") is True and gsm_iso["isolated"] is True and not ev_gsm)
    g9_blockers = [] if splits_ok else ["splits_or_provenance_not_validated"]
    if not gsm_iso["isolated"] or ev_gsm:
        g9_blockers.append("gsm8k_test_isolation_violation")
    g9_blockers.extend([b for b in ev_ct if "corpus" in b or "gsm8k" in b])
    g9 = _gate("PASS" if splits_ok and not [b for b in ev_ct if "corpus" in b] else "BLOCKED", g9_blockers, {"splits_validation": splits, "gsm8k_isolation": gsm_iso, "evidence_findings": ev_ct + ev_gsm})

    # Gate 10: authorized tokenizer build (ByteBPE 8192 train-only)
    tok_auth = validate_operation_authorization(authorizations.get("tokenizer"), "tokenizer", today=today)
    tok_done = context.get("tokenizer_build") or {}
    tok_ok = (tok_auth["valid"] and tok_done.get("completed") is True and tok_done.get("verified") is True
              and tok_done.get("algorithm") == "ByteBPE" and tok_done.get("vocab_size") == 8192
              and tok_done.get("train_only") is True and tok_done.get("gsm8k_test_excluded") is True
              and tok_done.get("sha256") and gsm_iso["isolated"] is True and not ev_gsm)
    g10_blockers = list(tok_auth["blockers"]) + ([] if tok_done.get("completed") else ["tokenizer_not_built_or_not_verified"])
    if not gsm_iso["isolated"] or ev_gsm:
        g10_blockers.append("gsm8k_test_isolation_violation")
    g10_blockers.extend([b for b in ev_ct if "tokenizer" in b or "gsm8k" in b])
    g10 = _gate("PASS" if tok_ok and not [b for b in ev_ct if "tokenizer" in b] else "BLOCKED", g10_blockers, {"authorization": tok_auth, "tokenizer_build": tok_done, "gsm8k_isolation": gsm_iso, "evidence_findings": ev_ct + ev_gsm})

    # Gate 11: canonical config validation
    cfg_path = root / CANONICAL_CONFIG
    cfg_ok = cfg_path.exists()
    cfg_hash = _sha256_file(cfg_path) if cfg_ok else None
    expected_hash = context.get("expected_canonical_config_sha256")
    if expected_hash and cfg_hash != expected_hash:
        cfg_ok = False
    if cfg_ok:
        try:
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            arch = ((cfg.get("architecture") or {}).get("config") or {})
            cfg_ok = (cfg.get("architecture", {}).get("preset_reference") == "first_training_moe"
                      and arch.get("n_layers") == 12 and arch.get("d_model") == 512 and arch.get("n_heads") == 8
                      and arch.get("n_kv_heads") == 4 and arch.get("d_ff") == 1024 and arch.get("vocab_size") == 8192
                      and arch.get("context_length") == 512 and arch.get("n_routed_experts") == 4
                      and arch.get("n_shared_experts") == 1 and arch.get("n_activated_experts") == 2
                      and (cfg.get("training") or {}).get("precision") == "bf16")
        except Exception:
            cfg_ok = False
    g11 = _gate("PASS" if cfg_ok else "BLOCKED", [] if cfg_ok else ["canonical_config_invalid_or_modified"], {"config_path": CANONICAL_CONFIG, "sha256": cfg_hash})

    # Gate 12: final launch approval
    final_auth = validate_operation_authorization(authorizations.get("final_launch_approval"), "training", today=today)
    final_flag = context.get("final_launch_approval_explicit") is True
    g12_blockers = list(final_auth["blockers"])
    if not final_flag:
        g12_blockers.append("final_launch_approval_not_explicit")
    prior_ids = [gid for gid, _ in GATE_ORDER[:11]]
    # evaluated below after assembly
    g12 = _gate("BLOCKED", g12_blockers, {"authorization": final_auth})  # status finalized later

    # Gate 13: start first real training (never auto-start)
    g13 = _gate("BLOCKED", ["training_start_not_authorized_and_not_executed"],
                {"execution_state": "NOT_STARTED", "weights_generated": False, "checkpoints_generated": False},
                "Prepared only. Requires all prior gates PASS and separate explicit start authorization; no execution in this phase.")

    gates = {}
    for (gid, desc), g in zip(GATE_ORDER, [g1,g2,g3,g4,g5,g6,g7,g8,g9,g10,g11,g12,g13]):
        gates[gid] = {"description": desc, **g}
        audit.append(audit_event("gate_evaluated", gid, g["status"], {"blockers": g["blockers"]}))

    # finalize gate 12/13 dependency
    prior_pass = all(gates[gid]["status"] == "PASS" for gid, _ in GATE_ORDER[:11])
    if prior_pass and final_auth["valid"] and final_flag:
        gates["final_launch_approval"]["status"] = "PASS"
        gates["final_launch_approval"]["blockers"] = []
    else:
        if not prior_pass:
            gates["final_launch_approval"]["blockers"] = sorted(set(gates["final_launch_approval"]["blockers"] + ["prior_gates_not_all_pass"]))
        gates["final_launch_approval"]["status"] = "BLOCKED"
    # gate 13 remains blocked unless explicit start and all pass (and still no execution performed by module)
    start_auth = authorizations.get("training_start") or {}
    start_ok = (all(gates[gid]["status"] == "PASS" for gid, _ in GATE_ORDER[:12])
                and start_auth.get("granted") is True and start_auth.get("revoked") is not True
                and context.get("execute_training_now") is True)
    # even if conditions hypothetically met, this preparation module must not execute/start
    if start_ok:
        gates["start_first_real_training"]["status"] = "BLOCKED"
        gates["start_first_real_training"]["blockers"] = ["execution_not_performed_in_phase13_preparation"]
        gates["start_first_real_training"]["notes"] = "All declared conditions satisfied in input, but Phase 13 performs no execution/training."
    else:
        gates["start_first_real_training"]["status"] = "BLOCKED"

    # revocation propagation
    revoked_ops = [op for op, v in authorizations.items() if isinstance(v, dict) and v.get("revoked") is True]
    if revoked_ops:
        audit.append(audit_event("revocation_detected", None, "BLOCKED", {"operations": revoked_ops}))

    all_pass = all(gates[gid]["status"] == "PASS" for gid, _ in GATE_ORDER)
    execution_allowed = False  # hard invariant for this phase and until all verified + executed under separate control; never true here
    report = {
        "format": FORMAT_GATES,
        "generated_at": _now_iso(),
        "phase": 13,
        "mode": "PREPARATION_ONLY_NO_EXECUTION",
        "execution_allowed": execution_allowed,
        "all_gates_pass": all_pass,
        "ordered_gates": [{"id": gid, **gates[gid]} for gid, _ in GATE_ORDER],
        "gates": gates,
        "authorizations_summary": {op: validate_operation_authorization(authorizations.get(op), op, today=today) for op in authorizations.keys()},
        "gsm8k_test_isolation": check_gsm8k_test_isolation(context.get("isolation_inputs") or {}),
        "evidence_evaluation": evidence_eval,
        "prohibitions": {
            "acquisition_executed": False, "incorporation_executed": False, "corpus_built": False,
            "tokenizer_built": False, "training_executed": False, "final_test_evaluated": False,
            "weights_generated": False, "checkpoints_generated": False, "gpu_rented": False,
            "credits_spent": False, "published_huggingface": False,
        },
        "audit": audit,
        "notes": [
            "No authorization inherited across operations; each requires explicit grant/reference/date/scope.",
            "Authorizations are revocable before start; revocation blocks gates.",
            "execution_allowed remains false until every required authorization/gate is independently verified and execution is explicitly authorized/controlled outside this preparation phase.",
            "Optional evidence registry integration is fail-closed and never activates operations; it may add blockers only.",
        ],
    }
    return report


def authorization_matrix() -> dict[str, Any]:
    return {
        "format": "axyron-phase13-authorization-matrix-v1",
        "generated_at": _now_iso(),
        "execution_allowed_default": False,
        "principles": {
            "explicit_owner_decision_required": True,
            "no_inheritance_between_operations": True,
            "no_default_permissions": True,
            "revocable_before_start": True,
            "audited_transitions": True,
            "separate_publication_authorization": True,
        },
        "operations": {
            "acquisition": {"requires": ["explicit_owner_grant","reference","date","scope","non_revoked","independent_verification"], "inherits_to": [], "status_default": "BLOCKED"},
            "incorporation": {"requires": ["explicit_owner_grant","reference","date","scope","non_revoked","independent_of_acquisition"], "inherits_to": [], "status_default": "BLOCKED"},
            "corpus": {"requires": ["explicit_owner_grant","reference","date","scope","non_revoked","prior_incorporation_verified","no_execution_without_auth"], "inherits_to": [], "status_default": "BLOCKED"},
            "tokenizer": {"requires": ["explicit_owner_grant","reference","date","scope","non_revoked","authorized_train_corpus_only","gsm8k_test_excluded"], "inherits_to": [], "status_default": "BLOCKED"},
            "training": {"requires": ["explicit_owner_grant","reference","date>=2026-12-01","scope","non_revoked","all_prelaunch_gates_pass","budget_hardware_preflight_verified","separate_from_prior_ops"], "inherits_to": [], "status_default": "BLOCKED"},
            "publication": {"requires": ["separate_explicit_owner_grant","privacy_integrity_license_checks","destination_repo_verification","weights_authorized"], "destination": HF_DESTINATION, "inherits_to": [], "status_default": "BLOCKED"},
        },
        "sources": {
            "cisa-kev": {"incorporation_state": "AUTHORIZED_INCORPORATION_APPLIED_PHASE10", "execution_rights": "REQUIRES_SEPARATE_EXPLICIT_EXECUTION_AUTHORIZATIONS"},
            "openai-gsm8k": {"incorporation_state": "AUTHORIZED_INCORPORATION_APPLIED_PHASE10", "execution_rights": "REQUIRES_SEPARATE_EXPLICIT_EXECUTION_AUTHORIZATIONS", "test_split": "1319_eval_only_never_train_tokenizer_vocab_hparams_checkpoint_selection"},
            "others": "NOT_AUTHORIZED_FOR_INCORPORATION",
        },
    }


def protocol_document_data(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    p11 = build_preparation_report(root)
    return {
        "format": FORMAT_PROTOCOL,
        "generated_at": _now_iso(),
        "phase": 13,
        "objective": "Definitive prelaunch protocol for first real training from random init (CISA KEV + GSM8K authorized scopes only), preparation only.",
        "starting_state_refs": {
            "phase10": "data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json",
            "phase11": "data/domain/reviews/phase11/PHASE11_PIPELINE_PREPARATION_REPORT.json",
            "phase12": "docs/model-native/phase12/PHASE12_READINESS_REPORT.json",
            "canonical_config": CANONICAL_CONFIG,
            "notebook": "notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb",
            "source_authorization": "data/domain/reviews/owner_decisions/source_authorization_status.json",
        },
        "phase11_preparation_checks_pass": p11.get("preparation_checks_pass"),
        "gate_order": [{"id": gid, "description": desc} for gid, desc in GATE_ORDER],
        "first_real_training_procedure_prepared": {
            "init": "random_from_scratch",
            "architecture": "canonical_intact_first_training_moe",
            "precision": "bf16_mandatory",
            "moe": "optimized_balanced_supervision_prepared",
            "metrics_logging": True, "gradient_checkpointing": True, "safe_recovery": True,
            "checkpoints": "production_only_future_authorized", "evaluation": "independent_authorized", "integrity_provenance": True,
            "forbidden": ["external_weights", "qwen", "lora", "distillation", "third_party_models", "preliminary_training_runs"],
            "executed": False,
        },
        "publication_prepared": {
            "destination": HF_DESTINATION, "weights_published": False, "data_published": False,
            "requires_independent_authorization": True, "checks": ["privacy", "integrity", "license"],
        },
        "execution_allowed": False,
    }


def build_artifacts(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    gates = evaluate_launch_gates(root)
    matrix = authorization_matrix()
    proto = protocol_document_data(root)
    out_gates = root / "docs/model-native/phase13/PHASE13_LAUNCH_GATES.json"
    out_matrix = root / "docs/model-native/phase13/PHASE13_AUTHORIZATION_MATRIX.md"
    out_proto = root / "docs/model-native/phase13/PHASE13_LAUNCH_PROTOCOL.md"
    out_gates.parent.mkdir(parents=True, exist_ok=True)
    out_gates.write_text(json.dumps(gates, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    # matrix md
    matrix_md = [
        "# FASE 13 — Matriz de autorizaciones (preparación, sin concesiones automáticas)",
        "", f"Generado: {matrix['generated_at']}", f"- `execution_allowed_default`: **{str(matrix['execution_allowed_default']).lower()}**",
        "- Sin herencia entre operaciones; cada autorización requiere decisión expresa del propietario, fecha, alcance, operación, referencia y revocabilidad antes del inicio; revocación auditada.",
        "", "## Operaciones", "| Operación | Estado por defecto | Requisitos | Hereda a |", "|---|---|---|---|",
    ]
    for op, info in matrix["operations"].items():
        req = ", ".join(info["requires"])
        inherits = ", ".join(info.get("inherits_to") or []) or "(ninguna)"
        extra = f" destino={info['destination']}" if op == "publication" else ""
        matrix_md.append(f"| {op} | {info['status_default']} | {req}{extra} | {inherits} |")
    matrix_md += ["", "## Fuentes", f"- CISA KEV: {matrix['sources']['cisa-kev']['incorporation_state']} / {matrix['sources']['cisa-kev']['execution_rights']}",
                  f"- OpenAI GSM8K: {matrix['sources']['openai-gsm8k']['incorporation_state']} / {matrix['sources']['openai-gsm8k']['execution_rights']} (test: {matrix['sources']['openai-gsm8k']['test_split']})",
                  f"- Otras: {matrix['sources']['others']}", "", "## Publicación futura (no ejecutada)", f"- Destino exclusivo existente: `{HF_DESTINATION}`. Requiere autorización independiente y comprobaciones de privacidad, integridad y licencia. Sin pesos/datos publicados en esta fase."]
    out_matrix.write_text("\n".join(matrix_md) + "\n", encoding="utf-8")
    # protocol md
    lines = [
        "# FASE 13 — Protocolo de lanzamiento del primer entrenamiento real (preparación)",
        "", f"Generado: {proto['generated_at']}", "**Modo:** PREPARACIÓN ÚNICAMENTE — SIN EJECUCIÓN (`execution_allowed=false`). Sin entrenamiento, sin operaciones pagadas, sin corpus/tokenizer/descargas, sin pesos/checkpoints, sin publicación.",
        "", "## 1. Estado de partida (reutilizado)",
    ]
    for k, v in proto["starting_state_refs"].items():
        lines.append(f"- {k}: `{v}`")
    lines += [f"- Verificación preparación Fase 11: `{proto['phase11_preparation_checks_pass']}` (evidencias reutilizadas, sin repetir auditorías completas).",
              "", "## 2. Gates ordenados de prelaunch (fail-closed)"]
    for i, g in enumerate(proto["gate_order"], 1):
        lines.append(f"{i}. **{g['id']}** — {g['description']}.")
    lines += ["", "Cada gate falla cerrado; ninguna fase posterior comienza si falta una condición. `execution_allowed` permanece `false` hasta verificaciones/autorizaciones independientes completas.",
              "", "## 3. Autorización y control (explícito, sin herencia)",
              "- Decisión expresa del propietario por operación (adquisición, incorporación, corpus, tokenizer, entrenamiento; publicación independiente) con fecha, alcance, operación y referencia.",
              "- Ninguna autorización se hereda automáticamente; sin valores por defecto habilitantes. Revocable antes del inicio; auditoría de transiciones (`PHASE13_LAUNCH_GATES.json`).",
              "", "## 4. Aislamiento GSM8K test (1319)",
              f"- `{GSM8K_TEST_PATH}` (sha256 `{GSM8K_TEST_SHA256}`, 1319 registros) reservado **exclusivamente** para evaluación final autorizada. Prohibido en entrenamiento, tokenizer, selección de vocabulario, hiperparámetros, decisiones de preparación y selección de checkpoints (verificaciones fail-closed).",
              "", "## 5. Procedimiento de primer entrenamiento real (preparado, no ejecutado)",
              "- Inicialización aleatoria desde cero, arquitectura canónica intacta (`configs/training_axyron_first_real_training_v1.json`), BF16 obligatorio, optimización/supervisión MoE, métricas, gradient checkpointing, recuperación segura, checkpoints de producción únicamente, evaluación independiente, integridad/procedencia. Sin pesos externos/Qwen/LoRA/destilación/terceros; sin entrenamientos preliminares.",
              "", "## 6. Publicación futura (no ejecutada)",
              f"- Destino exclusivo: `{HF_DESTINATION}`. Sin pesos/datos publicados. Requiere autorización independiente y comprobaciones de privacidad, integridad y licencia.",
              "", "## 7. Restricciones vigentes",
              "- `execution_allowed=false`. No descarga/incorporación/corpus/tokenizer/GPU/créditos/entrenamiento/pesos/checkpoints/publicación/despliegue. Sin cambios en `packages/aee/src/`, config canónica ni alcances F8–11. Fecha mínima 2026-12-01 para entrenamiento, sujeto a autorización expresa."]
    out_proto.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {"gates": str(out_gates), "matrix": str(out_matrix), "protocol": str(out_proto), "execution_allowed": False, "all_gates_pass": gates["all_gates_pass"]}


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-phase13-launch")
    p.add_argument("--root", default=".")
    p.add_argument("--write", action="store_true")
    args = p.parse_args(argv)
    if args.write:
        out = build_artifacts(args.root)
        print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    out = evaluate_launch_gates(args.root)
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
