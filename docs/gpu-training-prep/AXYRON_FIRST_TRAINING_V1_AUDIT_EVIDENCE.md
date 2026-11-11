# AXYRON FIRST TRAINING V1 — Evidencias para auditoría independiente

**Repositorio (ruta verificada):** `/home/korzadi/axyronatomic-platform` (`git rev-parse --show-toplevel` coincide)  
**Remoto observado:** `origin https://github.com/korzadi/axyronatomic-platform.git` (fetch/push). *Nota de auditoría:* el remoto apunta al fork/namespace `korzadi`; se documenta tal como se verificó en el entorno, sin asumir identidad distinta.  
**Rama de trabajo (única usada):** `mission/axyron-first-training-v1-prep`  
**Commit base / HEAD previo a esta publicación:** `5a3368fb02a8c682a5cf46968f66db136e2131ce` — `fix(security): harden compact manifest open against TOCTOU` (rama de remediación PR60 incorporada como base de misión)  
**Fecha de recopilación:** 2026-11-11 (entorno CPU del VPS)

## 1. Estado Git verificado

Comandos ejecutados desde la raíz del repositorio:
- `git status --short`
- `git diff --stat`
- `git diff --check` (sin salida)
- `git rev-parse HEAD`
- `git branch --show-current`
- `git remote -v`
- `git log --oneline -5`

**Estado previo al commit de esta evidencia:**
- Modificados (`M`): `tests/model-native/test_compact_streaming.py`, `training/native/atomic_native/config.py`, `training/native/atomic_native/evaluate.py`, `training/native/atomic_native/growth.py`, `training/native/atomic_native/resource_estimate.py`, `training/native/atomic_native/torch_model.py`, `training/native/atomic_native/torch_train.py`
- No rastreados (`??`): `configs/training_axyron_first_training_v1.json`, `data/` (contiene `data/test/axyron_first_training_v1/corpus.jsonl` y `data/dev.sqlite` local no publicado), `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_STATUS.md`, y este informe de auditoría al crearse.

**`git diff --stat` (7 archivos):** 401 inserciones, 58 eliminaciones.

## 2. Archivos modificados y nuevos incluidos en la misión

| Archivo | Tipo | Resumen técnico |
|---|---|---|
| `training/native/atomic_native/config.py` | Modificado | Campos/validación MoE (`n_routed_experts`, `n_shared_experts`, `n_activated_experts`, coeficientes aux/z-loss, jitter, capacity, normalize/bias router), propiedades derivadas (`uses_moe`, conteos de expertos/capas) y contabilidad exacta `parameter_count`, `active_parameter_count`, `parameter_accounting`, `_block_parameter_count`/FFN con expertos activos vs totales. Mantiene defaults densos y compatibilidad con configs existentes. |
| `training/native/atomic_native/torch_model.py` | Modificado | `build_feed_forward` + `MoeFeedForward` (router lineal, softmax, top-k, pesos normalizables, expertos compartidos, capacidad opcional, aux load-balance y z-loss, métricas/router counts), integración en bloques/decoder, propagación `last_aux_loss`/`router_metrics`, `total/active_parameter_count` y `parameter_accounting`; soporte de crecimiento zero-residual compatible con estructura FFN. |
| `training/native/atomic_native/torch_train.py` | Modificado | Corrección de integración de aux-loss en paso de entrenamiento/evaluación (indentación/suma correcta), import `iter_compact_split`, `train_from_manifest` permite entrenar tokenizer desde split train de manifiesto compacto en streaming (sin exigir tokenizer preentrenado; sin usar test), preserva verificación de manifiesto/procedencia; expone `corpus_hash`, `initial_eval/final_eval/final_loss`, `checkpoint/run_started_at/run_finished_at/resumed_from_step` en resultado; `load_training_checkpoint` permite `optimizer=None` para carga de inspección/inferencia (resume estricto de entrenamiento mantiene validaciones de estado). |
| `training/native/atomic_native/evaluate.py` | Modificado | Compatibilidad con acumulación de aux-loss/MoE en evaluación cuando aplica (alineado con pérdida total del modelo). |
| `training/native/atomic_native/growth.py` | Modificado | Inicialización zero-residual para bloques añadidos compatible con FFN MoE (expertos enrutados/compartidos y `down_proj`), preservando preservación funcional inicial documentada y manifiestos de crecimiento. |
| `training/native/atomic_native/resource_estimate.py` | Modificado | Estimación de recursos consciente de MoE/contabilidad de parámetros activos y totales según configuración (parámetros firmados/ampliados), manteniendo interfaz utilizable por rutas densas. |
| `tests/model-native/test_compact_streaming.py` | Modificado | Ajuste de prueba: manifiesto compacto ya no requiere tokenizer preentrenado en este flujo; valida entrenamiento de tokenizer desde train en streaming compacto (`tokenizer_out`, sin materialización completa, sin uso de test, `end_to_end_streaming`). Pruebas de seguridad de rutas/symlinks/TOCTOU compactas se conservan. |
| `configs/training_axyron_first_training_v1.json` | Nuevo | Configuración experimental oficial `axyron_first_training_v1`: MoE nativa reducida, init aleatoria, tokenizer propio objetivo configurable, streaming, semillas/gates, objetivos futuros 250B/125K declarados como no validados/no medidos. |
| `data/test/axyron_first_training_v1/corpus.jsonl` | Nuevo | Corpus sintético pequeño autorizado para prueba de pipeline (12 registros, split hash-determinista, metadatos licencia/procedencia/autorización de prueba, dominios SW/ciberseguridad defensiva). **No es corpus de producción.** |
| `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_STATUS.md` | Nuevo | Estado, clasificación honesta, evidencia resumida, criterios y porcentajes. |
| `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_AUDIT_EVIDENCE.md` | Nuevo | Este informe de auditoría (evidencia detallada y trazabilidad). |

**No incluidos/publicados:** `data/dev.sqlite`, checkpoints/modelos pesados, `/tmp/*`, `.env`, secretos/credenciales, archivos temporales.

## 3. Evidencia del experimento CPU (`/tmp/axyron_first_training_v1_e2e`)

**Nota:** artefactos inspeccionados en `/tmp` (no versionados). Tamaños observados: checkpoints ~3.4M, tokenizer/manifiestos/lineage/plan pequeños.

### 3.1 Corpus y manifiesto compacto
- `corpus/manifest.json`: formato `atomic-compact-corpus-manifest-v2`, seed 42, split ratios `[0.5,0.25,0.25]`, política `sha256-id-threshold`, counts `{input:12, cleaned:12, train:7, validation:2, test:3}`.
- Hashes: manifest `cc772207135c23b9c403034132e581da2056be06623dbb95962727dfb89061a7`, train `89c82dfc00e141d2ae66beba808802e8ac131241a0a8f67b6799bc9f730c3cbd` (3332 bytes, 7), validation `ff7c06c9f0335f53fae5f237c4faa02437d0dc055772a0ab4a4547049c70fcfd` (907, 2), test `52a9dd11a9ad5eb876cd10fc2d35598e3ebeab7e75030f45029814bd13107dfd` (1396, 3).
- Separación train/validation/test presente y streaming por split; test no usado para entrenamiento (`test_split_used_for_training=False`).

### 3.2 Plan de streaming y lineage (`run/`)
- `stream-plan.json`: formato `atomic-balanced-stream-plan-v1`, plan hash `9eb32e9536154205501858efcaad7e8033c696edb8e04316f1c67ff77d71f0d3`, world_size 1, train balanced 36 / required 8, eval train/val 1 batch/1 window.
- `lineage.json`: `model_name` AXYRON ATOMIC — Autonomous Evolution Engine, `initialization=random` implícito por política (base/pretrained/teacher/atomic_1_1 nulos o false), `corpus_verified=true`, `corpus_api=verified_manifest`, config hash `b9dd9f50505377c231dcb0a5baf74e4c4177d6342f23867db425a94782b7fa7d`, tokenizer hash `bc7d56d67dff811592ebb9aa5633cd247e479a5c94e553374a519a256b3eaf14`, manifest hash `cc7722...`.

### 3.3 Configuración MoE y ejecución comprobada (E2E CPU reproducible)
- Config (reducida, experimental): `vocab_size=300, context_length=16, max_context_length=64, n_layers=2, d_model=64, n_heads=4, n_kv_heads=2, d_ff=128, rope/rmsnorm/swiglu, tie_embeddings=True, n_routed_experts=4, n_shared_experts=1, n_activated_experts=2, aux coef 0.01, z-loss 0.0001, seed=7`.
- Contabilidad: **290368 parámetros totales, 192064 activos por token**, MoE en 2 capas, 5 expertos por capa MoE (4 enrutados+1 compartido), 3 activos por token.
- Tokenizer: byte-level BPE nativo entrenado desde split train en streaming compacto, guardado y recargado con codificación idéntica (`TOKENIZER_RELOAD_EQUAL True`, `len(tokenizer)=300`).
- `streaming=True, end_to_end_streaming=True, corpus_verified=True, test_split_used_for_training=False`.

### 3.4 Métricas, pasos y checkpoints (`run/checkpoint-last.pt.manifest.json`)
- Paso global 8, `scheduler_total_steps=12`, precisión fp32, batch 1, grad_accum 1, warmup 1, grad clipping 1.0, AdamW/cosine (según config de entrenamiento registrada).
- Historia de evaluación (intervalo 2, 1 batch): pasos 2/4/6/8.
  - **Inicial (step 2):** train 5.473058700561523, validation 5.769231796264648.
  - **Final (step 8):** train 5.355496883392334, validation 5.768762111663818.
  - **Final batch loss (step 8):** 5.740609169006348.
- Checkpoint run: SHA-256 `58a47d0df0b095d3d259df36a6b7d3e5576880480db2c31758262117be8209f7`, corpus_hash `7203085da086b44d78d68140af92f962fdb43824f23130935dfb46a7fd9e08fa`, dataset state `windows_consumed=8`, RNG python/torch_cpu presentes, optimizer+scheduler presentes.

### 3.5 Reanudación (`resume/checkpoint-last.pt.manifest.json`)
- Reanudación desde paso 8 con `scheduler_total_steps=12` → **paso 12** (`resumed_from_step=8`).
- Checkpoint resume: SHA-256 `0c447bfe61aef14f30eca2ad8e4fcda4f09d87372aedf988d46df7ee9457e66f`, `windows_consumed=12`, mismo tokenizer/config/corpus hashes.
- Métrica registrada en resume (step 12): train 5.346259593963623, validation 5.769692420959473, batch loss 5.67893648147583.
- Carga del checkpoint para inspección/inferencia: `strict_resume=False` con `corpus_hash` del payload (hash de streaming distinto del hash de manifiesto); verificación de integridad/hash del checkpoint según `read_training_checkpoint`.

### 3.6 Cambios de tensores e inferencia
- **42/42 tensores cambiaron** respecto a una inicialización fresca equivalente (mismo config/seed de construcción comparado con estado entrenado cargado), incluyendo embeddings, atención, router/expertos y normas.
- Inferencia básica post-entrenamiento/reanudación: logits shape `(1, 15, 300)`, valores finitos (`True`), siguiente token argmax `294` decodificado como `'ate'` (sin garantía semántica; corpus sintético pequeño).

### 3.7 Interpretación
- **Comprobado:** pipeline E2E CPU (ingesta→tokenizer train-only→tokenización/streaming→init aleatoria MoE→train autoregresivo→eval→checkpoint→resume→inferencia), guardado/recarga de tokenizer, integridad de artefactos de manifiesto/lineage/plan/checkpoint, cambio real de pesos.
- **No demostrado:** mejora de validación significativa o convergencia útil (val prácticamente plana, corpus mínimo), calidad lingüística/de dominio, generalización, ni aptitud para producción. La mejora en train es pequeña y acotada a la corrida experimental.

## 4. Pruebas ejecutadas y resultados

### 4.1 V1 (histórico, commit `2edde619c518b0a8c17613a8e29ccb2620811f54`)

| Prueba/comando | Resultado |
|---|---|
| `python3 -m compileall -q training/native/atomic_native tests/model-native` | OK |
| `git diff --check` | OK (sin salida) |
| `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_compact_streaming` | **18 tests, OK** |
| `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_phase11_torch tests.model-native.test_native_engine` | **29 tests, OK** |
| `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p 'test_*.py'` | **319 tests, OK** (~77s, CPU, torch 2.15.0+cpu, Python 3.12.3) |
| `gitleaks detect --source . --redact --no-banner --exit-code 1` | **791 commits scanned, 524ms, no leaks found** |
| Script E2E reproducible (ingesta compacta, tokenizer, train, eval, checkpoint, resume, cambio de pesos, inferencia) en `/tmp/axyron_first_training_v1_e2e` | **E2E_OK** (evidencia en sección 3) |

### 4.2 V2 (corrección, commit `1eb7a3a5ab439e6c0dd0bdf53532d242203005d7`)

| Prueba/comando | Resultado |
|---|---|
| `python3 -m compileall -q training/native/atomic_native tests/model-native` | OK |
| `git diff --check` | OK |
| `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p 'test_*.py'` | **Ran 322 tests in ~79s, OK** (incluye pruebas adicionales de crecimiento MoE/denso) |
| `gitleaks detect --source . --redact --no-banner --exit-code 1` | **791 commits scanned, 524ms, no leaks found** (ejecutado en verificación previa de misión) |
| E2E CPU `axyron_first_training_v1` repetido en `/tmp/axyron_first_training_v1_e2e_v2` (nuevo directorio, sin sobrescribir v1) | **V2_E2E_OK** (ver sección 11.4) |

**No ejecutado en estas misiones:** pruebas CUDA/GPU real, BF16/FP16 en GPU, NCCL, multi-GPU/multi-nodo, FSDP distribuido real, entrenamiento de gran escala, 125K medido, tokenizer/corpus de producción. No se ejecutaron entrenamientos ni procesos GPU en esta misión V3 (documental).

## 5. Limitaciones detectadas

- Corrida sobre **corpus sintético diminuto (12 docs)**: métricas no representativas, validación casi plana, sin calidad de dominio.
- `scheduler_total_steps` debe ser coherente al reanudar (contrato estricto); la evidencia usó horizonte explícito 12.
- Carga para inspección usó `strict_resume=False` y `corpus_hash` del payload de streaming (distinto del manifest hash); resume estricto de entrenamiento requiere coherencia de hashes/estados según contrato.
- `initial_eval/final_eval/final_loss` añadidos al resultado de alto nivel del trainer; valores nulos en la estructura de retorno resumida en algunos contextos, pero `history` contiene evaluaciones inicial/final verificadas.
- Autenticidad criptográfica de checkpoint: hash SHA-256 de integridad presente, firma **no configurada** (`verified=false, reason=no_signing_key_configured`).
- Mixed precision, gradient checkpointing, DDP/FSDP/NCCL, expert/tensor/pipeline parallel: rutas/interfaces parciales o existentes en codebase pero **no validadas** en hardware distribuido/GPU en esta misión.
- AEE (10 motores): no se validó ciclo autónomo completo extremo a extremo con aprobación y evolución controlada de pesos en producción.
- Remoto observado `korzadi/*`; publicación autorizada solo a la rama de misión indicada.

## 6. Experimental sintético vs corpus real autorizado

| Aspecto | Experimental sintético (esta evidencia) | Corpus real autorizado (pendiente) |
|---|---|---|
| Origen/procedencia | Fixture generado en repo, autorización/licencia de prueba | Datos con derechos, licencia, procedencia y autorización verificables por registro |
| Tamaño/diversidad | 12 documentos, dominios indicativos | Volumen y diversidad suficientes para ciberseguridad/ingeniería de software |
| Objetivo | Validar pipeline, determinismo y componentes | Aprendizaje útil y evaluaciones de dominio representativas |
| Métricas | No generalizables, val casi plana | Requieren splits rigurosos, benchmarks y análisis estadístico |
| Tokenizer | Vocab reducido (300) entrenado en train | Objetivo producción 65.536 entrenado/validado con corpus autorizado (no completado) |
| Publicabilidad | Fixture de prueba | Sujeto a políticas de datos, privacidad y autorización |

**El experimento sintético no debe presentarse como entrenamiento de producción.**

## 7. Pendiente para GPU, multi-GPU y distribución

- Validación en GPU real (CUDA, VRAM, rendimiento), BF16/FP16, `torch.compile`/kernels según soporte.
- DDP/FSDP verificados con más de 1 GPU, sincronización, checkpoint/resume distribuido, tolerancia a fallos.
- NCCL, multi-nodo, networking/storage compartido, elasticidad y preflight de clúster.
- Expert parallelism / tensor parallelism / pipeline parallelism para escalas grandes (no probados).
- Medición real de memoria pico, throughput (tokens/s), estabilidad numérica y coste.
- Validación de contexto largo progresivo hasta 125K con evidencia de hardware.

## 8. Estado real de preparación para 250B

- **No listo para entrenamiento 250B.** Objetivos 250B parámetros, MoE a escala, 125K contexto y especialización productiva permanecen como metas de diseño.
- Preset 250B denso sigue **bloqueado** en `scaling.py/launch.py`; se añadió contabilidad/soporte MoE en componentes base, pero no hay preset MoE 250B validado, ni plan de paralelismo probado, ni evidencia de memoria/throughput/coste multi-nodo.
- Requiere: arquitectura MoE objetivo concreta y verificada, tokenizer 65.536 en corpus autorizado, pipeline de datos de producción, infraestructura distribuida probada, presupuesto/gobernanza y gates de aceptación cumplidos.

## 9. Riesgos y recomendaciones

| Riesgo | Recomendación |
|---|---|
| Sobreinterpretar resultados sintéticos | Ejecutar corridas más largas con corpus autorizado representativo y evaluación de dominio antes de escalar. |
| Divergencia numérica/estabilidad en GPU/mixto | Validar fp16/bf16, grad scaling/checkpointing, clipping y aux-loss en hardware objetivo. |
| Resume/scheduler o hashes mal interpretados | Documentar y automatizar uso de `scheduler_total_steps` y hashes de streaming vs manifest en runbooks. |
| Costes y fallos distribuidos | Preflight estricto, checkpoints frecuentes en almacenamiento fiable, pruebas de recuperación y presupuesto aprobado. |
| Datos no autorizados/fugas | Mantener gating de procedencia/licencia/autorización, escaneo de secretos y exclusión de artefactos sensibles. |
| Cambios no revisados a rama compartida | Revisar diff/CI, evitar force-push/merge no autorizado, publicar solo rama de misión. |

## 11. Correcciones y validación V2 (post-auditoría)

- **Repositorio verificado:** `/home/korzadi/axyronatomic-platform`, rama `mission/axyron-first-training-v1-prep`.
- **Commit auditado:** `2edde619c518b0a8c17613a8e29ccb2620811f54`. **Commit base original:** `5a3368fb02a8c682a5cf46968f66db136e2131ce`.

### 11.1 Hallazgo: crecimiento MoE incompatible (`growth.py` vs `MoeFeedForward`)
- **Problema:** `growth.py` buscaba `ff.experts` y asumía `position_embedding`/`lm_head` siempre presentes; `MoeFeedForward` expone `routed_experts` y `shared_experts`, y configs RoPE/tied-embeddings usan `position_embedding=None`/`lm_head=None`.
- **Solución:** copia condicional de embeddings posicionales/LM head con verificación de consistencia; zero-residual de bloques añadidos por tipo de FFN: GELU `Sequential` (proyección salida índice 2), SwiGLU (`.down`), MoE (`routed_experts` + `shared_experts`, cero en salida de cada experto) preservando router, top-k, dimensiones y configuración; pesos/estado de capas existentes copiados sin modificación.
- **Archivos:** `training/native/atomic_native/growth.py`, `tests/model-native/test_native_growth.py`.
- **Pruebas verificadas:** crecimiento denso; crecimiento MoE con expertos routed y shared; preservación de salida anterior (zero-residual, `allclose`); verificación de dimensiones y contabilidad de parámetros; forward y backward después del crecimiento; pesos anteriores no perdidos (state_dict de capas/tensores existentes igual).

### 11.2 Hallazgo: memoria del tokenizer no acotada
- **Problema:** `ByteBPETokenizer.train()` acepta iterables (entrada streaming) pero acumula `values`, `previous`, `following`, `alive`, `pair_counts`, `pair_nodes` y heap en memoria para todo el corpus procesado.
- **Mediciones reproducibles (CPU, vocab 300, ~200 B/doc, generador, hash estable `d1c99617102a`):**

| Docs | UTF-8 bytes | tracemalloc pico (MB) | RSS máx (kB) | Tiempo (s) |
|---:|---:|---:|---:|---:|
| 20 | 4170 | 1.489 | 21356 | 0.148 |
| 100 | 20890 | 7.170 | 36840 | 0.739 |
| 500 | 104890 | 35.200 | 122892 | 3.677 |
| 1000 | 209890 | 70.727 | 237792 | 6.653 |
| 2000 | 420890 | 140.982 | 440172 | 13.355 |

- **Conclusión:** **no memoria constante** (crecimiento ~lineal con bytes/símbolos). Estructuras dominantes: arrays/listas enlazadas de nodos y mapas de pares/posiciones.
- **Conservado:** determinismo (misma semilla/datos), entrenamiento desde generador, save/reload idéntico, separación train/val/test (tokenizer entrenado solo con train en flujo compacto), compatibilidad con manifiestos compactos, corpus vacío/entradas inválidas manejados por validaciones existentes.
- **Solución incremental:** límites y evidencia documentados; no se afirma escalabilidad a producción.
- **Propuesta técnica concreta (pendiente):** BPE por bloques con merges persistidos y recodificación en disco o backend memory-mapped/chunked preservando orden determinista de merges; acotar `max_tokens`/muestreo y medir RAM obligatoriamente antes de escalar.

### 11.3 Documentación
- Corregido nombre de rama en `AXYRON_FIRST_TRAINING_V1_STATUS.md` (`mission/axyron-first-training-v1-prep`) y limpieza de trailing whitespace. Actualizada evidencia V2 sin eliminar limitaciones previas.

### 11.4 Validación integral V2
- `python3 -m compileall -q training/native/atomic_native tests/model-native` → OK
- `git diff --check` → OK
- `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p 'test_*.py'` → **Ran 322 tests in ~79s, OK**
- **E2E CPU `axyron_first_training_v1` repetido** en `/tmp/axyron_first_training_v1_e2e_v2` (nuevo directorio, evidencia anterior no sobrescrita): ingesta compacta 7/2/3, tokenizer train-only recargado idéntico (vocab 300), streaming+`corpus_verified=True`+`test_split_used_for_training=False`, MoE 290368/192064, init aleatoria seed 7, 8 pasos + eval, checkpoint, resume +4 (scheduler 12), 42/42 tensores cambiados, inferencia logits finitos.

| Métrica | Corrida anterior (evidencia /tmp v1) | Corrida V2 (/tmp v2) |
|---|---|---|
| Step inicial/final | 8 (resume 12) | 8 (resume 12) |
| Eval train inicial/final | 5.473058700561523 → 5.355496883392334 | 5.473058700561523 → 5.355496883392334 |
| Eval val inicial/final | 5.769231796264648 → 5.768762111663818 | 5.769231796264648 → 5.768762111663818 |
| Final batch loss (step 8) | 5.740609169006348 | 5.740609169006348 |
| Pesos cambiados | 42/42 | 42/42 |
| Inferencia | finita/válida | finita/válida `(1,15,300)` |

**Comparación:** métricas y comportamiento funcional reproducidos; **no se declara mejora de calidad** (validación casi plana, corpus sintético pequeño). Hashes de checkpoint difieren entre corridas (v1 run/resume `58a47d0d...`/`0c447bfe...`, v2 `b0ff3147...`/`ba5f1c27...`) atribuible a metadatos/tiempos de ejecución registrados, con resultados de entrenamiento equivalentes observados.

### 11.5 Limitaciones restantes (sin eliminar)
- Tokenizer sin memoria constante para corpus grandes (requiere rediseño/limites).
- Sin validación GPU/mixta, distribuida (DDP/FSDP/NCCL), multi-nodo, expert/tensor/pipeline parallel.
- 250B/125K, tokenizer 65.536 y corpus autorizado de producción: **no implementados/probados** como capacidad operativa.
- E2E experimental sintético, no entrenamiento de producción ni calidad de dominio demostrada.
- AEE/autonomía completa no validada extremo a extremo.


## 10. Clasificación final

- **Implementación existente:** MoE nativa reducida integrada en config/modelo/train/eval/growth/resource-estimate, tokenizer propio BPE, streaming compacto/manifest, checkpoints/resume, config `axyron_first_training_v1`, corpus sintético de prueba; correcciones V2 de crecimiento MoE y documentación de límites de memoria del tokenizer.
- **Funcionalidad comprobada:** V1 (histórico, `2edde61`): compileall, `git diff --check`, **319 tests nativos OK**, gitleaks sin leaks, E2E CPU v1 reproducible. V2 (actual, `1eb7a3a5`): **322 tests nativos OK**, crecimiento denso/MoE verificado, E2E CPU v2 reproducido, mediciones de memoria tokenizer documentadas (no constante). Sin evidencia de calidad de dominio/producción.
- **Funcionalidad no comprobada:** GPU real, precisión mixta en GPU, distribuido/multi-nodo (DDP/FSDP/NCCL), 125K medido, 250B, expert/tensor/pipeline parallel, calidad de modelo, corpus/tokenizer de producción (65.536 autorizado), ciclo AEE autónomo completo.
- **Capacidades planificadas:** datos/evaluaciones de dominio representativas, tokenizer/corpus autorizados de producción, endurecimiento operativo/distribuido.
- **Objetivos futuros (no implementados ni validados):** modelo nativo desde cero sin modelos externos como base/profesor/fuente de pesos/destilación; arquitectura MoE 250B parámetros totales; 12–20B parámetros activos por token (exploratorio); contexto 125K; autoaprendizaje/evolución continua con controles de calidad y seguridad; especialización en ingeniería de software, ciberseguridad defensiva y razonamiento avanzado basado en evidencia.
- **Preparación para producción:** **No**. Solo preparación experimental de pipeline en CPU con evidencia acotada.


## Misión V4 — Tokenizer escalable y memoria controlada (auditoría, CPU, documental+código+pruebas)

- **Rama:** `mission/axyron-first-training-v1-prep`
- **Commit base:** `e1e21654636e0a815c18fb580b29b3f7bbb9b305`
- **Objetivo:** corregir crecimiento de RAM en `ByteBPETokenizer.train` mediante estado disk-backed/mmapeado y recomputación determinista de pares (sin `pair_nodes` persistente), con compatibilidad/determinismo medidos.
- **Implementación:** `training/native/atomic_native/tokenizer.py` — ingestión por bloques a archivos temporales mmap (`values/previous/following/alive`), escaneo determinista por merge para conteo de pares, limpieza en `finally`; formato/hash/API preservados (`atomic-byte-bpe-v1`).
- **Pruebas nuevas:** `tests/model-native/test_tokenizer_v4.py` (11): corpus pequeño/mediano/grande, vacío, duplicados, Unicode, inválidos, persistencia/recarga, determinismo, especiales, `max_tokens`, limpieza temporales éxito/error, integración manifiesto compacto train-only.
- **Suite nativa completa (CPU, `/tmp/ax-venv`, torch 2.15.0+cpu, Python 3.12.3):** **333 tests OK** (~98s). Historial conservado: V1 319, V2 322, V4 333.
- **Benchmark controlado old vs v4 (mismos datos/condiciones, vocab 300, 20→2000 docs):**

| Docs | UTF-8 | old tracemalloc MB | v4 tracemalloc MB | old s | v4 s | v4 tmp disk B | merges/hash | roundtrip |
|---:|---:|---:|---:|---:|---:|---:|:---:|:---:|
| 20 | 4280 | 1.536 | 0.138 | 0.109 | 2.030 | 55,640 | sí | sí |
| 100 | 20600 | 7.159 | 0.372 | 0.550 | 7.015 | 267,800 | sí | sí |
| 500 | 103000 | 35.763 | 1.108 | 2.338 | 41.000 | 1,339,000 | sí | sí |
| 1000 | 206000 | 71.568 | 1.107 | 5.293 | 88.237 | 2,678,000 | sí | sí |
| 2000 | 432000 | 145.023 | 1.107 | 9.211 | 184.463 | 5,616,000 | sí | sí |

- **Clasificación memoria:** tracemalloc/objetos Python de entrenamiento **acotados**; estado secuencial **disk-backed/mmapeado dependiente del corpus** (tmp proporcional, ~13 B/token); RSS/uso de RAM total **no garantizado constante** (caché mmap/SO). **No se declara memoria constante.**
- **Compatibilidad:** formato `atomic-byte-bpe-v1`, hash/save/load, API, separación train-only y `train_from_manifest`/streaming compacto preservados en pruebas; sin cambios de checkpoints/pesos/datos existentes.
- **Limitaciones:** mayor tiempo por escaneo de pares; tmp disk proporcional; encode por texto sigue en memoria por documento; tokenizer producción 65.536/corpus autorizado grande no validado.
- **Restricciones respetadas:** sin entrenamientos de modelos, sin GPU, sin gastos/instalaciones de coste, sin despliegues/reinicios/cambios infra, sin borrado/publicación de datos-pesos-checkpoints, sin tocar secretos/`.env`, sin cambios en `main/master`, sin merge/PR/force-push.
- **Informe detallado:** `docs/gpu-training-prep/TOKENIZER_SCALABILITY_V4_REPORT.md`.
