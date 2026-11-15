"""Phase 20: verifiable activation-evidence package for the first real training.

PREPARATION ONLY. This module NEVER creates, signs or infers owner approvals,
provider prices, hardware measurements or build results. It derives the current
status from the evidence registry and runtime probes, and lists the exact
evidence the owner/provider must supply before each blocked operation.
`execution_allowed` remains False.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

from .phase11_pipeline_preparation import CANONICAL_CONFIG
from .phase13_launch_protocol import (
    GSM8K_TEST_PATH,
    GSM8K_TEST_RECORDS,
    GSM8K_TEST_SHA256,
    HF_DESTINATION,
)
from .phase14_evidence_registry import (
    OPERATIONS_REQUIRING_INDEPENDENT_OWNER_APPROVAL,
    EvidenceRegistry,
    build_owner_approval_package,
    build_readiness_report,
    validate_budget_evidence,
    validate_corpus_tokenizer_evidence,
    validate_evidence_record,
    validate_hardware_evidence,
    validate_owner_authorization_evidence,
)
from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE
from .phase17_integration import EXPECTED_CANONICAL_CONFIG_SHA256
from .phase18_execution_contract import (
    EXPECTED_MODEL_IDENTITY,
    EXPECTED_MODEL_ORGANIZATION,
    EXPECTED_MODEL_VERSION,
)
from .phase18_portability import assert_persistent_volume_ready, check_persistent_volume, resolve_portable_paths
from .phase18_preparation import build_phase18_readiness

PHASE20_FORMAT = "axyron-phase20-activation-evidence-package-v1"

_COMMON_OWNER_FIELDS = [
    "authorization_id",
    "authorized_operation",
    "owner_decision_explicit=true",
    "scope_exact",
    "issued_at (ISO date)",
    "revocation_or_validity (valid|revoked)",
    "revoked=false",
    "revocable=true",
    "provenance.source",
    "provenance.method",
]

AUTHORIZATION_SPECS = [
    {
        "id": "auth_gpu_acquisition_use",
        "evidence_type": "owner_authorization",
        "operation": "gpu_acquisition_use",
        "purpose": "Permitir contratar/usar una instancia GPU exclusivamente en GPU.ai, sin iniciar entrenamiento por sí sola.",
        "responsible": "Propietario (owner) mediante decisión explícita e independiente.",
        "expected_format": "Registro de evidencia F14 (owner_authorization) con payload y procedencia verificables.",
        "required_fields": _COMMON_OWNER_FIELDS,
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.validate_operation_authorization",
            "phase17_integration.can_evidence_satisfy",
        ],
        "provenance_or_hash": "content_hash SHA-256 calculado por F14; procedencia owner/método no fabricada.",
        "valid_when": [
            "Operación exacta gpu_acquisition_use, alcance explícito y no heredado.",
            "Autorización vigente, no revocada, revocable antes del inicio.",
            "Presupuesto y precio real GPU.ai confirmados antes de cualquier adquisición.",
        ],
        "blocked_while_missing": ["adquisición/uso de GPU", "preflight real", "entrenamiento"],
        "gate_ids": ["independent_acquisition_incorporation_authorization", "hardware_provider_verified", "real_preflight"],
    },
    {
        "id": "auth_source_incorporation_corpus_build",
        "evidence_type": "owner_authorization",
        "operation": "source_incorporation_corpus_build",
        "purpose": "Autorizar la construcción del corpus desde los alcances ya incorporados (CISA KEV y GSM8K train), excluyendo GSM8K test.",
        "responsible": "Propietario mediante decisión explícita e independiente.",
        "expected_format": "Registro de evidencia F14 (owner_authorization) + evidencia posterior de build ejecutado y verificado.",
        "required_fields": _COMMON_OWNER_FIELDS,
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.validate_operation_authorization",
            "phase14_evidence_registry.validate_corpus_tokenizer_evidence",
        ],
        "provenance_or_hash": "content_hash SHA-256 de la autorización; hashes de artefactos del corpus en la evidencia de build.",
        "valid_when": [
            "Operación exacta source_incorporation_corpus_build, alcance y fecha explícitos.",
            "GSM8K test excluido; solo train/validation autorizados.",
            "Build posterior con manifiesto, hashes y procedencia verificables.",
        ],
        "blocked_while_missing": ["construcción del corpus", "validación de splits", "tokenizer", "entrenamiento"],
        "gate_ids": ["authorized_corpus_build", "splits_provenance_validation"],
    },
    {
        "id": "auth_tokenizer_build",
        "evidence_type": "owner_authorization",
        "operation": "tokenizer_build",
        "purpose": f"Autorizar la construcción del tokenizer ByteBPE vocab {CANONICAL_TOKENIZER_VOCAB_SIZE} exclusivamente con datos de entrenamiento.",
        "responsible": "Propietario mediante decisión explícita e independiente.",
        "expected_format": "Registro de evidencia F14 (owner_authorization) + evidencia posterior de tokenizer ejecutado/verificado.",
        "required_fields": _COMMON_OWNER_FIELDS,
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.validate_operation_authorization",
            "phase14_evidence_registry.validate_corpus_tokenizer_evidence",
        ],
        "provenance_or_hash": f"content_hash SHA-256 de la autorización; SHA-256 del artefacto ByteBPE {CANONICAL_TOKENIZER_VOCAB_SIZE}.",
        "valid_when": [
            "Operación exacta tokenizer_build y alcance train-only.",
            f"ByteBPE con vocab_size={CANONICAL_TOKENIZER_VOCAB_SIZE}, gsm8k_test_excluded=true, sin GSM8K test.",
            "Build posterior con hash y procedencia verificables.",
        ],
        "blocked_while_missing": ["construcción del tokenizer", "entrenamiento"],
        "gate_ids": ["authorized_tokenizer_build"],
    },
    {
        "id": "auth_training_execution",
        "evidence_type": "owner_authorization",
        "operation": "training_execution",
        "purpose": "Autorizar el primer entrenamiento real desde inicialización aleatoria, sujeto a autorización independiente y gates técnicos.",
        "responsible": "Propietario mediante decisión explícita e independiente.",
        "expected_format": "Registro de evidencia F14 (owner_authorization) vinculado al contrato de ejecución F18 y a todas las evidencias previas.",
        "required_fields": _COMMON_OWNER_FIELDS + ["ventana de ejecución explícita y vigente"],
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.validate_operation_authorization",
            "phase18_execution_contract.validate_execution_contract",
            "phase17_integration.can_evidence_satisfy",
        ],
        "provenance_or_hash": "content_hash SHA-256; vinculación explícita a owner_authorization_evidence_id y presupuesto/hardware.",
        "valid_when": [
            "Operación exacta training_execution y ventana explícita y vigente.",
            "Todos los gates previos PASS con evidencias independientes vigentes.",
            "Contrato F18 válido, execution_allowed=false y autorización no inferida.",
        ],
        "blocked_while_missing": ["entrenamiento", "checkpoints", "evaluación final"],
        "gate_ids": ["owner_execution_authorization", "final_launch_approval", "start_first_real_training"],
    },
    {
        "id": "auth_final_evaluation",
        "evidence_type": "owner_authorization",
        "operation": "final_evaluation",
        "purpose": "Autorizar el uso del GSM8K test (1319) únicamente para la evaluación final explícita.",
        "responsible": "Propietario mediante decisión explícita e independiente.",
        "expected_format": "Registro de evidencia F14 (owner_authorization) con alcance exacto de evaluación final.",
        "required_fields": _COMMON_OWNER_FIELDS + [f"test_sha256={GSM8K_TEST_SHA256}", f"test_records={GSM8K_TEST_RECORDS}"],
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.validate_operation_authorization",
            "phase13_launch_protocol.check_gsm8k_test_isolation",
        ],
        "provenance_or_hash": "content_hash SHA-256; identifica el snapshot GSM8K test por hash y 1319 registros.",
        "valid_when": [
            "Operación exacta final_evaluation y alcance limitado al test aislado.",
            "Uso prohibido para entrenamiento, tokenizer, vocabulario, hiperparámetros o selección de checkpoints.",
        ],
        "blocked_while_missing": ["evaluación final", "publicación"],
        "gate_ids": ["final_launch_approval"],
    },
    {
        "id": "auth_huggingface_publication",
        "evidence_type": "publication_authorization",
        "operation": "huggingface_publication",
        "purpose": f"Autorizar, si aplica, la publicación futura en {HF_DESTINATION}.",
        "responsible": "Propietario mediante decisión explícita, independiente y separada.",
        "expected_format": "Registro de evidencia F14 (publication_authorization) o owner_authorization con alcance de publicación.",
        "required_fields": _COMMON_OWNER_FIELDS + ["destination_repo", "weights_authorized", "privacy_integrity_license_checks"],
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.validate_operation_authorization",
        ],
        "provenance_or_hash": "content_hash SHA-256; destino HF exacto y checks de privacidad/integridad/licencia.",
        "valid_when": [
            "Autorización separada de entrenamiento/evaluación, vigente y no heredada.",
            "Destino exacto y artefactos autorizados; sin publicación automática.",
        ],
        "blocked_while_missing": ["publicación de pesos/datos/checkpoints", "despliegue"],
        "gate_ids": ["final_launch_approval"],
    },
]

OPERATIONAL_SPECS = [
    {
        "id": "op_budget_approved",
        "evidence_type": "budget_approval",
        "operation": "training_execution",
        "purpose": "Aprobar el presupuesto máximo, la moneda y el límite de gasto antes de adquirir/usar GPU.",
        "responsible": "Propietario (aprobación) con coste documentado y referencia de precio GPU.ai.",
        "expected_format": "Evidencia budget_approval F14 con importe, moneda, límite, coste estimado/documentado y referencia de precio del proveedor.",
        "required_fields": [
            "owner_approved=true",
            "max_budget_authorized (>0)",
            "currency (ISO)",
            "spend_limit (>0 y <= max_budget_authorized)",
            "documented_estimated_cost",
            "recurring_charges_unauthorized_absent=true",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_budget_evidence",
            "phase18_preparation.compute_cost_state",
            "phase18_execution_contract.validate_execution_contract",
        ],
        "provenance_or_hash": "content_hash SHA-256; importe/límite numéricos y coste documentado.",
        "valid_when": [
            "Presupuesto y límite numéricos válidos, con límite <= presupuesto máximo.",
            "Coste documentado dentro del límite y sin cargos recurrentes no autorizados.",
            "No se exige pago ni depósito en F20.",
        ],
        "blocked_while_missing": ["adquisición/uso de GPU", "entrenamiento"],
        "gate_ids": ["budget_approved"],
    },
    {
        "id": "op_real_gpuai_price",
        "evidence_type": "budget_approval",
        "operation": "training_execution",
        "purpose": "Confirmar el precio real y verificable de GPU.ai, no una estimación simulada.",
        "responsible": "Proveedor GPU.ai / propietario con referencia de precio observada.",
        "expected_format": "Evidencia budget_approval F14 con confirmación explícita, referencia de precio del proveedor y fecha de observación.",
        "required_fields": [
            "real_price_confirmed_by_gpuai=true",
            "provider_price_reference (no vacío)",
            "provider_price_observed_at (ISO date)",
            "currency (ISO)",
            "documented_estimated_cost",
            "estimated_or_confirmed_total (numérico)",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_budget_evidence",
            "phase20_activation_package._validate_price_evidence",
            "phase18_preparation.compute_cost_state",
        ],
        "provenance_or_hash": "content_hash SHA-256; referencia/fecha del proveedor y coste confirmado.",
        "valid_when": [
            "Precio real confirmado por GPU.ai con referencia y fecha verificables.",
            "Coste numérico compatible con el presupuesto y el límite aprobados.",
            "No se inventan precios ni se consulta la cuenta por este paquete.",
        ],
        "blocked_while_missing": ["adquisición/uso de GPU", "entrenamiento"],
        "gate_ids": ["budget_approved"],
    },
    {
        "id": "op_hardware_gpuai_identity",
        "evidence_type": "hardware_evidence",
        "operation": "gpu_acquisition_use",
        "purpose": "Identificar el hardware real disponible en GPU.ai y sus capacidades mínimas.",
        "responsible": "Proveedor GPU.ai / propietario con evidencia de la instancia real.",
        "expected_format": "Evidencia hardware_evidence F14 con clase MEASURED o PROVIDER_CONFIRMED y referencia de instancia.",
        "required_fields": [
            "measurement_class=MEASURED|PROVIDER_CONFIRMED",
            "provider=GPU.ai",
            "gpu_model_exact",
            "vram_available",
            "cuda_version",
            "bf16_compatible",
            "pytorch_versions",
            "ram_available",
            "storage_mnt_vol_available",
            "preflight_result=PASS|MEASURED_PASS",
            "connectivity_status=OK|VERIFIED",
            "measurement_date",
            "measurement_provenance",
            "instance_reference",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_hardware_evidence(require_real_measurement=True)",
            "phase13_launch_protocol.evaluate_launch_gates",
        ],
        "provenance_or_hash": "content_hash SHA-256; medición/procedencia del proveedor, no fabricada ni simulada.",
        "valid_when": [
            "Proveedor exclusivo GPU.ai y hardware real medido/confirmado.",
            "Capacidades CUDA/BF16/VRAM/RAM/almacenamiento presentes y compatibles.",
        ],
        "blocked_while_missing": ["preflight real", "entrenamiento"],
        "gate_ids": ["hardware_provider_verified"],
    },
    {
        "id": "op_real_preflight",
        "evidence_type": "preflight_real",
        "operation": "gpu_acquisition_use",
        "purpose": "Demostrar con medición real que CUDA, BF16, VRAM, RAM y almacenamiento cumplen el contrato.",
        "responsible": "Proveedor GPU.ai / operador autorizado.",
        "expected_format": "Evidencia preflight_real F14 con resultados reales y contexto operativo idéntico al hardware.",
        "required_fields": [
            "measurement_class=MEASURED|PROVIDER_CONFIRMED",
            "provider=GPU.ai",
            "cuda, bf16, vram, ram, storage = true",
            "preflight_result=PASS",
            "measurement_date",
            "measurement_provenance",
            "instance_reference",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_hardware_evidence(require_real_measurement=True)",
            "phase13_launch_protocol.evaluate_launch_gates",
        ],
        "provenance_or_hash": "content_hash SHA-256; salida/medición real vinculada a la misma instancia y fecha.",
        "valid_when": [
            "Medición real (no simulada) de todos los campos requeridos.",
            "Contexto operativo compatible con la evidencia de hardware y el contrato F18.",
        ],
        "blocked_while_missing": ["entrenamiento"],
        "gate_ids": ["real_preflight"],
    },
    {
        "id": "op_persistent_volume_mount",
        "evidence_type": "runtime_storage_probe",
        "operation": "training_execution",
        "purpose": "Verificar que /mnt/vol existe, está montado como volumen persistente y es accesible.",
        "responsible": "Operador del host autorizado.",
        "expected_format": "Informe JSON de sonda del sistema: path, exists, is_dir, is_mount, is_symlink, free_bytes, verified, measured_at, provenance.",
        "required_fields": [
            "path=/mnt/vol",
            "exists=true",
            "is_dir=true",
            "is_mount=true",
            "is_symlink=false",
            "verified=true",
            "free_bytes>=minimum_required",
            "measured_at",
            "provenance",
        ],
        "validation_methods": [
            "phase18_portability.check_persistent_volume(require_mount=True)",
            "phase18_portability.assert_persistent_volume_ready(require_mount=True)",
        ],
        "provenance_or_hash": "SHA-256 del informe de sonda y fecha/operador del host.",
        "valid_when": [
            "El path es un punto de montaje real, no un directorio vacío ni un symlink.",
            "Espacio libre suficiente y acceso lectura/escritura/ejecución.",
        ],
        "blocked_while_missing": ["selección/creación de directorios de ejecución", "checkpoints", "entrenamiento"],
        "gate_ids": ["real_preflight"],
    },
    {
        "id": "op_persistent_storage_integrity",
        "evidence_type": "runtime_storage_probe",
        "operation": "training_execution",
        "purpose": "Verificar integridad y disponibilidad del almacenamiento persistente para checkpoints y recuperación.",
        "responsible": "Operador del host autorizado.",
        "expected_format": "Informe de sonda de almacenamiento + manifiesto de integridad/checksums con procedencia.",
        "required_fields": [
            "mount_verified=true",
            "read_write_verified=true",
            "free_bytes>=minimum_required",
            "integrity_checksums[]",
            "measured_at",
            "provenance",
        ],
        "validation_methods": [
            "phase18_portability.check_persistent_volume",
            "phase15_checkpoint_integrity.validate_checkpoint_manifest",
            "phase15_recovery_protocol.plan_recovery",
        ],
        "provenance_or_hash": "SHA-256 del informe y de cada artefacto/checksum.",
        "valid_when": [
            "Volumen montado, escribible y con espacio suficiente.",
            "Checksums/manifiesto verificables para recuperación futura.",
        ],
        "blocked_while_missing": ["checkpoints", "recuperación", "entrenamiento"],
        "gate_ids": ["real_preflight"],
    },
    {
        "id": "op_corpus_build_verified",
        "evidence_type": "corpus_integrity",
        "operation": "source_incorporation_corpus_build",
        "purpose": "Demostrar que el corpus autorizado fue construido y verificado con splits/procedencia válidos.",
        "responsible": "Operador autorizado tras la autorización independiente de corpus.",
        "expected_format": "Evidencia corpus_integrity F14 con evidence_stage=executed_build_verified, hashes y procedencia.",
        "required_fields": [
            "evidence_stage=executed_build_verified",
            "corpus_built=true",
            "integrity_verified=true",
            "authorization_reference",
            "scope",
            "artifact_hashes[]",
            "build_provenance",
            "gsm8k_test_excluded=true",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_corpus_tokenizer_evidence",
            "phase18_preparation.validate_split_separation",
            "phase18_preparation.verify_storage_preconditions",
        ],
        "provenance_or_hash": "SHA-256 de manifiesto y artefactos; procedencia del build y autorización referenciada.",
        "valid_when": [
            "Build ejecutado y verificado bajo autorización vigente.",
            "Sin GSM8K test, sin solapamiento/duplicados y con hashes verificables.",
        ],
        "blocked_while_missing": ["tokenizer", "entrenamiento"],
        "gate_ids": ["authorized_corpus_build", "splits_provenance_validation"],
    },
    {
        "id": "op_tokenizer_build_verified",
        "evidence_type": "tokenizer_integrity",
        "operation": "tokenizer_build",
        "purpose": f"Demostrar que el tokenizer ByteBPE {CANONICAL_TOKENIZER_VOCAB_SIZE} fue construido solo con train y verificado.",
        "responsible": "Operador autorizado tras la autorización independiente de tokenizer.",
        "expected_format": "Evidencia tokenizer_integrity F14 con evidence_stage=executed_build_verified, hash y procedencia.",
        "required_fields": [
            "evidence_stage=executed_build_verified",
            "tokenizer_built=true",
            "integrity_verified=true",
            "tokenizer_algorithm=ByteBPE",
            f"tokenizer_vocab_size={CANONICAL_TOKENIZER_VOCAB_SIZE}",
            "tokenizer_train_only=true",
            "gsm8k_test_excluded=true",
            "authorization_reference",
            "artifact_hashes[]",
            "build_provenance",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_corpus_tokenizer_evidence",
            "phase13_launch_protocol.check_gsm8k_test_isolation",
        ],
        "provenance_or_hash": "SHA-256 del artefacto tokenizer y procedencia del build.",
        "valid_when": [
            f"ByteBPE vocab {CANONICAL_TOKENIZER_VOCAB_SIZE} exclusivamente train-only.",
            "Sin GSM8K test y con hash/procedencia verificables.",
        ],
        "blocked_while_missing": ["entrenamiento"],
        "gate_ids": ["authorized_tokenizer_build"],
    },
    {
        "id": "op_final_launch_approval",
        "evidence_type": "final_launch_approval",
        "operation": "training_execution",
        "purpose": "Aprobar el lanzamiento final dentro de la ventana permitida, después de verificar todos los gates.",
        "responsible": "Propietario mediante aprobación final independiente.",
        "expected_format": "Evidencia final_launch_approval F14 con decisión explícita, alcance, fecha y vigencia.",
        "required_fields": [
            "owner_decision_explicit=true",
            "authorized_operation=training_execution|final_launch_approval",
            "scope_exact",
            "issued_at",
            "revocation_or_validity=valid",
            "provenance.source",
            "provenance.method",
        ],
        "validation_methods": [
            "phase14_evidence_registry.validate_evidence_record",
            "phase14_evidence_registry.validate_owner_authorization_evidence",
            "phase13_launch_protocol.evaluate_launch_gates",
        ],
        "provenance_or_hash": "content_hash SHA-256; decisión del propietario con fecha y alcance exactos.",
        "valid_when": [
            "Todos los gates previos PASS y autorización vigente.",
            "Aprobación independiente, vigente y no inferida del hash/config.",
        ],
        "blocked_while_missing": ["inicio de entrenamiento", "evaluación final", "publicación"],
        "gate_ids": ["final_launch_approval", "start_first_real_training"],
    },
]


def _validate_price_evidence(payload: dict[str, Any]) -> dict[str, Any]:
    base = validate_budget_evidence(payload)
    blockers = list(base.get("blockers") or [])
    ref = payload.get("provider_price_reference")
    if not isinstance(ref, str) or len(ref.strip()) < 4:
        blockers.append("provider_price_reference_missing")
    observed = payload.get("provider_price_observed_at")
    try:
        date.fromisoformat(str(observed))
    except Exception:
        blockers.append("provider_price_observed_at_missing_or_invalid")
    total = payload.get("estimated_or_confirmed_total")
    if not isinstance(total, (int, float)) or isinstance(total, bool) or total <= 0:
        blockers.append("estimated_or_confirmed_total_missing_or_invalid")
    return {"valid": len(blockers) == 0, "blockers": sorted(set(blockers))}


def _records_of(reg: EvidenceRegistry, etype: str, operation: str | None = None) -> list[dict[str, Any]]:
    out = []
    for rec in list(reg.records.values()) + list(reg.blocked_records.values()):
        if rec.get("evidence_type") != etype:
            continue
        if operation is not None and rec.get("operation") != operation:
            continue
        out.append(rec)
    return out


def _evidence_status(reg: EvidenceRegistry, spec: dict[str, Any], today: date, validator) -> dict[str, Any]:
    records = _records_of(reg, spec["evidence_type"], spec["operation"])
    valid = []
    invalid = []
    for rec in records:
        vrec = validate_evidence_record(rec, today=today)
        vpayload = validator(rec.get("payload") or {})
        if vrec.get("valid") and vpayload.get("valid"):
            valid.append(rec.get("evidence_id"))
        else:
            invalid.append({"evidence_id": rec.get("evidence_id"), "blockers": sorted(set((vrec.get("blockers") or []) + (vpayload.get("blockers") or [])))})
    if valid:
        return {"status": "PRESENT_VALID", "evidence_ids": valid, "blockers": []}
    if invalid:
        return {"status": "PRESENT_INVALID", "evidence_ids": [], "invalid_records": invalid}
    return {"status": "MISSING", "evidence_ids": [], "blockers": ["no_evidence_registered"]}


def _owner_status(reg: EvidenceRegistry, spec: dict[str, Any], today: date) -> dict[str, Any]:
    records = _records_of(reg, "owner_authorization", spec["operation"])
    valid = []
    invalid = []
    for rec in records:
        vrec = validate_evidence_record(rec, today=today)
        vpayload = validate_owner_authorization_evidence(rec.get("payload") or {}, rec.get("provenance"))
        if vrec.get("valid") and vpayload.get("valid"):
            valid.append(rec.get("evidence_id"))
        else:
            invalid.append({"evidence_id": rec.get("evidence_id"), "blockers": sorted(set((vrec.get("blockers") or []) + (vpayload.get("blockers") or [])))})
    if valid:
        return {"status": "PRESENT_VALID", "evidence_ids": valid, "blockers": []}
    if invalid:
        return {"status": "PRESENT_INVALID", "evidence_ids": [], "invalid_records": invalid}
    return {"status": "MISSING", "evidence_ids": [], "blockers": ["no_evidence_registered"]}


def _storage_status(root: Path) -> dict[str, Any]:
    try:
        paths = resolve_portable_paths(root)
        probe = check_persistent_volume(paths.persistent_volume, require_verified=True, require_mount=True)
        ready = False
        ready_blockers: list[str] = []
        try:
            assert_persistent_volume_ready(paths.persistent_volume, operation="phase20_activation_package")
            ready = True
        except Exception as exc:  # fail-closed; surface the exact guard error
            ready_blockers = [str(exc)]
        if probe.get("status") == "PASS" and ready:
            status = "PRESENT_VALID"
        elif not probe.get("exists"):
            status = "MISSING"
        else:
            status = "PRESENT_INVALID"
        return {"probe_path": paths.persistent_volume, "status": status, "probe": probe, "blockers": ready_blockers or (probe.get("blockers") or [])}
    except Exception as exc:
        return {"probe_path": None, "status": "MISSING", "probe": None, "blockers": [f"storage_probe_failed:{exc}"]}


def build_activation_evidence_package(root: str | Path = ".", registry: EvidenceRegistry | None = None, *, today: date | None = None) -> dict[str, Any]:
    """Build the owner-facing evidence package without creating any evidence."""
    root = Path(root)
    today = today or date.today()
    reg = registry if registry is not None else EvidenceRegistry(root)
    readiness = build_phase18_readiness(root, reg, today=today)
    p14 = build_readiness_report(root, reg)
    owner_pkg = build_owner_approval_package()
    storage = _storage_status(root)

    validators = {
        "budget_approval": validate_budget_evidence,
        "hardware_evidence": lambda p: validate_hardware_evidence(p, require_real_measurement=True),
        "preflight_real": lambda p: validate_hardware_evidence(p, require_real_measurement=True),
        "corpus_integrity": lambda p: validate_corpus_tokenizer_evidence(p, root=root, evidence_type="corpus_integrity"),
        "tokenizer_integrity": lambda p: validate_corpus_tokenizer_evidence(p, root=root, evidence_type="tokenizer_integrity"),
        "final_launch_approval": lambda p: validate_owner_authorization_evidence(p),
    }

    authorizations = []
    for spec in AUTHORIZATION_SPECS:
        item = {
            **spec,
            "current_status": _owner_status(reg, spec, today),
            "owner_package_status": next((i["status"] for i in owner_pkg["items"] if i["operation"] == spec["operation"]), "PENDING_OWNER_DECISION"),
        }
        authorizations.append(item)

    operational = []
    for spec in OPERATIONAL_SPECS:
        spec_is_price = spec["id"] == "op_real_gpuai_price"
        if spec["evidence_type"].startswith("runtime_storage_probe"):
            if spec["id"] == "op_persistent_volume_mount":
                current = storage
            elif storage["status"] != "PRESENT_VALID":
                current = {
                    "status": "MISSING" if storage["status"] == "MISSING" else "PRESENT_INVALID",
                    "evidence_ids": [],
                    "blockers": [*storage.get("blockers", []), "storage_integrity_checksums_evidence_missing"],
                }
            else:
                current = {
                    "status": "MISSING",
                    "evidence_ids": [],
                    "blockers": ["storage_integrity_checksums_evidence_missing"],
                }
        else:
            validator = _validate_price_evidence if spec_is_price else validators[spec["evidence_type"]]
            current = _evidence_status(reg, spec, today, validator)
        operational.append({**spec, "current_status": current})

    all_items = authorizations + operational
    valid_count = sum(1 for i in all_items if i["current_status"]["status"] == "PRESENT_VALID")
    missing_count = sum(1 for i in all_items if i["current_status"]["status"] == "MISSING")
    invalid_count = sum(1 for i in all_items if i["current_status"]["status"] not in ("PRESENT_VALID", "MISSING"))

    return {
        "format": PHASE20_FORMAT,
        "generated_at": today.isoformat(),
        "execution_allowed": False,
        "training_completed_percent": 0,
        "purpose": "Paquete único de evidencias reales pendientes para autorizar el primer entrenamiento. No contiene aprobaciones, precios ni mediciones inventadas.",
        "source_of_truth": {
            "model_identity": EXPECTED_MODEL_IDENTITY,
            "model_version": EXPECTED_MODEL_VERSION,
            "model_organization": EXPECTED_MODEL_ORGANIZATION,
            "random_initialization_method": "random_from_scratch",
            "canonical_config_path": CANONICAL_CONFIG,
            "canonical_config_sha256": EXPECTED_CANONICAL_CONFIG_SHA256,
            "gsm8k_test_path": GSM8K_TEST_PATH,
            "gsm8k_test_sha256": GSM8K_TEST_SHA256,
            "gsm8k_test_records": GSM8K_TEST_RECORDS,
            "calendar_gate": "removed",
            "provider_allowed": "GPU.ai",
            "publication_destination_if_authorized": HF_DESTINATION,
        },
        "current_state": {
            "evidence_registry_records": len(reg.records),
            "evidence_registry_blocked": len(reg.blocked_records),
            "evidence_items_present_valid": valid_count,
            "evidence_items_missing": missing_count,
            "evidence_items_present_invalid": invalid_count,
            "persistent_volume": storage,
            "readiness_dimensions": readiness["readiness_scorecard"]["dimensions"],
            "technical_preparation_estimate_percent": readiness["technical_preparation_estimate_percent"],
            "training_completed_percent": 0,
            "phase14_pending": p14.get("evidences_pending", []),
        },
        "independent_authorizations_pending": authorizations,
        "operational_evidence_pending": operational,
        "owner_approval_package": owner_pkg,
        "blocked_operations": sorted({op for item in all_items for op in item["blocked_while_missing"]}),
        "no_invented_evidence": True,
        "no_authorizations_generated": True,
        "no_prices_or_measurements_generated": True,
        "no_previous_authorizations_extended_or_reused": True,
        "execution_preconditions": {
            "execution_allowed": False,
            "all_evidence_present_valid": valid_count == len(all_items),
            "all_authorizations_independent": all(i["current_status"]["status"] == "PRESENT_VALID" for i in authorizations),
            "all_operational_evidence_valid": all(i["current_status"]["status"] == "PRESENT_VALID" for i in operational),
            "training_date_window": "no_fixed_calendar_date",
            "requires_separate_explicit_start_authorization": True,
        },
    }


def render_activation_package_markdown(pkg: dict[str, Any]) -> str:
    lines = [
        "# Fase 20 — Paquete de activación y evidencias pendientes",
        "",
        "**Modo:** PREPARACIÓN ÚNICAMENTE · **`execution_allowed=false`** · **Entrenamiento real: 0%**",
        "",
        "> Este paquete no contiene autorizaciones, precios ni mediciones inventadas. Cada estado se deriva del registro F14 y de sondas reales del sistema.",
        "",
        "## Estado actual",
        f"- Evidencias presentes y válidas: **{pkg['current_state']['evidence_items_present_valid']}**",
        f"- Evidencias ausentes: **{pkg['current_state']['evidence_items_missing']}**",
        f"- Evidencias presentes pero inválidas: **{pkg['current_state']['evidence_items_present_invalid']}**",
        f"- Preparación global (dimensiones): **{pkg['current_state']['technical_preparation_estimate_percent']}%**",
        f"- Entrenamiento real: **{pkg['current_state']['training_completed_percent']}%**",
        "",
        "## Autorizaciones independientes pendientes",
        "",
    ]
    for item in pkg["independent_authorizations_pending"]:
        status = item["current_status"]["status"]
        ev = ", ".join(item["current_status"].get("evidence_ids") or []) or "—"
        lines += [
            f"### `{item['id']}` — `{item['operation']}`",
            f"- **Estado actual:** **{status}**",
            f"- **Evidencia válida:** {ev}",
            f"- **Propósito:** {item['purpose']}",
            f"- **Responsable:** {item['responsible']}",
            f"- **Formato esperado:** {item['expected_format']}",
            f"- **Validación:** {', '.join(item['validation_methods'])}",
            f"- **Válida cuando:** {'; '.join(item['valid_when'])}",
            f"- **Bloquea mientras falta:** {', '.join(item['blocked_while_missing'])}",
            "",
        ]

    lines += ["## Evidencias operativas pendientes", ""]
    for item in pkg["operational_evidence_pending"]:
        status = item["current_status"]["status"]
        ev = ", ".join(item["current_status"].get("evidence_ids") or []) or "—"
        lines += [
            f"### `{item['id']}`",
            f"- **Estado actual:** **{status}**",
            f"- **Evidencia válida:** {ev}",
            f"- **Propósito:** {item['purpose']}",
            f"- **Responsable:** {item['responsible']}",
            f"- **Formato esperado:** {item['expected_format']}",
            f"- **Validación:** {', '.join(item['validation_methods'])}",
            f"- **Válida cuando:** {'; '.join(item['valid_when'])}",
            f"- **Bloquea mientras falta:** {', '.join(item['blocked_while_missing'])}",
            "",
        ]

    lines += [
        "## Condiciones de ejecución",
        "- Sin fecha mínima fija: se aplican los gates técnicos y autorizaciones independientes.",
        f"- Proveedor permitido: **{pkg['source_of_truth']['provider_allowed']}** exclusivamente.",
        f"- Config canónica: `{pkg['source_of_truth']['canonical_config_sha256']}`.",
        f"- GSM8K test aislado: `{pkg['source_of_truth']['gsm8k_test_sha256']}` ({pkg['source_of_truth']['gsm8k_test_records']} registros).",
        "- Todas las autorizaciones son independientes, explícitas, vigentes, no revocadas y no heredadas.",
        "- La aprobación final y el inicio del entrenamiento requieren autorización separada.",
        "",
        "**`execution_allowed=false`** — ninguna ruta de este paquete inicia entrenamiento, construye datos, contacta GPU.ai ni publica artefactos.",
    ]
    return "\n".join(lines) + "\n"


def write_activation_package(root: str | Path = ".", out_dir: str | Path | None = None, registry: EvidenceRegistry | None = None, *, today: date | None = None) -> dict[str, str]:
    root = Path(root)
    out = Path(out_dir) if out_dir is not None else root / "docs/model-native/phase20"
    out.mkdir(parents=True, exist_ok=True)
    pkg = build_activation_evidence_package(root, registry, today=today)
    json_path = out / "PHASE20_ACTIVATION_EVIDENCE_PACKAGE.json"
    md_path = out / "PHASE20_ACTIVATION_EVIDENCE_PACKAGE.md"
    json_path.write_text(json.dumps(pkg, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    md_path.write_text(render_activation_package_markdown(pkg), encoding="utf-8")
    return {"json": str(json_path), "markdown": str(md_path), "execution_allowed": False}


def main(argv: list[str] | None = None) -> int:
    import argparse

    parser = argparse.ArgumentParser(prog="atomic-native-phase20-activation")
    parser.add_argument("--root", default=".")
    parser.add_argument("--out-dir", default=None)
    parser.add_argument("--today", default=None)
    args = parser.parse_args(argv)
    today = date.fromisoformat(args.today) if args.today else None
    result = write_activation_package(args.root, args.out_dir, today=today)
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
