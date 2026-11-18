# Auditoría del tokenizer ByteBPE — build vigente

## Estado actual

El propietario confirmó el 18 de noviembre de 2026 que el tokenizer de 32.768 tokens fue construido correctamente y que el artefacto y su manifiesto se cargaron en el único repositorio Hugging Face privado autorizado:

- [Commit del tokenizer](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/commit/bde73254ec67211e59a35b2429d0062554bc88f1)
- [Commit del manifiesto](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/commit/1cfd86caf05fe5efac59197fdc261f199441aa22)

El corpus y los splits no se publican en Hugging Face. Deben permanecer en el repositorio de trabajo. La publicación del tokenizer no autoriza entrenamiento, evaluación ni publicación de pesos.

## Evidencia del build vigente

| Campo | Valor |
|---|---|
| Formato | `axyron-tokenizer-build-v1` |
| Algoritmo | `byte_bpe_incremental` |
| Modo | `PRODUCTION_TRAIN_SPLIT_ONLY` |
| Vocabulario | 32.768 |
| Merges | 32.512 |
| Documentos train | 19.276 |
| Documentos validation | 1.829 |
| Documentos test | 1.146 |
| Train-only | `true` |
| Validation usado | `false` |
| Test usado | `false` |
| Roundtrip | PASS |
| SHA-256 del artefacto | `4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5` |
| Tokenizer hash | `9dffa5ecea621cb4dc50ad5d3e3f2a50e5272e149f0e5f558404696eda711437` |
| SHA-256 del manifiesto canónico de corpus | `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb` |
| SHA-256 del split train | `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc` |

Gates del build vigente: `training_document_gate PASS`, `authorization_gate PASS`, `source_registry_gate PASS`.

## Fuentes autorizadas para ingestión y tokenizer

La autorización vigente del propietario enumera exactamente seis fuentes:

1. `cisa-kev`
2. `openai-gsm8k`
3. `python-docs-examples`
4. `rust-book-official`
5. `go-official-docs-examples`
6. `mitre-attack-stix-data`

La autorización vigente cubre ingestión y construcción de tokenizer con el split train. No cubre entrenamiento, evaluación formal, adquisición de GPU ni publicación. Las fuentes candidatas/deferidas/excluidas no deben añadirse.

GSM8K test (1.319 registros del snapshot original) permanece aislado para evaluación independiente y nunca puede utilizarse para entrenamiento, tokenizer, selección de vocabulario ni tuning.

## Discrepancia del registro histórico en Git

El archivo `data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json` que aún está rastreado en la rama `master` describe un build anterior:

- Corpus histórico: 9.252 documentos (7.386 train, 949 validation, 917 test).
- Tokenizer SHA histórico: `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40`.
- Corpus-manifest SHA histórico: `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33`.

Ese sidecar no representa el build vigente del 18 de noviembre. Debe conservarse como evidencia histórica hasta que el manifiesto vigente pueda sincronizarse desde el artefacto exacto, sin reconstruirlo ni modificar sus hashes. No usar el sidecar histórico como prueba del build actual.

El registro `data/domain/reviews/owner_decisions/source_authorization_status.json` es la referencia de autorización vigente y enumera las seis fuentes. Las notas antiguas en `data/domain/sources.registry.json` y en el sidecar histórico deben mantenerse sincronizadas con esa decisión, sin alterar los snapshots ni sus hashes.

## Criterios pendientes para el gate de entrenamiento

El tokenizer build está completado; el gate global de entrenamiento no:

1. Sincronizar en Git el manifiesto exacto del build vigente, preservando el registro histórico.
2. Verificar desde el repositorio de trabajo que el artefacto y el manifiesto descargados coinciden byte por byte con los hashes indicados.
3. Verificar que el corpus canónico y su manifiesto contienen únicamente las seis fuentes autorizadas y mantienen la separación de splits.
4. Finalizar y validar la arquitectura de producción de 30B y su viabilidad real.
5. Completar la integración y el preflight de GPU.ai sin adquirir recursos ni gastar.
6. Obtener autorización independiente para ejecutar entrenamiento.

No reconstruir el tokenizer ni modificar corpus/splits como atajo para cerrar estas discrepancias. La existencia de un tokenizer validado no significa que el modelo haya sido entrenado.
