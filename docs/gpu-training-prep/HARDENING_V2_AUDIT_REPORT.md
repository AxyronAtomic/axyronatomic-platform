# HARDENING V2 AUDIT REPORT

- **Base corregida:** `fix/gpu-prep-hardening-v2` sobre commit publicado `7e455802d2383d1cfbcaf1ecaa14bbeef366a3f6` (no reescrito). Nuevos commits añadidos sobre la misma rama.
- **Entorno de verificación:** Linux, Python 3.12.3, CPU-only (`cuda_available:false`, sin `nvidia-smi`), `torch 2.15.0+cpu` (`/tmp/ax-venv`, `PYTHONPATH=training/native`).
- **Restricciones respetadas:** sin GPU/contratación, sin deploy/infra/Docker, sin PR/merge, sin modificar `main/master` ni ramas previas, sin secretos, sin publicar pesos, sin borrar datos/checkpoints.

## 1. Hallazgos de auditoría y correcciones aplicadas

### 1.1 Estimador de memoria / backends de atención (corregido)
- **Problema:** riesgo de asumir reducción de memoria para Flash/Efficient/xFormers sin garantía de ejecución real.
- **Corrección (`training/native/atomic_native/resource_estimate.py`):**
  - Resolución explícita `requested/available/selected/effective/effective_verified` (`BackendSelection`, `resolve_attention_backend`).
  - **No se asume reducción** de kernels eficientes salvo `effective_backend` verificado. El modelo nativo usa dispatch SDPA no forzado; backends flash/efficient/xformers/SDPA no verificados usan **estimación conservadora compatible con atención materializada** (scores cuadráticos `batch*n_heads*seq^2*layers`, overheads/proxies).
  - Warnings: `attention_backend_runtime_dispatch_not_verified_conservative_materialized_estimate_used`, `requested_efficient_attention_not_verified_no_memory_reduction_assumed`, escalado cuadrático en contextos altos.
  - Separación `THEORETICAL/ESTIMATED/NOT_MEASURED` en supuestos/salida; parámetros `device`, `n_heads`, `head_dim`, `strict_backend`.
- **Pendiente/Bloqueado:** verificación de dispatch/kernel efectivo y picos VRAM reales requieren CUDA/GPU (`NOT_VERIFIABLE` en CPU).

### 1.2 Preflight (corregido)
- **Problema:** detección/estimación forzada a CPU y confusión entre estimación y medición.
- **Corrección (`training/native/atomic_native/preflight.py`, `preflight_cli.py`, `torch_cli.py`):**
  - `device` objetivo configurable (no forzado a CPU).
  - Diferenciación explícita: `target_device`/`estimate_scope` (`cpu_estimate|gpu_estimate|device_estimate`), estimación de recursos siempre marcada como estimada; memoria de entrada diferenciada como `memory_measured`/`memory_source` (`caller_provided_not_measured` vs `measured_runtime`) y clase `provided_memory_fit_estimate` vs `measured_memory_fit`.
  - `--memory-measured` en CLIs para marcar valores realmente medidos; `--device` propagado. Se mantiene rechazo/`ok=false`+error ante insuficiencia estimada según flags.
- **Pendiente/Bloqueado:** medición real de memoria CUDA/GPU y validación de ajuste real requieren hardware (`NOT_VERIFIABLE`).

### 1.3 Recuperación de checkpoints (corregido/endurecido)
- **Problema:** posibilidad de continuar silenciosamente sin estados requeridos o con config incompatible.
- **Corrección (`training/native/atomic_native/torch_train.py`):**
  - Validación estricta de compatibilidad: hashes/config (dict/hash), paso, estados críticos (`model_state`,`optimizer_state`,`config`), y campos críticos de `training_config` cuando presentes (`precision, grad_accum_steps, scheduler_type, max_grad_norm, min_lr_ratio, grad_checkpointing, batch_size, sequence_length, corpus_verified`); mismatch/faltantes -> error explícito (no continuación silenciosa).
  - **Scheduler:** si se provee scheduler para reanudar, su estado guardado es requerido (`resume_missing_scheduler_state`) salvo `allow_legacy_incomplete=True` explícito (modo legacy).
  - **Scaler/FP16:** requiere scaler y `grad_scaler_state` cuando precisión/config lo exige; rechaza scaler no aplicable.
  - Restauración RNG explícita cuando hay estado: Python, `torch` CPU, NumPy (best-effort si disponible), CUDA per-device/all cuando CUDA disponible; errores explícitos en fallos de restauración torch/CUDA.
  - Guardado enriquecido: `config_hash`, `critical_state`, metadatos de atención y captura RNG; tolerancia solo explícita para checkpoints históricos incompletos.
- **Pendiente/Bloqueado:** restauración/verificación RNG CUDA y reanudación en multi-GPU/sharded no verificables sin CUDA/multi-GPU.

### 1.4 Distributed (`training/native/atomic_native/distributed.py`) (completado a nivel documentación/estado CPU)
- Separa y reporta estados: **detección, preparación, inicialización, implementación, ejecución, verificación** (con `NOT_VERIFIED` donde aplica).
- Declara explícitamente: helpers CPU-testables disponibles; `ddp/fsdp/zero/distributed sampler/checkpoint sharding` **NO integrados en `torch_train.py`**; **no se afirma DDP integrado/ejecutado/verificado**. Ejecución multi-GPU/NCCL/multi-nodo: **NO_EJECUTADO / NOT_VERIFIED / BLOQUEADO**.

### 1.5 Evidencia previa con timestamp investigado (no modificado falsamente)
- Archivo histórico: `evidence/gpu-training-prep/hardening-cpu-evidence/evidence-base-smoke.json` (en `b1ac5aa`, schema v1).
  - `timestamp_utc`: `2026-11-11T01:16:21Z`
  - `commit` referenciado: `b5e17cdd...`
  - Commit que introdujo el archivo: `b1ac5aa430ca4536f950afb8cbc44de57076ad31` (Author/CommitDate `2026-11-11 01:18:59 +0000`).
- **Hallazgo:** el timestamp registrado **no es futuro respecto al commit que lo contiene** (01:16:21Z < 01:18:59Z); antecede al commit ~2m38s, compatible con generación previa y commit posterior en la misma ventana, o con desfase de reloj menor.
- **Causa determinable:** no concluyente desde metadatos git disponibles; solo se puede establecer la relación temporal con el commit/contenido.
- **Acción:** **no se modificó el registro histórico** (no falsificación). La investigación y estado se documentan aquí y en V2 acceptance; evidencias V2 usan esquema/estados endurecidos.

## 2. Pruebas ejecutadas (CPU, verificadas)

| Suite/comando | Resultado |
|---|---|
| `python3 -m py_compile training/native/atomic_native/{resource_estimate,preflight,preflight_cli,torch_cli,torch_train,torch_model,evidence,distributed}.py tests/model-native/test_gpu_prep_hardening_v2_regressions.py` | OK |
| `PYTHONPATH=training/native ... -m unittest tests.model-native.test_gpu_prep_hardening_v2_regressions` (16) | OK |
| `... -m unittest tests.model-native.test_gpu_prep_hardening_modules` (9) | OK |
| `... -m unittest tests.model-native.test_native_engine tests.model-native.test_phase11_torch` (29) | OK |
| `... -m unittest tests.model-native.test_native_preflight tests.model-native.test_native_torch_preflight_cli` (7) | OK |
| `... -m unittest discover -s tests/model-native -p "test_native*.py"` (55) | OK |
| `... -m unittest tests.model-native.test_t4_prep` (10) | OK |

**Nuevas regresiones añadidas:** `tests/model-native/test_gpu_prep_hardening_v2_regressions.py` cubre estimador conservador sin reducción para flash/efficient/xformers/SDPA no verificados, preflight con `device` y memoria medida vs provista, rechazo de resume por scheduler/scaler/optimizer-state/config/hash/críticos ausentes o incompatibles, carga explícita en modo legacy para checkpoint histórico incompleto, y separación de estados distributed sin afirmar DDP integrado.

## 3. Revisión de cambios y secretos
- `git diff --stat` revisado (cambios acotados a módulos nativos, tests y docs de hardening V2).
- Búsqueda de patrones sensibles en diff (`AKIA`, `ghp_`, `sk-`, claves privadas, `password/token=`): **sin hallazgos**.

## 4. Límites, no verificado y bloqueos
- **NO VERIFICABLE/BLOQUEADO (sin GPU/CUDA):** VRAM/picos reales, dispatch/kernel efectivo flash/efficient/xformers, NCCL/multi-GPU/multi-nodo, DDP/FSDP/ZeRO ejecución/sync/sharding/reanudación distribuida, restauración RNG CUDA en GPU, validación 8K→125K y 250B, throughput/coste real.
- El estimador y preflight son **proxies/estimaciones** (salvo valores marcados medidos por fuente externa en preflight); no sustituyen profiling instrumentado.
- Arquitectura/modelo/trainer actuales: sin integración DDP/FSDP/ZeRO, sin soporte long-context 125K validado.
