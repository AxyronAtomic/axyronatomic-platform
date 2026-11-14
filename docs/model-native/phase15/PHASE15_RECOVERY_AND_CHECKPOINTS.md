# FASE 15 — Recuperación y checkpoints (preparación, sin generación)

**Sin ejecución:** no se generan pesos ni checkpoints.

## Integridad de checkpoints
- `training/native/atomic_native/phase15_checkpoint_integrity.py`
- Manifiesto `axyron-phase15-checkpoint-manifest-v1`: `checkpoint_id`, config/hash, `global_step`, archivos con `sha256`/tamaño/rol, `atomic_write=true`, componentes de estado (model/optimizer/scheduler/MoE/RNG), procedencia (sin pesos externos, init aleatoria), `integrity_sha256`.
- Validación fail-closed: formato, hashes, config compatible, sin pesos externos, componentes completos, escrituras atómicas, rechazo de corrupción/duplicados/manifiestos incompatibles.
- Selección del último checkpoint íntegro (por `global_step`) solo entre manifiestos válidos.

## Recuperación
- `training/native/atomic_native/phase15_recovery_protocol.py`
- Escenarios cubiertos: interrupción de instancia, pérdida de conexión, terminación inesperada, fallo de almacenamiento, corrupción de archivos, escritura interrumpida.
- Política: reanudar desde último checkpoint íntegro cuando verificado; bloquear y exigir reverificación ante fallo de almacenamiento; rechazar parciales/corruptos/externos/incompatibles y hacer fallback o bloquear si no hay íntegro. Planificación/validación únicamente, sin reanudación ejecutada.
