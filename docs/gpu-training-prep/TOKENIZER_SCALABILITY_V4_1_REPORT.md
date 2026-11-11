# Tokenizer V4.1 — corrección de límites entre documentos

**Rama:** `mission/axyron-first-training-v1-prep`  
**Base auditada:** `47d2b1889c5c3b839c000d8056bc2367cd16895e` (V4)  
**Alcance:** corrección de la semántica BPE por documento. Esta nota no declara V4.1 validada en ejecución: las pruebas nuevas están incorporadas, pero deben ejecutarse en un entorno de proyecto y compararse con V2 antes de aprobar.

## 1. Hallazgo confirmado en V4

La implementación V4 construía un único enlace global `following` para todos los bytes ingeridos. El nodo final de un documento apuntaba al primer nodo del documento siguiente. El conteo de pares y la aplicación de merges recorrían esa cadena sin una marca de frontera.

La implementación V2 recuperada directamente del commit `1eb7a3a5ab439e6c0dd0bdf53532d242203005d7` inicializaba `previous=-1` y `following=-1` en cada documento, y solo contaba pares dentro de cada documento. Por tanto, V4 podía aprender pares que V2 nunca consideraba.

## 2. Corrección incorporada

En `training/native/atomic_native/tokenizer.py`:

- Se añade el archivo temporal mmap `document_end.u8`, con un byte por posición original.
- Se marca el último byte de cada documento no vacío, incluso cuando el documento termina exactamente en un límite de chunk.
- El conteo ignora cualquier par cuyo nodo izquierdo tenga marca de fin de documento.
- La aplicación de merges también rechaza esos pares.
- Cuando se fusiona el último par válido de un documento, la marca de fin se transfiere al nuevo token y se limpia del nodo eliminado.
- Se conserva la cadena global para escaneos secuenciales; la nueva marca impide cruzar límites lógicos.
- El nuevo mmap se cierra y el archivo temporal se elimina en el bloque `finally`.

El estado adicional de frontera usa un byte por byte de entrada en disco temporal/mmapped. No se afirma que la RAM total sea constante. El `Counter` por pasada sigue dependiendo del número de pares distintos observados.

## 3. Regresiones añadidas

En `tests/model-native/test_tokenizer_v4.py` se añadieron casos para:

- Documentos de un byte `["a","b"] * 4` frente a documentos `["ab"] * 4`: el primero no debe aprender `(a,b)`; el segundo sí.
- Documentos `["ab","cd"] * 5`: debe aprender pares internos, nunca el par de frontera `(b,c)`.
- Documentos vacíos, repetidos, Unicode y entrada mediante generador.

Estos tests están diseñados para detectar el fallo de V4, pero **su existencia no equivale a que hayan pasado**.

## 4. Estado de validación

| Verificación | Estado |
|---|---|
| Inspección de la semántica V2 | Hecha mediante lectura del archivo histórico en commit V2 |
| Corrección de fronteras en V4.1 | Incorporada en la rama |
| Tests contrastivos | Incorporados; ejecución pendiente |
| Suite completa `tests/model-native` | Pendiente de ejecución |
| Comparación de merges/hash contra V2 | Pendiente de ejecución en corpus contrastivos y benchmarks |
| Benchmark V2/V4.1 20/100/500/1000/2000 docs | Pendiente |
| RSS por proceso, tracemalloc, disco temporal y tiempo | Pendiente |
| Reconciliación final de tablas V4 | Pendiente |
| Aprobación de V4.1 | **NO APROBADA todavía** |

## 5. Límites que permanecen

- `Counter` crece con la cantidad de pares distintos en una pasada.
- Los archivos mmap requieren disco temporal proporcional al corpus y la RAM residente puede depender del sistema operativo.
- El entrenamiento V4 recomputa frecuencias por escaneo y puede ser mucho más lento que V2.
- `encode()` mantiene estructuras en memoria por documento de entrada.
- Vocabulario de producción 65.536, corpus autorizado de producción, GPU/distribuido, contexto 125K, arquitectura 250B y ciclo AEE autónomo no quedan validados por esta corrección.

## 6. Criterio de cierre

No aprobar V4.1 hasta ejecutar en el entorno del repositorio:
1. tests nuevos y suite completa;
2. comparación exacta de merges, hash, vocabulario, IDs, encode/decode y save/load frente a V2;
3. benchmarks reproducibles en procesos separados;
4. revisión de diff, limpieza temporal, `git diff --check` y CI disponible;
5. actualización coherente del estado y de las tablas históricas, sin convertir mediciones pendientes en resultados.

**Conclusión:** se ha incorporado una corrección concreta para impedir merges entre documentos. La equivalencia completa con V2 y la aceptación de V4.1 siguen pendientes de pruebas ejecutadas.
