# AXYRON ATOMIC — Auditoría y preparación para entrenamiento en GPU de pago

**Fecha:** 2026-11-11  
**Actualización correctiva:** `fix/gpu-preflight-streaming-remediation` — manifiesto compacto sin textos, verificación JSONL progresiva, streaming de extremo a extremo, partición real por rank con Gloo de 2 procesos, plan balanceado de ventanas/microbatches, fallo coordinado ante shard insuficiente, resume DDP CPU con hash de plan, tokenizer con cota explícita y horizonte de scheduler persistido. Ver `STREAMING_PREFLIGHT_REMEDIATION_REPORT.md` para estados y límites.
**Rama original auditada:** `feat/gpu-training-prep-audit`
**Base auditada:** `master` / HEAD de trabajo en rama de preparación (sin commits a `main`/`master`)  
**Alcance:** auditoría del motor nativo y GPU Bridge, preparación reproducible en CPU, documentación para futura ejecución en GPU de pago. **No se alquiló GPU, no se generaron gastos, no se desplegó, no se publicaron pesos.**

## 1. Estado inicial (resumen)

- Repositorio monorepo (`apps/`, `packages/`, `training/native/`, `docs/`, `tests/`) con motor nativo Python en `training/native/atomic_native/` y puente/control de GPU en `packages/gpu-bridge/` (TypeScript, contratos/protocolo/persistencia draft).
- Identidad oficial del modelo: **AXYRON ATOMIC — Autonomous Evolution Engine** (`init=random`, decoder-only, tokenizer/corpus propios; sin pesos base/profesor/distilación externos según contrato de código/docs).
- Objetivos 250B parámetros y 125K contexto: **objetivos futuros, no implementados/entrenados/validados**.
- Entorno de esta ejecución: Linux, Python 3.12.3, sin `nvidia-smi`, PyTorch CPU instalado en venv aislado `/tmp/ax-venv` (`torch 2.15.0+cpu`, CUDA no disponible). `distributed` backends reportados por torch: gloo disponible, nccl/mpi no (sin GPU).

## 2. Auditoría por componente (Fase 1)

| Componente | Estado | Evidencia observada | Riesgos / brechas |
|---|---|---|---|
| Arquitectura Transformer nativa | IMPLEMENTADO (experimental) / PARCIAL para 125K | `training/native/atomic_native/torch_model.py`: decoder causal, embeddings token+posición absolutos aprendidos, pre-LN, atención causal vía `F.scaled_dot_product_attention`, MLP GELU, init determinista local, `context_length` validado hasta 125000 en config. | Sin RoPE/ALiBi/estrategia long-context validada; embeddings posicionales absolutos y atención estándar no demuestran viabilidad 125K; sin KV cache en generación; memoria/throughput 125K no medidos. |
| Tokenizer propio | IMPLEMENTADO / VERIFICADO en pruebas CPU | `tokenizer.py`: BPE incremental, roundtrip UTF-8, tokens especiales opcionales y métricas; entrenado solo con split train. | Vocabulario 65.536 no entrenado/validado por falta de corpus autorizado. |
| Procesamiento y validación del corpus | IMPLEMENTADO / VERIFICADO en pruebas CPU | `corpus.py`, `dataset.py`, `dataset_cli.py`, `manifest_io.py` y `compact_manifest.py`: JSONL autorizado, validación de referencia, normalización, deduplicación, splits reproducibles, manifiesto compacto v2 sin textos, verificación progresiva con hashes/conteos/duplicados en SQLite y `assert_no_contamination` legacy. | La validación de forma de autorización **no** equivale a suficiencia legal; no hay corpus de producción auditado cargado. El flujo compacto exige tokenizer preentrenado. |
| Trainer PyTorch | IMPLEMENTADO / PARCIAL | `torch_train.py`: AdamW, scheduler, grad accumulation, clipping, validación, checkpoints/resume. **Remediación:** streaming de extremo a extremo desde manifiesto compacto, `dataset_state`, rank/world reales, scheduler horizon persistido, DDP/FSDP en código, grad checkpointing. | DDP de 2 procesos CPU/Gloo probado con resume; sin medición GPU; NCCL/FSDP multi-GPU y TP/PP no verificados. |
| Checkpoints y recuperación | IMPLEMENTADO / VERIFICADO en pruebas CPU | `torch_train.py`, `checkpoint.py` (legacy JSON), `growth.py`: guarda modelo/optimizer/scheduler/RNG/GradScaler cuando aplica, config/tokenizer/corpus hashes, linaje, métricas, SHA-256 de artefacto + manifest, escritura atómica por artefacto, lectura/verificación de integridad, rechazo de manifiesto/payload inconsistente, reanudación con checks. Smoke: checkpoint íntegro, resume de step 2 a 3 verificado. | Escritura atómica separada para `.pt` y `.manifest.json` (ventana entre ambos cubierta por verificación fail-closed); retención/versionado de múltiples checkpoints depende de configuración/intervalos; recuperación multi-nodo/object storage no validada. |
| Inferencia | IMPLEMENTADO (básico) / VERIFICADO en smoke CPU | `inference.py`, `infer_cli.py`: carga checkpoint verificado, temperature/top-k/top-p, seed, truncación a contexto, EOS opcional. Smoke genera tokens con seed reproducible. | Sin KV cache (recomputa contexto completo por token), sin batching/serving optimizado, sin cuantización/streaming productivo validado. |
| Evaluación y benchmarks | IMPLEMENTADO (básico) / VERIFICADO en smoke CPU | `evaluate.py`, `eval_cli.py`: loss/perplexity por splits, suite de dominios con cross-entropy sobre tokens de completion (prompt como contexto), reporte JSON, comparación de checkpoints. Smoke eval train/val/test OK. | No hay benchmarks externos/independientes, robustez/adversarial, ni evaluación de capacidades reales del modelo objetivo. |
| Gestión de memoria | IMPLEMENTADO (estimación/preflight) / PARCIAL | `resource_estimate.py`: estimación FP32/AdamW, overhead autocast, activaciones proxy, checkpoints, chequeo contra memoria total/libre suministrada o CUDA `mem_get_info` antes de crear modelo; `preflight.py`/CLIs; **añadido:** reporte de `grad_checkpointing` en preflight CLI/resultado. | Activaciones son proxy, no pico medido; gradient checkpointing no recalcula estimación de activación automáticamente; sin profiling real. |
| Compatibilidad CUDA | PARCIAL / BLOQUEADO en entorno | `torch_train.resolve_device`, detección dtype fp16/bf16; **añadido:** `hardware_cli` (`training/native/atomic_native/hardware.py`) detecta torch/CUDA/dispositivos/backends recomendados. Ejecución actual: `cuda_available=false`, `torch 2.15.0+cpu`. | No hay GPU/CUDA en este entorno: compatibilidad CUDA no ejecutada. |
| Entrenamiento multi-GPU | PARCIAL / PROBADO_EN_CPU solo Gloo | `distributed_train.py` implementa process group, DDP y FSDP; `torch_train.py` inicializa antes de resolver streams y usa rank/world reales; `plan_balanced_streams` fija el mínimo global de ventanas y el mismo número de microbatches; `test_distributed_streaming.py` ejecuta DDP Gloo de 2 procesos, documentos desiguales, fallo coordinado, partición disjunta y resume con hash de plan. | NCCL/multi-GPU físico, escalado y FSDP multi-GPU no verificados; FSDP resume bloqueado; TP/PP no integrados. |
| GPU Bridge | IMPLEMENTADO (software/protocolo local) / PARCIAL | `packages/gpu-bridge/src/*`: contratos, auth/hash canónico/idempotencia, control de jobs/checkpoints/storage adapters/contracts, persistencia Postgres draft, transporte HTTP worker client, experiment config, provider adapters (preparación). Docs `docs/GPU_BRIDGE.md`, `docs/gpu-bridge/*`. | Sin validación PostgreSQL real, sin object storage cloud real, sin control plane/worker Colab/GPU desplegado ni entrenamiento remoto real; API/estado Node/SQLite no declara compatibilidad Workers directa. |
| Configuración y gestión de experimentos | IMPLEMENTADO / PARCIAL | Manifiestos de corpus con hash/seed/splits; configs dataclass y CLIs; linaje JSON; `t4_test`/`t4_progressive` configs/scripts/notebooks (manuales); experiment config en gpu-bridge TS. | Falta un registro de experimentos unificado con métricas/hardware/artefactos versionados en producción; configs T4/progressive contenían `init=random_normal` (corregido a `random` donde aplica, compatibilidad mantenida en scripts de publicación/progresivo). |

## 3. Diferencias documentación vs código (hallazgos)

- Docs históricas mencionan Qwen/LoRA/Modal scaffold para rutas previas de inferencia (p.ej. `GPU_PROVIDERS.md`, `docs/AXYRON_ATOMIC_2_AUDIT.md`); el **motor nativo** de entrenamiento (`training/native`) es independiente y mantiene contrato `init=random` sin base externa. Riesgo de confusión de identidad/ruta si se mezclan artefactos.
- Reportes previos declaran preparación/no-validación de GPU real; consistente con esta auditoría.
- `preflight_cli.py` usaba `init="random_normal"` (rechazado por `AtomicModelConfig.validate()`); corregido a `init="random"`.
- `training/native/t4_test/t4_safe_config.json` y scripts de `t4_progressive` usaban/comprobaban `random_normal`; normalizados/compatibilizados con `random`.
- El modelo usa embeddings posicionales absolutos (`nn.Embedding`); aceptar `context_length=125000` en config **no** implica soporte eficiente/validado de 125K (memoria cuadrática de atención estándar, tabla posicional enorme, sin RoPE/KV cache optimizado).

## 4. Cambios realizados en esta rama

- **Correcciones de consistencia:** `training/native/atomic_native/preflight_cli.py` (`init=random`); `training/native/t4_test/t4_safe_config.json` (`init=random`); compatibilidad `random`/`random_normal` en comprobaciones de linaje de `training/native/t4_progressive/progressive_train.py` y `publish_hf.py`.
- **Gestión de memoria/entrenamiento:** `training/native/atomic_native/torch_model.py` añade `gradient_checkpointing` por bloque (activation checkpointing, `use_reentrant=False`); `torch_train.py`, `torch_cli.py`, `preflight.py`, `preflight_cli.py` exponen/propagan flag y lo registran en config/reporte cuando aplica.
- **Hardware y preparación distribuida:** nuevos `training/native/atomic_native/hardware.py`, `hardware_cli.py`, `distributed.py`, `distributed_cli.py` (detección/inspección, sin ejecución distribuida).
- **Evidencia local:** `evidence/gpu-training-prep/cpu-smoke-run/` con manifiesto/corpus aislado, entrenamiento, reanudación, inferencia, evaluación y logs (CPU).
- **Documentación:** este informe y documentos complementarios en `docs/gpu-training-prep/`, plantillas de proveedores alternativos retiradas; OnlineGPU es la única ruta vigente.
- **Higiene:** `.gitignore` actualizado para ignorar artefactos locales de evidencia pesados/venvs temporales según necesidad.

## 5. Pruebas ejecutadas y resultados

| Prueba | Comando / método | Resultado |
|---|---|---|
| Hardware detect | `PYTHONPATH=training/native ... python -m atomic_native.hardware_cli` | **OK**: CPU, torch 2.15.0+cpu, CUDA no disponible, 0 GPUs. |
| Distributed env detect | `... python -m atomic_native.distributed_cli` | **OK**: single_process, gloo disponible, nccl/mpi no, FSDP readiness pendiente. |
| Preflight unit tests | `unittest tests.model-native.test_native_preflight` | **OK** (5 tests). |
| Checkpoint/torch unit tests | `unittest tests.model-native.test_phase11_torch` | **OK** (11 tests). |
| Suite nativa `test_native_*.py` | `unittest discover -s tests/model-native -p 'test_native_*.py'` | **OK** (55 tests). |
| Smoke pipeline oficial | `python tests/model-native/smoke_native_pipeline.py` | **OK**: ingest→train→checkpoint→infer→eval, integrity/corpus verified, test split no usado en training. |
| Entrenamiento reproducible CPU (manual evidencia) | `dataset_cli ingest` + `torch_cli` 2 pasos + resume +1 paso | **OK**: step 3 final, checkpoints/manifests/lineage escritos, hash de integridad en manifest. |
| Reanudación verificada | `--resume checkpoint-last.pt` | **OK**: continúa a step 3 con mismos artefactos/config/hash lineage. |
| Inferencia | `infer_cli` con seed 7 | **OK**: generación ejecutada, metadata de checkpoint/integridad reportada (texto sin significado por pesos casi aleatorios). |
| Evaluación reproducible (splits) | `eval_cli` sobre manifest | **OK**: reporte JSON train/val/test generado. |
| Gradient checkpointing | `torch_cli --grad-checkpointing` (1 paso CPU) | **OK**: entrenamiento completa y registra `grad_checkpointing: true`. |
| Preflight + estimación | `preflight_cli` (bf16, batch 2) | **OK**: manifest verificado, estimación y reporte sin iniciar entrenamiento. |
| Errores de config detectados antes de entrenar | observado en tests/CLI (`init_must_be_random`, hashes, splits, memoria insuficiente con override off, etc.) | **OK/PARCIAL** según casos cubiertos por tests y validaciones existentes. |

## 6. Pruebas no ejecutadas y motivos

| Prueba | Motivo |
|---|---|
| Compatibilidad CUDA/GPU real (nvidia-smi, kernels, bf16/fp16 en GPU) | No hay GPU/CUDA en el entorno; prohibido alquilar GPU. |
| Entrenamiento multi-GPU DDP/FSDP/ZeRO | DDP CPU/Gloo de 2 procesos probado; FSDP/ZeRO y NCCL físico no verificados. |
| Multi-nodo, NCCL, object storage cloud real, PostgreSQL real de gpu-bridge | Sin infraestructura/credenciales/entorno autorizado; fuera de alcance seguro local. |
| Validación 125K real (memoria, throughput, calidad, needle retrieval) | Requiere arquitectura long-context adecuada y GPU(s) con memoria suficiente; no medible en CPU. |
| Suite completa `python -m unittest discover tests/model-native` / tests TS/integration/full CI | Tiempo/dependencias (Node/DB services pueden requerir setup); se ejecutaron suites nativas críticas y smoke. CI completo debe correr en PR/entorno CI. |

## 7. Clasificación de criterios de aceptación

| # | Criterio | Estado | Justificación breve |
|---|---|---|---|
| 1 | Auditoría completa del motor | **IMPLEMENTADO** | Inventario y análisis por componente, brechas y doc-vs-código en este informe. |
| 2 | Entrenamiento pequeño reproducible | **VERIFICADO** | Smoke pipeline y run CPU con corpus autorizado de fixture, seed/config fijas, loss/eval registrados. |
| 3 | Compatibilidad GPU comprobada cuando haya hardware disponible | **BLOQUEADO** | Sin GPU en entorno; se añadió detección de hardware y checks previos. |
| 4 | Configuración de precisión mixta | **IMPLEMENTADO / PARCIAL** | bf16/fp16 soportados en código (fp16 CUDA+scaler), bf16 CPU probado en suite previa; sin verificación GPU real. |
| 5 | Gestión de memoria | **IMPLEMENTADO / PARCIAL** | Estimaciones, preflight, memory-check CUDA, gradient checkpointing añadido; activaciones no medidas. |
| 6 | Checkpoints íntegros | **VERIFICADO** | SHA-256 + manifest, verificación fail-closed, smoke/resume y tests de checkpoint. |
| 7 | Reanudación verificada | **VERIFICADO** | Resume step 2→3 en evidencia CPU. |
| 8 | Inferencia funcional | **VERIFICADO** | `infer_cli` ejecutado sobre checkpoint íntegro. |
| 9 | Evaluación reproducible | **VERIFICADO** | `eval_cli` produce reporte JSON; suite de tests de evaluación nativa aprobada. |
| 10 | Preparación distribuida demostrada o limitaciones documentadas | **PARCIAL** | DDP de 2 procesos CPU/Gloo probado con sharding, plan balanceado, fallo coordinado y resume; FSDP/ZeRO/NCCL/multi-nodo no verificados. |
| 11 | Arquitectura de contexto largo diseñada y evaluada según pruebas disponibles | **PARCIAL** | Límite config 125K y análisis de brechas (RoPE/KV cache/atención eficiente/curriculum) documentados; sin pruebas 125K reales. |
| 12 | Estimación de recursos y costes | **IMPLEMENTADO** | Ver `ECONOMIC_FEASIBILITY.md` (estimaciones teóricas, escenarios). |
| 13 | Pruebas automatizadas | **VERIFICADO (parcial)** | Suites nativas clave y smoke ejecutadas en CPU; CI completa no re-ejecutada íntegramente en este entorno. |
| 14 | Documentación operativa para contratar GPU posteriormente | **IMPLEMENTADO** | `GPU_DEPLOYMENT_RUNBOOK.md`, plantillas de proveedor, checklist de seguridad/apagado. |

## 8. Estado real de preparación para GPU de pago

**PARCIAL / NO LISTO para entrenamiento de gran escala**, pero con base técnica mejor preparada para experimentos pequeños/medianos controlados en GPU cuando se contrate:

- **Listo para intentar (con GPU):** preflight, ingest verificado, entrenamiento pequeño desde cero, checkpoints/rehydration, inferencia/eval, precision flags, gradient checkpointing, detección de hardware.
- **No listo/verificado:** CUDA en hardware real, throughput/VRAM pico, multi-GPU distribuido real (FSDP/ZeRO), 125K efectivo, entrenamiento largo, corpus de producción con derechos auditados, object storage/cloud recovery productivo, escalado 10B+ y 250B.

## 9. Riesgos pendientes

- Pérdida/corrupción operacional en almacenamiento no duradero o copia incompleta entre `.pt` y manifest si falla infraestructura externa (mitigado localmente por verificación; requiere almacenamiento atómico/durable en cloud).
- OOM o configuración inválida en GPU si no se respeta preflight/memory-check y límites de contexto/batch.
- Afirmar 125K/250B sin arquitectura de memoria/atención/cómputo distribuido validada.
- Contaminación legal/datos si se ingesta corpus sin autorización verificable real.
- Deriva documentación/código entre rutas legacy (Qwen/LoRA) y motor nativo.
- Costes descontrolados si se lanza entrenamiento sin límites, monitoreo y apagado automático.

## 10. Próximos pasos recomendados

1. Ejecutar CI completa en PR y revisar fallos específicos del entorno.
2. En GPU de bajo coste/controlada: validar CUDA, bf16/fp16, VRAM pico, throughput, gradient checkpointing, checkpoint/resume bajo interrupción real.
3. Implementar y validar DDP (mínimo) antes de FSDP/ZeRO; medir scaling efficiency.
4. Diseñar/implementar long-context (RoPE/NTK/YaRN u alternativa justificada + atención eficiente/KV cache) y evaluar en contextos crecientes (4K→32K→…).
5. Formalizar registro de experimentos, almacenamiento remoto de checkpoints con verificación, y runbooks de apagado/coste.
6. Preparar corpus autorizado de producción con auditoría legal/técnica antes de entrenamientos significativos.
7. Solo tras mediciones reales, actualizar estimaciones económicas y plan de escalado.
