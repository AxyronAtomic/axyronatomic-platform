# Streaming, manifiesto compacto, tokenizer y preflight — informe de remediación

**Fecha:** 2026-11-11  
**Rama:** `fix/gpu-preflight-streaming-remediation` (desde `master`; PR #60, sin merge)
**Alcance:** cerrar los bloqueadores de software señalados por la auditoría independiente antes de un primer experimento pequeño en una GPU. **No se alquiló GPU, no se entrenó un modelo representativo, no se publicaron pesos y no se construyó ni ejecutó la imagen Docker.**

Estados usados: `IMPLEMENTADO`, `PROBADO_EN_CPU`, `PROBADO_EN_GPU`, `PROBADO_MULTI_GPU`, `NOT_VERIFIABLE`, `PENDIENTE`. Un test CPU de dos procesos Gloo no demuestra NCCL ni escalado multi-GPU.

## 1. Veredicto

- **Manifiesto compacto:** IMPLEMENTADO y PROBADO_EN_CPU. `atomic-compact-corpus-manifest-v2` no contiene textos; guarda rutas de split, bytes, conteos, SHA-256 por archivo, metadatos del dataset, procedencia y configuración de tokenizer.
- **Streaming de extremo a extremo:** IMPLEMENTADO y PROBADO_EN_CPU. El preflight verifica el manifiesto de forma progresiva y el trainer compacto no llama a `load_manifest`, no construye `all_rows` y no materializa el corpus. Exige un tokenizer preentrenado para no volver a cargar todo el split train.
- **Compatibilidad legacy:** el manifiesto v1 con textos sigue disponible para fixtures pequeños y pruebas antiguas, pero se identifica como `legacy-inline-v1` y no se presenta como el flujo streaming de producción.
- **Distribución por rank:** IMPLEMENTADO y PROBADO_EN_CPU con Gloo de 2 y 3 procesos. El process group se inicializa antes de resolver las fuentes; cada `StreamSourceSpec` recibe el `rank`/`world_size` reales. El plan balanceado fija el mínimo global de ventanas, trunca solo la cola sobrante y garantiza el mismo número de microbatches por rank; un shard insuficiente falla de forma coordinada antes de DDP. DDP y el resume distribuido se ejecutaron en CPU/Gloo.
- **Tokenizador:** IMPLEMENTADO y PROBADO_EN_CPU. BPE incremental con estructuras compactas (`array`/`bytearray`) y límite explícito `max_tokens`. Sin límite, la memoria sigue creciendo con los tokens del corpus; con límite, se mantiene acotada al límite elegido.
- **Scheduler/resume:** IMPLEMENTADO y PROBADO_EN_CPU. El horizonte se expone por CLI, se persiste en el checkpoint y un horizonte distinto en resume se rechaza.
- **GPU real, VRAM, BF16/FP16, NCCL, multi-GPU físico, 125K y 250B:** siguen **NOT_VERIFIABLE** en este host sin CUDA.

## 2. Antes → después

| Área | Antes | Después | Evidencia |
|---|---|---|---|
| Manifiesto | `atomic-corpus-manifest-v1` incluía todos los textos; `verify_manifest` acumulaba `all_rows` | `manifest.json` compacto sin textos; verificación JSONL progresiva con hash, conteo y duplicados en SQLite temporal | `compact_manifest.py`; `test_compact_streaming.py` |
| Trainer oficial | Cargaba el manifiesto completo y podía construir `train_texts`/`validation_texts` | Detecta compacto, verifica progresivamente y resuelve solo rutas de split; compacto exige tokenizer preentrenado | test que prohíbe `load_manifest` y `encode_texts` |
| Splits | `splits.meta.json` opcional + fallback inline | El manifiesto compacto enlaza directamente `train.jsonl`/`validation.jsonl`/`test.jsonl` con SHA-256 y conteos propios | `resolve_stream_source` |
| Rank distribuido | Las fuentes se creaban con `rank=0`, `world_size=1` por defecto | `init_process_group` antes de resolver; `rank`/`world_size` reales en cada fuente y en cada ventana | `test_distributed_streaming.py` (Gloo, 2 procesos) |
| Agotamiento desigual | Un rank podía quedarse sin ventanas mientras otros seguían hacia `all_reduce`/backward | Plan previo: mínimo global de ventanas, truncado explícito de cola y fallo coordinado antes de DDP | `plan_balanced_streams`, `test_gloo_balanced_plan_equalizes_unequal_shard_work`, `test_gloo_insufficient_rank_shard_fails_all_ranks_coordinately` |
| Evaluación distribuida | Cada rank podía evaluar un número distinto de batches o quedarse sin pérdidas antes del `all_reduce` | Mismo número de llamadas por rank, derivado del mínimo global; batch final parcial permitido | `evaluate_stream_loss`; tests Gloo de 2 procesos |
| Resume del plan | El checkpoint no identificaba el presupuesto balanceado de ventanas | `dataset_state` guarda `stream_plan_sha256`, `balanced_windows` y `required_windows`; resume valida el plan | resume DDP CPU/Gloo |
| Rutas de split / TOCTOU | Validación léxica; un symlink interno podía apuntar fuera del manifiesto y no había verificación del descriptor abierto | Resolución real de base/destino y `commonpath`; apertura verificada del split (descriptor regular y, en Linux `/proc/self/fd`, ruta real dentro del manifiesto); `iter_compact_split`/`resolve_stream_source` revalidan hash/bytes/records al consumir; rechazo de swaps externos/rotos y archivos reemplazados tras verificación previa | `test_compact_streaming.py` (clase `CompactManifestPathSecurityTests`) |
| Fingerprint de fuente | Incluía rank/world, impidiendo reanudar entre ranks | Identidad independiente del rank; el checkpoint conserva rank/world y valida el `world_size` actual | resume DDP CPU/Gloo |
| Resume DDP | Cargaba el `state_dict` en el wrapper DDP | Carga en el modelo sin envolver (`unwrap_model`) y reanuda optimizer/scheduler/RNG/dataset state | segundo arranque Gloo de 2 procesos |
| Tokenizer | Listas Python por token; sin cota de corpus | `array('i')`/`bytearray`, conteos incrementales y `max_tokens` explícito | mediciones de memoria y tests de determinismo |
| Scheduler | `scheduler_total_steps` solo por API | `--scheduler-total-steps`, persistido en checkpoint, obligatorio si cambia el horizonte | `test_streaming_training.py`, `test_native_engine.py` |
| Preflight | Solo manifiesto v1 | Detecta compacto y verifica todos los splits sin retener textos | check `dataset_manifest` |
| Gitleaks | 3 falsos positivos históricos | Se conservan exactamente los 3 fingerprints; detección completa activa en CI | `.gitleaksignore` |
| Docker/CUDA | Pin 2.15.0 y base CUDA 12.9.1 sin validar build | Sin cambios: build, wheel CUDA efectiva y ejecución GPU siguen no verificados | `test_gpu_dependency_validation.py` |

## 3. Contrato del manifiesto compacto

- Formato: `atomic-compact-corpus-manifest-v2`, versión 2.
- Contenido: seed, ratios, metadatos del dataset, hash del JSONL de entrada, procedencia de ingesta, configuración opcional de tokenizer, entradas por split (`path`, `sha256`, `records`, `bytes`), conteos y `manifest_sha256` del propio manifiesto.
- **No contiene** `text`, filas del corpus ni listas de documentos.
- Las rutas de split deben ser relativas. `_safe_split_path` resuelve el directorio base y el destino con `realpath(strict=True)`, comprueba `commonpath` y solo devuelve una ruta canónica dentro del directorio. `_open_verified_split` abre el split, verifica que el descriptor sea archivo regular y, cuando `/proc/self/fd` está disponible (Linux), comprueba que la ruta real del descriptor permanezca dentro del manifiesto; así se reduce TOCTOU entre validación y apertura. Rechaza `..`, rutas absolutas, symlinks externos y symlinks rotos; acepta archivos normales y symlinks internos. La verificación, `iter_compact_split` y `resolve_stream_source` consumen el descriptor verificado y revalidan hash/bytes/records declarados; un archivo reemplazado tras una verificación previa se rechaza al resolver/consumir. En plataformas sin introspección de descriptor de archivo, la protección depende de las comprobaciones léxicas/realpath previas a la apertura.
- La verificación lee cada archivo como binario, línea por línea, y comprueba: UTF-8/JSON válido, campos y autorización, texto normalizado, `sha256` por registro, conteo observado, bytes observados y SHA-256 del archivo completo.
- Los IDs y los hashes exactos de texto se indexan en una base SQLite temporal en disco, con caché de 2 MiB; detecta duplicados dentro de un split y entre splits sin acumular corpus en RAM.
- Un archivo alterado, una línea corrupta, un conteo distinto, un duplicado o un split faltante fallan de forma cerrada.
- La ingesta compacta (`ingest_jsonl_compact`) también es progresiva y rechaza IDs o textos duplicados. Asigna splits por umbral determinista de SHA-256 del ID; los conteos reales quedan en el manifiesto.
- `splits.meta.json` queda como compatibilidad legacy; el flujo compacto no depende de él.

## 4. Streaming y recuperación

- Fuente oficial: manifiesto compacto y sus archivos JSONL verificados.
- Orden: archivo, sin shuffle, para que la reanudación sea exacta.
- Memoria: una línea de JSONL y una ventana de tokens a la vez; el índice de duplicados vive en disco.
- Separación: solo se resuelven `train` y `validation`; `test` nunca se pasa al trainer.
- `dataset_state.format = atomic-stream-dataset-state-v1` registra fingerprint de fuente, split, ventanas consumidas, longitud de secuencia, tokenizer/manifest hash, rank y world size.
- El fingerprint de fuente **no** incluye rank/world; de ese modo todos los ranks comparten identidad de datos y el checkpoint de rank 0 es legible por los demás.
- El resume valida el fingerprint, la longitud de secuencia, el tokenizer, el manifiesto y el `world_size`; un checkpoint single-process no se reutiliza silenciosamente en un run distribuido.
- La partición de documentos es `index % world_size == rank`. La unión de shards cubre el split completo y no hay solapamiento. Si el total no es divisible, los primeros `total % world_size` ranks reciben un documento adicional.
- Antes de entrenar, `plan_balanced_streams` tokeniza cada shard sin materializarlo y reúne por rank documentos seleccionados, tokens y ventanas. El presupuesto común es el mínimo global de ventanas. Los ranks con más ventanas descartan **solo la cola sobrante**; no hay duplicación, padding ni reciclado silencioso.
- Si el mínimo no cubre `ventanas_iniciales + steps × batch_size × grad_accum_steps`, todos los ranks fallan con `distributed_stream_insufficient_train_windows` antes de cualquier secuencia DDP incompatible. Para evaluación, el número de llamadas también se fija desde el mínimo global y es idéntico en todos los ranks; si no alcanza ni un batch, falla con `distributed_stream_insufficient_evaluation_windows`.
- Cada rank escribe el mismo `stream-plan.json` en su `out-dir` y su SHA-256, junto con `balanced_windows`/`required_windows`, se guarda en `dataset_state`. El resume valida el hash del plan, no solo las ventanas consumidas.
- **Limitación:** el plan balanceado está probado con datasets desiguales y no divisibles, 2 y 3 procesos Gloo, escenario insuficiente coordinado, DDP real de 2 pasos y resume. NCCL, nodos múltiples, FSDP y el escalado físico siguen sin verificar.

## 5. Memoria del tokenizer

`ByteBPETokenizer.train` mantiene los tokens del corpus en estructuras `array('i')`/`bytearray`, pero también conserva un índice de posiciones por par. Por tanto, **sin límite la memoria es O(tokens del corpus)**. No se afirma que sea acotada.

`max_tokens=N` limita explícitamente el corpus de entrenamiento del tokenizer. La memoria depende entonces del límite, no del tamaño total del archivo. La cota es explícita y no cambia el vocabulario por sí sola: si el operador elige un límite insuficiente, el número de merges alcanzado puede ser menor.

Mediciones con `tracemalloc` en este host (fixtures sintéticos, no corpus de producción):

| Medición | Tamaños | Pico observado |
|---|---|---|
| Verificación compacta | 1.000 / 10.000 / 50.000 registros | 36.705 / 36.768 / 36.781 bytes |
| Tokenizer con `max_tokens=20.000` | corpus 20.000 / 80.000 / 320.000 tokens | 12.245.888 bytes en los tres |
| Tokenizer sin límite | corpus 5.000 / 10.000 / 20.000 tokens | 3.035.619 / 6.112.513 / 12.246.424 bytes |

Mediciones RSS en subprocesos independientes (`/proc/self/status` `VmHWM`; no se mezcla el pico de `tracemalloc` con RSS). Cada valor es el aumento de RSS durante la fase, medido tras importar el proceso:

| Fase | Registros | RSS inicial | RSS máximo | Aumento RSS | Índice SQLite |
|---|---:|---:|---:|---:|---:|
| Verificación compacta | 2.000 | 19.632.128 B | 20.488.192 B | 856.064 B | 417.792 B |
| Verificación compacta | 12.000 | 19.607.552 B | 22.413.312 B | 2.805.760 B | 2.482.176 B |
| Entrenamiento streaming 1 paso | 2.000 | 223.936.512 B | 320.536.576 B | 96.600.064 B | — |
| Entrenamiento streaming 1 paso | 12.000 | 223.813.632 B | 320.368.640 B | 96.555.008 B | — |

El aumento de entrenamiento es prácticamente constante entre 2.000 y 12.000 registros (~92 MiB, dominado por imports de PyTorch/modelo/optimizador), mientras el índice SQLite crece de ~0,4 a ~2,4 MiB. La memoria Python (`tracemalloc`) y el RSS son métricas distintas; el índice de duplicados es disco, no RAM retenida.

El objetivo de 65.536 merges sigue **sin validar**: el test comprueba que el parámetro es aceptado y que el roundtrip funciona, pero un fixture pequeño no alcanza ese número de merges ni demuestra calidad. Alcanzarlo requiere corpus autorizado y una cota de memoria elegida y documentada por el operador.

## 6. Scheduler y horizonte

- `train_cli` expone `--scheduler-total-steps` y `--tokenizer-max-tokens`.
- El checkpoint guarda `training.scheduler_total_steps`.
- En resume: si el checkpoint tiene horizonte guardado, se reutiliza; si el operador pasa otro valor, se falla con `resume_scheduler_horizon_mismatch`; si el nuevo final excede el horizonte guardado, se falla con `resume_exceeds_scheduler_horizon`.
- El `step` devuelto representa el final solicitado de este tramo, no el horizonte total del scheduler.

## 7. Preflight y seguridad

- No existe flag de bypass de bloqueadores.
- `FAIL` y `BLOCKED` detienen antes de crear el trainer.
- El manifiesto compacto se verifica progresivamente en el preflight; no se carga el corpus.
- En un host sin CUDA, `real_gpu_execution=NOT_VERIFIABLE` no bloquea un smoke CPU, pero sí bloquea `--device cuda`.
- `250B` sigue bloqueado incluso si el reporte de preflight fuese `PASS`.
- `.gitleaksignore` conserva únicamente los fingerprints históricos necesarios; no se desactivó la detección.

## 8. Pruebas ejecutadas

```bash
mods=$(ls tests/model-native/test_*.py | sed 's#/#.#g; s#\.py$##' | tr '\n' ' ')
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest $mods
```

Resultado local: **319 tests, OK** (Python 3.12.3, `torch 2.15.0+cpu`, `cuda_available=false`), incluyendo:

- `test_compact_streaming.py`: manifiesto sin textos, verificación progresiva, memoria casi constante de 1k a 50k registros, detección de archivo alterado/duplicado/hash de registro, entrenamiento compacto sin `load_manifest`/`encode_texts`, preflight compacto y seguridad de rutas (normal, symlink interno, symlink externo, symlink roto, `..`, absoluta, verificación, consumo, `resolve_stream_source`, archivo eliminado/reemplazado tras verificación previa y swap a symlink externo antes de apertura sin lectura externa).
- `test_compact_rss_memory.py`: verificación y entrenamiento en subprocesos con RSS inicial/máximo, índice SQLite y comparación 2.000 vs 12.000 registros.
- `test_distributed_streaming.py`: Gloo real de 2 y 3 procesos; shards disjuntos, unión completa, caso no divisible 11→5/6, rank/world reales, fingerprint compartido, plan balanceado con documentos de longitud desigual, conteo exacto de ventanas, mismo número de microbatches, insuficiencia coordinada sin deadlock, DDP CPU de 2 pasos, checkpoint y resume con `windows_consumed` 2→4 y hash de plan estable, y plan balanceado de 3 procesos Gloo.
- `test_streaming_training.py`: memoria acotada, determinismo, resume exacto, estado ausente/huella corrupta/archivo alterado, horizonte de scheduler persistido y rechazo de horizonte distinto, flag CLI.
- `test_production_bpe.py`: determinismo, roundtrip multilingüe/código, especiales, 65.536 aceptado, `max_tokens` y memoria acotada por el límite.
- `test_preflight_gates.py`: sin bypass, FAIL/BLOCKED, CUDA no verificable, lock 250B, streaming on/off.
- `test_gpu_dependency_validation.py`: base CUDA/Python/pin y límites GPU explícitos.

Comandos de seguridad/CI y resultados finales se registran en el reporte de entrega del PR; no se declara éxito de CI si algún job falla.

## 9. Límites que permanecen abiertos

1. Sin GPU: kernels, VRAM pico, BF16/FP16 reales, NCCL/multi-GPU físico, recuperación multi-nodo y 125K no están verificados.
2. DDP/FSDP están implementados; solo DDP de 2 y 3 procesos CPU/Gloo está probado, incluyendo el plan balanceado y el fallo coordinado. FSDP sigue sin ejecución multi-GPU y su resume continúa bloqueado.
3. Sin corpus autorizado: no se entrenó ni validó el tokenizer de 65.536 ni un modelo representativo. El límite `max_tokens` debe elegirse y documentarse para producción.
4. `torch==2.15.0` resuelve desde PyPI, pero el índice `cu128` consultado no ofrece 2.15.0 (máximo observado 2.11.0+cu128). El build Docker y la rueda CUDA efectiva no están verificados.
5. TP no está integrado; PP no implementado; FSDP resume lanza `fsdp_resume_not_verified`.
6. La anomalía temporal histórica sigue sin resolver y no se reescribió.
7. El único checkpoint existente es el smoke CPU; no es un modelo entrenado ni representa 250B/125K.

## 10. Criterio para el primer experimento en GPU

Antes de gastar: corpus autorizado + tokenizer compatible, preflight `PASS`, smoke de 20 pasos en una GPU con loss finita, checkpoint íntegro, resume de una interrupción y evidencia con hardware/versiones/hashes. Cualquier resultado de calidad o escala exige ejecuciones posteriores.
