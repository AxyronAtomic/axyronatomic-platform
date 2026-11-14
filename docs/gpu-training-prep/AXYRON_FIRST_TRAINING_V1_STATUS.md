# AXYRON FIRST TRAINING V1 — estado de preparación y validación (CPU)

**Nombre oficial:** AxyronAtomic-v1.0-APEX-AEE
**Rama de trabajo:** `mission/axyron-first-training-v1-prep`
**Base:** commit PR60 `5a3368fb02a8c682a5cf46968f66db136e2131ce` (`fix/gpu-preflight-streaming-remediation`)
**Fecha de evidencia local:** 2026-11-11 (entorno de ejecución, CPU)
**Alcance:** primer entrenamiento experimental reproducible y verificable desde inicialización aleatoria con arquitectura MoE nativa reducida. **No** es entrenamiento definitivo 250B ni validación 125K.

## Identidad y especialización oficial (visión y planificación)

AxyronAtomic-v1.0-APEX-AEE es un proyecto de modelo nativo propio con tres áreas centrales de especialización objetivo:

1. **Ingeniería de software** (objetivo de especialización, planificado): diseño y arquitectura de software; programación y generación de código; depuración y análisis de errores; refactorización y mantenimiento; pruebas, calidad y verificación de código; sistemas distribuidos, infraestructura y bases de datos; análisis de repositorios y razonamiento técnico.
2. **Ciberseguridad defensiva** (objetivo de especialización, planificado): análisis de vulnerabilidades; auditoría de código y aplicaciones; seguridad de redes, sistemas y APIs; modelado de amenazas; detección y análisis de incidentes; hardening y mitigación; desarrollo seguro y análisis de malware con finalidad defensiva.
3. **Razonamiento avanzado basado en evidencia** (objetivo de especialización, planificado; **no capacidad conseguida**): razonamiento lógico y técnico de múltiples etapas; descomposición de problemas complejos; análisis de hipótesis y alternativas; verificación de resultados; detección de contradicciones; identificación de incertidumbre y límites; decisiones fundamentadas en datos, pruebas y evidencia verificable. Deberá desarrollarse, entrenarse y evaluarse.

**Clasificación de estado (documental):**
- **Capacidades implementadas (parcial/experimental):** componentes nativos del pipeline (MoE reducida, tokenizer BPE propio, ingesta/manifiesto compacto y streaming, trainer/eval/checkpoint/resume, estimación/growth), integrados para experimento CPU reducido.
- **Capacidades probadas (evidencia CPU limitada):** suites históricas V1/V2/V4 y suite nativa V4.1 con **337 tests OK** en CI; comparación diferencial V2/V4.1 y benchmark CPU de cinco tamaños superados. La corrección de frontera está validada en los casos probados, pero la penalización temporal cercana a 19–20× y la falta de corpus real mantienen el tokenizer fuera de producción. E2E CPU con corpus sintético, sin evidencia de calidad de dominio.
- **Capacidades planificadas:** ampliación de datos/evaluaciones de dominio, tokenizer/corpus de producción autorizados, endurecimiento distribuido y runbooks operativos.
- **Objetivos futuros (no implementados ni validados):** modelo nativo propio entrenado desde cero sin modelos externos como base/profesor/fuente de pesos/destilación; arquitectura MoE 250B parámetros totales; objetivo exploratorio de 12–20B parámetros activos por token; contexto 125K; autoaprendizaje y evolución continua con controles de calidad y seguridad; migración futura fuera del VPS actual (sin nuevas dependencias permanentes en esta misión). Se conserva la separación respecto a ATOMIC 1.1.

## Clasificación honesta

| Área | Estado | Evidencia |
|---|---|---|
| Mitigación TOCTOU manifiesto compacto (PR60) | IMPLEMENTADO / PROBADO en CPU | `CompactManifestPathSecurityTests`, suite nativa, gitleaks 0; residual en plataformas sin introspección de descriptor de `/proc/self/fd` documentado previamente. |
| Arquitectura MoE nativa (router top-k, expertos enrutados/compartidos, aux load-balance + z-loss, métricas router, contabilidad total/activa) | IMPLEMENTADO / PROBADO en CPU (config pequeña) | `AtomicModelConfig`/`MoeFeedForward`/`AtomicTorchDecoder`, forward con aux loss, contabilidad total/activa, E2E (290368/192064, 4 routed+1 shared, top-2). V2: `growth.py` corregido para MoE (`routed_experts`/`shared_experts`, RoPE/tied-head compatibles) con zero-residual preservado y pruebas de crecimiento denso/MoE (routed+shared, fwd/bwd, pesos previos intactos). |
| Compatibilidad densa existente | PROBADO (histórico V1/V2 y vigente) | Suite nativa histórica V1/V2/V4; suite de misión V4.1: **337 tests OK** en CI antes del test adicional de chunk boundary. |
| Tokenizer propio (byte-level BPE nativo) entrenado desde split train, guardado y recarga | VALIDADO DIFERENCIALMENTE EN CASOS PROBADOS; NO PRODUCCIÓN | V4.1 compara merges/hash/vocabulario/IDs/encode/decode/save/load contra V2; suite de 337 tests OK y benchmark 20/100/500/1000/2000 docs con hashes idénticos. Tiempo V4.1 ~18,8×–20,2× mayor; corpus real y vocabulario 65.536 pendientes. |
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

- **CI V4.1 + benchmark (GitHub Actions, 2026-11-11):** commit `cac3a9814822602830273a192e83b1f509591933`; suite nativa **337 tests en 97.141 s, OK**; smoke pipeline `ok: true`, `corpus_verified: true`, `integrity_verified: true`, `test_split_used_for_training: false`, paso 2, checkpoint `checkpoint-last.pt`; benchmark comparativo V2/V4.1 completado en 20/100/500/1000/2000 documentos, hash/merges idénticos en todos los tamaños. Run: [GitHub Actions 43091924262](https://github.com/AxyronAtomic/axyronatomic-platform/actions/runs/43091924262). Job general success. Esta CI no sustituye evaluación de calidad ni valida corpus de producción.

- **Suite nativa V1 (histórica, misión/commit `2edde61`):** `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p 'test_*.py'` → **Ran 319 tests in ~77s, OK**.
- **Suite nativa V2 (corrección/commit `1eb7a3a5` completo):** mismo comando → **Ran 322 tests in ~79s, OK** (incluye pruebas adicionales de crecimiento MoE/denso).
- **Calidad/sintaxis:** `python3 -m compileall -q training/native/atomic_native tests/model-native` OK; `git diff --check` sin salida.
- **Secret scanning:** `gitleaks detect --source . --redact --no-banner --exit-code 1` → **791 commits scanned, 524ms, no leaks found**.
- **E2E V1 (experimental, CPU, `/tmp/axyron_first_training_v1_e2e`, histórico):** ingesta compacta, tokenizer train-only, streaming, init aleatoria MoE (290368/192064), 8 pasos + eval, checkpoint, resume +4 (scheduler 12), pesos cambiados 42/42, inferencia finita. Resultado observado (corpus sintético pequeño, no generalizable): train 5.473058700561523→5.355496883392334, val 5.769231796264648→5.768762111663818, final batch loss 5.740609169006348.
- **E2E V2 (experimental, CPU, `/tmp/axyron_first_training_v1_e2e_v2`, sin sobrescribir evidencia anterior):** repetición con correcciones V2; métricas/pasos funcionales reproducidos (mismos valores observados) y run/resume SHA `b0ff3147...`/`ba5f1c27...` distintos a V1 por metadatos de ejecución. **No se declara mejora de calidad.**
- **V4 (histórico, no equivalente):** los datos de rendimiento old/V4 se conservan en `TOKENIZER_SCALABILITY_V4_REPORT.md`, pero V4 tenía un defecto de fronteras entre documentos y sus hashes coincidentes en muestras no prueban corrección general.
- **V4.1 (CPU, validación diferencial):** benchmark independiente V2/V4.1 (20→2000 docs, vocab 300): tracemalloc V2 1,087→98,320 MB vs V4.1 **0,149→1,239 MB**; RSS V2 23.652→284.632 KiB vs V4.1 21.380→26.904 KiB; tmp disk V4.1 46.620 B→4.716.460 B; tiempo V2 0,078→10,162 s vs V4.1 1,577→201,384 s (~18,8×–20,2× más lento). Hash/44 merges idénticos en cinco tamaños; roundtrip OK. Corpus sintético; no RAM total estrictamente constante. Ver `TOKENIZER_SCALABILITY_V4_1_REPORT.md`.

## Archivos modificados/creados durante la misión (histórico)

- Modificados: `training/native/atomic_native/config.py`, `training/native/atomic_native/torch_model.py`, `training/native/atomic_native/torch_train.py`, `training/native/atomic_native/evaluate.py`, `training/native/atomic_native/growth.py`, `training/native/atomic_native/resource_estimate.py`, `tests/model-native/test_compact_streaming.py`.
- Nuevos al inicio de la misión: `configs/training_axyron_first_training_v1.json`, `data/test/axyron_first_training_v1/corpus.jsonl`, `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_STATUS.md`. Los cambios de esta misión están versionados en la rama de trabajo; no implica que se hayan fusionado en `main`.

## Criterios de aceptación de la misión

| Criterio | Estado |
|---|---|
| Arquitectura MoE reducida funciona | **CUMPLIDO (CPU, escala reducida)** |
| Tokenizer propio funciona | **VALIDADO DIFERENCIALMENTE EN CASOS PROBADOS; NO PRODUCCIÓN** (337 tests + benchmark V2/V4.1) |
| Flujo de corpus y streaming funciona | **CUMPLIDO (compacto, verificado, streaming E2E)** |
| Trainer completa ejecución real en CPU | **CUMPLIDO** |
| Evaluación inicial y final existe | **CUMPLIDO** (history/eval por intervalos en corrida) |
| Checkpoints se guardan correctamente | **CUMPLIDO** |
| Reanudación funciona | **CUMPLIDO** (con horizonte scheduler coherente) |
| Pruebas correspondientes pasan | **CUMPLIDO** (V1: 319; V2: 322; V4: 333 históricos; V4.1: **337/337** en la CI de benchmark, CPU) |
| Documentación reproducible | **PARCIAL** (este estado + config existente; faltan guías detalladas de hardware/GPU/deploy/migración ampliadas y docs AEE/250B/125K completas) |
| Resultados y limitaciones documentados | **CUMPLIDO** |

**Conclusión:** la misión deja demostrado en CPU un pipeline experimental `axyron_first_training_v1` funcional (MoE reducida, tokenizer propio, streaming compacto, train/eval/checkpoint/resume/inferencia) con evidencia real y limitaciones explícitas. **No** declara preparación para 250B, 125K medido, multi-GPU/nodo, corpus/tokenizer de producción ni autonomía AEE completa.

## Porcentajes finales (separados, estimación honesta basada en evidencia disponible)

1. **Implementación del sistema:** 69% — incluye correcciones V2 y V4 (tokenizer con estado secuencial disk-backed/mmapeado y tracemalloc acotada en entrenamiento, con coste temporal mayor); sin cambio sustancial de alcance global (faltan distribuido real, optimización adicional de rendimiento tokenizer/producción 65.536, expert parallel, presets MoE escalables validados, AEE autónoma completa, 250B/125K).
2. **Funcionalidad verificada:** V1: 42% (319 tests, E2E v1). V2: 44% (322 tests, crecimiento MoE/denso y E2E v2). **V4.1: 46%** (337 tests, equivalencia diferencial en corpus de prueba y benchmark CPU 20→2000 docs; integración compacta/pipeline preservada). El porcentaje global se mantiene porque los hitos de sistema pendientes pesan mucho más que esta corrección. Sin verificación GPU real, BF16/FP16, NCCL, multi-GPU/nodo, FSDP real, 125K medido, corpus/tokenizer producción 65.536, calidad de modelo entrenado.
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

**Histórico V2 (pre-V4, implementación in-memory, evidencia conservada):** entrada iterable pero estado global en heap Python (`values/previous/following` arrays, `alive`, `pair_counts`, `pair_nodes`), crecimiento ~lineal. Muestra representativa V2: 20→2000 docs (4170→420890 UTF-8 bytes), tracemalloc pico 1.489→140.982 MB, RSS máx 21356→440172 kB, hash estable `d1c99617102a`.

**V4 (corrección Misión V4, `e1e2165`→commit V4):** estado secuencial del corpus en archivos temporales mmapeados (`values/previous/following/alive`, ~13 B/token ingerido) y recomputación determinista de `pair_counts` por escaneo en cada merge (sin `pair_nodes` persistente en RAM). Comparación controlada mismo proceso/datos/condiciones (old=in-memory V2 vs v4):

| Docs | UTF-8 bytes | Impl. | Tiempo (s) | tracemalloc pico (MB) | RSS máx (kB) | Disco tmp pico (B) | Hash/merges iguales | Roundtrip |
|---:|---:|---|---:|---:|---:|---:|:---:|:---:|
| 20 | 4,280 | old | 0.109 | 1.536 | 22,808 | n/a | — | — |
| 20 | 4,280 | **v4** | 2.030 | **0.138** | 22,808 | 55,640 | **sí** | **sí** |
| 100 | 20,600 | old | 0.550 | 7.159 | 38,620 | n/a | — | — |
| 100 | 20,600 | **v4** | 7.015 | **0.372** | 38,620 | 267,800 | **sí** | **sí** |
| 500 | 103,000 | old | 2.338 | 35.763 | 126,956 | n/a | — | — |
| 500 | 103,000 | **v4** | 41.000 | **1.108** | 126,956 | 1,339,000 | **sí** | **sí** |
| 1000 | 206,000 | old | 5.293 | 71.568 | 241,156 | n/a | — | — |
| 1000 | 206,000 | **v4** | 88.237 | **1.107** | 241,156 | 2,678,000 | **sí** | **sí** |
| 2000 | 432,000 | old | 9.211 | 145.023 | 455,372 | n/a | — | — |
| 2000 | 432,000 | **v4** | 184.463 | **1.107** | 455,372 | 5,616,000 | **sí** | **sí** |

**Conclusión histórica V4 (defectuosa):** las cifras anteriores describen memoria y tiempo de la implementación V4, pero V4 podía fusionar a través de fronteras de documentos. No deben usarse como prueba de equivalencia. La evidencia V4.1 validada y sus nuevas métricas están en `TOKENIZER_SCALABILITY_V4_1_REPORT.md`. V4.1 reduce el pico Python frente a V2, pero cuesta ~18,8×–20,2× más tiempo en este benchmark sintético; el disco temporal crece con el corpus y no se declara RAM total constante.

## Addendum de seguimiento — 2026-11-11

- Rama confirmada: `mission/axyron-first-training-v1-prep`; HEAD confirmado `218117ceaae0e05c90bae5319c9ec61003aaaabd`.
- CI del HEAD: run `43095399661`, estado `queued`; no hay jobs ejecutándose todavía. La ejecución previa `43094000224` tiene job general `success`, pero `native-torch` seguía en ejecución en el último chequeo. La validación de 338 tests permanece pendiente.
- La suite de 337 tests y el benchmark V2/V4.1 sí están validados en run `43091924262`.
- V4.2 queda en fase de diseño: índice incremental disk-backed, postings por par, actualizaciones locales y comprobación diferencial tras cada merge. No se ha implementado ni se sustituye V4.1.
- La estimación de preparación para el primer entrenamiento experimental se mantiene en **82%**. No sube por documentación ni por una CI aún en cola.

## Riesgos y pendientes principales

- No ejecutar en GPU pagada/real sin preflight, presupuesto y corpus autorizado.
- Métricas de mejora en E2E son mínimas y sobre corpus sintético diminuto; no extrapolar (validación casi plana). **No se declara mejora de calidad.**
- `scheduler_total_steps` debe ser coherente al reanudar (contrato estricto del checkpoint).
- Tokenizer: V4 fue rechazada por mezclar potencialmente fronteras. V4.1 pasó comparación diferencial y benchmark sintético CPU de cinco tamaños; queda fuera de producción por la penalización de tiempo ~19–20×, dependencia de `Counter` respecto a pares distintos, disco temporal proporcional y ausencia de corpus real autorizado. Se añadió una regresión de frontera exacta usando chunk de 64 bytes mediante patch interno; el valor normal permanece en 65.536 bytes. La CI de 338 tests del commit `218117ceaae0e05c90bae5319c9ec61003aaaabd` (run `43095399661`) estaba en estado `queued` al último chequeo, por lo que no se declara aprobada.
- 250B/125K siguen bloqueados por diseño y ausencia de evidencia física/distribuida; sin validación multi-GPU/nodo, FSDP/NCCL, expert parallel, tokenizer 65.536 ni corpus autorizado.
- No hay pesos ni datasets publicados; no fusionar/desplegar sin autorización.


## Addendum de trabajo — V4.2 SQLite — 2026-11-11

- Rama: `mission/axyron-first-training-v1-prep`.
- Commit actual de código: `0eb9887b659d5b2c658076474c1a188ad34b53aa`.
- V4.2 dejó de ser solo diseño: existe un prototipo aislado SQLite con postings en disco, enlaces locales por documento, transacción por merge, reconstrucción de coherencia y limpieza temporal.
- Optimizaciones aplicadas: eliminación de índice B-tree duplicado, `synchronous=OFF` solo para base temporal desechable y reconstrucción de pares mediante JOIN para eliminar consultas N+1.
- Pruebas añadidas/ampliadas: comparación V2/V4.2 en corpus adversariales con verificación tras cada merge, ingesta en varios lotes, fronteras, truncamiento, special tokens, Unicode y fallo inyectado tras varias fusiones.
- Nuevo benchmark manual V2/V4.1/V4.2: `tests/model-native/benchmark_tokenizer_v2_v4_2.py`. Aún no se ha ejecutado; no hay métricas V4.2 publicadas.
- CI del commit `0eb9887b659d5b2c658076474c1a188ad34b53aa`: run `43099127280`, estado `queued` al actualizar este documento; todavía no hay resultado de tests.
- Decisión provisional: V4.2 es experimental y no se conecta al tokenizer predeterminado. V4.1 sigue siendo la ruta estable. No se modifican porcentajes de preparación por añadir código sin validación.


## Addendum — optimización V4.2 y benchmark automático — 2026-11-11

- Commit de código y benchmark actual: `a335a1c257d8d0294c3ba5421c9c3c5d0178d7d6`.
- La selección de pares ahora recorre el cursor de `GROUP BY` y conserva solo el mejor candidato en Python; no crea listas de pares distintos.
- La reconstrucción diferencial final y por merge usa una tabla temporal SQLite y comparaciones SQL `EXCEPT`; elimina `Counter` y diccionarios Python proporcionales a pares distintos.
- Se valida `cache_kib` como entero positivo y se agregaron regresiones para valores inválidos.
- El benchmark de tres vías ahora genera perfiles sintéticos estándar y de alta diversidad.
- CI amplía `native-torch` con benchmark reducido V2/V4.1/V4.2 (20 y 100 documentos, ambos perfiles). Esto verifica equivalencia y produce medidas iniciales sin lanzar una prueba de escalabilidad larga.
- CI del commit actual: run `43100185066`, estado `queued` al momento de esta actualización. No hay resultados de benchmark V4.2 publicados todavía.
- El commit `d1da6854b7056a117a6e0b1eee27b23f9a212639` sí tiene CI completa `success`, incluidos los dos jobs `native-torch` y `test`; ese resultado cubre el prototipo previo a las últimas optimizaciones SQLite, no el HEAD actual.


## Addendum — resultados CI y benchmark V4.2 — 2026-11-11

- HEAD validado: `469fe14f2a8d6ac6ed59bb08d63c95388e4b52be`; rama `mission/axyron-first-training-v1-prep`.
- GitHub Actions run `43100247637`: **success**. Jobs `native-torch` y `test` completados correctamente. En `native-torch` pasaron compilación, suite completa de tests nativos, smoke real de ingestión→train→inferencia→evaluación y los dos benchmarks automáticos. En `test` pasaron typecheck, tests, build, bundle dry-run y la integración PostgreSQL.
- Benchmark de tres vías V2/V4.1/V4.2, proceso aislado, vocabulario 300, 20 y 100 documentos sintéticos. Los hashes y roundtrips coincidieron en ambos perfiles:
  - Perfil estándar, 20 docs / 3.330 bytes: V2 0,056 s y 1,09 MB tracemalloc; V4.1 1,077 s y 0,15 MB; V4.2 0,394 s y 0,099 MB. RSS V4.2 23.788 KiB; temporal muestreado 324.368 B.
  - Perfil estándar, 100 docs / 16.690 bytes: V2 0,297 s y 5,08 MB; V4.1 5,518 s y 0,36 MB; V4.2 1,827 s y 0,099 MB. RSS V4.2 24.872 KiB; temporal 1.476.248 B.
  - Perfil diverso, 20 docs / 9.600 bytes: V2 0,117 s y 2,63 MB; V4.1 4,223 s y 0,64 MB; V4.2 0,534 s y 0,186 MB. RSS V4.2 24.592 KiB; temporal 799.752 B.
  - Perfil diverso, 100 docs / 48.000 bytes: V2 0,514 s y 8,90 MB; V4.1 21,229 s y 1,75 MB; V4.2 1,929 s y 0,186 MB. RSS V4.2 28.016 KiB; temporal 3.459.112 B.
- Lectura: en estas cuatro muestras V4.2 redujo claramente el pico Python frente a V2 y fue más rápida que V4.1, pero siguió siendo aproximadamente 3,7–7,0 veces más lenta que V2. El almacenamiento temporal creció con el tamaño del corpus. RSS medido es de proceso y no mide toda la memoria del sistema ni la page cache. El muestreo de disco puede subestimar picos.
- Alcance: corpus sintético pequeño, CPU de CI, 44 merges y vocabulario 300; no es un benchmark de corpus real ni de escala 65.536/producción. No demuestra memoria total constante, generalización ni calidad del modelo.
- Decisión: **V4.2 supera la puerta funcional de CI y queda como prototipo experimental con evidencia inicial**, pero no sustituye V4.1 ni se conecta al tokenizer predeterminado. Próximo gate: benchmark ampliado (500/1.000/2.000 documentos, especialmente alta diversidad), inspección de coste SQLite/disco y comparación diferencial antes de cualquier cambio de ruta estable. No iniciar corpus real ni entrenamiento GPU sin autorización.


## Addendum — regresiones de iterador y medición de disco V4.2 — 2026-11-11

- Se añadió una regresión con iterable de una sola lectura: comprueba que V2 y V4.2 consumen el generador una sola vez y que merges, hash y roundtrip coinciden. Su ejecución CI está pendiente en el commit `7c5ab02b9a55f4c3bc349732620692e7262e32b4` (run `43101296963`).
- Se corrigió el muestreador del benchmark para contar recursivamente archivos dentro de los directorios temporales de V4.1/V4.2, no solo archivos del primer nivel. El cambio está en `024c961347782c6787ffe5b1734de10cde8e432a`; CI pendiente.
- La métrica de disco sigue siendo una aproximación muestreada cada 10 ms: puede omitir archivos de vida más corta y no representa page cache ni memoria total del sistema. Las cifras anteriores son resultados del benchmark previo a esta corrección del muestreador; no deben reinterpretarse como mediciones recursivas.
- No se han ejecutado todavía las escalas 500/1.000/2.000. Los resultados 20/100 siguen siendo la única evidencia de benchmark V4.2 disponible. La implementación continúa aislada y no es el tokenizer predeterminado.


## Addendum — pruebas de limpieza y benchmark de escala manual — 2026-11-11

- Se añadió una regresión que inyecta una excepción durante la iteración del corpus y verifica que V4.2 no deja directorios SQLite temporales. Commit: `f491080be164a9fed27f3f936ba9205e8560c0d4`; CI run `43102157521` pendiente al registrar este addendum.
- Se creó `.github/workflows/tokenizer-scale-benchmark.yml`, un workflow **manual** (`workflow_dispatch`) para comparar V2/V4.1/V4.2 en 500, 1.000 y 2.000 documentos, con perfil estándar o diverso. Genera un artefacto JSONL de medidas. No se ejecuta automáticamente en cada push y no usa GPU.
- Este workflow evita consumir minutos de CI en cada cambio; requiere lanzamiento manual desde GitHub Actions. No se han inventado resultados de escala: siguen pendientes hasta ejecutar el workflow.
- Los benchmarks reducidos 20/100 siguen siendo la evidencia V4.2 disponible. El muestreo temporal cada 10 ms continúa siendo aproximado; comparar tiempo, tracemalloc, RSS y disco sin afirmar memoria total constante.


## Addendum — CI completo de limpieza y benchmark V2/V4.1/V4.2 — 2026-11-11

La ejecución `43102157521` terminó correctamente en ambos jobs. El job nativo ejecutó **345 tests en 72.197 s: OK**, incluido `test_input_iterator_failure_cleans_temporary_directory`; el smoke pipeline devolvió `ok=true`, `corpus_verified=true`, `integrity_verified=true`, `test_split_used_for_training=false`. El aviso de PyTorch por NumPy ausente no bloqueó el smoke.

Los benchmarks aislados de esa ejecución mantuvieron hash idéntico, 44 merges y roundtrip correcto entre V2, V4.1 y V4.2:

| Perfil | Docs | Implementación | Tiempo s | tracemalloc pico bytes | RSS máximo KiB | Disco temporal muestreado bytes |
|---|---:|---|---:|---:|---:|---:|
| estándar | 20 | V2 | 0.058595 | 1,087,678 | 25,064 | 0 |
| estándar | 20 | V4.1 | 1.066892 | 150,075 | 22,708 | 46,620 |
| estándar | 20 | V4.2 | 0.398264 | 98,663 | 23,956 | 320,264 |
| estándar | 100 | V2 | 0.292929 | 5,083,029 | 36,224 | 0 |
| estándar | 100 | V4.1 | 5.434385 | 356,994 | 23,112 | 233,660 |
| estándar | 100 | V4.2 | 1.840977 | 100,085 | 24,696 | 1,504,976 |
| diverso | 20 | V2 | 0.116727 | 2,627,075 | 27,680 | 0 |
| diverso | 20 | V4.1 | 4.198716 | 640,116 | 24,144 | 134,400 |
| diverso | 20 | V4.2 | 0.532049 | 187,026 | 24,620 | 779,248 |
| diverso | 100 | V2 | 0.511473 | 8,903,077 | 41,536 | 0 |
| diverso | 100 | V4.1 | 21.427597 | 1,747,845 | 26,584 | 672,000 |
| diverso | 100 | V4.2 | 1.942060 | 187,303 | 28,136 | 3,504,368 |

Interpretación: V4.2 conserva equivalencia semántica en estos perfiles y reduce fuertemente el pico de asignaciones Python frente a V2. En 100 documentos fue más rápida que V4.1 en ambos perfiles, pero más lenta que V2. Su disco temporal muestreado fue mayor que V4.1 en estos casos. RSS es memoria máxima del proceso y no equivale a memoria Python; el muestreo de disco cada 10 ms puede omitir picos. Corpus sintéticos y vocabulario 300: **no demuestran escalabilidad con corpus real ni memoria total constante**.

El workflow manual de escala se mantiene pendiente de ejecución para 500/1.000/2.000 documentos. No promover V4.2 a ruta estable hasta completar esa evaluación y revisar el crecimiento de disco.


## Actualización — primera implementación ejecutable (2026-11-11)

Se añadió el runner dedicado `training/native/atomic_native/first_training.py` y la guía `AXYRON_FIRST_TRAINING_V1_IMPLEMENTATION.md`.

- **IMPLEMENTADO:** punto de entrada dedicado que consume `configs/training_axyron_first_training_v1.json`.
- **IMPLEMENTADO:** ingestión compacta con splits train/validation/test no vacíos (ratios deterministas 60/25/15 para el fixture actual).
- **IMPLEMENTADO:** tokenizer propio entrenado únicamente con train, con tokens especiales declarados.
- **IMPLEMENTADO:** el tamaño real del vocabulario aprendido se aplica al modelo; 1.024 es el máximo solicitado, no un tamaño garantizado con este corpus reducido.
- **IMPLEMENTADO:** creación desde pesos aleatorios del decoder MoE nativo, entrenamiento streaming, evaluación de validación, checkpoints y evaluación separada del test.
- **IMPLEMENTADO:** reporte con hashes, configuración, parámetros totales/activos, pérdidas, evaluación test y estado de artefactos.
- **SEGURIDAD:** modo predeterminado de solo vista previa; entrenamiento exige `--execute`. CPU es el dispositivo predeterminado. CUDA requiere que el operador confirme que la GPU es gratuita o ya está aprobada. No se aprovisiona hardware ni se realizan pagos.
- **NO EJECUTADO:** no se inició entrenamiento con esta nueva entrada; no se generaron pesos ni checkpoints nuevos mediante este runner.
- **NO REPETIDO:** no se lanzaron nuevas pruebas ni GitHub Actions para estos commits. Se añadió `[skip ci]` a los mensajes de commit para evitar consumir el presupuesto de Actions.

La configuración de primera corrida usa 4 capas, ancho 256, MoE 4 routed + 1 shared, top-2, contexto 32, cinco pasos FP32 y un fixture sintético pequeño. Es una primera ejecución experimental del pipeline, no el entrenamiento de producción, no prueba calidad ni especialización y no valida 250B/125K.

## Addendum — fail-closed GPU memory input validation

- GPU memory readiness now rejects booleans, zero, negative, NaN and infinite values for both measured and required memory. Previously, negative requirements or non-finite values could be treated as valid numeric inputs.
- Added regression coverage for eight invalid input combinations in `tests/model-native/test_readiness.py`.
- Implementation and tests are committed but intentionally not executed yet under the agreed 5–10 percentage-point validation cadence.
- This tightens preflight correctness; it does not establish actual GPU availability, memory fit for a real model, OnlineGPU compatibility, or training readiness.

## Addendum — separar preparación de entrenamiento, reanudación y publicación

- La auditoría detectó que `ready_for_gpu_training` dependía de un checkpoint existente y de artefactos de publicación/evaluación. Eso impedía declarar preparado un primer entrenamiento nuevo, porque esos artefactos solo pueden existir después de entrenar.
- El informe ahora calcula tres gates independientes: `ready_for_gpu_training` (runtime CUDA y memoria medida), `ready_for_resume` (integridad y metadatos del checkpoint) y `ready_for_publication` (métricas y artefactos de release).
- Se añadieron pruebas para garantizar que un entorno GPU válido puede estar listo para una corrida nueva sin checkpoint ni artefactos de publicación, mientras la reanudación y publicación permanecen bloqueadas.
- Las pruebas nuevas aún no se han ejecutado. Esto corrige la lógica del informe; no valida una GPU real, OnlineGPU, el ajuste de memoria del modelo ni autoriza entrenamiento.


## Addendum 2026-11-12 — strict checkpoint-resume completeness

A focused source audit of `training/native/atomic_native/torch_train.py` found that strict resume required the checkpoint's optimizer payload but did not require the caller to supply an optimizer object. Likewise, when a checkpoint recorded a scheduler state, strict resume could proceed without a scheduler object and silently leave the saved scheduler state unused. This weakened the advertised complete-resume contract.

**Code correction now committed (tests written, not yet executed):**
- Strict resume rejects a missing optimizer object with `resume_requires_optimizer`.
- Strict resume reads the checkpoint's declared critical-state metadata and requires a scheduler object when the checkpoint declares a scheduler required or contains scheduler state (`resume_requires_scheduler`).
- The checks occur before loading model/optimizer state, so these incomplete caller configurations are rejected before mutating the supplied model.
- Added regression assertions to `tests/model-native/test_phase11_torch.py` using the existing tiny CPU checkpoint fixture.

**Validation status:** no test command was run for this change. These assertions are pending the next grouped validation round. The historical CPU results above remain evidence only for their original commit and do not validate this addendum.

**Remaining checkpoint/resume audit items:** per-rank RNG and data-generator state in distributed runs; optimizer/scheduler/scaler state compatibility; dataset cursor/stream-plan identity; checkpoint/manifest crash windows; signal/termination behavior; persistent-volume recovery; and storage exhaustion. Do not claim distributed reproducibility until rank-local RNG and sampler/stream state can be restored consistently.


## Addendum 2026-11-12 — distributed resume state audit

A deeper trace of `_train_native_impl` and its nested `save_checkpoint` found that distributed checkpoint persistence is not yet sufficient for reproducible multi-rank resume:

1. In distributed mode, every rank participates in gathering the full model and optimizer state, but only rank 0 writes the checkpoint.
2. The checkpoint writer captures Python, Torch CPU, NumPy and CUDA RNG state from the rank-0 process only. No per-rank RNG bundle is gathered or stored.
3. The non-streaming distributed sampler uses a rank-specific `torch.Generator` seeded with `config.seed + rank * 1_000_003`, but the generator state is not included in the checkpoint payload or restored by `load_training_checkpoint`. After resume, each rank recreates the generator from its initial seed and can repeat earlier sampled batches.
4. Streaming dataset state is generated on rank 0 and stored as one object. The current stream design uses equal per-rank window counts, but the checkpoint does not preserve an explicit per-rank cursor bundle or validate that each rank's consumed cursor is identical at the save barrier.
5. FSDP resume is explicitly rejected as not verified; distributed state gathering must not be interpreted as FSDP resume support.

**Impact:** the current code must not claim deterministic/reproducible distributed continuation. The strict-resume checks added in the previous addendum improve single-process completeness, but they do not close these multi-rank state gaps.

### Required implementation before distributed resume can be enabled

- At each checkpoint barrier, capture each rank's Python, Torch CPU, NumPy (when available), CUDA-per-local-device, data-generator and stream cursor state.
- Gather rank snapshots in a deterministic rank-indexed structure and persist the expected world size, backend/strategy and rank/device topology fingerprint.
- Validate exact rank coverage, unique rank IDs, compatible world size/topology and complete required RNG components before mutating model/optimizer state.
- Restore only the matching rank's RNG and data-generator state; never broadcast rank 0's generator/RNG state to all ranks.
- Store per-rank stream cursor state and verify the stream plan/source fingerprint on every rank.
- Ensure every rank reaches the same checkpoint barrier and that checkpoint failure is collectively reported; do not let one rank return while peers block in collectives.
- Add multi-process CPU/Gloo tests with deterministic sampling that compare uninterrupted training against save/restart/resume, plus missing-rank, changed-world-size, corrupt-state and interrupted-checkpoint cases.
- Keep FSDP resume blocked until its sharded optimizer/model state and rank-local RNG restoration are independently validated.

**Status:** source-audit finding and implementation requirements only. No distributed-resume code was changed and no distributed tests were run in this turn.


### Additional code-path detail

The current `save_checkpoint` closure gathers model and optimizer state in distributed mode, then returns early on every non-zero rank; only rank 0 calls `_save_training_checkpoint`. That writer captures process-global Python/Torch/NumPy/CUDA RNG values from the caller, and its function signature has no rank-snapshot bundle or data-generator-state parameter. The rank-local `data_generator` is created before resume with a deterministic seed, but its `get_state()` is not persisted and its `set_state()` is not restored. Thus reseeding after restart is not equivalent to continuation at the saved step.

The streaming cursor is also serialized through the single `current_dataset_state()` object supplied by rank 0. Although the current balanced plan and world-size checks provide useful guards, they do not prove every rank reached and committed the same cursor at the checkpoint barrier.

This confirms that merely strengthening the existing rank-0 checkpoint validator cannot solve distributed resume: the save protocol itself must gather and persist rank-indexed state before rank 0 writes. Keep distributed strict resume unavailable until that protocol and its collective-failure behavior are implemented and tested.


### Fail-closed distributed resume guard (2026-11-12)

Until rank-indexed RNG, data-generator and stream-cursor checkpoint capture/restore is implemented, `_train_native_impl` now rejects **all distributed resume attempts** with `distributed_resume_not_verified`. Previously only FSDP resume was explicitly rejected, which left DDP resume able to restore rank 0's process RNG state on every rank and recreate rank-local data generators from their initial seeds. That behavior could silently repeat samples and was not reproducible.

Single-process resume remains on the existing strict validation path. Two focused regression tests were added for the distributed rejection and single-process allowance. They are authored but have **not** been executed. This guard is intentionally conservative; distributed fresh training is not changed by this check.


## Addendum — distributed resume guard integration trace (2026-11-12)

A source trace of `training/native/atomic_native/torch_train.py` confirms that `_validate_resume_topology(resume, distributed_state)` is called in the resume path immediately before `load_training_checkpoint(...)`. Therefore a distributed resume request is rejected before checkpoint deserialization and before the loader mutates model, optimizer, scheduler or RNG state. The guard is conditional on both a non-empty resume path and `distributed_state.is_distributed`; fresh distributed training remains allowed by this guard.

The current regression tests in `tests/model-native/test_phase11_torch.py` cover the helper's distributed rejection, single-process allowance, and the no-resume case. They do not yet exercise the full `_train_native_impl` resume path or assert that the checkpoint loader is never invoked after a distributed-resume rejection. Add an integration-level test that supplies a distributed state and resume path, spies on or replaces the checkpoint loader, and asserts the loader is not called. Also retain a fresh-distributed-training test so the safety guard cannot accidentally disable new distributed runs.

This is a source-level ordering verification, not an executed test. Rank-local RNG/data-generator/stream-cursor checkpoint capture, collective gathering, topology fingerprints and restore remain unimplemented; DDP/FSDP resume must remain blocked until those pieces and CPU/Gloo fault/restart tests are complete.


## Addendum — checkpoint writer and stream-state review (2026-11-12)

A direct review of the current training checkpoint path confirms why the distributed-resume guard must remain in place:

- data_generator is seeded independently as config.seed + rank * 1_000_003, but its generator state is not passed to _save_training_checkpoint and is not restored.
- The distributed save path gathers model and optimizer state, then nonzero ranks return. Only rank 0 invokes the checkpoint writer, which captures that process's Python, Torch CPU, NumPy and CUDA RNG state. This is not a rank-indexed RNG bundle.
- current_dataset_state() includes a rank and world size, but the checkpoint writer receives only the rank-0 value. In streaming mode it records a single windows_consumed cursor, not a validated cursor snapshot for every rank.
- The training loop's distributed sampler uses the rank-local generator, so recreating it from its initial seed after restart can repeat or diverge from the uninterrupted sample sequence.
- The resume path reads checkpoint metadata for step/dataset state. The topology guard must remain before any checkpoint read on the distributed-resume path as a fail-closed invariant.

### Implementation sequence (do not enable distributed resume early)

1. Define a versioned rank snapshot schema with rank, world size, backend/strategy/topology fingerprint, Python RNG, Torch CPU RNG, NumPy RNG, local CUDA RNG/device identity, data-generator state, and optional streaming cursor/stream-plan fingerprint.
2. At a coordinated checkpoint barrier, every rank captures its local snapshot and participates in a deterministic gather. Validate complete unique rank coverage and compatible topology before rank 0 writes the checkpoint bundle.
3. Make checkpoint publication atomic only after all rank snapshots and model/optimizer state have been gathered successfully. Propagate collective failures to all ranks; never let rank 0 publish a partial bundle.
4. On resume, validate schema, rank coverage, topology/world size, source and stream-plan fingerprints, and required RNG components before mutating model/optimizer/scheduler state. Restore only the snapshot belonging to the current rank.
5. Add CPU/Gloo multi-process tests comparing uninterrupted execution with checkpoint/restart continuation, plus missing/duplicate rank, changed world size, corrupt snapshot, failed collective, interrupted write, changed stream source and generator-state mismatch cases.
6. Keep FSDP resume independently blocked until sharded model and optimizer state, rank-local RNG and topology changes have their own validated save/restore protocol.

**Status:** source-level confirmation and implementation plan only. No rank snapshot schema, gather protocol or distributed checkpoint implementation was added in this block; tests remain unexecuted.


## Rank-local checkpoint schema decision (2026-11-12)

The next implementation unit is a pure, versioned schema/validator, not distributed resume activation. Define a rank snapshot bundle with an explicit format version (proposed `atomic-rank-snapshot-v1`) and strict typed fields:

- `rank`, `world_size`, `backend`, `strategy`, and a canonical topology fingerprint covering world size, rank mapping, device type/identity policy, backend and parallelism strategy.
- Python RNG state; Torch CPU RNG byte state; NumPy RNG state when NumPy is present; CUDA RNG states indexed by local device identity when CUDA is active.
- Data sampler/generator state (including the exact `torch.Generator.get_state()` bytes for the existing rank-seeded non-streaming sampler).
- Streaming cursor state per rank, including source fingerprint, stream-plan hash, tokenizer hash, sequence length, and consumed-window count. Do not reuse the current single rank-0 cursor as if it represented all workers.
- Capture metadata: checkpoint step, capture protocol version, and a completeness marker. A bundle is valid only if every rank from 0 through world_size-1 appears exactly once and all snapshots agree on the shared topology/checkpoint fields.

Validation must reject unknown schema versions, missing/duplicate/out-of-range ranks, mismatched world size/backend/strategy/topology, missing required RNG or generator state, incompatible stream fingerprints, negative/invalid cursors, and checkpoint-step disagreement. Validate the entire bundle before loading or mutating model, optimizer, scheduler, scaler or process RNG state.

The serializer/validator must be independent of distributed collectives so it can be tested on CPU with synthetic rank snapshots first. The later collective layer must gather snapshots from every rank, propagate any rank failure to all participants, and publish the checkpoint only after complete validation. Restore only the current process's snapshot. DDP resume remains blocked until CPU/Gloo restart tests pass; FSDP remains separately blocked.

**Implementation status:** schema design only. No serializer, validator, rank gather, per-rank streaming iterator or distributed resume support is implemented. Existing topology guard remains mandatory.


## Rank snapshot validator implementation checkpoint (2026-11-12)

Implemented a framework-neutral, pure validator in `training/native/atomic_native/rank_checkpoint.py` for the `atomic-rank-snapshot-v1` bundle. It does not import PyTorch, capture process state, run collectives, write checkpoints or enable distributed resume.

The validator currently fails closed on:
- unknown format, invalid step/world size/backend/strategy/topology fingerprint, missing completion marker or unsupported capture protocol version;
- incomplete, duplicate or out-of-range rank coverage;
- rank disagreement on step, world size, backend, strategy or topology fingerprint;
- missing/invalid Python or Torch CPU RNG representation, malformed optional NumPy state, duplicate CUDA device identities or malformed CUDA RNG bytes;
- missing rank-local data-generator state;
- malformed stream cursor, invalid hashes/sequence length/consumed-window count, different immutable stream identity across ranks, or inconsistent cursor presence across ranks.

Added `tests/model-native/test_rank_checkpoint_schema.py` with 10 unit test cases covering valid bundle acceptance, incomplete marker, unknown format, missing/duplicate ranks, step/topology disagreement, missing generator state, malformed RNG/CUDA state, stream identity/cursor errors and input immutability.

The current schema uses JSON-safe integer-byte arrays as a transport-neutral representation for Torch RNG/generator state. The eventual capture/restore adapter must convert to/from actual framework byte tensors and validate device identity; the current validator does not establish that those bytes came from a real process.

**Status:** implementation and test source are committed. The tests have not been executed in this environment. No rank capture, gather, checkpoint writer integration, restore logic, DDP resume or FSDP resume has been enabled. The existing distributed-resume topology guard remains mandatory.


## Rank-local capture and restore design audit (2026-11-12)

A targeted review of `training/native/atomic_native/torch_train.py` confirms the exact missing integration:

- Each rank creates a rank-seeded `data_generator`, but its state is not persisted.
- Distributed checkpoint save gathers model/optimizer state, then nonzero ranks return; only rank 0 writes the checkpoint.
- The checkpoint writer captures Python/Torch/NumPy/CUDA RNG state from the writer process, which is rank 0, not a rank-indexed bundle.
- The streaming dataset snapshot contains rank/world-size fields but only rank 0's snapshot reaches the writer.

The required capture, barrier/gather, checkpoint publication, pre-mutation restore, streaming shard semantics and CPU/Gloo fault-injection matrix are specified in `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_RANK_LOCAL_CAPTURE_RESTORE_DESIGN_2026-11-12.md`.

**Status:** design and source audit only. No capture adapter, gather, serialization, writer integration or restore logic is implemented. DDP/FSDP resume remains blocked by the topology guard. No tests were executed.

**Progress accounting:** the previously reported experimental preparation estimate remains 82%; this design clarification is not counted as implementation or executed validation. The global implementation and functional-verification indicators remain 69% and 46% respectively until code-level deliverables and test evidence justify a change.


## Rank-local RNG and sampler adapter implementation checkpoint (2026-11-12)

Implemented `training/native/atomic_native/rank_checkpoint_torch.py` with two isolated operations:

- `capture_rank_local_snapshot` captures the current process' Python RNG, Torch CPU RNG, NumPy RNG, all visible CUDA RNG states with device identities, and the rank-local `torch.Generator` state. It emits JSON-safe byte arrays and preserves the rank/topology/step metadata supplied by the caller.
- `restore_rank_local_rng` validates required payload structure and CUDA device identity, constructs all restore values first, and only then applies Python, NumPy, Torch CPU/CUDA and data-generator RNG state. A malformed payload or CUDA topology mismatch fails before RNG mutation.

Added `tests/model-native/test_rank_checkpoint_torch_adapter.py` with seven authored cases covering capture, CUDA identity capture, invalid rank topology, restoration, malformed NumPy state and CUDA mismatch without partial mutation.

**Scope boundary:** this adapter captures one process only. It is not wired into `torch_train.py`, does not gather rank snapshots, does not restore the streaming iterator, does not publish a checkpoint manifest, and does not implement cross-rank failure coordination. The complete bundle validator and the distributed-resume topology guard remain mandatory. DDP/FSDP resume stays disabled.

**Verification:** tests are authored but not executed. No training, GPU, VPS validation or deployment was performed.

**Progress accounting:** first-training experimental preparation advances from 82% to **83%** to reflect the new rank-local capture/restore adapter source. This is not a training completion percentage and does not imply distributed resume is operational. Global implementation remains 69%; functional verification remains 46%.


## Streaming cursor schema alignment (2026-11-12)

A source-to-schema incompatibility was identified before wiring the adapter into the trainer: the existing streaming dataset checkpoint uses `stream_plan_sha256`, while the versioned rank-bundle validator requires `stream_plan_hash`. Passing the raw dataset state would therefore fail bundle validation.

Implemented `normalize_rank_stream_cursor` in `rank_checkpoint_torch.py`. It converts the existing dataset-state shape into the exact versioned rank cursor fields and rejects malformed or missing SHA-256 identities, invalid sequence lengths and negative/non-integer window offsets. The normalized cursor deliberately excludes duplicated rank/world-size metadata because those values are bound at the rank-snapshot level.

Added three focused cases: field normalization, fail-closed validation, and acceptance of a streaming rank snapshot by the complete bundle validator. The adapter test file now contains **10 authored test cases** in total.

**Progress accounting:** first-training experimental preparation advances from 83% to **84%** for this concrete schema-compatibility implementation. The adapter remains unintegrated; rank gather, manifest-bound checkpoint publication, stream iterator restore and CPU/Gloo fault tests remain outstanding. DDP/FSDP resume remains blocked. Tests have not been executed.


## Fail-closed rank snapshot collective assembly (2026-11-12)

Added `training/native/atomic_native/rank_checkpoint_collective.py` with `assemble_rank_snapshot_bundle`. It captures one rank through an injected callback, converts local capture exceptions into status envelopes, and ensures every participant enters the same status-gather callback before any snapshot bundle is accepted. It then checks exact rank-envelope coverage, sorts by rank, propagates capture failures, constructs the versioned complete bundle and runs the existing strict bundle validator.

Added `tests/model-native/test_rank_checkpoint_collective.py` with five authored cases covering complete ordered assembly, capture failure propagation, missing/duplicate rank envelopes, invalid snapshot rejection and proof that a failed local capture still enters the gather callback.

**Safety boundary:** this is a testable orchestration primitive, not yet wired into `torch_train.py`. Production use still requires the caller to provide a real collective with matching participation on every rank; a process crash or failure inside the collective itself is not solved by this helper. It does not publish checkpoint files, bind the bundle digest into the checkpoint manifest, restore per-rank RNG/generator/cursors, or enable DDP/FSDP resume. The existing topology guard remains mandatory.

**Verification:** five new test cases are authored but not executed. No training, GPU, VPS validation or deployment was performed.

**Progress accounting:** first-training experimental preparation advances from 84% to **85%** for the new fail-closed collective assembly primitive and focused tests. This remains preparation progress, not operational distributed-resume readiness. Global implementation remains 69%; functional verification remains 46%.


## Rank-local checkpoint capture and bundle publication wiring (2026-11-12)

Integrated the previously isolated rank-local adapter into the native trainer's checkpoint path:

- Every participating rank captures its own Python, Torch CPU, NumPy, CUDA-device and data-generator state at the checkpoint step.
- Each rank contributes one snapshot through the existing all_gather_objects collective. The gathered rank-ordered bundle is checked by validate_rank_snapshot_bundle before model/optimizer checkpoint gathering and before the nonzero-rank return.
- Streaming jobs attach each rank's own cursor, including source fingerprint, stream-plan hash, tokenizer hash, sequence length and consumed-window offset. Non-streaming jobs store a null cursor consistently.
- The complete bundle is stored in the checkpoint payload. Its canonical SHA-256 is also stored in the payload and manifest, and the checkpoint's existing atomic file publication/digest process remains in use.
- Added tests/model-native/test_torch_train_rank_checkpoint_wiring.py with five source-level guardrails for capture/gather/validation ordering, writer forwarding, digest binding and the distributed-resume guard.

**Important limits:** this is checkpoint capture and bundle publication wiring, not distributed resume. Rank-local capture exceptions are converted into per-rank result envelopes, gathered, and rejected consistently before model/optimizer checkpoint gathering, preventing a local capture exception from leaving peers waiting at the next collective. Failures inside the collective itself are not yet coordinated. The current rank-local restore adapter is not yet called by torch_train.py; model/optimizer/scheduler restore ordering, per-rank stream iterator restoration, manifest/bundle digest revalidation on load, crash/restart integration and CPU/Gloo determinism tests remain outstanding. The distributed-resume topology guard is unchanged and must remain enabled. FSDP resume remains blocked.

**Verification:** the new tests are authored only and have not been executed. No actual distributed process group, training run, GPU, VPS validation or deployment was used. The source guardrails do not prove collective behavior or crash safety; the trainer must not claim distributed resume readiness.

**Progress accounting:** first-training experimental preparation advances from 85% to **89%** for trainer capture/gather wiring, checkpoint bundle digest binding and explicit capture-failure reporting. This is not a training-completion percentage and does not mean DDP/FSDP resume works.


## Rank snapshot integrity validation on checkpoint load (2026-11-12)

Hardened `_read_verified_payload` so a persisted rank snapshot bundle is checked before any model, optimizer, scheduler or RNG restoration can begin:

- The payload must contain a bundle and digest together; a manifest digest without a payload bundle (or vice versa) is rejected.
- The canonical SHA-256 recomputed from the bundle must match the payload digest.
- The manifest's `rank_snapshot_bundle_sha256` must match the payload digest.
- The complete bundle is passed through `validate_rank_snapshot_bundle` again at load time, not trusted merely because it was validated during save.
- Legacy/single-process checkpoints without any rank bundle remain compatible when both digest fields are absent.

Added two focused integrity tests for absent-bundle/manifest disagreement and payload digest tampering. These tests are authored but have **not** been executed.

**Boundary:** this validates the rank bundle's integrity and schema during checkpoint reading; it does not restore rank-local RNG, generator or stream iterator state, and it does not enable DDP/FSDP resume. The distributed-resume topology guard remains mandatory.

**Progress accounting:** first-training experimental preparation advances from 89% to **90%** for load-time bundle digest/schema revalidation and focused test coverage. This is preparation progress only. Tests have not been executed; no distributed process group, training run, GPU, VPS validation or deployment was used.


## Checkpoint global-step binding (2026-11-12)

Added a load-time consistency check requiring the validated rank snapshot bundle's global step to equal the enclosing checkpoint payload step. This prevents a structurally valid and correctly hashed bundle from being replayed alongside model/optimizer weights from a different training step.

Added a source-level wiring guard for this invariant in `test_torch_train_rank_checkpoint_wiring.py`. The test is authored, not executed.

**Boundary:** this is a consistency/integrity guard only. It does not restore rank-local RNG/generator/stream cursors, enable distributed resume, or prove uninterrupted-vs-resumed determinism. DDP/FSDP resume remains blocked.

**Progress accounting:** first-training experimental preparation advances from 90% to **91%** for the additional checkpoint/bundle step-binding invariant and regression guard. No tests were executed; no training, GPU, VPS validation or deployment occurred.


## Exact runtime identity selection for rank-local restore (2026-11-12)

Added pure helper `select_rank_snapshot` to `rank_checkpoint.py`. Before a future caller can pass a rank snapshot to the Torch restore adapter, it must validate the complete bundle and match the current runtime's rank, world size, backend, strategy, topology fingerprint and global step exactly. A mismatch fails closed with a field-specific error.

Added six parameterized runtime mismatch cases plus a successful nonzero-rank selection case to `test_rank_checkpoint_schema.py`. These tests are authored, not executed.

**Boundary:** the helper is not yet wired into `torch_train.py`; it does not restore RNG/generator/stream cursor state or enable DDP/FSDP resume. The distributed-resume guard remains in place.

**Progress accounting:** first-training experimental preparation advances from 91% to **92%** for the additional pure runtime-identity selection guard and focused regression coverage. No tests were executed; no training, GPU, VPS validation or deployment occurred.


## Runtime identity input hardening (2026-11-12)

Hardened `select_rank_snapshot` so it validates caller-supplied runtime identity before comparing it with the persisted bundle. It rejects boolean/non-integer rank, world-size or step values; out-of-range ranks; empty backend/strategy names; and malformed topology fingerprints. This prevents Python's bool-as-int behavior from accepting values such as `True == 1` in step or topology selection.

Added six focused malformed-input cases to `test_rank_checkpoint_schema.py`. Together with prior exact-match and mismatch cases, the selector now has explicit positive and negative source-level coverage.

**Boundary:** selection remains a pure pre-restore operation and is not wired into `torch_train.py`. It does not restore RNG/generator/stream cursors, and distributed resume remains blocked. All tests are authored only and have not been executed.

**Progress accounting:** first-training experimental preparation advances from 92% to **93%** for strict runtime identity input validation and regression coverage. No training, GPU, VPS validation or deployment occurred.


## Rank identity lookup independent of bundle array order (2026-11-12)

A final source review found that `select_rank_snapshot` validated complete rank coverage but then selected `snapshots[rank]`. The bundle schema does not require the array to be ordered, so a valid reordered bundle could select the wrong process snapshot or fail its final rank check.

Changed selection to locate exactly one validated snapshot whose explicit `rank` equals the current process rank. It now rejects zero or multiple matches instead of assuming positional ordering. Added a regression test that reverses the snapshot array and confirms rank 0 still receives rank 0's stream cursor.

**Boundary:** this is a pure selection correctness fix. The helper remains unconnected to the trainer's restore path; model/optimizer/scheduler preflight and rank-local RNG/generator/stream-cursor restoration are still outstanding. DDP/FSDP resume remains blocked. Test authored, not executed.

**Progress accounting:** first-training experimental preparation advances from 93% to **94%** for the explicit rank-identity lookup correction and regression coverage. No training, GPU, VPS validation or deployment occurred.


## Rank-local restore preflight helper (2026-11-12)

Added `prepare_rank_local_restore` to `rank_checkpoint_torch.py`. It first delegates to the validated exact-rank selector (including step/topology identity), then checks that the checkpoint stream cursor matches the expected immutable source fingerprint, stream-plan hash, tokenizer hash and sequence length, and that the consumed-window cursor matches exactly. It rejects unexpected/missing stream cursors and malformed top-level RNG/generator payload shapes before returning a detached snapshot.

Added adapter tests for a matching rank/stream preflight and rejection of a changed source fingerprint. These are authored tests only; they have not been executed.

**Important limitation:** the helper is not yet called by `torch_train.py`; it does not perform framework-specific RNG tensor construction, restore the dataset iterator, or coordinate distributed restore. The trainer's current load path still restores model/optimizer/scheduler through its existing loader and distributed resume remains explicitly blocked. Do not enable DDP/FSDP resume based on this helper alone.

**Progress accounting:** first-training experimental preparation advances from 94% to **95%** for the new rank-local pre-mutation preflight helper and focused regression cases. No tests were executed, no training/GPU/VPS/deployment occurred.


## Strict rank-local RNG payload preflight (2026-11-12)

Hardened `prepare_rank_local_restore` so it validates the Python RNG tuple structure and integer contents, NumPy algorithm/key/position/Gaussian fields and numeric ranges, Torch CPU and data-generator byte arrays, and CUDA device identifiers/state byte arrays (including duplicate device rejection). These checks are pure and do not mutate runtime state.

Added two focused regression cases for malformed Python RNG state and out-of-range CUDA RNG bytes. The adapter suite now contains 13 authored test methods/cases in this file; tests have not been executed in this workflow.

**Boundary:** the preflight helper remains unconnected to `torch_train.py`. It validates serialized shapes, not actual compatibility with installed PyTorch/CUDA. It does not stage model/optimizer/scheduler state, restore the data iterator, or coordinate ranks. DDP/FSDP resume remains blocked.

**Progress accounting:** first-training experimental preparation advances from 95% to **96%** for strict validation of serialized rank-local RNG/generator payload components and focused negative coverage. No tests, training, GPU, VPS validation or deployment were run.



## Resume rank-snapshot preflight wiring (2026-11-12)

After the first VPS test round exposed two validation error-code mismatches, both were corrected. The user reran the affected suites on commit `447a0e048afe90a1ff1859c71355e4ca5da34236`: schema validation **16/16 passed** and Torch adapter validation **14/14 passed**. In the preceding run, collective assembly passed 5/5, checkpoint payload integrity passed 6/6, and trainer source-wiring guardrails passed 6/6. Across those five suites, the reported result is 47/47 passing tests over the two runs (the two corrected suites were rerun after the fix).

Added `_validate_resume_rank_snapshot_preflight` to `torch_train.py` and connected it to the resume path immediately before `load_training_checkpoint`. For checkpoints containing a rank bundle, it selects and validates the current rank against the runtime world size, backend, strategy, topology fingerprint and checkpoint step, and validates the streaming cursor against the current source, stream plan, tokenizer and sequence length. Legacy checkpoints without a rank bundle remain on the existing compatibility path.

The topology fingerprint inputs intentionally mirror checkpoint-save metadata, including data-parallel size and device type. The preflight is validation-only: it does not apply RNG/generator state, restore the stream iterator, or mutate model/optimizer/scheduler state. Distributed resume remains blocked by `_validate_resume_topology`; FSDP resume remains blocked as well. This wiring must not be described as distributed resume support.

Added source-level tests asserting that rank preflight runs before the checkpoint loader and does not invoke the restore mutator. These new tests are authored but have not yet been executed. The earlier 47/47 result does not include these new guardrails or validate the new preflight path at runtime.

No training, GPU allocation, deployment, Docker operation, or VPS service modification was performed.
## Single-process rank-local RNG and generator restore wiring (2026-11-12)

Connected the existing validated `restore_rank_local_rng` adapter to the native trainer's checkpoint-resume path:

- The trainer retains the detached rank snapshot returned by the pre-mutation rank/topology/stream preflight.
- It first completes `load_training_checkpoint`, including model, optimizer, scheduler and legacy checkpoint RNG restoration.
- Only after that loader returns successfully does it apply the rank-local Python, NumPy, Torch CPU/CUDA RNG and `torch.Generator` state from the validated snapshot.
- The existing distributed topology guard still rejects distributed resume before this path; this wiring therefore applies only to currently permitted single-process resumes.
- Legacy checkpoints without a rank snapshot continue through the prior compatibility path.
- Added a source-level regression guard asserting that rank-local RNG restoration occurs after successful checkpoint loading.

**Limitations:** this does not restore or validate an active streaming iterator's internal state beyond the existing cursor preflight and deterministic skip-from-start behavior. It does not enable DDP/FSDP resume, coordinate restore failures across ranks, or establish interrupted-vs-uninterrupted training equivalence. Runtime tests for the new ordering have not yet been executed. No training, GPU allocation, VPS validation, Docker operation or deployment was performed.

**Progress accounting:** first-training experimental preparation advances from 97% to **98%** for connecting validated rank-local RNG and generator restoration to the permitted single-process resume path. This is preparation progress, not evidence of a completed training run or distributed-resume readiness.
## Streaming cursor replay guards (2026-11-12)

Added source-level regression guards for the currently supported single-process streaming-resume behavior:

- Resume derives the initial cursor from the checkpoint's committed `windows_consumed` value.
- `StreamBatchIterator` is reconstructed with `skip_windows=initial_windows_consumed`, replaying the deterministic window stream from its beginning and skipping exactly the committed windows.
- Checkpoint publication records the committed cursor, and rank snapshot preflight binds its stream identity/cursor to the checkpoint dataset state before model/optimizer/scheduler loading.
- The new tests guard the ordering and cursor wiring; they do not execute a real interruption/resume or prove equivalence of model weights and optimizer state.

**Known limitation:** this is deterministic replay-from-start, not serialization of the Python iterator's internal execution state. It can be expensive for large streams and depends on the source, tokenizer, stream plan, filtering and document order remaining identical. Distributed resume remains blocked.

**Evidence status:** two additional source-level tests were authored. They have not yet been executed in the user's VPS environment.

## Deep-detached rank restore preflight (2026-11-12)

A source review found that `prepare_rank_local_restore` returned `dict(snapshot)`, which detached only the outer mapping. Nested RNG arrays, generator bytes and stream-cursor metadata still aliased the original checkpoint payload after validation. A caller or later processing step could therefore mutate nested values between preflight and restore.

The helper now returns a deep copy of the validated snapshot. A focused adapter regression test checks both directions of isolation: mutating the original bundle after preflight cannot change the prepared restore state, and mutating the prepared state cannot change the original bundle.

**Boundary:** this closes an in-memory validation-to-use aliasing gap only. It does not make checkpoint files immutable against external modification, replace digest verification, restore a streaming iterator's internal state, or enable distributed resume. DDP/FSDP resume remains blocked.

**Verification:** the implementation and test were authored in GitHub; neither was executed in this work block. The previous 49/49 VPS test result applies to its earlier commit and does not cover this change.
### Deep-copy regression coverage extension (2026-11-12)

The detached-restore isolation test now exercises nested NumPy key arrays and CUDA device RNG state arrays in addition to Torch CPU RNG, generator state and stream cursor metadata. It verifies object separation and mutation isolation in both directions for the nested structures.

**Verification status:** test source updated only; execution is still pending. This does not change the earlier 49/49 validated result, and no new test pass is claimed.
## Addendum 2026-11-12 — streaming resume preflight hardening

Two concrete changes move the single-process streaming resume path closer to a safe validation boundary:

1. `_train_native_impl` now constructs and validates the resumed balanced stream plan, saved plan hash, balanced-window count and consumed-window bound **before** calling `load_training_checkpoint`. A stale or incompatible stream plan therefore fails before model, optimizer, scheduler or RNG state is loaded.
2. `tests/model-native/test_compact_streaming.py` now contains a deterministic cursor-replay regression: it captures the uninterrupted window sequence, resumes from a non-zero committed cursor using `StreamBatchIterator`, and compares every input/target window in the resumed suffix, including a possible partial final batch.
3. `tests/model-native/test_torch_train_rank_checkpoint_wiring.py` asserts the ordering `plan construction → saved-plan/cursor validation → rank snapshot preflight → checkpoint load`.

**Scope:** this proves only the deterministic replay contract in source/test design. `iter_from(skip_windows)` currently replays and discards prior windows from the beginning; it is exact for an immutable fingerprinted source but is not an O(1) seek and may be expensive for long streams. No internal iterator state serialization is claimed. DDP/FSDP resume remains blocked.

**Verification:** the new regression tests and reordered resume path have not yet been executed after these commits. Earlier 49/49 test evidence remains bound to its original tested SHA and does not cover these changes.

## VPS verification update — rank-checkpoint wiring (2026-11-12)

The user executed the complete `test_torch_train_rank_checkpoint_wiring.py` suite in the `axyron-native` environment after synchronizing the corrected source-level assertions. Result: **12/12 tests passed**. This covers capture/gather/bundle-validation ordering, checkpoint-step binding, the distributed-resume block, payload/manifest digest binding, collective error reporting, restore ordering, validation-only preflight, pre-loader ordering, stream-cursor binding, stream-plan/cursor validation ordering, deterministic committed-window cursor replay wiring, and forwarding the validated bundle to the checkpoint writer.

The previously reported compact-streaming suite result remains **32/32 passed**. These are focused unit/source-wiring checks, not a real training run, not an interrupted-versus-uninterrupted end-to-end equivalence proof, and not distributed-resume validation. DDP/FSDP resume remains blocked. No GPU allocation, training, deployment, Docker operation or VPS service modification was performed.

**Progress accounting:** the first-training preparation estimate remains **98%**. The 12/12 pass closes a validation gap; it does not justify marking the first training as executed or production-ready. The next gate is the remaining grouped preflight/acceptance verification, followed by a separately authorized training run.


## NumPy RNG restore-boundary validation (2026-11-12)

A focused source audit found that `prepare_rank_local_restore` rejected NumPy RNG keys outside the uint32 range and non-integer `has_gauss` flags, but the lower-level `restore_rank_local_rng` repeated validation without those same constraints. A malformed snapshot could therefore pass the restore function's local checks and reach NumPy array construction with a value that should have been rejected at the boundary.

The restore adapter now applies the same strict constraints before importing or mutating framework RNG state:
- every NumPy RNG key must be an integer in the uint32 range;
- `has_gauss` must be an actual integer (not bool or float) equal to 0 or 1.

Added `tests/model-native/test_rank_checkpoint_restore_validation.py` with regression cases for an out-of-range key and invalid `has_gauss` types. These tests are committed but have **not yet been executed**. The earlier 44/44 VPS result does not include this new change.

**Verification boundary:** this closes a consistency gap between restore preflight and restore-time validation. It does not prove interrupted-versus-uninterrupted training equivalence, CUDA restore on real GPU hardware, or distributed resume. DDP/FSDP remains blocked. No training, GPU allocation, deployment, Docker operation, or VPS service modification occurred.

**Progress accounting:** preparation remains **98%**; this is a hardening change awaiting VPS test execution, not a completed acceptance gate.


## VPS result — NumPy RNG restore validation (2026-11-12)

The VPS executed the newly added regression suite after fast-forwarding `main` to `e86c786`:

```
test_rejects_boolean_or_non_integer_has_gauss_flag ... ok
test_rejects_numpy_rng_key_outside_uint32_range ... ok
Ran 2 tests in 0.001s
OK
```

**Result: 2/2 passed.** This verifies the two newly introduced malformed-payload cases against the updated restore adapter. It does not replace the broader rank-checkpoint adapter, checkpoint integrity, or end-to-end resume tests.

The next verification batch is to rerun the existing rank-checkpoint adapter and checkpoint-payload integrity suites against this exact revision, then inspect interrupted/resumed versus uninterrupted training equivalence. The latter remains unproven and distributed resume remains blocked.

No training run or deployment was started.

## VPS verification update — rank restore adapter and checkpoint integrity (2026-11-12)

The user executed two additional suites on the VPS in the `axyron-native` environment:

- `test_rank_checkpoint_torch_adapter.py`: **15/15 passed**.
- `test_checkpoint_payload_integrity.py`: **6/6 passed**.

Together with the previously recorded focused results (compact streaming 32/32, rank-checkpoint wiring 12/12, and NumPy RNG restore validation 2/2), the currently reported focused verification total is **67/67 passing tests** across these five suites. This is a sum of the reported suite runs, not a claim that the entire repository test suite has been run at this revision.

**Scope and limits:** these tests cover adapter capture/preflight/restore behavior, source-level trainer wiring, streaming cursor logic, NumPy RNG payload rejection, and checkpoint manifest/payload integrity. They do not prove real interrupted-versus-uninterrupted training equivalence, restore behavior on physical CUDA hardware, or distributed resume. DDP/FSDP resume remains blocked. The first-training preparation estimate remains **98%**; actual new training remains **not started (0%)**.

No training run, GPU allocation, deployment, Docker operation, or VPS service modification was performed.

## Checkpoint publication only at committed optimizer boundaries (2026-11-12)

A control-flow audit found a crash-consistency gap: the interrupt handler could serialize the previous global step while a microbatch, optimizer update or scheduler update was still in progress. In streaming mode, that could pair partially advanced RNG/model state with an older committed-window cursor. The CUDA OOM handler had the same fundamental risk if it wrote a checkpoint from inside an incomplete step.

The trainer now tracks `step_update_in_progress`:
- it becomes true before the training step begins;
- it becomes false only after optimizer and scheduler updates complete and the global step/stream cursor are committed;
- KeyboardInterrupt writes an interrupt checkpoint only outside an in-progress update;
- an interrupt during an incomplete update leaves the previous durable checkpoint as the recovery point;
- CUDA OOM no longer writes a checkpoint from inside the incomplete update; the error is raised and recovery must use the last committed checkpoint.

Added a source-level regression guard for this ordering and for the absence of OOM checkpoint publication inside the update block.

**Verification status:** implementation and regression test are committed; the updated trainer-wiring suite has not yet been executed on the VPS. This guard improves crash consistency but does not itself prove interrupted-versus-uninterrupted numerical equivalence. The previously recorded 67/67 focused test total applies to the earlier revision and excludes this new test/change.

**Progress accounting:** first-training preparation remains **98%** pending VPS execution of the new guard and a real deterministic interrupted/resumed-versus-continuous comparison. Training remains not started; DDP/FSDP resume remains blocked. No training run, GPU allocation, deployment, Docker operation or VPS service modification was performed.

### VPS regression-test follow-up

The first VPS run of the new committed-boundary guard reported **12 passed, 1 failed**. Investigation showed the failure was in the test assertion: it selected the initialization assignment `step_update_in_progress = False` before the loop rather than the commit assignment after `scheduler.step()`. The test now searches for the marker after the scheduler call. This is a test correction, not evidence of a trainer runtime failure; the corrected suite still requires a fresh VPS run.


## VPS verification update — committed optimizer-boundary guard (2026-11-12)

After synchronizing the corrected test assertion, the VPS executed `test_torch_train_rank_checkpoint_wiring.py` in the `axyron-native` environment:

```
Ran 13 tests in 0.021s
OK
```

**Result: 13/13 passed.** The new regression guard confirms the source ordering around optimizer/scheduler commit and prevents interrupt/OOM handlers from publishing a checkpoint inside an incomplete optimizer update. The earlier five focused suite results remain: compact streaming 32/32, rank-checkpoint wiring now 13/13, NumPy RNG restore validation 2/2, rank-checkpoint Torch adapter 15/15, and checkpoint payload integrity 6/6 — **68/68 focused tests passed** across those reported runs.

**Important boundary:** this is focused unit/source-wiring evidence. It does not establish numerical equivalence between uninterrupted and interrupted/resumed training, and it does not validate CUDA hardware or distributed resume. DDP/FSDP resume remains blocked. First-training preparation remains **98%**; actual new training remains **0% / not started**.

No training run, GPU allocation, deployment, Docker operation, or VPS service modification was performed. The next engineering gate is a deterministic small-model CPU test that compares continuous training against interrupted-and-resumed training, including model, optimizer, scheduler, RNG and streaming cursor state. Checkpoint payload/manifest publication crash behavior will also be tested before raising the preparation estimate.


## Deterministic CPU checkpoint-resume experiment added (2026-11-12)

Added `tests/model-native/test_checkpoint_resume_equivalence_cpu.py` with two focused experiments:

1. A tiny deterministic CPU model trains continuously for five updates versus two updates, checkpoint serialization, reconstruction/restoration of model + AdamW + scheduler + Torch/Python RNG, and three resumed updates. The test compares final model tensors, optimizer tensors/parameter groups, scheduler state and final RNG state exactly, and checks the saved streaming cursor at the interruption boundary.
2. An injected writer failure during `_atomic_replace` verifies that the previous durable artifact remains byte-for-byte intact and the temporary file is cleaned up.

**Verification status:** tests are committed but have not yet been executed in the VPS environment. This is a small integration experiment around the checkpoint serialization APIs; it is not yet a full invocation of `_train_native_impl`, does not exercise real streaming iterator reconstruction, and does not establish CUDA or distributed-resume behavior.

**Known publication gap remains open:** the checkpoint payload and its JSON sidecar manifest are individually atomically replaced, but the pair is not a single atomic transaction. A process/power failure between the two replacements can leave a new payload paired with an old manifest, causing safe rejection of that checkpoint. The new single-artifact atomic-replace test does not claim to solve this two-file publication problem. A generation/pointer or equivalent recoverable publication protocol must be designed and tested before treating this failure mode as closed.

**Progress accounting:** first-training preparation remains **98%**; training remains **0% / not started**. The focused test total remains **68/68** until the new two-test suite is executed successfully. DDP/FSDP resume remains blocked. No training, GPU allocation, deployment, Docker operation or VPS service modification was performed.


## VPS verification update — deterministic CPU checkpoint/resume tests (2026-11-12)

The VPS executed `test_checkpoint_resume_equivalence_cpu.py` after synchronizing the latest `main` revision in the `axyron-native` environment:

```
test_atomic_replace_writer_failure_preserves_previous_artifact ... ok
test_continuous_and_checkpoint_resumed_cpu_updates_match ... ok

Ran 2 tests in 1.304s
OK
```

**Result: 2/2 passed.** The deterministic small-model CPU experiment found exact equality between the continuous and checkpoint-resumed update paths for the state covered by the test (model parameters, AdamW state, scheduler state, Torch/Python RNG state, and the saved interruption cursor). The injected single-artifact writer failure also preserved the prior artifact and cleaned up its temporary file.

Across the six reported focused suites, the cumulative result is now **70/70 passing tests**: compact streaming 32/32, rank-checkpoint wiring 13/13, NumPy RNG restore validation 2/2, rank-checkpoint Torch adapter 15/15, checkpoint payload integrity 6/6, and CPU checkpoint/resume 2/2. This is a focused test total, not a full repository test-suite result.

**Remaining limits:** the CPU experiment exercises checkpoint serialization/restoration APIs with a tiny model; it does not invoke the full `_train_native_impl`, reconstruct a real streaming iterator, or validate CUDA hardware or distributed resume. The payload-plus-manifest two-file publication gap remains open: the two files are individually atomic but not committed as one transaction. DDP/FSDP resume remains blocked.

**Progress accounting:** first-training preparation remains **98%** pending the full trainer/streaming integration gate and a crash-recoverable payload/manifest publication protocol. Actual new training remains **0% / not started**. No training run, GPU allocation, deployment, Docker operation, or VPS service modification was performed.


## Checkpoint payload/manifest crash-consistent publication implemented — VPS tests pending (2026-11-12)

The previous audit identified that replacing the checkpoint payload and its sidecar manifest as two independent files could leave a mismatched pair after a crash. The native trainer now uses immutable checkpoint generations and a single atomic symlink publication point:

1. Write a uniquely named payload generation under a checkpoint-specific hidden generation directory.
2. Compute its SHA-256 and atomically write that generation's manifest beside it.
3. Only after both artifacts are durable, atomically replace the public checkpoint path with a relative symlink to the completed generation.
4. The reader resolves and validates the relative generation pointer, checks that the manifest names the same generation, then hashes and deserializes that immutable payload. Legacy regular-file checkpoints with their existing sidecar manifest remain readable.

This protocol has the required crash ordering: a failure before pointer replacement leaves the previous published generation selected; a failure after replacement selects the complete new payload/manifest pair. The generation pointer is constrained to the checkpoint's own generation directory to reject path traversal.

Added `tests/model-native/test_checkpoint_generation_publication.py` with three fault/security cases: failure before pointer switch preserves the prior generation, failure immediately after pointer switch exposes a complete new generation, and an out-of-store symlink target is rejected.

**Important operational boundary:** this implementation uses filesystem symlinks, matching the Linux training target. Old immutable generations are intentionally retained rather than deleted during publication, so a future explicit garbage-collection step must prune them only when no checkpoint readers are active. This avoids introducing a reader race, but means repeated updates to a fixed checkpoint name consume additional disk until safe cleanup is implemented. Legacy regular-file checkpoint reads remain supported.

**Verification status:** implementation and the three new tests are committed; they have **not yet been executed** on the VPS. The existing 70/70 focused test result predates this change and must not be counted as verification of this publication protocol.

**Progress accounting:** first-training preparation remains **98%**; training remains **0% / not started**. DDP/FSDP resume remains blocked. No training run, GPU allocation, deployment, Docker operation, or VPS service modification was performed.


## VPS verification — immutable checkpoint generation publication (2026-11-12)

The VPS synchronized the generation-publication implementation and ran all six requested focused suites successfully:

- `test_checkpoint_generation_publication.py`: **3/3 passed**.
- `test_checkpoint_payload_integrity.py`: **6/6 passed**.
- `test_checkpoint_resume_equivalence_cpu.py`: **2/2 passed**.
- `test_torch_train_rank_checkpoint_wiring.py`: **13/13 passed**.
- `test_rank_checkpoint_torch_adapter.py`: **15/15 passed**.
- `test_rank_checkpoint_restore_validation.py`: **2/2 passed**.

The combined result from this VPS run is **41/41 passed**. Including the previously reported compact-streaming suite (**32/32**, from the earlier verification), the cumulative focused-test record is **73/73 passed**. These are targeted suites, not the full repository test suite.

The new publication fault-injection tests confirm that a simulated failure before pointer replacement preserves the previous published generation, a simulated failure immediately after replacement exposes a complete new generation, and an out-of-store symlink is rejected.

**Progress accounting:** first-training preparation remains **98%**. The crash-consistent generation publication gate is now implemented and its focused tests pass. Remaining gates include an end-to-end run through the real native trainer and actual streaming iterator/cursor, safe retention/garbage-collection policy for old generations, and final validation on the intended training hardware. Actual training remains **0% / not started**. DDP/FSDP resume remains blocked. No training run, GPU allocation, deployment, Docker operation, or VPS service modification was performed.


## Follow-up compatibility audit — streaming integration tests adapted (2026-11-12)

After the 41/41 VPS run, a repository-level compatibility audit found that the existing native streaming integration tests still opened the old fixed sidecar path (`checkpoint.pt.manifest.json`). Under immutable generations, the manifest correctly lives beside the generation payload instead. This was a test-consumer mismatch, not a failure in the generation reader.

Updated `tests/model-native/test_streaming_training.py` to resolve the published checkpoint generation through the same checkpoint artifact resolver, then read or mutate the corresponding generation manifest. The tests continue to exercise the full `train_from_manifest(..., streaming=True)` path, including deterministic resume, scheduler horizon, committed stream cursor, interrupted optimizer step, and tamper rejection.

**Verification pending:** this compatibility update has been committed but `test_streaming_training.py` has not yet been run against the VPS environment. The prior 73/73 total remains the last verified focused-test count; this new integration suite is not included yet.

**Progress accounting:** first-training preparation remains **98%**. Next gate is the real streaming trainer integration suite, followed by a deliberate policy for old-generation retention. Actual training remains **0% / not started**; DDP/FSDP resume remains blocked.


## VPS verification — native streaming trainer integration (2026-11-12)

The VPS executed the updated `test_streaming_training.py` suite after synchronizing the fix for the committed-checkpoint expectation during a mid-step interrupt:

```
Ran 10 tests in 3.240s
OK
```

**Result: 10/10 passed.** This suite exercises the real `train_from_manifest(..., streaming=True)` CPU path for deterministic streaming, bounded-memory behavior (no whole-corpus tensor materialization), uninterrupted/resumed equivalence at the tested loss/cursor level, scheduler-horizon persistence and mismatch rejection, split-file fingerprint/tamper rejection, and mid-step interruption recovery from the last durable checkpoint. The interrupt case confirms that an incomplete optimizer update does not publish a new interrupt checkpoint and that resume uses the last committed checkpoint.

The prior focused result was **73/73** across the previously listed suites. Adding this distinct 10-test streaming integration suite gives a cumulative reported focused total of **83/83 passed tests**. This is an aggregate of the explicitly reported focused suite runs, not a claim that the full repository suite passed at the current revision.

**Remaining limits:** these are CPU tests with small synthetic fixtures. They do not validate a production corpus, GPU/mixed-precision execution, multi-GPU/multi-node behavior, or the full AEE autonomous evolution cycle. Old immutable checkpoint generations are intentionally retained; a safe reader-aware garbage-collection policy remains open. DDP/FSDP resume remains blocked.

**Progress accounting:** first-training preparation remains **98%**; this integration gate is now verified, but remaining operational gates (including safe generation retention policy and target-hardware preflight) are not closed. Actual new training remains **0% / not started**. No GPU allocation, production training, deployment, Docker operation, or VPS service modification was performed.


## Checkpoint generation hardening — implementation committed, VPS verification pending (2026-11-12)

A follow-up security/durability audit of immutable checkpoint publication found two gaps worth closing before treating the generation store as hardened:

1. The generation pointer was constrained lexically to the expected directory, but a payload file, manifest file, or the generation directory itself could still be a symlink. The reader now uses `lstat` and accepts only a real generation directory plus regular payload and manifest files; it also enforces the generated payload filename shape.
2. Directory `fsync` errors were silently ignored by both atomic replacement and pointer publication. The helper now propagates those errors, and atomic replacement uses the same strict helper. Creation of the generation directory is followed by a parent-directory sync before generation publication proceeds.

Added four regression tests covering symlinked payload rejection, symlinked manifest rejection, symlinked generation-store rejection, and propagation of directory-fsync errors. The implementation and tests are committed on `main`; VPS execution is pending. These checks harden static filesystem-entry validation and durability reporting, but do not claim protection against a hostile process racing directory entries between validation and open. The checkpoint directory must remain controlled by the training account; a future dirfd/lease design would be needed for a stronger concurrent-adversary model.

**Verification status:** the last reported focused total remains **83/83 passed** on the prior revision. The four new tests and updated checkpoint suites are not included until run on the VPS.

**Progress accounting:** first-training preparation remains **98%**; actual training remains **0% / not started**. DDP/FSDP resume remains blocked. No checkpoint data was deleted, and no training, GPU allocation, deployment, Docker operation, or VPS service modification was performed.



## VPS verification — checkpoint generation hardening and regression batch (2026-11-12)

The VPS synchronized commit `08511671db5efd81681e4ac044f8fddfa8636810` and successfully executed the four requested focused suites in the `axyron-native` environment:

- `test_checkpoint_generation_publication.py`: **7/7 passed**. This includes the four new hardening cases: reject symlinked generation payload, manifest, and store directory, and propagate directory-`fsync` failures.
- `test_checkpoint_payload_integrity.py`: **6/6 passed**.
- `test_checkpoint_resume_equivalence_cpu.py`: **2/2 passed**.
- `test_streaming_training.py`: **10/10 passed**.

**This VPS batch: 25/25 passed.** The earlier focused record was 83/83; the four newly added generation-hardening tests raise the cumulative distinct focused-test record to **87/87 passed**. Repeated suites are not double-counted. This remains a collection of targeted tests, not a claim that the full repository suite passed.

The new filesystem tests confirm rejection of static symlink substitutions and visible propagation of directory-sync errors. They do not eliminate TOCTOU races against a concurrent hostile process; the checkpoint directory must remain controlled by the training account unless a stronger dirfd/lease design is implemented.

**Progress accounting:** first-training preparation remains **98%**. Actual new training remains **0% / not started**. DDP/FSDP resume remains blocked. Remaining gates include a safe reader-aware retention/garbage-collection policy for immutable generations, target-hardware preflight and validation, and any production-corpus authorization/quality gates. No checkpoint data was deleted, and no training run, GPU allocation, deployment, Docker operation, or VPS service modification was performed.


## Auditoría de retención de generaciones — decisión segura (2026-11-12)

Se revisó el ciclo actual de publicación y lectura. Las generaciones antiguas se conservan intencionalmente y el lector valida los artefactos antes de deserializar, pero todavía no existe coordinación entre lectores y un posible limpiador. Por tanto, implementar borrado ahora podría eliminar una generación que otro proceso está leyendo.

Se añadió el diseño `docs/model-native/AXYRON_CHECKPOINT_GENERATION_RETENTION_DESIGN_2026-11-12.md`. Propone un archivo de bloqueo estable por checkpoint y `flock` compartido para lectores/escritores, exclusivo para el limpiador; el limpiador deberá releer el puntero actual después de obtener el bloqueo. También define retención de la generación actual más dos anteriores, inventario dry-run por defecto y pruebas multiproceso Linux antes de habilitar borrado.

**Decisión de esta revisión:** no se implementa GC, no se borran generaciones y no se activa limpieza automática. El crecimiento de disco permanece como riesgo operativo conocido hasta que el protocolo cooperativo esté implementado y validado. La protección propuesta cubre procesos cooperativos; no elimina el riesgo de un atacante no cooperativo con permisos de escritura en el almacén.

**Progreso:** preparación del primer entrenamiento **98%**; entrenamiento real **0% / no iniciado**; DDP/FSDP resume **bloqueado**. La auditoría documental de retención queda completada, pero el gate de retención segura sigue abierto porque aún no hay implementación ni pruebas multiproceso. No se ejecutó entrenamiento, GPU, despliegue, Docker ni operación de servicios.


## VPS follow-up — initial checkpoint reader/writer locks committed, verification pending (2026-11-12)

Implemented a stable sidecar lock file (`<checkpoint>.lock`) using Linux `flock`. Checkpoint readers hold a shared lock from before pointer resolution through manifest validation, payload hashing and deserialization. Checkpoint publishers hold a shared lock through generation creation and pointer publication. This reserves exclusive access for a future cleaner while allowing cooperative readers and publishers to coexist.

Added two Linux multiprocess regression tests: an active shared reader blocks a nonblocking exclusive lock attempt, and terminating a reader process releases its kernel lock. The lock file is intentionally stable and must not be removed/recreated.

**Verification pending:** run the updated `test_checkpoint_generation_publication.py` suite on the VPS, then rerun payload-integrity, CPU resume-equivalence and streaming integration suites. No test result is claimed for this revision.

**Scope boundary:** no cleaner, dry-run inventory, retention deletion or automatic garbage collection has been implemented. Old generations remain untouched. The lock protocol protects cooperative processes only; it is not a defense against a hostile process that ignores the lock and can mutate the checkpoint directory.

**Progress:** first-training preparation remains **98%**; actual training remains **0% / not started**; DDP/FSDP resume remains blocked. No training, GPU allocation, deployment, Docker operation or VPS service modification was performed.


## Continuidad de hardware — Google Colab T4 → OnlineGPU RTX A4000 16 GB (2026-11-12)

Se documentó la ruta de dos etapas en [AXYRON_T4_TO_RTX_A4000_16GB_CONTINUATION_PLAN_2026-11-12.md](AXYRON_T4_TO_RTX_A4000_16GB_CONTINUATION_PLAN_2026-11-12.md).

- Primera etapa objetivo: NVIDIA T4 en Google Colab, si la GPU gratuita está disponible.
- Segunda etapa objetivo: NVIDIA RTX A4000 de 16 GB en OnlineGPU.
- Ambas GPU tienen 16 GB nominales; la A4000 no supone más VRAM. El perfil FP16 es el punto común inicial. BF16 no se asumirá en T4 y solo se habilitará en A4000 tras detección y prueba.
- La transferencia exige checkpoint durable, estado de optimizer/scheduler/RNG/dataset, tokenizer, lineage, hashes SHA-256 y restauración verificada en destino. El checkpoint original debe conservarse hasta validar el restore.
- El plan no contrata GPU, no contacta proveedores y no inicia entrenamiento.

**Evidencia de pruebas focalizadas actualizada por el operador:** tras sincronizar el commit `2d0b7c1646535a6931fca3412400444f71601197`, la suite `test_torch_train_rank_checkpoint_wiring.py` reportó **13/13 OK**. El agregado acumulado de pruebas focalizadas distintas reportado queda en **89/89 aprobadas**. Este número no equivale a la suite completa del repositorio ni a pruebas GPU.

**Progreso:** preparación técnica del primer entrenamiento permanece en **98%**; entrenamiento real **0% / no iniciado**; T4 y RTX A4000 todavía no detectadas ni probadas en hardware real; portabilidad T4→A4000 pendiente de prueba; DDP/FSDP resume sigue bloqueado. La documentación de la ruta no incrementa el porcentaje hasta que existan resultados reproducibles de hardware y restore.


## Actualización de política de hardware y validación T4 — 2026-11-12

- El propietario establece que **no se contratará ni activará una RTX A4000 durante la preparación**. La RTX queda aplazada hasta que una corrida de entrenamiento autorizada en T4 demuestre una necesidad técnica concreta y se apruebe expresamente el coste.
- Se añadió `configs/training_axyron_first_training_v1_t4.json`: configuración FP16 dedicada a preflight en T4, con corpus sintético de prueba, `budget_approved=false`, `execution_authorization.authorized=false` y gates de no GPU de pago/no publicación/no despliegue. No autoriza entrenamiento.
- Evidencia T4 recibida del notebook Colab: Tesla T4, compute capability 7.5, PyTorch 2.14.1+cu130, CUDA FP16 OK; el modelo nativo sintético completó forward/backward con gradientes finitos y pesos sin cambios; profiler confirmó `aten::_scaled_dot_product_efficient_attention` y su backward. Pico asignado de esa prueba sintética: 0.020468 GiB. No es medición de entrenamiento real ni de un modelo de producción.
- Las 89 pruebas focalizadas comunicadas anteriormente siguen siendo evidencia de CPU y wiring, no de entrenamiento GPU. La prueba T4 del notebook añade validación sintética CUDA/SDPA, pero no ejecuta `first_training.py --execute`.
- **Estado:** preparación técnica del primer entrenamiento se mantiene en 98% hasta cerrar los gates pendientes de software/datos y ejecutar el preflight T4 de la configuración FP16; entrenamiento real 0%; RTX A4000 aplazada; no se ha iniciado entrenamiento ni se han modificado pesos.

## Tokenizer gate — document-boundary regression coverage added (2026-11-12)

A source audit confirmed that the current native BPE trainer records an explicit end-of-document marker in its memory-mapped state and checks that marker both while counting candidate pairs and while applying merges. This prevents a pair from being formed by the final byte of one document and the first byte of the next, including when the ingestion buffer flushes between those documents.

Added three focused regression tests to `tests/model-native/test_phase11_torch.py`:

- A pair that exists only across separate one-byte documents must never be merged.
- Repeated pairs inside individual documents must still be learned.
- Document boundaries must remain intact when the ingestion chunk is flushed exactly at a document boundary.

**Verification status:** these three new tests have been committed but have not yet been executed. No test result is claimed for them. Per the operator's instruction to avoid another VPS test round until meaningful implementation progress has accumulated, they are queued for the next grouped validation batch.

**Progress accounting:** first-training technical preparation remains **98%**; actual training remains **0% / not started**. This change strengthens the tokenizer's regression coverage; it does not authorize production training, approve data, or close GPU/data gates. No training run, GPU allocation, paid hardware activation, or VPS service modification was performed.



## Addendum 2026-11-12 — corpus authorization gate audit

A source-level review of `corpus.py`, `compact_manifest.py`, and `torch_train.py` found an important distinction that must remain explicit before the first real run:

- `validate_authorization()` checks that each record contains a non-generic authorization reference with an allowed URI-like scheme. It does **not** retrieve or validate the referenced contract, license grant, written permission, scope, expiration, or rights holder.
- `ingest_jsonl_compact()` copies the per-record metadata and records hashes/split provenance. Its generated manifest provenance describes the input path, ingest tool, split policy, duplicate policy, and defaults keys; it does not itself constitute a human approval.
- `train_from_manifest()` verifies manifest structure, hashes, split isolation, and tokenizer/train-split behavior, then marks the corpus as structurally verified. That flag must not be interpreted as legal clearance or proof that a human reviewed the underlying authorization evidence.
- The low-level `train_native()` path correctly records `corpus_verified=false`; it must not be used for the official first real training.

### Mandatory release gate — do not start real training until all are satisfied

1. Every included record has a retrievable authorization evidence item (not only a text reference), identifying the rights holder/grantor, permitted use, scope, and applicable terms.
2. A human reviewer has examined the evidence and explicitly approved the exact dataset snapshot and intended model-training use.
3. The approval binds to immutable dataset/input and split hashes, records the reviewer and timestamp, and is invalidated if any source record or split changes.
4. Any record with unclear ownership, incompatible terms, missing evidence, expired/revoked permission, or out-of-scope use is excluded; no automatic assumption of permission from a public URL or license label.
5. A final preflight independently verifies the approval artifact and all referenced evidence before GPU allocation or training. The current manifest hash checks alone do not satisfy this gate.

**Impact on progress:** the native training pipeline and structural corpus verification are implemented, but the production corpus legal-review/approval gate is not yet demonstrated end-to-end. Therefore corpus production readiness remains **0%**, and the first real training remains **0% started**. This finding does not authorize weakening existing provenance, legal, or human-approval requirements.

**Validation status:** source inspection only. No tests were run, no corpus was approved, no GPU was allocated, and no training was started.



## Addendum 2026-11-12 — blocking review of the actual first-training entry point

A direct review of `configs/training_axyron_first_training_v1.json` and `training/native/atomic_native/first_training.py` establishes that the current "first training" command is **not a production-corpus training launcher**:

- The config is explicitly classified `EXPERIMENTAL_FIRST_TRAINING_FROM_SCRATCH`.
- It points to `data/test/axyron_first_training_v1/corpus.jsonl`, labels the source as a synthetic test fixture, and sets `is_production_corpus: false`.
- `_validate_config()` rejects any config whose corpus is not explicitly non-production and whose classification is not the experimental fixture classification.
- `run()` ingests the fixture and invokes `train_from_manifest()`; it does not accept a production dataset approval artifact or independently validate external rights evidence.
- The configured run is only 5 steps, context 32, batch size 1, and 4 routed + 1 shared expert. This is a pipeline fixture, not the user's first real domain pretraining run.
- Execution is separately locked behind `execution_authorization.authorized`, a non-empty authorization reference, and explicit training-window confirmation. The checked-in config currently has authorization false and no reference.
- The config also explicitly keeps `no_production_training: true` and `budget_approved: false`.

### Consequence

The existing command must remain a fixture-validation command. Do not relabel its output as the first real training, do not flip its production gate, and do not simply replace the fixture path with a real corpus. The real-training path needs a separate production configuration and launcher (or a carefully separated production mode) with immutable corpus snapshot hashes, externally retrievable rights evidence, explicit human dataset approval bound to those hashes, independent preflight verification, and a separately approved execution window/budget/device. The existing fixture runner and its no-production protections must remain intact.

### Additional source-level checkpoint finding

`torch_train.py` currently writes the checkpoint field `architecture` as the literal `transformer-decoder-only` even when `config.uses_moe` is true. The serialized config does preserve the MoE expert settings, so this is misleading metadata rather than evidence that the saved weights are dense. Correct the checkpoint metadata and add a regression test before relying on checkpoint lineage/audit reports for a MoE run.

### Updated gate assessment

| Gate | Finding |
|---|---|
| Native random initialization | Implemented in the PyTorch model; no external base weights in this path |
| MoE implementation | Implemented and opt-in; first-training fixture config selects MoE |
| Fixture training runner | Exists, but explicitly synthetic/non-production only |
| Production corpus runner | Not yet implemented/verified |
| Rights evidence + human approval bound to corpus hashes | Not yet implemented/verified end-to-end |
| Checkpoint metadata for MoE architecture | Metadata defect identified; correction pending |
| Real training | Not started; remains 0% |

**Validation status:** GitHub source inspection only. No tests executed, no corpus approved, no GPU allocated, no paid compute used, and no training started.


## Addendum 2026-11-13 — OnlineGPU provider switch and checkpoint metadata correction

The owner has superseded the earlier Google Colab T4 route: **OnlineGPU is now the selected GPU provider for the first real training**. The historical T4 notebooks and T4 validation evidence remain historical evidence only; they are not the target execution environment.

- The initial OnlineGPU candidate remains one NVIDIA RTX A4000 with 16 GB VRAM, subject to a real `small_model` preflight. This is not a claim that the card can train 7B or larger models.
- The first controlled run is planned for **On-demand**, not Spot, until checkpoint/restart behavior has been proven. Spot remains a later cost-optimization option.
- OnlineGPU provisioning is initially manual console + SSH. Its API access is account-enabled separately; the existence of an API key does not establish API access. The native provider module does not make API calls, provision resources, read credentials or incur costs.
- Public OnlineGPU pricing reviewed 2026-11-13 lists RTX A4000 16 GB from USD 0.03/GPU-hour Spot and USD 0.05/GPU-hour On-demand. Live price, availability, storage charges and account balance must be confirmed before any authorized launch.
- Superseded: the owner authorized the first real training run on 2026-11-14, subject to the remaining data, tokenizer, hardware, budget and security gates. No paid GPU has been provisioned.

### Corrected implementation finding — checkpoint architecture metadata

The checkpoint writer previously hard-coded `architecture="transformer-decoder-only"` even when the saved `AtomicModelConfig` enabled routed MoE experts. The config and weights retained the MoE structure, but the top-level metadata was misleading.

The writer now records the canonical base architecture from config plus explicit `architecture_family` (`dense` or `sparse_moe`) and a structured MoE block containing enabled state, routed/shared expert counts and activated routed experts per token. A regression test was added to assert the MoE metadata. **The new test has not yet been executed**, so the fix is committed but not runtime-verified.

### OnlineGPU provider implementation

- Added `onlinegpu` to the native provider catalogue.
- Added `build_onlinegpu_ssh_spec()`, a no-spend/manual-console + SSH plan generator with On-demand default, explicit GPU metadata and persistent-volume checkpoint policy.
- Added focused tests for provider registration, no-API/no-spend behavior, default On-demand tier and invalid tier/mount rejection. **Tests have not yet been executed.**
- Updated README, API documentation, architecture, environment example, provider deployment guide and training runbook to remove stale identity/provider statements and document OnlineGPU. The old Qwen-based model environment example was removed; the official native model identity is used in documentation/status.

### Current gates and progress

| Gate | Current status |
|---|---:|
| Native training pipeline implementation (CPU evidence) | Existing implementation; not equivalent to real domain training |
| First-training technical preparation | **98%** (previously reported; not increased by documentation-only changes or unexecuted tests) |
| Production corpus authorization | **0%** — source registry still has 0 approved sources; 9 candidates remain human-review candidates |
| Production corpus preparation | **0%** — no approved production corpus/manifest |
| OnlineGPU provider planning | Implemented in code/docs; no real host or GPU validated |
| Target-hardware preflight | **0%** — no OnlineGPU instance detected or tested |
| First real training | **0% / not started** |
| Model evaluation on real domain corpus | **0%** |
| Hugging Face weight publication | Not started; publication remains separately gated |

The 98% preparation figure remains a technical-preparation estimate, not a training-completion percentage. The final 2% cannot be claimed complete until the new focused tests are run, the OnlineGPU hardware/volume preflight passes, and the production corpus/legal approval gates are satisfied. The 0% corpus approval is a hard blocker and must not be bypassed by using the synthetic fixture.

**Validation status for this addendum:** GitHub source inspection and commits only. No tests were executed, no VPS test round was requested, no GPU was allocated, no spending occurred, no training was started, no weights were changed by training, and no Hugging Face publication occurred.


## Addendum 2026-11-13 — official Hugging Face repository renamed by owner

The sole canonical Hugging Face model repository is now **`AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`**:

- Model display name remains **`AxyronAtomic-v1.0-APEX-AEE`**.
- Organization: `AxyronAtomic`.
- Exact repository ID: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- URL: https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE
- Source repository: `AxyronAtomic/axyronatomic-platform`.

This supersedes the previous repository ID `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`. All new configs, publisher plans, model cards, release metadata and upload tooling must use only the new destination. The publisher still requires all three release gates and an explicit release approval; this identity update does not authorize an upload.

### OnlineGPU replaces T4 as the execution route

Google Colab T4 is no longer part of the first-training plan. Existing T4 notebooks and evidence are retained as historical validation artifacts only. The first training is prepared for OnlineGPU through console provisioning + SSH, with persistent storage at `/mnt/vol`. The progressive trainer's former T4-only GPU-name gate has been replaced with an OnlineGPU provider marker and persistent-volume path check. Before it can run, the operator environment must set `AXYRON_GPU_PROVIDER=onlinegpu`; `AXYRON_PERSISTENT_VOLUME` defaults to `/mnt/vol`. These checks are code changes only and have not been executed on a real OnlineGPU instance.

### Progress after these corrections

| Workstream | Progress |
|---|---:|
| Technical preparation (previous estimate) | **98% — unchanged** |
| OnlineGPU provider planning | **100% code/documentation drafted; hardware validation 0%** |
| Hugging Face destination config/docs | **100% updated in the files touched in this commit series; repo-wide scan still pending** |
| Approved production corpus | **0%** |
| OnlineGPU hardware/volume preflight | **0%** |
| First real training | **0%** |
| Final evaluation | **0%** |
| HF weight publication | **0% / blocked** |

The 98% is a preparation estimate only. It does not include corpus approval or hardware proof. No tests were executed, no instance or volume was created, no funds were spent, no data was uploaded and no training or publication occurred.


## Addendum 2026-11-13 — fail-closed source authorization and OnlineGPU preflight

The production profile path now has two additional preflight gates:

1. **Source authorization gate** (`atomic_native.source_registry.verify_source_registry`): every record in train, validation and test must map to a registry entry with `status=APPROVED`, exact license and source/evidence HTTPS URLs, `training_use_allowed=true`, `commercial_use_allowed=true`, `rights_review_status=CLEARED`, and an exact matching `authorization_reference`. GPL-2.0/GPL-3.0 variants additionally require `copyleft_review_status=CLEARED`. A public license label by itself is not approval. This validates recorded approval metadata; it is not independent legal advice.
2. **OnlineGPU runtime gate** in `atomic_native.launch.run_preflight`: production profiles require a visible CUDA device, `AXYRON_GPU_PROVIDER=onlinegpu`, a present persistent volume (default `/mnt/vol`), and an output/checkpoint directory inside that volume. The CLI defaults to provider `onlinegpu`; smoke-test profile remains isolated from production gates.

The first-training runbook now includes the provider environment variables and CLI flags. Four focused source-registry tests and two OnlineGPU preflight tests were added. **They have not been executed**; no CI/GitHub Actions job was triggered. The repository's current `data/domain/sources.registry.json` still has `sources: []`, so the production source gate correctly remains BLOCKED until the owner-approved source records and their evidence are supplied.

### Progress status (unchanged where runtime evidence is required)

| Workstream | Progress/status |
|---|---:|
| Technical preparation | **98%** — no increase until focused tests and full preflight evidence pass |
| Source approval gate implementation | **100% code committed; runtime tests pending** |
| Approved production sources | **0% (0 approved source records)** |
| Production corpus | **0%** |
| OnlineGPU provider/runtime preflight | **Implemented; hardware validation 0%** |
| First real training | **0% / not started** |
| Evaluation and HF weight publication | **0% / not started** |

No GPU was provisioned, no payment or credit purchase occurred, no corpus was promoted, no training was started, and no model weights were published. The fixed calendar restriction has been removed by the owner's 2026-11-14 instruction. Explicit per-source, technical, budget and launch gates remain in force.


## Addendum 2026-11-13 — quantified corpus blockers from current staging audit

A fresh read of `data/domain/sources.registry.json` and `data/domain/staging/initial_sources_v1/staging_readiness_audit.json` confirms the production corpus is still blocked. The registry contains **0 approved sources and 9 candidate sources**. The staging audit reports **9,301 training candidates** and **1,319 evaluation candidates**, but these are not approved training data.

| Domain | Training candidates | Evaluation candidates | Minimum required | Result |
|---|---:|---:|---:|---|
| Software engineering | 49 | 0 | 100 train / 50 eval | BLOCKED |
| Defensive cybersecurity | 1,779 | 0 | 100 train / 50 eval | BLOCKED |
| Advanced reasoning | 7,473 | 1,319 | 100 train / 50 eval | Candidate coverage exists; rights approval still missing |

The audit records **10620 candidate records with missing human approval** across its four inspected candidate files. It explicitly reports `ready_for_corpus_preparation=false`. Do not promote any candidate into the production corpus just to satisfy minimum counts. The missing software-engineering and cybersecurity evaluation sets must be sourced/created independently with cleared rights and must remain disjoint from training.

### Current corrected progress (evidence-based)

| Workstream | Progress/status |
|---|---:|
| Code/configuration preparation for OnlineGPU | 100% of the currently identified provider/config tasks; tests remain unexecuted |
| First-training technical preparation | **98% estimate, unchanged** |
| Approved production sources | **0/9 approved (0%)** |
| Production corpus preparation | **0%** |
| Required domain coverage | **Blocked** — software and cybersecurity eval coverage are both zero |
| OnlineGPU real-hardware preflight | **0%** |
| First real domain training | **0% / not started** |
| Final evaluation and HF weight release | **0% / not started** |

The existing five-step `configs/training_axyron_first_training_v1.json` remains a synthetic fixture configuration (`is_production_corpus=false`); it is not the production training launcher. The production corpus/approval-bound manifest and its independent rights-evidence verification remain required. No test was executed, no instance/volume was provisioned, no money was spent, and no training or upload occurred.

## Addendum — preparación material 2026-11-13 (sin entrenamiento, sin gasto)

- **Corpus/fuentes:** `data/domain/sources.registry.json` mantiene `sources: []` (0 aprobadas). Las 9 fuentes candidatas (C) fueron revisadas con evidencia primaria pública y campos verificables añadidos (procedencia/licencia, uso comercial, atribución, redistribución/restricciones, evidencia, fecha y `human_authorization_required`). `data/domain/reviews/source_review_2026-11-13.json` y `source_decision_packages_2026-11-13.json` actualizados con clasificación/priorización condicionada a autorización; **ninguna fuente marcada como aprobada**. No se descargó/incorporó contenido con licencia/procedencia no resuelta.
- **Tokenizer (preparación):** `tokenizer_cli.py` reforzado para exigir verificación de manifiesto/hash, gate de documentos train-only, trazabilidad por split/fuentes, bloqueo de candidatos C/excluidos D y ausencia de uso de validation/test en entrenamiento; sidecar registra versión/formato, hashes, configuración, conteos, procedencia y gate. Pruebas unitarias añadidas en `tests/model-native/test_corpus_tokenizer_gates.py` (manifest manipulado, fuente no aprobada, leakage de validation/test en sidecar). No se construyó tokenizer definitivo.
- **Notebook oficial:** creado `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` con preparación, validación de corpus, tokenizer, configuración canónica, requisitos hardware, inicialización aleatoria, entrenamiento, evaluación y publicación; celdas sensibles bloqueadas por defecto y sin ejecución.
- **OnlineGPU docs:** `ONLINEGPU_CAPACITY_AND_DEPLOYMENT_PLAN.md` y `ONLINEGPU_FIRST_TRAINING_RUNBOOK.md` actualizados con requisitos de arquitectura canónica (108,040,704 total / 70,291,968 activos), VRAM/RAM/CPU/almacenamiento, dependencias, BF16, estrategia de memoria, persistencia/recuperación, seguridad/transferencia y estimación de coste, distinguiendo **estimaciones** de **mediciones reales** (no medidas). Sin aprovisionamiento/alquiler de GPU.
- **Configuración canónica:** `configs/training_axyron_first_real_training_v1.json` **sin cambios**.

**Estado de bloqueos reales:** 0 fuentes aprobadas, corpus real no construido, tokenizer definitivo no generado, hardware OnlineGPU no medido/aprovisionado, entrenamiento autorizado por el propietario, pero pendiente de corpus real, tokenizer, hardware compatible y gates técnicos.


## Addendum Fase 2 — 2026-11-13 (cierre de fuentes y preparación corpus real, sin ejecución)

- **Paquetes/matriz:** 9 expedientes individuales en `data/domain/reviews/packages/` y matriz/priorización en `data/domain/reviews/SOURCE_COMPARISON_MATRIX.*` (separación legal/técnica/autorización, sin autoaprobación).
- **Adquisición/inventarios/manifiestos:** 9 procedimientos reproducibles en `data/domain/corpus_real/procedures/`; inventarios y manifiestos preparados en `data/domain/corpus_real/inventories|snapshots|manifests` (snapshots staged no aprobados: cisa-kev, openai-gsm8k, python-docs-examples). Sin incorporar fuentes no aprobadas; sin aceptar términos gated (`pysecpatch-72k` bloqueada para adquisición).
- **Estructura/controles:** `data/domain/corpus_real/{cybersecurity_defensive,software_engineering,advanced_reasoning,autonomous_evolution}/{train,validation,test}` + `corpus_structure_manifest.json`, `integrity_controls.json`, `quality_and_dedup_design.json`.
- **Notebook:** `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` integrado con manifiestos/controles y bloqueos de ejecución.
- **Decisiones humanas:** `data/domain/reviews/owner_decisions/PHASE2_HUMAN_DECISIONS_REQUIRED.md`.
- **Estado:** fuentes con expediente completo 9/9; técnicamente preparables condicionadas 7/9 (2 bloqueadas: gated/rights unresolved); autorizadas 0; aprobadas 0; incorporadas 0. Corpus no completo. Tokenizer definitivo pendiente. Sin entrenamiento, pesos/checkpoints, gasto, GPU ni publicación. Config canónica intacta.
