# AXYRON FIRST TRAINING V1 — estado de preparación y validación (CPU)

**Rama de trabajo:** `mission/axyron_first_training-v1-prep`  
**Base:** commit PR60 `5a3368fb02a8c682a5cf46968f66db136e2131ce` (`fix/gpu-preflight-streaming-remediation`)  
**Fecha de evidencia local:** 2026-11-11 (entorno de ejecución, CPU)  
**Alcance:** primer entrenamiento experimental reproducible y verificable desde inicialización aleatoria con arquitectura MoE nativa reducida. **No** es entrenamiento definitivo 250B ni validación 125K.

## Clasificación honesta

| Área | Estado | Evidencia |
|---|---|---|
| Mitigación TOCTOU manifiesto compacto (PR60) | IMPLEMENTADO / PROBADO en CPU | `CompactManifestPathSecurityTests`, suite nativa, gitleaks 0; residual en plataformas sin introspección de descriptor de `/proc/self/fd` documentado previamente. |
| Arquitectura MoE nativa (router top-k, expertos enrutados/compartidos, aux load-balance + z-loss, métricas router, contabilidad total/activa) | IMPLEMENTADO / PROBADO en CPU (config pequeña) | `AtomicModelConfig`/`MoeFeedForward`/`AtomicTorchDecoder`, forward con aux loss, `parameter_count`/`active_parameter_count`, E2E (290368 total / 192064 activos por token, 4 routed + 1 shared, top-2). |
| Compatibilidad densa existente | PROBADO | Suite nativa completa 319 tests OK. |
| Tokenizer propio (byte-level BPE nativo) entrenado desde split train, guardado y recarga | PROBADO en CPU | `train_from_manifest` compacto entrena tokenizer desde `iter_compact_split(train)`; recarga produce codificación idéntica (`TOKENIZER_RELOAD_EQUAL True`, vocab 300). |
| Flujo corpus/manifiesto compacto + streaming + `train_from_manifest` | PROBADO en CPU | Ingesta compacta determinista (hash-id threshold) `7/2/3` train/val/test; `streaming=True`, `end_to_end_streaming=True`, `corpus_verified=True`, `test_split_used_for_training=False`. |
| Entrenador (autoregresivo next-token CE, aux MoE, AdamW, scheduler/warmup, grad accum, clipping, evaluación, métricas, checkpoints periódicos) | PROBADO en CPU (fp32, grad ckpt no ejercitado en esta corrida) | Corrida E2E 8 pasos, history con train/val por intervalos, checkpoints `checkpoint-4.pt`/`checkpoint-last.pt` y manifiestos. Mixed precision/grad checkpointing: rutas existentes en código, **no verificadas en GPU** en esta misión. |
| Reanudación completa (modelo/optimizer/scheduler/step/estado dataset streaming/RNG según contrato estricto del checkpoint) | PROBADO en CPU | Reanudación desde paso 8 con `scheduler_total_steps=12` hasta paso 12 (`resumed_from_step=8`), checkpoint recargable, inferencia posterior válida. |
| Aprendizaje observable en corrida experimental mínima | PROBADO (evidencia limitada, corpus sintético pequeño) | Pérdida train 5.473→5.355 y val 5.769→5.769 (8 pasos, batch 1, ctx 16, corpus prueba); **42/42 tensores cambiaron** vs init fresca; inferencia finita y decodificación válida. No se afirma convergencia, calidad lingüística ni mejora generalizable. |
| Integración AEE (10 motores) en ciclo autónomo real con aprobación/evolución de pesos controlada | PARCIAL / NO VALIDADO extremo a extremo en esta misión | Motores/documentación existentes en repo; esta misión validó pipeline de entrenamiento/registro/checkpoint/resume, no un ciclo autónomo completo de investigación→aprendizaje→evaluación→aprobación→evolución→recuperación en producción. |
| DDP/FSDP/NCCL/expert parallel/tensor-pipeline parallel multi-GPU/multi-nodo | PENDIENTE / BLOQUEADO por hardware | Interfaces/config presentes en partes del código base; sin pruebas reales de ejecución distribuida en esta misión. |
| 125K contexto medido en hardware real | PENDIENTE / BLOQUEADO | RoPE/escalado configurables; sin validación de memoria/throughput/calidad a 125K. |
| Objetivo 250B parámetros (entrenamiento, memoria, throughput, coste) | DISEÑO/CONFIGURACIÓN PARCIAL, NO VERIFICADO | Presets densos existentes y preset 250B **locked** en `scaling.py/launch.py`; contabilidad MoE añadida en config/estimación base, pero no existe preset MoE 250B validado ni evidencia de ejecución. |
| Tokenizer producción 65.536 con corpus autorizado | PENDIENTE | Objetivo configurable documentado; no entrenado/validado con corpus de producción autorizado. |
| Corpus autorizado de producción (ciberseguridad/ingeniería de software) | PENDIENTE | Solo fixture sintético pequeño de prueba en `data/test/axyron_first_training_v1/corpus.jsonl`. |

## Evidencia reproducible (CPU, `/tmp/ax-venv`, torch 2.15.0+cpu, Python 3.12.3)

- **Suite nativa:** `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p 'test_*.py'` → **Ran 319 tests in ~77s, OK**.
- **Calidad/sintaxis:** `python3 -m compileall -q training/native/atomic_native tests/model-native` OK; `git diff --check` sin salida.
- **Secret scanning:** `gitleaks detect --source . --redact --no-banner --exit-code 1` → **791 commits scanned, 524ms, no leaks found**.
- **E2E `axyron_first_training_v1` (experimental, CPU):** ingesta compacta, tokenizer entrenado desde train y recargado idéntico, streaming compacto, init aleatoria MoE, 8 pasos + eval, checkpoint, resume +4 pasos (horizonte scheduler 12), pesos cambiados 42/42, inferencia finita y decodificación. Resultado observado (corpus sintético pequeño, no generalizable): train 5.473058700561523→5.355496883392334, val 5.769231796264648→5.768762111663818, final batch loss 5.740609169006348.

## Archivos modificados/creados en esta misión (no commiteados)

- Modificados: `training/native/atomic_native/config.py`, `training/native/atomic_native/torch_model.py`, `training/native/atomic_native/torch_train.py`, `training/native/atomic_native/evaluate.py`, `training/native/atomic_native/growth.py`, `training/native/atomic_native/resource_estimate.py`, `tests/model-native/test_compact_streaming.py`.
- Nuevos (sin seguimiento al inicio): `configs/training_axyron_first_training_v1.json`, `data/test/axyron_first_training_v1/corpus.jsonl`, `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_STATUS.md`.

## Criterios de aceptación de la misión

| Criterio | Estado |
|---|---|
| Arquitectura MoE reducida funciona | **CUMPLIDO (CPU, escala reducida)** |
| Tokenizer propio funciona | **CUMPLIDO (CPU, vocab reducido 300, train-split-only)** |
| Flujo de corpus y streaming funciona | **CUMPLIDO (compacto, verificado, streaming E2E)** |
| Trainer completa ejecución real en CPU | **CUMPLIDO** |
| Evaluación inicial y final existe | **CUMPLIDO** (history/eval por intervalos en corrida) |
| Checkpoints se guardan correctamente | **CUMPLIDO** |
| Reanudación funciona | **CUMPLIDO** (con horizonte scheduler coherente) |
| Pruebas correspondientes pasan | **CUMPLIDO** (319/319 suite nativa) |
| Documentación reproducible | **PARCIAL** (este estado + config existente; faltan guías detalladas de hardware/GPU/deploy/migración ampliadas y docs AEE/250B/125K completas) |
| Resultados y limitaciones documentados | **CUMPLIDO** |

**Conclusión:** la misión deja demostrado en CPU un pipeline experimental `axyron_first_training_v1` funcional (MoE reducida, tokenizer propio, streaming compacto, train/eval/checkpoint/resume/inferencia) con evidencia real y limitaciones explícitas. **No** declara preparación para 250B, 125K medido, multi-GPU/nodo, corpus/tokenizer de producción ni autonomía AEE completa.

## Porcentajes finales (separados, estimación honesta basada en evidencia disponible)

1. **Implementación del sistema:** 68% — núcleo denso + MoE reducido/tokenizer/streaming/checkpoints/preflight/seguridad implementados y probados en CPU; faltan hardening/ejecución distribuida real, expert parallel, presets MoE escalables validados, integración AEE autónoma completa y cierre 250B/125K.
2. **Funcionalidad verificada:** 42% — verificación fuerte en CPU/suite 319 y E2E experimental; sin verificación GPU real, BF16/FP16, NCCL, multi-GPU/nodo, FSDP real, 125K medido, corpus/tokenizer producción, calidad de modelo entrenado.
3. **Preparación para el primer entrenamiento experimental:** 82% — pipeline reproducible CPU demostrado con corpus sintético autorizado de prueba; pendiente: corpus autorizado real representativo, ajuste de hiperparámetros, corrida experimental más larga/monitoreada y documentación operativa ampliada.
4. **Preparación para el entrenamiento definitivo de 250B:** 12% — diseño/contabilidad/interfaces parciales y preset 250B bloqueado; faltan arquitectura MoE 250B concreta validada, paralelismo real, datos/tokenizer producción, infraestructura multi-nodo, mediciones de memoria/throughput/coste y gates de aceptación.

## Riesgos y pendientes principales

- No ejecutar en GPU pagada/real sin preflight, presupuesto y corpus autorizado.
- Métricas de mejora en E2E son mínimas y sobre corpus sintético diminuto; no extrapolar.
- `scheduler_total_steps` debe ser coherente al reanudar (contrato estricto del checkpoint).
- 250B sigue bloqueado por diseño y ausencia de evidencia física/distribuida.
- No hay pesos ni datasets publicados; no fusionar/desplegar sin autorización.
