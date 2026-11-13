# FASE 12 — Preparación de infraestructura y capacidad (AxyronAtomic-v1.0-APEX-AEE)

**Repositorio:** `AxyronAtomic/axyronatomic-platform` | **Rama:** `master` | **Modo:** **PREPARACIÓN ÚNICAMENTE — SIN EJECUCIÓN** (`execution_allowed=false`)

## Objetivo y alcance
Preparar integración de hardware OnlineGPU, planificación de memoria, optimización/configuración de entrenamiento, almacenamiento/recuperación, seguridad, estimación de costos y observabilidad para el primer entrenamiento real, **sin** iniciar entrenamiento, adquirir/incorporar datos, construir corpus/tokenizer, generar pesos/checkpoints, alquilar GPU, consumir créditos ni publicar. Configuración canónica, `packages/aee/src/` y alcances/autorizaciones Fase 8–11 **sin modificar**.

## Estado de ejecución y bloqueos (absolutos)
- `execution_allowed=false`. No ejecutado: adquisición, incorporación, construcción corpus, construcción tokenizer, entrenamiento, evaluación sobre test final, generación de pesos/checkpoints, alquiler GPU, consumo créditos, publicación HF.
- Entrenamiento no antes de **2026-12-01** y requiere **autorización expresa independiente** del propietario.
- Operaciones bloqueadas registradas en `PHASE12_READINESS_REPORT.json` y `tests/model-native/test_phase12_infrastructure_readiness.py`.

## Infraestructura preparada (OnlineGPU, exclusivo)
- Capa de planificación/validación integrada con módulos existentes (`training/native/atomic_native/phase12_infrastructure_readiness.py`; reutiliza `providers.py`, `resource_estimate.py`, `scaling.py`, `hardware.py`, `launch.py`, `execution_gate.py`, `run_metadata.py`, `health.py`): selección de GPU por VRAM/BF16/CUDA/PyTorch/compatibilidad, validación de sondas (VRAM, CUDA, BF16, RAM sistema, almacenamiento/persistencia `/mnt/vol`, límites/recuperación), registro de métricas preparado. **Sin** llamadas API, sin provisión, sin pago, sin instancias, sin proveedores alternativos.
- Inventario/selección/validación en artefactos marcados **`SIMULATED_NOT_MEASURED`** (datos de planificación/pruebas, no inventario vivo ni cotización). Medición real requerida en preflight autorizado sobre instancia OnlineGPU.

## Preparación de entrenamiento (sin ejecutar)
- BF16 mixed precision (sin fallback FP32 silencioso), gradient checkpointing, acumulación de gradientes, SDPA (dispatch runtime no verificado), optimizador AdamW compatible, gestión de batches/streaming, recuperación ante interrupciones, guardado atómico de checkpoints futuros (rename/manifest/hash, solo futuro), reanudación desde checkpoint verificado, logging pérdida/métricas, control NaN/Inf, supervisión de expertos MoE/balanceo. **0 pasos ejecutados, 0 checkpoints generados.**

## Almacenamiento y recuperación
- Raíz persistente `/mnt/vol`; layout preparado para corpus/tokenizer, checkpoints/logs/métricas/eval futuros. SHA-256, sidecars/manifiestos, escrituras atómicas, retención/limpieza segura sin borrar datos existentes, reanudación desde último verificado, aviso reclaim spot (120s) contemplado; compatibilidad de migración futura fuera del VPS. `torch_train.py` ya implementa guardado atómico/verificación de checkpoints (no ejecutado).

## Observabilidad (futura ejecución autorizada)
- Train/val loss, perplexity cuando corresponda, tokens/s, tiempo por etapa, utilización GPU/VRAM/temperatura, throughput, utilización de expertos/balance router, aux/z-loss, normas de gradiente, NaN/Inf. **GSM8K test (1319) aislado y reservado exclusivamente para evaluación final autorizada** (nunca train/tokenizer/vocab/ajuste).

## Artefactos
- `docs/model-native/phase12/PHASE12_INFRASTRUCTURE_READINESS.md` (este), `PHASE12_GPU_CAPACITY_ANALYSIS.md`, `PHASE12_COST_ESTIMATION.md`, `PHASE12_SECURITY_CONTROLS.md`, `PHASE12_READINESS_REPORT.json`
- `training/native/atomic_native/phase12_infrastructure_readiness.py`, `tests/model-native/test_phase12_infrastructure_readiness.py`

## Conclusión
Infraestructura y capacidad **preparadas y validadas estáticamente** para inicio controlado cuando el propietario lo autorice (≥2026-12-01, autorización expresa independiente, ejecución permitida de forma auditada). Ninguna operación prohibida realizada.
