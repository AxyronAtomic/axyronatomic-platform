# Estado actual del paquete de entrenamiento

**Última verificación:** 2026-11-18  
**Fuente de verdad:** rama `master` de este repositorio.  
**Modelo:** `AxyronAtomic-v1.0-APEX-AEE`  
**Destino Hugging Face:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` — debe permanecer privado.

## Estado ejecutivo

**NO LISTO PARA ENTRENAMIENTO.** La configuración objetivo existe, pero el corpus train publicado en el árbol Git y el tokenizer registrado no corresponden al mismo snapshot. No se debe provisionar GPU ni iniciar entrenamiento con este paquete.

## Configuración objetivo vigente

La configuración `configs/training_axyron_30b_target_v1.json` define:

- Modelo de 30B parámetros, inicialización aleatoria desde cero.
- Contexto objetivo de 128.000 tokens; todavía no validado en hardware.
- Arquitectura decoder-only densa, GQA, RoPE, RMSNorm y SwiGLU.
- Tokenizer ByteBPE de 32.768 tokens.
- Proveedor previsto: GPU.ai.
- Sin límite máximo de gasto preestablecido; los costes deben estimarse e informarse antes de provisionar.
- No autoriza por sí sola la provisión, el gasto ni la ejecución.

Los gates del archivo mantienen bloqueados el entrenamiento, la evaluación formal, el despliegue y la publicación hasta sus autorizaciones expresas e independientes.

## Corpus: discrepancia que bloquea el paquete

El manifiesto actual en `data/domain/approved/manifest/manifest.json` declara:

| Split | Registros | Bytes | SHA-256 |
|---|---:|---:|---|
| Train | 19.276 | 62.958.393 | `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc` |
| Validation | 1.829 | 9.276.820 | `006df1356346c5832bbbb5eec9c9ecd6451bf62bcc2fc609365c63d51abef386` |
| Test | 1.146 | 3.148.726 | `af4c816eb5e578058199a9f6225c6ba5f860e66337370d62662fecb5b7fe7e14` |

En el árbol actual de GitHub están el manifiesto, `validation.jsonl` y `test.jsonl`, pero **no está** `data/domain/approved/manifest/train.jsonl`. El archivo train está excluido por una regla de `.gitignore`; su ausencia en GitHub no demuestra que haya sido borrado del VPS. Su existencia e integridad local todavía deben comprobarse.

El registro vigente de fuentes contiene seis fuentes aprobadas: CISA KEV, OpenAI GSM8K, Python Docs, Rust Book, Go Docs y MITRE ATT&CK STIX. Las restricciones de licencia, procedencia y separación del test deben mantenerse por registro. El test de GSM8K sigue siendo exclusivamente de evaluación y nunca puede utilizarse para entrenamiento ni para construir el vocabulario.

## Tokenizer: artefacto existente, pero no reconciliado

El artefacto `data/domain/production_vocab/axyron_byte_bpe_32768.json` y su sidecar existen en `master`.

El sidecar declara que el tokenizer se construyó con 7.386 documentos train de un corpus de 9.252 registros y referencia el hash de manifiesto `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33`.

Ese hash y esos conteos **no coinciden** con el manifiesto actual, que declara 22.251 registros y 19.276 train. Por tanto, el tokenizer existente no puede considerarse validado para el corpus actual, aunque el archivo del tokenizer esté presente. No se debe modificar el manifiesto para hacer coincidir hashes antiguos ni declarar válido el artefacto por su mera presencia.

## Secuencia necesaria para desbloquear la preparación

1. Comprobar en el entorno de trabajo si existe el train local y verificar tamaño, SHA-256 y número de registros contra el manifiesto actual.
2. Si no existe o no coincide, reconstruir el split train de forma determinista desde los snapshots y fuentes aprobados, respetando las autorizaciones vigentes y la política de aislamiento.
3. Ejecutar las verificaciones de corpus: hashes, conteos, esquema, procedencia, duplicados, contaminación entre splits y exclusión del test.
4. Construir o validar el tokenizer exclusivamente con el train reconciliado y emitir un sidecar nuevo que apunte al hash exacto del manifiesto actual.
5. Repetir el preflight completo del perfil 30B y verificar los requisitos reales de memoria, sharding y contexto 128K antes de considerar la provisión de GPU.ai.

## Protección de datos y publicación

- No subir corpus, splits ni snapshots de datos a Hugging Face.
- El corpus debe entregarse al worker desde almacenamiento privado aprobado y montarse en solo lectura.
- Mantener privado el repositorio HF existente; no crear repositorios nuevos ni publicar pesos o checkpoints.
- No ejecutar entrenamiento, evaluación formal, despliegue ni publicación sin sus autorizaciones separadas.

## Regla de mantenimiento

Este documento refleja el estado comprobado en `master` al momento indicado. Los informes antiguos y commits históricos son evidencia de auditoría, no el estado operativo actual. Antes de cualquier cambio, verificar la rama, el contenido y el historial del archivo afectado.
