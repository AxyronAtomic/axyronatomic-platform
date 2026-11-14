# FASE 15 — Orquestación del primer entrenamiento real (preparación, sin ejecución)

**Modo:** `PLANNING_AND_VALIDATION_ONLY`, **`execution_allowed=false`**, sin activación automática de etapas.

## Orquestador
- `training/native/atomic_native/phase15_training_orchestrator.py` (`plan_training_orchestration`)
- Coordina (validación/planificación únicamente) las dependencias ordenadas:
  1. Fecha permitida (>= 2026-12-01, target explícito)
  2. Autorizaciones independientes y verificables (sin herencia/promoción técnica)
  3. Presupuesto aprobado y compatible (OnlineGPU, precio real confirmado)
  4. OnlineGPU verificado
  5. Hardware y preflight reales (`MEASURED|PROVIDER_CONFIRMED`, nunca simulado)
  6. Corpus autorizado y validado (evidencia ejecutada/verificada futura con autorización independiente e integridad)
  7. Tokenizer autorizado y validado (ByteBPE 8192, train-only)
  8. Configuración canónica intacta (`configs/training_axyron_first_real_training_v1.json`)
  9. Inicialización aleatoria desde cero (planificada)
  10. Entrenamiento real (planificado, no ejecutado)
  11. Evaluación autorizada (planificada; GSM8K test 1319 aislado, solo evaluación final autorizada)
  12. Recuperación y consolidación (planificada)
  13. Aprobación/publicación independiente (planificada)

Cada etapa exige dependencias previas; ninguna salta gates ni activa la siguiente. Integra gates F13 y evaluación de evidencias F14 (fail-closed).

## Correcciones aplicadas a Fase 14 (integridad)
- `validate_owner_authorization_evidence`: exige `revocation_or_validity` explícito/verificable, fecha, procedencia (source/method), consistencia revocación/caducidad; rechaza heredadas y promoción técnica.
- `EvidenceRegistry.from_dict/register/save/load`: validación al cargar (formato/identidad/hash/revocación/fechas), rechazo de duplicados/malformados, no confianza en estado declarado, auditoría validada, integridad SHA-256, escritura atómica (tmp+verify+replace), registros bloqueados si no demostrable, revocación persiste y no se reactiva.
- Contadores de preparación: solo evidencias que superan validadores específicos (owner/budget/hardware/preflight real), no validez genérica.
- Corpus/tokenizer: separación preparación / futura construcción autorizada / ejecutada verificada; ByteBPE 8192 train-only; construcción futura/ejecutada requiere autorización independiente declarada, referencia, alcance, procedencia e hashes de integridad. Sin descarga/construcción en esta fase. GSM8K test aislado.
