# HARDENING AUDIT REPORT — AXYRON ATOMIC GPU Training Preparation

**Rama:** `fix/gpu-training-prep-audit-hardening`  
**Base:** `feat/gpu-training-prep-audit` @ `b5e17cdd6ff200aa6e76aa7bd4c6fc660a3a3db5`  
**Fecha:** 2026-11-11  
**Alcance:** corrección de hallazgos de auditoría independiente (memoria/preflight, gradient checkpointing, checkpoints/reanudación, pruebas, evidencias, preparación distribuida/125K/250B/portabilidad). No GPU de pago, no despliegue, no merge, no publicación de pesos.

## 1. Resumen ejecutivo
- **Implementado y verificado en CPU (parcial):** corrección de `torch_cli --preflight-only` para transmitir `grad_checkpointing` (y parámetros de memoria/entrenamiento efectivo en preflight), estimador de memoria ampliado con separación teórico/estimado/medido, perfiles de overhead CUDA/runtime y advertencias; enriquecimiento de metadatos de checkpoint/reanudación (global step, batch/sequence/lr/grad_checkpointing/dataset manifest hash, RNG CUDA por dispositivo cuando disponible), validación de compatibilidad de reanudación reforzada; módulo de evidencias reproducibles (`evidence.py`); utilidades de preparación distribuida testeables en CPU (`distributed.py`); documentación de hardening/125K/250B/portabilidad.
- **No verificado / bloqueado:** ejecución CUDA real, VRAM pico medida, DDP/FSDP/ZeRO multi-GPU/multi-nodo, backends FlashAttention reales, contexto 125K efectivo, escalado 250B. Sin GPU disponible (`hardware_cli`: `cuda_available:false`).

## 2. Hallazgos corregidos

### 2.1 Estimador de memoria GPU (`resource_estimate.py`)
- **Antes:** estimación principalmente estática (params/grads/AdamW FP32 + activación proxy) y flags limitados; `grad_checkpointing` no afectaba suficientemente el modelo de activación en todos los casos; `mixed_precision_training_floor_gib` no reflejaba overhead mixto en fp32 legacy de forma clara.
- **Después:** `estimate_decoder_resources/estimate_for_config` aceptan `grad_checkpointing`, `grad_accum_steps`, `attention_backend`; calculan bytes teóricos (params/grads/optimizer/master/autocast-cast) y estimados (activaciones con/sin checkpointing, workspace atención por backend, overhead CUDA/runtime proxy, reserved/free en `evaluate_memory_fit`); exponen `estimated_total_gib` (comprehensive) y `total_estimate_gib` (legacy-compatible), `warnings` (long context/cuadrático/no validado), `safety_margin` y recomendación de rechazo por memoria insuficiente vía preflight. `required_memory_gib(..., comprehensive=True)` usado para fit.
- **Límites:** activaciones/workspace/overhead siguen siendo **proxies estimados**, no picos medidos. No modela sharding FSDP/ZeRO/offload real, kernels fused concretos ni comunicación distribuida.

### 2.2 Preflight y gradient checkpointing (`torch_cli.py`, `preflight_cli.py`, `preflight.py`)
- **Hallazgo:** `torch_cli --preflight-only` no transmitía `grad_checkpointing` (y faltaban parámetros efectivos).
- **Corrección:** `torch_cli` pasa `grad_checkpointing`, `grad_accum_steps` (y memoria flags) a `preflight_manifest`; `preflight_cli` expone `--grad-checkpointing`, `--grad-accum-steps`, `--attention-backend`, `--reject-if-insufficient`; `preflight_manifest` devuelve `effective_training_config`, usa estimador con flags, puede rechazar (`reject_if_insufficient=True`) o marcar `ok:false` cuando insuficiente.
- **Verificación:** pruebas unitarias comparan preflight on/off grad checkpointing y propagación de parámetros efectivos; pruebas de CLI preflight actualizadas.

### 2.3 Checkpoints y reanudación (`torch_train.py`)
- **Corrección:** payload/manifest enriquecidos con `global_step`, `dataset_manifest_hash`, metadatos de entrenamiento (`batch_size`, `sequence_length`, `learning_rate`, `grad_checkpointing`, device/precision/accum/scheduler/warmup/clip/min_lr), RNG CUDA capturada por todos los dispositivos (`get_rng_state(i)` cuando disponible). `save_training_checkpoint` acepta kwargs de metadatos adicionales (compatibilidad). Reanudación valida coincidencia de config/model/tokenizer/corpus y parámetros críticos provistos (`training_config`) con error explícito `expected/got`; exige estados críticos presentes; restaura optimizer/scheduler/scaler/RNG CPU/CUDA cuando existen.
- **Límites:** compatibilidad entre versiones de checkpoint dependiente de campos conocidos; reanudación distribuida/shardeada no implementada; verificación de reanudación CUDA real bloqueada sin GPU.
- **No destructivo:** no se eliminan/sobrescriben checkpoints previos fuera del comportamiento existente de nombres (`checkpoint-last/interrupt/step`).

### 2.4 Módulos distribuidos (`distributed.py`, `distributed_cli.py`)
- **Estado real previo:** solo detección de entorno y notas.
- **Implementado ahora (CPU-testable):** contexto/init helper con `init_process_group` condicional por env (`WORLD_SIZE>1`), cleanup, partición determinística de sampler por rank/world/seed/shuffle/drop_last, helper de consistencia de estado entre procesos, helper matemático de all-reduce suma para lógica pura. CLI sigue exponiendo detección.
- **No implementado/validado (a la fecha de este informe histórico):** entrenamiento DDP/FSDP/ZeRO real, wrapping de modelo, sincronización de gradientes en ejecución multi-proceso GPU, sampler integrado al dataloader del trainer, checkpoint shardeado, recuperación multi-nodo. **BLOCKED** por ausencia de multi-GPU/NCCL.
- **Actualización posterior (2026-11-11):** `distributed_train.py` implementa process group, DDP y FSDP; `test_distributed_streaming.py` prueba DDP y resume con Gloo de 2 procesos CPU y sharding por rank. NCCL/multi-GPU físico, FSDP multi-GPU y multi-nodo siguen sin verificar. Ver `STREAMING_PREFLIGHT_REMEDIATION_REPORT.md`.

### 2.5 Evidencias reproducibles (`evidence.py`)
- **Implementado:** generación de registro JSON con `execution_id`, commit, config, hardware, versiones Python/PyTorch/CUDA, hashes (tokenizer/corpus/checkpoint/dataset según se aporten), lineage, métricas, resultado, errores, duración, estado de recuperación y referencias a artefactos; verificación de disponibilidad/hash de binario `.pt` + manifest sin afirmar verificado si falta el binario. Manifiestos separados de binarios pesados.
- **Evidencia generada:** `evidence/gpu-training-prep/hardening-cpu-evidence/evidence-base-smoke.json` referencia evidencia smoke base (manifiestos/hash disponibles; binario `.pt` puede estar ausente por gitignore/tamaño) y captura hardware/versiones actuales.

### 2.6 125K y 250B (preparación arquitectónica/planificación)
- Arquitectura actual: embeddings posicionales absolutos aprendidos, atención causal SDPA estándar, sin KV cache incremental, sin RoPE/ALiBi validado, sin kernels long-context validados. **No compatible con 125K solo por aceptar longitud en config.**
- Plan reforzado en docs: curriculum progresivo (corto→8K→16K→32K→64K→125K) con gates de memoria/throughput/estabilidad/calidad y recuperación needle/retrieval; diseño de escalado 250B con supuestos, fórmulas, incertidumbre y escenarios (sin cotizaciones inventadas).

## 3. Pruebas ejecutadas (CPU)

| Suite / prueba | Resultado |
|---|---|
| `tests.model-native.test_native_preflight` + `test_native_torch_preflight_cli` + `test_phase11_torch` + `test_native_manifest_flow` (tras hardening temprano) | **24 OK** |
| `tests.model-native.test_native_engine` (tras ajuste de regresiones de estimador) | **18 OK** |
| `tests.model-native.test_gpu_prep_hardening_modules` (hardware/distributed/evidence/preflight nuevos) | **9 OK** |
| `python -m unittest discover -s tests/model-native -p 'test_native_*.py'` | **55 OK** |
| `tests.model-native.test_phase11_torch` + `test_gpu_prep_hardening_modules` + `test_t4_prep` | **30 OK** |
| Compilación `python -m py_compile` módulos modificados/añadidos | **OK** |
| `hardware_cli` / evidencia JSON generada | **OK (CPU, sin CUDA)** |

**Pruebas relevantes cubiertas:** preflight on/off grad checkpointing, estimador con batch/seq/precisión/grad ckpt/overhead y rechazo por memoria insuficiente, checkpoints save/load/resume/errores de compatibilidad en flujos existentes, manifest flow, tokenizer/model/inference/eval, hardware/distributed/evidence módulos (CPU), T4 prep coherence.

## 4. Pruebas no ejecutadas / bloqueadas

| Área | Estado | Motivo |
|---|---|---|
| CUDA, bf16/fp16 GPU, GradScaler CUDA, VRAM pico medida, `mem_get_info` real | **BLOCKED** | `cuda_available:false`, sin `nvidia-smi`/GPU |
| Recuperación/reanudación en CUDA multi-dispositivo | **BLOCKED** | sin GPU |
| DDP/FSDP/ZeRO ejecución real, NCCL, multi-nodo, checkpoint shardeado | **BLOCKED** | sin multi-GPU/NCCL/infra |
| FlashAttention/SDPA backends GPU específicos, kernels long-context | **BLOCKED** | sin GPU/instalación/validación |
| Contexto 8K→125K memoria/rendimiento/estabilidad/calidad | **BLOCKED** | requiere GPU+arquitectura long-context validada |
| CI completa (Node/integration/workflows remotos) | **PENDIENTE** | no ejecutada íntegramente en este entorno |

## 5. Cambios incompatibles / compatibilidad
- Se añadieron campos en payload/manifest de checkpoint (`global_step`, `dataset_manifest_hash`, `training.*` ampliado). La carga mantiene compatibilidad con campos principales existentes y verifica hashes/config críticos; checkpoints antiguos que no tengan nuevos campos pueden fallar validaciones estrictas añadidas solo si el flujo de reanudación exige esos campos explícitamente. No se migraron/binarios históricos automáticamente.
- `ResourceEstimate` incluye campos nuevos; consumidores deben usar `to_dict()` o atributos nuevos (`estimated_total_gib`, etc.). `total_estimate_gib` se preserva con semántica legacy-compatible.

## 6. Seguridad y cumplimiento
- Sin modificación de `main/master/rama base`, sin merge/PR, sin reescritura histórica, sin despliegue/infra/Docker, sin contratación GPU, sin publicación de pesos, sin borrado de datasets/checkpoints, sin cambios en `.env`/secretos. No se imprimieron credenciales. Archivos sensibles no versionados.

## 7. Riesgos pendientes
- Estimaciones siguen siendo proxies: riesgo de OOM en GPU real pese a preflight.
- Arquitectura 125K/250B no viable sin rediseño e implementación distribuida/long-context validada.
- Evidencia con binarios `.pt` ausentes no puede verificarse byte-a-byte hasta recuperar artefacto completo (manifiestos/hashes conservados cuando existen).
- Lógica distribuida no probada en ejecución real.

## 8. Próximos pasos
1. Validar en 1 GPU (cuando autorizado): memoria pico real vs estimada, bf16/fp16, interrupción/reanudación, grad checkpointing efectivo.
2. Integrar sampler/checkpointing distribuido y validar DDP en 2+ GPUs; después evaluar FSDP/ZeRO.
3. Diseñar/implementar RoPE/KV cache/atención eficiente y curriculum 8K→125K con mediciones.
4. Ejecutar CI completa y revisión de seguridad antes de merge futuro.
