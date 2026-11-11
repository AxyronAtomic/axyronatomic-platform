# Tokenizer V4.1 — equivalencia diferencial y escalabilidad

**Rama:** `mission/axyron-first-training-v1-prep`  
**Corrección auditada:** commit V4.1 con marca mmap `document_end.u8`  
**Validación diferencial y benchmark:** commit `cac3a9814822602830273a192e83b1f509591933`  
**Fecha:** 2026-11-11  
**Alcance:** equivalencia del tokenizer BPE por documento frente a la implementación V2 y medición CPU de recursos. No valida corpus de producción, calidad de modelo, GPU, contexto 125K ni escala 250B.

## 1. Hallazgo y corrección

V4 conectaba el último byte de un documento con el primero del siguiente y podía contar/aplicar merges a través de esa frontera. V2, recuperado del commit `1eb7a3a5ab439e6c0dd0bdf53532d242203005d7`, terminaba la cadena de cada documento por separado.

V4.1 corrige el defecto con un archivo temporal mmap `document_end.u8`:
- Marca el último byte de cada documento no vacío, incluso cuando termina exactamente en el límite de chunk de 65.536 bytes.
- El conteo y la aplicación de merges ignoran cualquier par cuyo nodo izquierdo marque fin de documento.
- Al fusionar el último par interno de un documento, transfiere la marca al token resultante.
- Libera memoryviews/mmaps, cierra archivos y elimina temporales en `finally`.

El estado secuencial se mantiene disk-backed/mmapped. El `Counter` por pasada sigue dependiendo del número de pares distintos. No se afirma RAM total constante.

## 2. Verificación diferencial V2 ↔ V4.1

Se conservó una copia de referencia del tokenizer V2 en `tests/fixtures/tokenizer_v2_reference.py`, extraída del commit histórico V2. La prueba diferencial entrena ambas implementaciones con corpus contrastivos, repetidos, vacíos, multilingües y deterministas, y compara:
- lista exacta y orden de merges;
- hash, vocabulario, tamaño e IDs/token bytes;
- encode/decode en muestras y documentos;
- IDs de tokens especiales;
- save/load y roundtrip tras recarga.

La suite nativa completa de 337 tests pasó en CI e incluye la comparación diferencial. Se añadió después una regresión específica que reduce el tamaño interno de chunk a 64 bytes durante la prueba para terminar un documento exactamente en el límite de flush; se ejercita la misma rama de escritura mmap que usa el valor de producción de 65.536 bytes, sin procesar cientos de miles de bytes de relleno. También se añadieron corpus que ejercitan fusiones sucesivas en el sufijo de un documento. **La nueva suite de 338 tests queda pendiente de la siguiente CI**.

## 3. Benchmark reproducible V2 vs V4.1

Script: `tests/model-native/benchmark_tokenizer_v2_v4_1.py`. Cada medición se ejecuta en un proceso nuevo, con el mismo corpus determinista y vocabulario 300. Se miden tiempo, pico tracemalloc, RSS máximo del proceso y pico observado de archivos temporales. El monitor de disco muestrea cada 10 ms; su valor es aproximado.

| Documentos | Entrada UTF-8 (B) | Tiempo V2 (s) | Tiempo V4.1 (s) | tracemalloc V2 (MB) | tracemalloc V4.1 (MB) | RSS V2 (KiB) | RSS V4.1 (KiB) | tmp V4.1 (B) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 3.330 | 0,078 | 1,577 | 1,087 | 0,149 | 23.652 | 21.380 | 46.620 |
| 100 | 16.690 | 0,430 | 8,078 | 5,082 | 0,357 | 34.904 | 21.920 | 233.660 |
| 500 | 83.890 | 2,451 | 46,419 | 24,573 | 1,239 | 86.228 | 22.896 | 1.174.460 |
| 1.000 | 167.890 | 5,026 | 98,541 | 46,399 | 1,239 | 149.484 | 24.660 | 2.350.460 |
| 2.000 | 336.890 | 10,162 | 201,384 | 98,320 | 1,239 | 284.632 | 26.904 | 4.716.460 |

En las cinco mediciones:
- Hash idéntico V2/V4.1: `ecdba604eda533953bb07e813e4cbd8d41beeafc3ece0073ab3c15405a8fedec`.
- 44 merges en ambas implementaciones y roundtrip correcto.
- V4.1 usa entre aproximadamente 7,3× y 79,4× menos pico Python medido por tracemalloc en estos tamaños.
- El RSS medido de V4.1 queda entre 21.380 y 26.904 KiB, mientras V2 sube de 23.652 a 284.632 KiB en este benchmark.
- V4.1 tarda aproximadamente 18,8×–20,2× más que V2.
- El disco temporal V4.1 crece con la entrada; el pico observado llega a 4.716.460 bytes para 2.000 documentos.

**Límites de interpretación:** corpus sintético pequeño y repetitivo, vocabulario 300, CPU y entorno GitHub Actions. El corpus se materializa antes de iniciar tracemalloc, por lo que el pico Python reportado mide principalmente estructuras de entrenamiento y no el coste de la lista de entrada. RSS sí incluye el proceso completo. Los valores de disco son muestreados y pueden subestimar picos breves. Estos datos no prueban escalabilidad con corpus real ni garantizan memoria constante.

## 4. Decisión técnica

**VALIDACIÓN DIFERENCIAL Y BENCHMARK SUPERADOS EN LOS CASOS MEDIDOS.**

V4.1 queda validada como equivalente a V2 en los corpus contrastivos/deterministas de la suite de 337 tests y en las cinco mediciones del benchmark. La corrección de fronteras no muestra diferencias en merges/hash/roundtrip en esas pruebas.

**No se aprueba todavía como tokenizer de producción ni para corpus grandes.** La penalización de tiempo cercana a 19–20× es significativa y requiere optimización antes de escalar. El `Counter` depende de pares distintos; mmap y caché del sistema operativo impiden afirmar memoria total estrictamente constante; el disco temporal es proporcional al corpus.

## 5. CI y evidencia

GitHub Actions:
- Benchmark y suite diferencial, commit `cac3a9814822602830273a192e83b1f509591933`: [run 43091924262](https://github.com/AxyronAtomic/axyronatomic-platform/actions/runs/43091924262), **conclusión success**.
- Suite nativa: **337 tests en 97,141 s, OK** en el commit del benchmark.
- Smoke pipeline: `ok: true`, `corpus_verified: true`, `integrity_verified: true`, `test_split_used_for_training: false`, paso 2 y checkpoint `checkpoint-last.pt`.
- Job general: success.
- Warning no bloqueante de PyTorch por NumPy ausente en el runner; el smoke terminó correctamente.

La siguiente CI debe validar el test adicional de chunk boundary (338 tests) y los cambios documentales. El test usa un chunk reducido mediante patch interno; el valor normal del tokenizer permanece en 65.536 bytes. El benchmark queda como script reproducible manual; no se ejecuta en cada push porque tarda varios minutos.

## 6. Diseño propuesto V4.2 — índice incremental disk-backed (NO IMPLEMENTADO)

El cuello de botella V4.1 es reconstruir el `Counter` recorriendo toda la lista enlazada mmapped en cada merge. V4.2 debe evitar esos escaneos completos sin reintroducir una lista Python ilimitada de posiciones por par.

### Hipótesis de arquitectura

- Mantener `values/previous/following/alive/document_end` en archivos mmap como V4.1; las fronteras de documento siguen siendo una condición inviolable.
- Probar un índice persistente SQLite temporal con dos tablas: conteos por par de IDs y postings ordenados por `(left_id,right_id,node)`. Configurar caché limitada, journal/temp en disco y transacciones explícitas; medir RSS real y disco, no solo tracemalloc.
- En cada merge, seleccionar el par con la misma regla determinista V2: frecuencia descendente y desempate lexicográfico por bytes de token, seguido de IDs.
- Consultar solo los postings del par ganador, ordenados por posición. Antes de fusionar cada posting, revalidar que ambos nodos siguen vivos, adyacentes y dentro del mismo documento; así se descartan ocurrencias solapadas que dejaron de ser válidas tras una fusión anterior.
- Por cada fusión efectiva, retirar del índice únicamente los pares locales afectados y registrar los nuevos pares a izquierda/derecha. Actualizar conteos en la misma transacción que los postings y los enlaces mmap, o diseñar un journal de recuperación para evitar divergencias ante fallo.
- Conservar una ruta de auditoría que reconstruya los conteos completos y compare el índice incremental después de cada merge en corpus pequeños.

### Riesgos y puertas obligatorias

1. **Equivalencia:** postings solapados, merges repetidos, desempates, fronteras, vacíos, Unicode y truncamiento `max_tokens` pueden cambiar el orden de merges. Comparación exacta con el oráculo V2 es obligatoria.
2. **Atomicidad:** un fallo entre la actualización SQLite y mmap podría corromper el estado. Prototipo debe tener estrategia transaccional/reconstrucción comprobable y pruebas de fallo inducido.
3. **Memoria:** limitar explícitamente caché SQLite y medir RSS; no afirmar RAM constante por usar mmap/SQLite.
4. **Coste:** comparar tiempo, RSS, tracemalloc, disco temporal y operaciones SQLite frente a V4.1 y V2 en procesos separados; ampliar corpus y tamaños gradualmente.
5. **No regresión:** mantener V4.1 como referencia estable hasta que V4.2 supere todos los gates. No reemplazarla por una hipótesis o benchmark parcial.

### Secuencia de implementación

A. Crear prototipo aislado y pruebas unitarias del índice, sin tocar el tokenizer activo.
B. Validar conteos incrementales contra reconstrucción completa tras cada merge.
C. Validar merges/hash/encode/decode/save/load exactamente contra V2 y V4.1 en corpus adversariales.
D. Ejecutar benchmark progresivo; detener si el disco o tiempo empeoran sin beneficio de memoria medible.
E. Integrar en tokenizer solo tras gates verdes y conservar opción de fallback.

**Estado:** propuesta técnica para investigación; no implementada, no medida y no aprobada para corpus de producción.

## 7. Pendiente

- Optimizar el tiempo de V4.1 sin perder equivalencia exacta ni determinismo.
- Repetir mediciones con corpus autorizados y representativos antes de producción.
- Evaluar vocabulario 65.536, límites operativos, espacio temporal y comportamiento bajo presión de memoria.
- Revisar limpieza de temporales y `git diff --check` en el entorno completo del repositorio.
- GPU, entrenamiento distribuido, 125K, 250B y autonomía AEE quedan fuera de esta validación.
