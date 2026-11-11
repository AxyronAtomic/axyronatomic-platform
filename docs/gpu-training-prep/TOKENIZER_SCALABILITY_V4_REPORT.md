# Tokenizer Scalability V4 Report

**Misión:** V4 — Tokenizer escalable y memoria controlada
**Rama:** `mission/axyron-first-training-v1-prep`
**Commit base:** `e1e21654636e0a815c18fb580b29b3f7bbb9b305`
**Fecha (evidencia local, CPU):** 2026-11-11
**Alcance:** corrección técnica del entrenamiento BPE nativo para reducir crecimiento de RAM por estructuras Python/corpus completo, con evidencia reproducible. **No** incluye entrenamiento de modelos, GPU, despliegues, costes ni cambios de infraestructura.

## 1. Problema original

El tokenizer Byte-Level BPE nativo (`training/native/atomic_native/tokenizer.py`, `ByteBPETokenizer.train`) ingería texto de forma iterable/streaming (`iter(texts)`), pero materializaba el estado completo del corpus en memoria de proceso:

- `values`: `array('i')` con el id de símbolo por posición/token activo inicial.
- `previous` / `following`: `array('i')` con listas doblemente enlazadas por posición.
- `alive`: `bytearray` de liveness por posición.
- `pair_counts`: `Counter` global de frecuencias de pares.
- `pair_nodes`: `dict[(left_id,right_id), set[node]]` con postings de ocurrencias por par.
- `heap`: heap de selección de merges (acotado por pares activos, pero dependiente del corpus).

Evidencia V2 (CPU, vocab 300, corpus sintético progresivo): tracemalloc pico crecía ~linealmente 1.489→140.982 MB para 4.17→420.89 KB UTF-8 (20→2000 docs), `ru_maxrss` 21356→440172 kB, hash estable `d1c99617102a`; entrada iterable pero **memoria no constante**.

## 2. Arquitectura elegida (V4)

### Enfoque implementado
- **Ingesta por bloques a almacenamiento temporal disk-backed/memory-mapped:** los bytes/token ids iniciales se escriben por chunks a archivos temporales (`values.i32`, `previous.i32`, `following.i32`, `alive.u8`) en un directorio temporal efímero y luego se acceden mediante `mmap` + `memoryview` tipadas (`i`, `B`).
- **Conteo incremental/recomputado por escaneos deterministas:** en lugar de mantener `pair_nodes` y actualizar `pair_counts` por delta en cada merge, cada iteración de merge recorre la lista viva enlazada y recomputa `Counter` de pares adyacentes activos. La selección del mejor par conserva la regla determinista previa: mayor frecuencia, empate por `(token_bytes[left], token_bytes[right], left_id, right_id)`.
- **Aplicación de merge por pasada determinista izquierda→derecha** sobre la lista viva, sin postings por par en RAM.
- **Limpieza garantizada:** `mmap`/`memoryview`/archivos/directorio temporal se cierran y eliminan en `finally`, también en rutas de error.
- **Reuso de contrato existente:** `train()` sigue aceptando iterables de `str`, `vocab_size`, `special_tokens`, `max_tokens`; formato `atomic-byte-bpe-v1`, hash, serialización (`save/load`) y API (`encode/decode/stats`, especiales) sin cambio de formato público.

### Justificación técnica
- Elimina los objetos Python dominantes por posición/par (`pair_nodes` sets, crecimiento de `Counter` persistente con postings) y mueve el estado secuencial grande a archivos temporales mapeados, reduciendo drásticamente **tracemalloc/pico de objetos Python** y evitando retener el corpus/textos en memoria.
- La recomputación por escaneo es más lenta (coste CPU adicional por merge), pero simplifica corrección/determinismo y evita índices auxiliares en RAM.
- Se preserva el comportamiento BPE y el orden de merges en los corpus de prueba comparados (hash y merges idénticos al algoritmo anterior en los casos medidos).

## 3. Memoria: constante, acotada y dependiente del corpus

| Componente | Clasificación | Detalle |
|---|---|---|
| Buffers Python de ingesta/escritura por chunk | **Acotada (constante por ejecución)** | `array/bytearray` de chunk fijo (65536 elementos) liberados/reusados durante ingestión. |
| Estructuras de selección por iteración (`Counter` de pares, variables escalares) | **Acotada en práctica, dependiente del vocabulario/patrón activo** | Se reconstruye en cada merge; no persiste historial de postings por nodo. Crece con pares distintos observados en el estado vivo, no con el corpus original completo ni con `pair_nodes`. |
| Estado secuencial del corpus (`values/previous/following/alive`) | **Fuera de heap Python; disk-backed/memory-mapped, dependiente del corpus** | 13 bytes por token ingerido (4+4+4+1) en archivos temporales; residente en RAM según caché/paginación del SO (`mmap`), no como objetos Python contados por `tracemalloc`. |
| `token_bytes/token_ids/merges` | **Depende de vocabulario/merges, no del tamaño del corpus** | Acotado por `vocab_size - 256 - len(special_tokens)`. |
| RAM total del proceso (RSS) | **No garantizada constante** | Puede incluir caché de página del SO para mmaps/archivos temporales; se mide y reporta por separado. **No se afirma memoria RAM estrictamente constante.** |

**Conclusión honesta:** V4 logra **memoria Python/tracemalloc fuertemente acotada** frente al crecimiento lineal anterior y elimina `pair_counts/pair_nodes` persistentes en heap; el estado de corpus pasa a disco temporal con acceso mmapeado (uso de disco temporal proporcional al corpus ingerido). La RAM total puede verse influida por caché del SO; la escalabilidad mejora, pero el coste temporal por recomputación de pares aumenta significativamente.

## 4. Archivos modificados/creados (alcance V4)

- Modificado: `training/native/atomic_native/tokenizer.py` (implementación V4 de `train()`; docstring/contrato interno de memoria; limpieza de temporales).
- Creado: `tests/model-native/test_tokenizer_v4.py` (pruebas específicas V4).
- Creado: `docs/gpu-training-prep/TOKENIZER_SCALABILITY_V4_REPORT.md` (este informe).
- Actualizados (documentación de estado, sin borrar evidencia V1/V2/V3): `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_STATUS.md`, `docs/gpu-training-prep/AXYRON_FIRST_TRAINING_V1_AUDIT_EVIDENCE.md`.

No se modificaron secretos, `.env`, checkpoints/pesos/datasets, infra, `main/master`, ni archivos fuera del alcance técnico/documental de tokenizer V4.

## 5. Pruebas realizadas

### Nuevas (V4)
`tests/model-native/test_tokenizer_v4.py` (11 tests, CPU, sin torch): corpus pequeño/mediano/grande de prueba, corpus vacío y textos vacíos, documentos duplicados, Unicode/emoji/multilingüe, entradas inválidas, persistencia/recarga, determinismo, especiales, límite `max_tokens`, limpieza de temporales en éxito/error, integración con manifiesto compacto/iterable train-only (`iter_compact_split`).

### Existentes relevantes (sin eliminar)
- `tests/model-native/test_phase11_native.py::test_tokenizer_train_encode_decode` — OK.
- `tests/model-native/test_phase11_torch.py` (incluye `test_tokenizer_artifact_hash_validation` y entrenamiento/roundtrip) — 11 tests OK (`/tmp/ax-venv`, torch 2.15.0+cpu).
- Integración `train_from_manifest` compacta/streaming validada por suite existente (ver abajo).

### Suite nativa completa
- `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover tests/model-native` → **Ran 333 tests in ~98s, OK** (incluye 11 nuevos de V4; baseline previo 322).

## 6. Benchmark obligatorio de memoria y tiempo

### 6.1 Comparación controlada V2 (anterior, in-memory) vs V4 (mismo proceso, mismos datos/condiciones, vocab 300, seed/config por defecto)

Corpus sintético determinista (benchmark controlado). Métricas: tiempo total, `tracemalloc` pico Python, `ru_maxrss` (kB, máximo del proceso), hash/merges y roundtrip.

| Docs | UTF-8 bytes | Impl. | Tiempo (s) | tracemalloc pico (MB) | RSS máx (kB) | Disco tmp pico (bytes) | Hash | Merges/hash iguales | Roundtrip |
|---:|---:|---|---:|---:|---:|---:|---|:---:|:---:|
| 20 | 4,280 | old (V2) | 0.1087 | 1.536325 | 22,808 | n/a | `3dbd2046…` | — | — |
| 20 | 4,280 | **V4** | 2.0304 | **0.138044** | 22,808 | 55,640 | `3dbd2046…` | **sí** | **sí** |
| 100 | 20,500 | old (V2) | 0.3939 | 7.270090 | 39,020 | n/a | `0e8ae406…` | — | — |
| 100 | 20,500 | **V4** | 6.3413 | **0.389464** | 39,020 | 266,500 | `0e8ae406…` | **sí** | **sí** |
| 500 | 102,500 | old (V2) | 2.1913 | 35.761630 | 126,784 | n/a | `0e8ae406…` | — | — |
| 500 | 102,500 | **V4** | 40.2895 | **1.141488** | 126,784 | 1,332,500 | `0e8ae406…` | **sí** | **sí** |
| 1000 | 200,000 | old (V2) | *(pendiente en corrida final; ver nota)* | — | — | n/a | — | — | — |
| 1000 | 200,000 | **V4** | *(pendiente en corrida final; ver nota)* | — | — | — | — | — | — |
| 2000 | 420,890 | old (V2) | *(pendiente en corrida final; ver nota)* | — | — | n/a | — | — | — |
| 2000 | 420,890 | **V4** | *(pendiente en corrida final; ver nota)* | — | — | — | — | — | — |

**Nota de evidencia en curso:** la comparación 1000/2000 docs (mismo script/harness) se estaba ejecutando en background al preparar este commit por el mayor coste temporal de la recomputación por escaneo; si el log final (`/tmp/bench_v4_reliable.log`) completa esas filas, deben incorporarse como actualización documental. Las filas 20/100/500 están medidas y muestran la tendencia: `tracemalloc` pico V4 crece muy lentamente/sublinealmente y muy por debajo de V2, con hash/merges idénticos y roundtrip correcto; el tiempo aumenta notablemente.

### 6.2 Medición V4 adicional (tmp disk observado, corpus progresivo)

| Docs | UTF-8 bytes | Tiempo (s) | tracemalloc pico (MB) | RSS máx (kB) | Disco tmp pico (bytes) | Hash | Vocab |
|---:|---:|---:|---:|---:|---:|---|---:|
| 20 | 4,160 | 1.1179 | 0.164090 | 19,456 | 16,816,930 | `7a111eac…` | 300 |
| 100 | 20,000 | 5.5159 | 0.373793 | 20,096 | 18,355,350 | `8a0084af…` | 300 |
| 500 | 100,000 | 26.1285 | 1.124956 | 21,460 | 19,395,350 | `a052a6b3…` | 300 |
| 1000 | 200,000 | 50.2987 | 1.142080 | 22,396 | 22,027,850 | `a052a6b3…` | 300 |

> Observación: `tracemalloc` pico se mantiene acotado (~0.16→1.14 MB) en este rango, frente al crecimiento lineal V2; `tmp_disk_peak_bytes` y caché de página pueden variar según muestreo/FS/condiciones y **no deben interpretarse como RAM de objetos Python**. RSS puede reflejar caché mmap/SO.

## 7. Compatibilidad y determinismo

- **Formato/hash:** `FORMAT=atomic-byte-bpe-v1` sin cambios; `hash()`/`save()`/`load()` preservados; especiales opt-in preservados.
- **Determinismo:** verificado por igualdad de merges/hash en ejecuciones repetidas y frente a implementación anterior en casos medidos (20/100/500 docs).
- **Separación splits:** `train_from_manifest` sigue entrenando tokenizer solo desde split train (flujo compacto/streaming existente intacto); pruebas de integración/streaming pasan en suite.
- **`train_from_manifest` / pipeline:** sin cambios de contrato; cobertura existente de integración compacta + nueva prueba con `iter_compact_split`.
- **Checkpoints/tokenizers existentes:** no se reescriben artefactos previos; carga por formato/hash mantiene validación. No se observa ruptura de contrato en suite.
- **Errores/limpieza:** entradas inválidas/corpus vacío/textos vacíos probados; temporales limpiados en éxito y fallo.

## 8. Limitaciones restantes y riesgos

- **Rendimiento temporal:** recomputación de pares por escaneo en cada merge implica tiempo significativamente mayor que V2 (observado ~16–18x en 100–500 docs); para corpus grandes puede ser costoso en CPU.
- **RAM total no estrictamente constante:** estado secuencial en `mmap`/archivos temporales depende del corpus y la presión/caché del SO; se redujo y acotó la memoria Python estructural, pero no se garantiza RSS constante.
- **Disco temporal:** proporcional al corpus ingerido (~13 B/token + overhead de FS/medición) durante `train()`; requiere espacio disponible y permisos en tmp.
- **Sin cambios a encode/decode:** `encode()` mantiene su estrategia en memoria por texto de entrada (uso normal por documento); el cuello corregido es el **entrenamiento**.
- **Escala producción:** tokenizer objetivo 65.536 y corpus autorizado grande siguen **PENDIENTES/NO VALIDADOS**; puede requerir optimizaciones adicionales (conteos parciales/indexados, paralelismo seguro, muestreo/limites operativos) sin romper determinismo.
- **Comparación 1000/2000 en este informe:** pendiente de cierre en corrida final al momento del commit (ver nota 6.1); no inventar métricas.

## 9. Recomendaciones para corpus mayores

- Ejecutar entrenamiento de tokenizer con `max_tokens`/muestreo estratificado controlado y telemetría obligatoria (tiempo, tracemalloc, RSS, tmp disk pico) antes de escalar.
- Garantizar espacio en disco temporal suficiente y ubicación en almacenamiento rápido/local.
- Evaluar optimización posterior manteniendo determinismo: conteo de pares por bloques con acumuladores acotados, estructuras de adyacencia cache-friendly, o formato intermedio en disco con orden total estable.
- Revalidar equivalencia (hash/merges) y roundtrip en corpus representativos autorizados antes de producción.
- Mantener separación train-only y manifiestos compactos verificados.

## 10. Restricciones y declaración de conformidad

- No se realizaron entrenamientos de modelos, procesos GPU, instalaciones con coste, contrataciones, despliegues, reinicios, cambios de infraestructura, borrado de datos/checkpoints/pesos, publicación de pesos/datasets, ni modificaciones de secretos/`.env`/credenciales.
- No se modificaron `main`/`master`, no se hizo merge ni PR.
- Objetivos 250B/125K/12–20B activos, autoaprendizaje, especializaciones y migración futura permanecen como **objetivos/planificados o no validados** según corresponda, no como capacidades conseguidas.


## Addendum de auditoría posterior — V4 no aprobada; V4.1 validada diferencialmente

La auditoría confirmó que V4 podía contar y aplicar pares entre documentos, por lo que V4 no es semánticamente equivalente a V2. Las mediciones de rendimiento históricas de V4 se conservan únicamente como datos históricos de esa implementación defectuosa; no constituyen validación de corrección.

V4.1 incorpora `document_end.u8` mmap y evita los merges que cruzan fronteras. La comparación diferencial contra la implementación V2 recuperada del commit `1eb7a3a5ab439e6c0dd0bdf53532d242203005d7` pasó en corpus contrastivos, repetidos, vacíos y multilingües: merges, hash, vocabulario, IDs, encode/decode y save/load coinciden. La suite de la ejecución de benchmark registró 337 tests OK.

El benchmark V2/V4.1 en 20/100/500/1000/2000 documentos confirmó hashes y 44 merges idénticos en los cinco tamaños. V4.1 redujo el pico tracemalloc de 1,087/5,082/24,573/46,399/98,320 MB a 0,149/0,357/1,239/1,239/1,239 MB, pero tardó aproximadamente 18,8×–20,2× más. El RSS medido también fue menor en esos procesos, y el disco temporal creció hasta 4.716.460 bytes. Ver resultados completos y límites en `TOKENIZER_SCALABILITY_V4_1_REPORT.md`.

**Estado:** V4 rechazada por defecto de frontera. V4.1 validada diferencialmente en los casos probados y benchmark CPU sintético; todavía no aprobada para producción ni corpus grandes por la penalización de tiempo, dependencia del número de pares distintos en `Counter`, uso de disco temporal proporcional y ausencia de evaluación con corpus real autorizado.