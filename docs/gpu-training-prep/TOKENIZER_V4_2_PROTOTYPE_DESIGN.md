# Tokenizer V4.2 — diseño del prototipo incremental disk-backed

**Estado:** PROTOTIPO AISLADO IMPLEMENTADO; CI y benchmark reducido superados en CPU. No aprobado para sustituir V4.1.  
**Rama objetivo:** `mission/axyron-first-training-v1-prep`  
**Referencia semántica:** tokenizer V2 (`tests/fixtures/tokenizer_v2_reference.py`).  
**Referencia de memoria:** V4.1 (`training/native/atomic_native/tokenizer.py`).

## 1. Problema que se intenta resolver

V4.1 almacena la secuencia enlazada en archivos mmap y evita mantener una lista Python por posición, pero reconstruye un `Counter` recorriendo todas las posiciones vivas en cada merge. El benchmark sintético disponible muestra una reducción importante del pico Python/RSS, a cambio de aproximadamente 18,8–20,2 veces más tiempo que V2.

V2 es mucho más rápido porque mantiene conteos y postings incrementales, pero su diccionario `pair_nodes` guarda un conjunto Python de posiciones por cada par y escala con el número de ocurrencias. V4.2 investigará si esos postings pueden residir en SQLite temporal con caché limitada.

## 2. Contrato que no puede cambiar

Para un mismo iterable de documentos, `vocab_size`, `special_tokens` y `max_tokens`, V4.2 debe producir exactamente:

- La misma lista de merges, en el mismo orden.
- El mismo vocabulario, IDs y bytes de cada token.
- El mismo hash.
- Los mismos resultados de encode/decode y persistencia.
- La misma política de no contar ni fusionar pares entre documentos.
- El mismo tratamiento de documentos vacíos, truncamiento y entradas inválidas.

El criterio de desempate debe seguir siendo el de V2: frecuencia descendente; después bytes del token izquierdo, bytes del derecho, ID izquierdo e ID derecho. No se permite cambiar a un desempate basado en orden de inserción SQL.

## 3. Modelo de datos del prototipo implementado

Usar una base SQLite temporal por entrenamiento, sin activar todavía este camino en `ByteBPETokenizer.train`.

Tablas implementadas:

- `nodes(node INTEGER PRIMARY KEY, value INTEGER, previous INTEGER, following INTEGER, alive INTEGER)`.
- `postings(left_id INTEGER, right_id INTEGER, node INTEGER, PRIMARY KEY(left_id,right_id,node))`.
- `merge_work(node INTEGER PRIMARY KEY)` y `rebuilt_postings(left_id,right_id,frequency)` como tablas temporales de trabajo/verificación.

La clave primaria compuesta de `postings` proporciona el acceso ordenado por par y nodo; no se crea un índice secundario duplicado. Cada posting representa una adyacencia válida dentro de un documento. Los enlaces `previous/following` se reinician en cada frontera: primer nodo `previous=-1`, último `following=-1`; así no se crea posting entre documentos.

Configuración implementada: `journal_mode=DELETE`, `synchronous=OFF`, `temp_store=FILE` y `cache_size` negativo en KiB. `synchronous=OFF` se acepta únicamente porque la base es temporal, se elimina al terminar y no es un checkpoint recuperable; las transacciones siguen permitiendo rollback ante excepciones dentro del proceso. No usar esta configuración para datos persistentes. Registrar versión SQLite y valores efectivos en el benchmark. No afirmar RAM total constante: SQLite y page cache también consumen memoria del proceso/sistema.

## 4. Inicialización

1. Consumir el iterable una sola vez, validar cada documento y aplicar `max_tokens` exactamente como V2.
2. Insertar los nodos de cada documento con enlaces locales: el primer nodo tiene `previous=-1`, el último `following=-1`.
3. Mantener `previous=-1` para el primer nodo y `following=-1` para el último nodo de cada documento.
4. Insertar postings solo para adyacencias dentro del mismo documento.
5. La clave primaria de `postings` es el único índice necesario en el prototipo actual; no añadir un B-tree redundante sin evidencia.
6. Confirmar que la cantidad de postings inicial coincide con la suma de `max(0, bytes_documento - 1)`.

## 5. Selección determinista del merge

Obtener los conteos desde SQLite agrupando por `(left_id,right_id)` y recorrer el cursor sin `fetchall()`. Python conserva únicamente el mejor candidato según la clave exacta de V2:

`(-count, token_bytes[left_id], token_bytes[right_id], left_id, right_id)`.

Esto evita una lista Python proporcional a pares distintos, pero SQLite puede necesitar memoria o disco temporal para `GROUP BY`, y `token_bytes` crece con el vocabulario. No equivale a memoria total constante. Solo se fusiona un par si su frecuencia es al menos 2, igual que V2.

No usar `ORDER BY left_id,right_id` como sustituto del desempate por bytes. Si se propone ordenar en SQL, demostrar que la representación binaria y el orden de collation coinciden con bytes Python para todos los tokens.

## 6. Aplicación de un merge

Para el par ganador:

1. Leer sus postings ordenados por `node ASC`; procesarlos en ese orden, que es el orden que usa V2.
2. Revalidar en `nodes` que el nodo izquierdo y el derecho están vivos, son adyacentes, contienen los IDs esperados y no cruzan una frontera.
3. Obtener `before=previous[node]` y `after=following[right]`.
4. Eliminar los postings locales que puedan dejar de existir: `(value[before], left_id, before)`, el posting ganador `(left_id,right_id,node)` y `(right_id,value[after],right)`, cuando cada vecino exista.
5. Actualizar el nodo izquierdo con el nuevo ID, enlazarlo a `after`, actualizar `previous[after]` y marcar el nodo derecho como muerto. El `following=-1` del último nodo preserva el final del documento sin una marca adicional.
6. Insertar únicamente los nuevos postings válidos `(value[before],new_id,before)` y `(new_id,value[after],node)`.
7. Los postings solapados se validan otra vez al llegar su turno; los eliminados por una fusión previa no deben aplicarse dos veces.

Las operaciones de postings y nodos deben ocurrir dentro de una misma transacción SQLite. El prototipo debe mantener el estado canónico completo dentro de SQLite para evitar una transacción dividida entre SQLite y archivos mmap. Solo después de demostrar corrección y coste se evaluará una representación híbrida.

## 7. Atomicidad y recuperación

- Una fusión completa es una unidad transaccional.
- Si se produce una excepción antes del commit, rollback y cierre/limpieza de la base temporal.
- Si el proceso termina abruptamente, la base es temporal y no debe confundirse con un checkpoint entrenable ni reutilizarse automáticamente.
- Pruebas de fallo inducido en varios puntos de una fusión deben demostrar que la transacción se revierte y que no queda un directorio temporal.
- La salida del tokenizer solo se devuelve después de terminar y validar la secuencia. No se publica ni sobrescribe un artefacto del usuario durante el entrenamiento.

## 8. Auditoría diferencial obligatoria

En corpus pequeños, después de cada merge:

1. Reconstruir los conteos desde los nodos vivos y las fronteras.
2. Compararlos exactamente con los conteos de postings SQLite.
3. Comparar el par ganador con la implementación de referencia V2.
4. Comprobar que ningún posting apunta a nodo muerto, no adyacente o frontera de documento.
5. Comprobar enlaces bidireccionales `previous/following` y que cada documento termina donde debe.

Después, comparar el resultado final con V2 y V4.1: merges, hash, vocabulario, IDs, encode/decode, special tokens, save/load y roundtrip.

Corpus adversariales mínimos: pares solapados (`aaaaaa`), repeticiones y empates, documentos vacíos, duplicados, un byte por documento, Unicode, `max_tokens` dentro de un documento, límites de chunk, documentos con sufijo/prefijo que formarían un par falso, y muchos pares distintos.

## 9. Benchmark y gates de aceptación

Medir en procesos aislados y con corpus idénticos:

- Tiempo total y tiempo por merge.
- `tracemalloc` peak.
- RSS máximo del proceso.
- Tamaño máximo y final de archivos temporales.
- Conteo de pares distintos y postings.
- Número de consultas/filas afectadas, versión SQLite y configuración efectiva.
- Coste de inicialización, entrenamiento y limpieza por separado.

Comparar V2, V4.1 y V4.2 en 20, 100, 500, 1.000 y 2.000 documentos, y luego ampliar gradualmente solo si el coste es razonable. Añadir un corpus de alta diversidad para estresar pares distintos; el corpus repetitivo por sí solo no es suficiente.

Gates:

1. Cero diferencias con V2 en todos los casos diferenciales.
2. Cero violaciones de fronteras.
3. Cero divergencias entre postings y reconstrucción completa tras cada merge en pruebas pequeñas.
4. Limpieza de temporales tras éxito y fallo.
5. RSS, RAM Python, disco y tiempo reportados; ninguna afirmación de memoria constante sin evidencia.
6. Beneficio de rendimiento o de memoria cuantificado y suficientemente grande para justificar la complejidad SQLite.
7. V4.1 permanece como ruta estable si falla cualquier gate.

## 10. Riesgos y decisión actual

- SQLite puede ser más lento que V4.1 por actualizaciones aleatorias e índices B-tree.
- La tabla de postings sigue ocupando espacio proporcional al número de adyacencias activas.
- El `GROUP BY` puede necesitar almacenamiento temporal de SQLite según la diversidad del corpus, aunque la selección Python retiene solo un candidato.
- Las transacciones por merge pueden generar WAL y escrituras temporales importantes.
- El uso de caché limitada no impide que el sistema operativo use page cache.
- Los cambios en el orden de postings o en la validación de solapamientos pueden alterar el orden de merges.

**Decisión:** autorizar únicamente un prototipo aislado y medible. No cambiar el tokenizer predeterminado, no borrar V2/V4.1, no usar corpus de producción ni iniciar entrenamiento GPU hasta completar las puertas anteriores.


## 11. Implementación y optimizaciones recientes — 2026-11-11

El prototipo aislado está implementado en `training/native/atomic_native/tokenizer_v42_sqlite.py`; las pruebas están en `tests/model-native/test_tokenizer_v42_sqlite.py`.

Cambios de rendimiento aplicados:
- Se eliminó el índice secundario redundante de `postings`: la clave primaria compuesta ya cubre búsquedas por `(left_id,right_id)` ordenadas por `node`.\n- La selección del par ganador recorre el cursor SQL y mantiene solo un candidato en Python, sin lista de pares distintos.\n- La reconstrucción final y las comprobaciones diferenciales comparan conteos dentro de SQLite mediante tabla temporal y `EXCEPT`, sin `Counter` ni diccionario Python proporcional a pares distintos.
- La base temporal usa `synchronous=OFF` porque no contiene estado persistente ni recuperable; se mantiene una transacción por merge y limpieza al salir. No copiar esta configuración a bases de datos persistentes.
- La comprobación de coherencia reconstruye pares con un JOIN y compara dentro de SQLite mediante `rebuilt_postings` + `EXCEPT`, sin `Counter`/diccionarios Python proporcionales a pares distintos.
- Se añadió benchmark manual de tres vías: `tests/model-native/benchmark_tokenizer_v2_v4_2.py`. Ejecuta cada medición en un proceso separado y compara V2, V4.1 y V4.2 por hash, merges, roundtrip, tiempo, tracemalloc, RSS y disco temporal. Admite corpus sintético estándar y de alta diversidad (`--profile standard|diverse`).
- La prueba diferencial principal verifica el índice tras cada merge; también hay prueba de fallo inyectado tras varias fusiones y limpieza de temporales.

**Estado de evidencia (2026-11-11):** CI del HEAD `469fe14f2a8d6ac6ed59bb08d63c95388e4b52be`, run `43100247637`, completada con éxito: jobs `native-torch` y `test`; suite nativa, smoke pipeline y benchmarks reducidos estándar/diverso pasaron. Los resultados y límites están en `AXYRON_FIRST_TRAINING_V1_STATUS.md`. Esto valida el prototipo en CI CPU pequeña, no la escalabilidad ni la preparación para producción. V4.1 continúa siendo la ruta estable.
