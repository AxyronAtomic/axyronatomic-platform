# FASE 16 — Informe de verificación

## Pruebas ejecutadas (estáticas/unitarias/integridad, fixtures temporales aislados)
- `PYTHONPATH=training/native pytest -q tests/model-native/test_phase14_evidence_registry.py tests/model-native/test_phase13_launch_protocol.py tests/model-native/test_phase15_training_orchestrator.py tests/model-native/test_phase15_checkpoint_integrity.py tests/model-native/test_phase15_recovery_protocol.py tests/model-native/test_phase15_metrics.py tests/model-native/test_phase16_checkpoint_hardening.py tests/model-native/test_phase16_recovery_hardening.py tests/model-native/test_phase16_metrics_hardening.py tests/model-native/test_phase16_orchestrator_evidence_hardening.py`

Cobertura añadida/reforzada: manifiesto válido con archivos íntegros, alteración de manifiesto, archivo modificado/ausente, traversal, duplicado, tamaño incorrecto, config incompatible, checkpoint externo/importado, parcial/no verificable, almacenamiento no verificado, verificación real requerida, selección de último íntegro compatible, pasos inválidos, NaN/Inf, MEASURED sin procedencia, timestamp inválido, tipos/rangos/contradicciones, autorización revocada, hash incorrecto/recarga, evidencias operativas incompatibles (HW/preflight contexto), config canónica vs hash esperado, contaminación GSM8K prohibida, `execution_allowed=false` en planificación/recuperación/selección.

## Verificación de archivos reales (checkpoints)
`validate_checkpoint_manifest(..., verify_files=True, base_dir=...)` comprueba existencia, ruta segura (sin traversal/escape/symlink), tamaño y SHA-256 reales. `select_latest_integral_checkpoint`/`plan_recovery` solo eligen candidatos `RECOVERY_ELIGIBLE` (archivos íntegros verificados y compatibles); manifiesto solo ⇒ no elegible.

## Estado
- Recuperación/métricas/orquestador/registro: endurecidos, fail-closed, sin ejecución.
- Gates F13/F15: bloqueados según evidencias/autorizaciones reales pendientes; config canónica intacta (sha256 `72777caa…9980e`).
- Entrenamiento realizado: **0%**. `execution_allowed=false`.
