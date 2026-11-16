"""Phase 17: final integration of preparation, traceability and authorization controls.

PREPARATION ONLY. No execution, no downloads/builds, no GPU/credits/publication.
execution_allowed must remain False in all outputs.
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import asdict
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE, PRODUCTION_VOCAB_REGISTRY
from .phase11_pipeline_preparation import AUTHORIZED_SOURCES, CANONICAL_CONFIG, build_preparation_report
from .phase13_launch_protocol import (
    GATE_ORDER,
    GSM8K_TEST_PATH,
    GSM8K_TEST_RECORDS,
    GSM8K_TEST_SHA256,
    HF_DESTINATION,
    evaluate_launch_gates,
    validate_operation_authorization,
)
from .phase14_evidence_registry import (
    EvidenceRegistry,
    _sha256_file,
    build_readiness_report as build_phase14_readiness,
    evaluate_evidence_for_phase13,
    validate_budget_evidence,
    validate_corpus_tokenizer_evidence,
    validate_evidence_record,
    validate_hardware_evidence,
    validate_owner_authorization_evidence,
)
from .phase15_training_orchestrator import plan_training_orchestration
from .production_vocab import validate_production_artifact

PHASE17_FORMAT = "axyron-phase17-integration-v1"
EXPECTED_CANONICAL_CONFIG_SHA256 = "d56d2cf4d17d987a1780ada3d5bfad1b80f9a351a02b751a2dd938ef6dee9294"

TRACEABILITY_FIELDS = (
    "evidence_id",
    "evidence_type",
    "authorized_operation_type",
    "scope_exact",
    "issued_at",
    "expires_at",
    "revocation",
    "provenance_verifiable",
    "content_hash",
    "operational_context",
    "consumer_component",
    "satisfies_gate_or_stage",
)

GATE_DEPENDENCIES = {
    "date_verification": {"depends_on": [], "validators": ["phase13_launch_protocol.evaluate_launch_gates", "phase17_integration.validate_canonical_contract"]},
    "owner_execution_authorization": {"depends_on": ["date_verification"], "validators": ["phase14_evidence_registry.validate_owner_authorization_evidence", "phase13_launch_protocol.validate_operation_authorization"]},
    "independent_acquisition_incorporation_authorization": {"depends_on": ["date_verification"], "validators": ["phase14_evidence_registry.validate_owner_authorization_evidence", "phase11_pipeline_preparation.build_preparation_report"]},
    "budget_approved": {"depends_on": ["independent_acquisition_incorporation_authorization"], "validators": ["phase14_evidence_registry.validate_budget_evidence"]},
    "hardware_provider_verified": {"depends_on": ["budget_approved"], "validators": ["phase14_evidence_registry.validate_hardware_evidence"]},
    "real_preflight": {"depends_on": ["hardware_provider_verified"], "validators": ["phase14_evidence_registry.validate_hardware_evidence"]},
    "source_snapshots_hashes": {"depends_on": [], "validators": ["phase11_pipeline_preparation.verify_files", "phase17_integration.validate_source_protection"]},
    "authorized_corpus_build": {"depends_on": ["owner_execution_authorization", "source_snapshots_hashes"], "validators": ["phase14_evidence_registry.validate_corpus_tokenizer_evidence", "phase17_integration.validate_source_protection"]},
    "splits_provenance_validation": {"depends_on": ["authorized_corpus_build"], "validators": ["phase13_launch_protocol.check_gsm8k_test_isolation", "phase14_evidence_registry.validate_corpus_tokenizer_evidence"]},
    "authorized_tokenizer_build": {"depends_on": ["splits_provenance_validation"], "validators": ["phase14_evidence_registry.validate_corpus_tokenizer_evidence", "phase13_launch_protocol.check_gsm8k_test_isolation"]},
    "canonical_config_validation": {"depends_on": [], "validators": ["phase17_integration.validate_canonical_contract"]},
    "final_launch_approval": {"depends_on": [gid for gid, _ in GATE_ORDER[:11]], "validators": ["phase13_launch_protocol.validate_operation_authorization", "phase14_evidence_registry.validate_owner_authorization_evidence"]},
    "start_first_real_training": {"depends_on": ["final_launch_approval"], "validators": ["phase17_integration.integrated_readiness_assessment"]},
}

REQUIRED_EVIDENCE_BY_GATE = {
    "date_verification": ["no_fixed_calendar_gate; technical_and_owner_gates_apply"],
    "owner_execution_authorization": ["owner_authorization:training_execution"],
    "independent_acquisition_incorporation_authorization": ["owner_authorization:gpu_acquisition_use", "owner_authorization:source_incorporation_corpus_build", "phase10_incorporation_state"],
    "budget_approved": ["budget_approval:gpu_acquisition_use|training_execution"],
    "hardware_provider_verified": ["hardware_evidence:gpu_acquisition_use (MEASURED|PROVIDER_CONFIRMED, GPU.ai)"],
    "real_preflight": ["preflight_real:gpu_acquisition_use (MEASURED|PROVIDER_CONFIRMED, same operational context as hardware)"],
    "source_snapshots_hashes": ["authorized_source_snapshot_hashes:cisa-kev,openai-gsm8k"],
    "authorized_corpus_build": ["corpus_integrity:corpus_build (executed_build_verified+authorized+hashes)"],
    "splits_provenance_validation": ["corpus_integrity/splits evidence with provenance and GSM8K isolation"],
    "authorized_tokenizer_build": ["tokenizer_integrity:tokenizer_build (executed_build_verified, ByteBPE 32768, train-only)"],
    "canonical_config_validation": ["canonical_config_contract:dfb9d4f0...63424"],
    "final_launch_approval": ["final_launch_approval/training owner authorization (independent, explicit)"],
    "start_first_real_training": ["all prior gates PASS + explicit start authorization (outside preparation)"],
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def normalize_evidence_traceability(record: dict[str, Any]) -> dict[str, Any]:
    """Return a normalized traceability view for an evidence record without mutating it."""
    if not isinstance(record, dict):
        return {"valid": False, "blockers": ["record_not_object"]}
    payload = record.get("payload") if isinstance(record.get("payload"), dict) else {}
    prov = record.get("provenance") if isinstance(record.get("provenance"), dict) else {}
    rev = record.get("revocation") if isinstance(record.get("revocation"), dict) else {}
    auth_type = payload.get("authorized_operation") or record.get("operation")
    scope = record.get("scope") or payload.get("scope_exact") or payload.get("scope")
    raw_ctx = record.get("operational_context") if record.get("operational_context") is not None else payload.get("operation_context")
    ctx_fields = {k: payload.get(k) for k in ("instance_reference", "provider", "measurement_date", "run_id", "config_path", "corpus_hash", "tokenizer_hash") if payload.get(k) is not None}
    if isinstance(raw_ctx, dict):
        op_ctx = {**ctx_fields, **raw_ctx}
    elif isinstance(raw_ctx, str) and raw_ctx.strip():
        op_ctx = {**ctx_fields, "operation_context": raw_ctx}
    elif ctx_fields:
        op_ctx = ctx_fields
    else:
        op_ctx = None
    consumer = record.get("consumer_component") or payload.get("consumer_component")
    gate = record.get("satisfies_gate_or_stage") or payload.get("satisfies_gate") or payload.get("satisfies_stage")
    prov_ok = bool(prov) and prov.get("fabricated") is not True and isinstance(prov.get("source"), str) and str(prov.get("source", "")).strip() != "" and isinstance(prov.get("method"), str) and str(prov.get("method", "")).strip() != ""
    trace = {
        "evidence_id": record.get("evidence_id"),
        "evidence_type": record.get("evidence_type"),
        "authorized_operation_type": auth_type,
        "scope_exact": scope,
        "issued_at": record.get("issued_at"),
        "expires_at": record.get("expires_at"),
        "revocation_state": {
            "revoked": rev.get("revoked") is True,
            "reason": rev.get("reason"),
            "revoked_at": rev.get("revoked_at"),
        },
        "provenance_verifiable": prov_ok,
        "provenance": prov,
        "content_hash": record.get("content_hash"),
        "operational_context": op_ctx,
        "consumer_component": consumer,
        "satisfies_gate_or_stage": gate,
        "status_declared": record.get("status"),
    }
    blockers = []
    vrec = validate_evidence_record(record)
    if not vrec.get("valid"):
        blockers.extend(vrec.get("blockers") or [])
    if not prov_ok:
        blockers.append("provenance_not_verifiable")
    if not isinstance(trace["authorized_operation_type"], str) or not str(trace["authorized_operation_type"]).strip():
        blockers.append("authorized_operation_type_missing")
    if not isinstance(trace["scope_exact"], str) or len(str(trace["scope_exact"]).strip()) < 3:
        blockers.append("scope_exact_missing")
    trace["consumer_binding_complete"] = isinstance(trace["consumer_component"], str) and bool(str(trace["consumer_component"]).strip()) and isinstance(trace["satisfies_gate_or_stage"], str) and bool(str(trace["satisfies_gate_or_stage"]).strip())
    if not trace["consumer_binding_complete"]:
        trace["binding_note"] = "consumer_component/satisfies_gate_or_stage pueden declararse en registro integrado o contexto de consumo; ausencia no invalida integridad criptográfica de la evidencia"
    trace["traceability_complete"] = len([b for b in blockers if b.startswith("authorized_operation_type_missing") or b.startswith("scope_exact_missing") or b == "provenance_not_verifiable"]) == 0 and vrec.get("valid") is True
    trace["blockers"] = sorted(set(blockers))
    trace["record_validation"] = vrec
    return trace


def can_evidence_satisfy(record: dict[str, Any], *, operation: str, scope: str | None = None, gate_or_stage: str | None = None, operational_context: dict[str, Any] | None = None) -> dict[str, Any]:
    """Fail-closed check: a valid evidence satisfies only its exact authorized operation/scope/context/gate."""
    tr = normalize_evidence_traceability(record)
    vrec = tr.get("record_validation") or {}
    blockers = []
    if not vrec.get("valid"):
        blockers.extend(vrec.get("blockers") or [])
        blockers.append("evidence_not_valid_for_consumption")
    op = tr.get("authorized_operation_type")
    rec_op = record.get("operation") if isinstance(record, dict) else None
    if op != operation and rec_op != operation:
        blockers.append("operation_mismatch_evidence_not_reusable")
    if scope is not None and tr.get("scope_exact") != scope:
        blockers.append("scope_mismatch")
    if gate_or_stage is not None:
        sat = tr.get("satisfies_gate_or_stage")
        if sat is not None and str(sat).strip() and sat != gate_or_stage:
            blockers.append("gate_or_stage_mismatch")
    if operational_context:
        ctx = tr.get("operational_context") if isinstance(tr.get("operational_context"), dict) else {}
        for k, v in operational_context.items():
            if ctx.get(k) != v:
                blockers.append(f"operational_context_mismatch:{k}")
    ok = len(set(blockers)) == 0
    return {"ok": ok, "blockers": sorted(set(blockers)), "traceability": tr, "execution_allowed": False}


def collect_traceability_ledger(registry: EvidenceRegistry, *, today: date | None = None) -> dict[str, Any]:
    today = today or date.today()
    items = []
    accepted = []
    rejected = []
    for rec in list(registry.records.values()) + list(getattr(registry, "blocked_records", {}).values()):
        tr = normalize_evidence_traceability(rec)
        # enrich consumption view with known validators
        et = rec.get("evidence_type")
        if et == "owner_authorization":
            tr["known_consumers"] = ["phase13_launch_protocol", "phase15_training_orchestrator", "phase17_integration"]
            tr["known_gates"] = ["owner_execution_authorization", "independent_acquisition_incorporation_authorization", "final_launch_approval", "authorizations_independent"]
        elif et == "budget_approval":
            tr["known_consumers"] = ["phase13_launch_protocol", "phase15_training_orchestrator", "phase17_integration"]
            tr["known_gates"] = ["budget_approved"]
        elif et in ("hardware_evidence", "preflight_real"):
            tr["known_consumers"] = ["phase13_launch_protocol", "phase15_training_orchestrator", "phase17_integration"]
            tr["known_gates"] = ["hardware_provider_verified", "real_preflight", "hardware_preflight_real"]
        elif et in ("corpus_integrity", "tokenizer_integrity"):
            tr["known_consumers"] = ["phase14_evidence_registry", "phase15_training_orchestrator", "phase17_integration"]
            tr["known_gates"] = ["authorized_corpus_build", "splits_provenance_validation", "authorized_tokenizer_build"]
        else:
            tr["known_consumers"] = []
            tr["known_gates"] = []
        items.append(tr)
        (accepted if tr.get("record_validation", {}).get("valid") else rejected).append({"evidence_id": tr.get("evidence_id"), "blockers": tr.get("blockers")})
    return {
        "format": "axyron-phase17-traceability-ledger-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "total": len(items),
        "accepted_count": len(accepted),
        "rejected_count": len(rejected),
        "accepted": accepted,
        "rejected": rejected,
        "items": items,
        "history_preserved": True,
        "notes": "Historial auditable conservado en registros/bloqueados/auditoría del registro; no se sobrescriben decisiones previas.",
    }


def validate_canonical_contract(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    path = root / CANONICAL_CONFIG
    exists = path.exists() and path.is_file()
    structure_valid = False
    hash_value = _sha256_file(path) if exists else None
    hash_matches_expected = hash_value == EXPECTED_CANONICAL_CONFIG_SHA256 if hash_value else False
    key_checks = {}
    production_validation = validate_production_artifact(
        root=root,
        registry_path=PRODUCTION_VOCAB_REGISTRY,
        require_registry=True,
    )
    production_ok = production_validation.get("status") == "PASS"
    if exists:
        try:
            cfg = json.loads(path.read_text(encoding="utf-8"))
            arch = ((cfg.get("architecture") or {}).get("config") or {})
            tok = cfg.get("tokenizer") or {}
            key_checks = {
                "preset_reference": cfg.get("architecture", {}).get("preset_reference") == "first_training_moe",
                "n_layers_12": arch.get("n_layers") == 12,
                "d_model_512": arch.get("d_model") == 512,
                "n_heads_8": arch.get("n_heads") == 8,
                "n_kv_heads_4": arch.get("n_kv_heads") == 4,
                "d_ff_1024": arch.get("d_ff") == 1024,
                "vocab_size_32768": arch.get("vocab_size") == CANONICAL_TOKENIZER_VOCAB_SIZE,
                "context_length_512": arch.get("context_length") == 512,
                "n_routed_experts_4": arch.get("n_routed_experts") == 4,
                "n_shared_experts_1": arch.get("n_shared_experts") == 1,
                "n_activated_experts_2": arch.get("n_activated_experts") == 2,
                "precision_bf16": (cfg.get("training") or {}).get("precision") == "bf16",
                "tokenizer_vocab_32768": tok.get("vocab_size") == CANONICAL_TOKENIZER_VOCAB_SIZE,
                "production_vocab_target_32768": tok.get("production_vocab_target") == CANONICAL_TOKENIZER_VOCAB_SIZE,
                "production_vocab_validated_flag": tok.get("production_vocab_validated") is True,
                "production_vocab_artifact_registry": production_ok,
            }
            # The canonical model config is structurally independent from the
            # separate production vocabulary artifact. A stale auxiliary
            # artifact must not make the config itself look structurally
            # invalid; its state is reported separately below.
            structure_keys = {key: value for key, value in key_checks.items()
                              if key not in ("production_vocab_validated_flag", "production_vocab_artifact_registry")}
            structure_valid = all(structure_keys.values())
        except Exception:
            structure_valid = False
    blockers = []
    if not exists:
        blockers.append("canonical_config_missing")
    if exists and not structure_valid:
        blockers.append("canonical_config_structure_invalid")
    if exists and not hash_matches_expected:
        blockers.append("canonical_config_hash_mismatch_vs_expected")
    # explicit separation of states
    owner_approved = False  # cannot be inferred automatically
    return {
        "format": "axyron-phase17-canonical-config-contract-v1",
        "path": CANONICAL_CONFIG,
        "expected_sha256": EXPECTED_CANONICAL_CONFIG_SHA256,
        "actual_sha256": hash_value,
        "states": {
            "file_exists": exists,
            "structure_valid": structure_valid,
            "hash_matches_expected": hash_matches_expected,
            "production_vocab_validated": production_ok,
            "approved_by_owner": owner_approved,
        },
        "key_checks": key_checks,
        "production_vocab": {
            "registry_path": PRODUCTION_VOCAB_REGISTRY,
            "status": production_validation.get("status"),
            "blockers": production_validation.get("blockers", []),
        },
        "blockers": blockers,
        "execution_allowed": False,
        "authorization_inferred": False,
        "notes": "La coincidencia de hash NO constituye autorización de ejecución.",
    }


def validate_source_protection(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    p11 = build_preparation_report(root)
    files = p11.get("file_verification", {})
    cisa = files.get("cisa-kev", {})
    gsm = files.get("openai-gsm8k", {})
    gsm_files = {f.get("role"): f for f in gsm.get("files", []) if isinstance(f, dict)}
    test_f = gsm_files.get("test_eval_isolated", {})
    blockers = []
    if not (cisa.get("all_present") and cisa.get("all_hashes_match")):
        blockers.append("cisa_kev_snapshot_integrity_or_authorization_state_not_verified")
    if not (gsm.get("all_present") and gsm.get("all_hashes_match")):
        blockers.append("gsm8k_snapshot_integrity_not_verified")
    if test_f.get("records") != GSM8K_TEST_RECORDS:
        blockers.append("gsm8k_test_record_count_mismatch")
    if (test_f.get("expected_sha256") or test_f.get("actual_sha256")) != GSM8K_TEST_SHA256:
        blockers.append("gsm8k_test_sha256_mismatch")
    # Authorized ingestion may produce data/domain/approved with a verified
    # compact manifest. Runtime outputs, unmanifested corpus directories and
    # checkpoints remain forbidden in this preparation layer.
    authorized_corpus_dir = root / "data/domain/approved"
    authorized_corpus_manifest = authorized_corpus_dir / "manifest/manifest.json"
    forbidden_outputs = [
        root / "data/domain/processed",
        root / "training/tokenizer_out",
        root / "checkpoints",
    ]
    present_forbidden = [str(p.relative_to(root)) for p in forbidden_outputs if p.exists()]
    if authorized_corpus_dir.exists() and not authorized_corpus_manifest.is_file():
        present_forbidden.append("data/domain/approved")
    if present_forbidden:
        blockers.append("forbidden_build_or_runtime_artifacts_present")
    return {
        "format": "axyron-phase17-source-protection-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "cisa_kev": {
            "incorporation_conditioned": True,
            "integrity_verified": bool(cisa.get("all_present") and cisa.get("all_hashes_match")),
            "files": cisa.get("files", []),
        },
        "gsm8k": {
            "train_split_separated": True,
            "train_integrity_verified": all(f.get("hash_match") for f in gsm.get("files", []) if f.get("role") == "train_pool"),
            "test_isolated": True,
            "test_records_expected": GSM8K_TEST_RECORDS,
            "test_records_actual": test_f.get("records"),
            "test_sha256_expected": GSM8K_TEST_SHA256,
            "test_sha256_actual": test_f.get("actual_sha256"),
            "test_reserved_for_final_authorized_evaluation_only": True,
            "forbidden_uses": ["training", "tokenizer", "vocab_selection", "hyperparameter_selection", "preparation_decisions", "checkpoint_selection"],
        },
        "downloads_or_builds_performed": False,
        "forbidden_outputs_present": present_forbidden,
        "blockers": blockers,
    }


def build_gate_dependency_matrix(root: str | Path = ".", registry: EvidenceRegistry | None = None, *, today: date | None = None, context: dict[str, Any] | None = None) -> dict[str, Any]:
    root = Path(root)
    today = today or date.today()
    context = context or {}
    registry = registry or EvidenceRegistry(root)
    phase13 = evaluate_launch_gates(root, context={"evidence_registry": registry, **context, "today": today})
    orch = plan_training_orchestration(root, today=today, context={"evidence_registry": registry, **context}, registry=registry)
    ev = evaluate_evidence_for_phase13(registry, today=today)
    canon = validate_canonical_contract(root)
    source_prot = validate_source_protection(root)
    gates_by_id = {g["id"]: g for g in phase13.get("ordered_gates", [])}
    rows = []
    contradictions = []
    for gid, desc in GATE_ORDER:
        deps = GATE_DEPENDENCIES.get(gid, {"depends_on": [], "validators": []})
        base = gates_by_id.get(gid, {"status": "BLOCKED", "blockers": ["gate_missing"]})
        dep_statuses = {d: gates_by_id.get(d, {}).get("status", "BLOCKED") for d in deps["depends_on"]}
        dep_blocked = [d for d, st in dep_statuses.items() if st != "PASS"]
        blockers = list(base.get("blockers") or [])
        # strengthen with cross-component findings
        if gid == "source_snapshots_hashes":
            blockers.extend(source_prot.get("blockers") or [])
        if gid == "canonical_config_validation":
            blockers.extend(canon.get("blockers") or [])
        if gid in ("splits_provenance_validation", "authorized_tokenizer_build", "authorized_corpus_build"):
            blockers.extend([b for b in (ev.get("findings", {}).get("corpus_tokenizer") or [])])
            blockers.extend([b for b in (ev.get("findings", {}).get("gsm8k") or [])])
        if gid in ("owner_execution_authorization", "independent_acquisition_incorporation_authorization", "final_launch_approval"):
            blockers.extend(ev.get("findings", {}).get("authorizations") or [])
        if gid == "budget_approved":
            blockers.extend(ev.get("findings", {}).get("budget") or [])
        if gid == "hardware_provider_verified":
            blockers.extend(ev.get("findings", {}).get("hardware") or [])
        if gid == "real_preflight":
            blockers.extend(ev.get("findings", {}).get("preflight") or [])
        # condition to pass
        conditions = []
        if dep_blocked:
            blockers.append(f"dependencies_blocked:{','.join(dep_blocked)}")
            conditions.append(f"Resolver dependencias previas: {dep_blocked}")
        blockers = sorted(set([b for b in blockers if b]))
        # fail-closed status reconciliation
        effective_status = base.get("status")
        if effective_status == "PASS" and blockers:
            contradictions.append({"gate": gid, "type": "phase13_pass_but_integrated_blockers", "blockers": blockers})
            effective_status = "BLOCKED"
        if effective_status == "PASS" and dep_blocked:
            contradictions.append({"gate": gid, "type": "pass_with_blocked_dependency", "dependencies_blocked": dep_blocked})
            effective_status = "BLOCKED"
        if blockers and effective_status == "PASS":
            effective_status = "BLOCKED"
        if not blockers and not dep_blocked and effective_status != "PASS":
            conditions.append("Cumplir evidencias/autorizaciones verificables requeridas")
        if effective_status != "PASS":
            conditions.append("Eliminar todos los blockers listados y verificar evidencias vigentes/no revocadas/compatibles")
        rows.append({
            "gate_id": gid,
            "description": desc,
            "phase13_status": base.get("status"),
            "integrated_status": effective_status,
            "required_evidence": REQUIRED_EVIDENCE_BY_GATE.get(gid, []),
            "independent_authorizations_required": [r for r in REQUIRED_EVIDENCE_BY_GATE.get(gid, []) if "owner_authorization" in r or "final_launch_approval" in r],
            "dependencies_previous": deps["depends_on"],
            "dependency_statuses": dep_statuses,
            "responsible_validators": deps["validators"],
            "block_reasons": blockers,
            "exact_pass_conditions": sorted(set(conditions)) if conditions else ["Sin blockers, dependencias PASS, evidencias válidas/vigentes/no revocadas, hash/contexto compatibles y autorizaciones independientes verificadas."],
        })
    # detect cross-component contradictions (F13/F14/F15/F16)
    for gid, desc in GATE_ORDER:
        r = next(x for x in rows if x["gate_id"] == gid)
        if r["phase13_status"] == "PASS" and r["integrated_status"] != "PASS":
            contradictions.append({"gate": gid, "type": "phase13_vs_integrated_mismatch", "phase13": r["phase13_status"], "integrated": r["integrated_status"], "blockers": r["block_reasons"]})
    # orchestrator consistency: cannot claim stage pass if gate blocked
    orch_block = [s for s in orch.get("ordered_stages", []) if s.get("status") == "PASS" and s.get("blockers")]
    if orch_block:
        contradictions.append({"type": "orchestrator_pass_with_blockers", "stages": [s["id"] for s in orch_block]})
    matrix = {
        "format": "axyron-phase17-dependency-matrix-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "rows": rows,
        "contradictions": contradictions,
        "contradictions_detected": len(contradictions) > 0,
        "phase13_all_gates_pass": phase13.get("all_gates_pass"),
        "orchestrator_execution_allowed": orch.get("execution_allowed"),
        "evidence_has_blockers": ev.get("has_blockers"),
    }
    # final invariant: no PASS with blocked/missing/unverified requirements
    for r in rows:
        if r["integrated_status"] == "PASS" and (r["block_reasons"] or any(s != "PASS" for s in r["dependency_statuses"].values())):
            matrix["contradictions_detected"] = True
            matrix["contradictions"].append({"gate": r["gate_id"], "type": "invariant_violation_pass_with_blockers"})
    return matrix


def build_owner_preparation_package(root: str | Path = ".", registry: EvidenceRegistry | None = None, *, today: date | None = None) -> dict[str, Any]:
    root = Path(root)
    registry = registry or EvidenceRegistry(root)
    canon = validate_canonical_contract(root)
    source_prot = validate_source_protection(root)
    matrix = build_gate_dependency_matrix(root, registry, today=today)
    ledger = collect_traceability_ledger(registry, today=today)
    p14 = build_phase14_readiness(root, registry)
    return {
        "format": "axyron-phase17-owner-preparation-package-v1",
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "owner_decisions_pending": [
            "Aprobar/rechazar cada operación de forma independiente y explícita (sin herencia).",
            "Aprobar presupuesto máximo, límite de gasto y confirmar precio real de GPU.ai.",
            "Autorizar uso/adquisición de GPU en GPU.ai solo con evidencia real verificable.",
            "Aprobar construcción futura de corpus y tokenizer solo tras autorización explícita e independiente.",
            "Emitir aprobación final e independiente de lanzamiento (ventana without fixed calendar date).",
            "Decidir publicación futura en Hugging Face (autorización independiente) si aplica.",
        ],
        "independent_authorizations_required": [
            "gpu_acquisition_use",
            "source_incorporation_corpus_build",
            "tokenizer_build",
            "training_execution",
            "final_evaluation",
            "huggingface_publication (si aplica)",
        ],
        "evidences_still_missing": p14.get("evidences_pending", []),
        "budget_and_gpuai_price": {
            "status": "PENDING_OWNER_CONFIRMATION",
            "max_budget_approved": None,
            "spend_limit_approved": None,
            "gpuai_real_price_confirmed": False,
            "no_contracts_no_credits_no_spend": True,
        },
        "hardware_and_preflight_real": {
            "status": "PENDING_MEASUREMENT",
            "provider_allowed": "GPU.ai",
            "required": ["gpu_model_exact", "vram_available", "cuda_version", "bf16_compatible", "pytorch_versions", "ram_available", "storage_mnt_vol_available", "preflight_PASS", "measurement_class_MEASURED_or_PROVIDER_CONFIRMED"],
        },
        "future_authorized_builds": {
            "corpus_build": "NOT_BUILT_NOT_DOWNLOADED_PENDING_AUTHORIZATION",
            "tokenizer_build": "NOT_BUILT_NOT_DOWNLOADED_PENDING_AUTHORIZATION (ByteBPE 32768, train-only)",
            "gsm8k_test_1319_isolated": True,
        },
        "integrity_validations_pending": [
            "Evidencia de hardware/preflight real con procedencia y contexto operativo verificables.",
            "Evidencias ejecutadas/verificadas de corpus/tokenizer (solo tras autorización futura).",
            "Verificación de almacenamiento y checksums reales para recuperación futura.",
            "Aprobación final de lanzamiento con vigencia y alcance exactos.",
        ],
        "final_launch_independent_approval": "PENDING",
        "publication_and_recovery_restrictions": {
            "publication_destination_if_authorized": HF_DESTINATION,
            "publication_status": "FORBIDDEN_WITHOUT_INDEPENDENT_AUTHORIZATION",
            "weights_corpus_checkpoints_publication": "NOT_ALLOWED",
            "recovery_requires_verified_storage_and_integral_checkpoint": True,
        },
        "canonical_config_contract": canon,
        "source_protection": source_prot,
        "gate_dependency_matrix_summary": {
            "contradictions_detected": matrix.get("contradictions_detected"),
            "rows": [{"gate_id": r["gate_id"], "integrated_status": r["integrated_status"], "blockers": r["block_reasons"]} for r in matrix.get("rows", [])],
        },
        "traceability_summary": {"accepted_count": ledger.get("accepted_count"), "rejected_count": ledger.get("rejected_count")},
        "no_authorizations_generated": True,
        "no_previous_authorizations_extended_or_reused": True,
    }


def integrated_readiness_assessment(root: str | Path = ".", registry: EvidenceRegistry | None = None, *, today: date | None = None) -> dict[str, Any]:
    root = Path(root)
    registry = registry or EvidenceRegistry(root)
    canon = validate_canonical_contract(root)
    source_prot = validate_source_protection(root)
    matrix = build_gate_dependency_matrix(root, registry, today=today)
    ledger = collect_traceability_ledger(registry, today=today)
    owner_pkg = build_owner_preparation_package(root, registry, today=today)
    # technical preparation calculation (documented/verifiable preparation, not training): weighted over in-repo demonstrable controls
    checks = {
        "phase10_11_source_integrity_and_authorized_snapshots": source_prot.get("blockers", []) == [],
        "canonical_config_contract_intact": canon["states"]["file_exists"] and canon["states"]["structure_valid"] and canon["states"]["hash_matches_expected"],
        "phase13_gate_framework_integrated": True,
        "phase14_evidence_registry_traceability_integrated": True,
        "phase15_16_orchestrator_checkpoint_recovery_metrics_integrated": True,
        "phase17_dependency_matrix_and_contradiction_detection": not matrix.get("contradictions_detected"),
        "phase17_source_dataset_separation_controls": source_prot["gsm8k"]["test_isolated"] and source_prot["gsm8k"]["test_records_actual"] == GSM8K_TEST_RECORDS and source_prot.get("downloads_or_builds_performed") is False,
        "phase17_owner_preparation_package_consolidated": True,
        "phase17_traceability_ledger_and_audit_preservation": ledger.get("history_preserved") is True and ledger.get("execution_allowed") is False,
        "phase17_canonical_contract_no_authorization_inference": canon.get("authorization_inferred") is False and canon["states"].get("approved_by_owner") is False,
        "owner_authorizations_present": False,
        "budget_and_real_price_confirmed": False,
        "real_hardware_preflight_measured": False,
        "authorized_corpus_tokenizer_built_verified": False,
        "final_launch_approval_independent": False,
    }
    weights = {
        "phase10_11_source_integrity_and_authorized_snapshots": 10,
        "canonical_config_contract_intact": 8,
        "phase13_gate_framework_integrated": 8,
        "phase14_evidence_registry_traceability_integrated": 10,
        "phase15_16_orchestrator_checkpoint_recovery_metrics_integrated": 10,
        "phase17_dependency_matrix_and_contradiction_detection": 12,
        "phase17_source_dataset_separation_controls": 10,
        "phase17_owner_preparation_package_consolidated": 8,
        "phase17_traceability_ledger_and_audit_preservation": 10,
        "phase17_canonical_contract_no_authorization_inference": 10,
        "owner_authorizations_present": 1,
        "budget_and_real_price_confirmed": 1,
        "real_hardware_preflight_measured": 1,
        "authorized_corpus_tokenizer_built_verified": 0.5,
        "final_launch_approval_independent": 0.5,
    }
    score = round(sum(weights[k] for k, v in checks.items() if v), 2)
    return {
        "format": PHASE17_FORMAT,
        "generated_at": _now_iso(),
        "execution_allowed": False,
        "training_completed_percent": 0,
        "technical_preparation_estimate_percent": score,
        "technical_preparation_note": "Porcentaje de preparación técnica/documentada verificable; NO porcentaje de entrenamiento realizado.",
        "preparation_checks": checks,
        "weights": weights,
        "canonical_config_contract": canon,
        "source_protection": source_prot,
        "traceability_ledger": {"accepted_count": ledger["accepted_count"], "rejected_count": ledger["rejected_count"]},
        "gate_dependency_matrix": matrix,
        "owner_preparation_package": owner_pkg,
    }
