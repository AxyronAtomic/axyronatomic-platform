# AXYRON FIRST TRAINING V1 — estado de preparación y validación (CPU)

**Nombre oficial:** AXYRON ATOMIC — Autonomous Evolution Engine
**Rama de trabajo:** `mission/axyron-first-training-v1-prep`
**Base:** commit PR60 `5a3368fb02a8c682a5cf46968f66db136e2131ce` (`fix/gpu-preflight-streaming-remediation`)
**Fecha de evidencia local:** 2026-11-11 (entorno de ejecución, CPU)
**Alcance:** primer entrenamiento experimental reproducible y verificable desde inicialización aleatoria con arquitectura MoE nativa reducida. **No** es entrenamiento definitivo 250B ni validación 125K.

## Identidad y especialización oficial (visión y planificación)

AXYRON ATOMIC — Autonomous Evolution Engine es un proyecto de modelo nativo propio con tres áreas centrales de especialización objetivo:

1. **Ingeniería de software** (objetivo de especialización, planificado): diseño y arquitectura de software; programación y generación de código; depuración y análisis de errores; refactorización y mantenimiento; pruebas, calidad y verificación de código; sistemas distribuidos, infraestructura y bases de datos; análisis de repositorios y razonamiento técnico.
2. **Ciberseguridad defensiva** (objetivo de especialización, planificado): análisis de vulnerabilidades; auditoría de código y aplicaciones; seguridad de redes, sistemas y APIs; modelado de amenazas; detección y análisis de incidentes; hardening y mitigación; desarrollo seguro y análisis de malware con finalidad defensiva.
3. **Razonamiento avanzado basado en evidencia** (objetivo de especialización, planificado; **no capacidad conseguida**): razonamiento lógico y técnico de múltiples etapas; descomposición de problemas complejos; análisis de hipótesis y alternativas; verificación de resultados; detección de contradicciones; identificación de incertidumbre y límites; decisiones fundamentadas en datos, pruebas y evidencia verificable. Deberá desarrollarse, entrenarse y evaluarse.

**Clasificación de estado (documental):**
- **Capacidades implementadas (parcial/experimental):** componentes nativos del pipeline (MoE reducida, tokenizer BPE propio, ingesta/manifiesto compacto y streaming, trainer/eval/checkpoint/resume, estimación/growth), integrados para experimento CPU reducido.
- **Capacidades probadas (evidencia CPU limitada):** suite nativa **319 tests OK (V1)** y **322 tests OK (V2)**, correcciones V2 verificadas y E2E `axyron_first_training_v1` reproducido en CPU con corpus sintético de prueba; sin evidencia de calidad de dominio ni producción.
- **Capacidades planificadas:** ampliación de datos/evaluaciones de dominio, tokenizer/corpus de producción autorizados, endurecimiento distribuido y runbooks operativos.
- **Objetivos futuros (no implementados ni validados):** modelo nativo propio entrenado desde cero sin modelos externos como base/profesor/fuente de pesos/destilación; arquitectura MoE 250B parámetros totales; objetivo exploratorio de 12–20B parámetros activos por token; contexto 125K; autoaprendizaje y evolución continua con controles de calidad y seguridad; migración futura fuera del VPS actual (sin nuevas dependencias permanentes en esta misión). Se conserva la separación respecto a ATOMIC 1.1.

## Clasificación honesta

| Área | Estado | Evidencia |
|---|---|---|
| Mitigación TOCTOU manifiesto compacto (PR60) | IMPLEMENTADO / PROBADO en CPU | `CompactManifestPathSecurityTests`, suite nativa, gitleaks 0; residual en plataformas sin introspección de descriptor de `/proc/self/fd` documentado previamente. |
| Arquitectura MoE nativa (router top-k, expertos enrutados/compartidos, aux load-balance + z-loss, métricas router, contabilidad total/activa) | IMPLEMENTADO / PROBADO en CPU (config pequeña) | `AtomicModelConfig`/`MoeFeedForward`/`AtomicTorchDecoder`, forward con aux loss, contabilidad total/activa, E2E (290368/192064, 4 routed+1 shared, top-2). V2: `growth.py` corregido para MoE (`routed_experts`/`shared_experts`, RoPE/tied-head compatibles) con zero-residual preservado y pruebas de crecimiento denso/MoE (routed+shared, fwd/bwd, pesos previos intactos). |
| Compatibilidad densa existente | PROBADO (histórico V1 y vigente) | Suite nativa completa **319 tests OK (V1)**; compatibilidad preservada y confirmada en **322 tests OK (V2)**. |
| Tokenizer propio (byte-level BPE nativo) entrenado desde split train, guardado y recarga | PROBADO en CPU (con límite de memoria documentado) | Entrenamiento desde split train en streaming de entrada (`train_from_manifest`/compacto), recarga idéntica, separación train/val/test. V2: mediciones progresivas muestran crecimiento de RAM ~lineal con bytes del corpus (tracemalloc 1.48→140.98 MB para 4.1→417 KB, 20→2000 docs, hash estable `d1c996...`); **no memoria constante**. |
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

- **Suite nativa V1 (histórica, misión/commit `2edde61`):** `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p 'test_*.py'` → **Ran 319 tests in ~77s, OK**.
- **Suite nativa V2 (corrección/commit `1eb7a3a5` completo):** mismo comando → **Ran 322 tests in ~79s, OK** (incluye pruebas adicionales de crecimiento MoE/denso).
- **Calidad/sintaxis:** `python3 -m compileall -q training/native/atomic_native tests/model-native` OK; `git diff --check` sin salida.
- **Secret scanning:** `gitleaks detect --source . --redact --no-banner --exit-code 1` → **791 commits scanned, 524ms, no leaks found**.
- **E2E V1 (experimental, CPU, `/tmp/axyron_first_training_v1_e2e`, histórico):** ingesta compacta, tokenizer train-only, streaming, init aleatoria MoE (290368/192064), 8 pasos + eval, checkpoint, resume +4 (scheduler 12), pesos cambiados 42/42, inferencia finita. Resultado observado (corpus sintético pequeño, no generalizable): train 5.473058700561523→5.355496883392334, val 5.769231796264648→5.768762111663818, final batch loss 5.740609169006348.
- **E2E V2 (experimental, CPU, `/tmp/axyron_first_training_v1_e2e_v2`, sin sobrescribir evidencia anterior):** repetición con correcciones V2; métricas/pasos funcionales reproducidos (mismos valores observados) y run/resume SHA `b0ff3147...`/`ba5f1c27...` distintos a V1 por metadatos de ejecución. **No se declara mejora de calidad.**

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
| Pruebas correspondientes pasan | **CUMPLIDO** (V1 histórico: 319/319; V2 actual: 322/322 suite nativa, CPU) |
| Documentación reproducible | **PARCIAL** (este estado + config existente; faltan guías detalladas de hardware/GPU/deploy/migración ampliadas y docs AEE/250B/125K completas) |
| Resultados y limitaciones documentados | **CUMPLIDO** |

**Conclusión:** la misión deja demostrado en CPU un pipeline experimental `axyron_first_training_v1` funcional (MoE reducida, tokenizer propio, streaming compacto, train/eval/checkpoint/resume/inferencia) con evidencia real y limitaciones explícitas. **No** declara preparación para 250B, 125K medido, multi-GPU/nodo, corpus/tokenizer de producción ni autonomía AEE completa.

## Porcentajes finales (separados, estimación honesta basada en evidencia disponible)

1. **Implementación del sistema:** 68% — incluye correcciones V2 de crecimiento MoE y evidencia adicional de pruebas/memoria tokenizer; sin cambio sustancial de alcance (faltan distribuido real, reimpl. tokenizer con memoria acotada, expert parallel, presets MoE escalables validados, AEE autónoma completa, 250B/125K).
2. **Funcionalidad verificada:** V1: 42% (319 tests, E2E v1). V2: 44% (322 tests, crecimiento MoE/denso y E2E v2 reproducido; tokenizer medido pero no escalable en RAM). Sin verificación GPU real, BF16/FP16, NCCL, multi-GPU/nodo, FSDP real, 125K medido, corpus/tokenizer producción, calidad de modelo entrenado.
3. **Preparación para el primer entrenamiento experimental:** 82% — pipeline reproducible CPU demostrado con corpus sintético autorizado de prueba; pendiente: corpus autorizado real representativo, ajuste de hiperparámetros, corrida experimental más larga/monitoreada y documentación operativa ampliada.
4. **Preparación para el entrenamiento definitivo de 250B:** 12% — diseño/contabilidad/interfaces parciales y preset 250B bloqueado; faltan arquitectura MoE 250B concreta validada, paralelismo real, datos/tokenizer producción, infraestructura multi-nodo, mediciones de memoria/throughput/coste y gates de aceptación.

> Los objetivos futuros (modelo nativo desde cero sin modelos externos, MoE 250B, 12–20B activos por token exploratorio, 125K, autoaprendizaje/evolución con controles, especialización en ingeniería de software, ciberseguridad defensiva y razonamiento avanzado basado en evidencia) se mantienen como **metas no implementadas ni validadas**.

## Correcciones V2 (auditoría)

| Hallazgo | Corrección | Verificación |
|---|---|---|
| Incompatibilidad `growth.py` con MoE (`ff.experts` inexistente; `MoeFeedForward` usa `routed_experts`/`shared_experts`) y casos RoPE/tied-head | `growth.py` actualizado: copia condicional de `position_embedding`/`lm_head`, zero-residual por tipo de FFN (GELU seq, SwiGLU `.down`, MoE `routed_experts`+`shared_experts`) preservando router/top-k/config; compatibilidad densa mantenida. | `test_native_growth` ampliado (11 tests): crecimiento denso, MoE routed+shared, preservación de salida zero-residual, pesos previos intactos, dims/contabilidad, forward+backward post-growth. Suite completa 322 OK. |
| Consumo de memoria del tokenizer (`train()` streaming de entrada pero acumula estructuras internas) | Investigación y medición progresiva; no se declara memoria constante. Se documentan estructuras dominantes, límites y propuesta técnica incremental. | Mediciones reproducibles (misma semilla/hash estable `d1c996...`), determinismo, generador, save/reload, separación train-only, vacío/inválidos. |
| Nombre de rama incorrecto en documentación | Corregido a `mission/axyron-first-training-v1-prep` en `AXYRON_FIRST_TRAINING_V1_STATUS.md`; evidencia V2 añadida. | `git diff --check` OK. |

### Mediciones de memoria del tokenizer (ByteBPETokenizer.train, CPU, corpus sintético progresivo, vocab 300)
Generador/iterable de entrada (sin lista de corpus en el llamante), textos ~200 bytes/doc, misma familia de datos (`hash` estable por escalado proporcional en esta prueba: `d1c99617102a`).

| Docs | UTF-8 bytes | tracemalloc pico (MB) | RSS máx (kB, `ru_maxrss`) | Tiempo (s) |
|---:|---:|---:|---:|---:|
| 20 | 4170 | 1.489 | 21356 | 0.148 |
| 100 | 20890 | 7.170 | 36840 | 0.739 |
| 500 | 104890 | 35.200 | 122892 | 3.677 |
| 1000 | 209890 | 70.727 | 237792 | 6.653 |
| 2000 | 420890 | 140.982 | 440172 | 13.355 |

**Estructuras dominantes (según implementación):** `values` (`array('i')`), `previous`/`following` (`array('i')`), `alive` (`bytearray`), `pair_counts` (`Counter`) y `pair_nodes` (`dict[pair,set[node]]`) más heap de merges; todas crecen con el número de símbolos/nodos procesados.
**Conclusión:** la entrada es iterable/streaming, pero el aprendizaje BPE mantiene estado global en memoria; **memoria no constante** y aproximadamente lineal con el tamaño del corpus en este régimen. No apto sin límites para corpus de producción grande.
**Propuesta técnica (no implementada en V2 por riesgo):** (1) entrenamiento por bloques con vocabulario/merges parciales y re-codificación persistente en disco, o (2) backend BPE externo/memory-mapped con índices en disco y conteo por chunks, preservando hash/determinismo vía orden estable de merges y semillas; (3) fijar límites operativos (`max_tokens`, muestreo estratificado de train) y telemetría obligatoria de RAM antes de escalar.

## Riesgos y pendientes principales

- No ejecutar en GPU pagada/real sin preflight, presupuesto y corpus autorizado.
- Métricas de mejora en E2E son mínimas y sobre corpus sintético diminuto; no extrapolar (validación casi plana). **No se declara mejora de calidad.**
- `scheduler_total_steps` debe ser coherente al reanudar (contrato estricto del checkpoint).
- Tokenizer: memoria no constante para corpus grandes; requiere reimplementación/limites antes de producción.
- 250B/125K siguen bloqueados por diseño y ausencia de evidencia física/distribuida; sin validación multi-GPU/nodo, FSDP/NCCL, expert parallel, tokenizer 65.536 ni corpus autorizado.
- No hay pesos ni datasets publicados; no fusionar/desplegar sin autorización.
