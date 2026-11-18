# Auditoría del tokenizer ByteBPE

## Artefacto confirmado en Hugging Face

Repositorio privado: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.

El artefacto está presente en la raíz como axyron_byte_bpe_32768.json y su sidecar como axyron_byte_bpe_32768.json.manifest.json. También existe una copia dentro de training-package/data/domain/production_vocab/.

Valores declarados por el manifiesto:
- Formato: axyron-tokenizer-build-v1.
- Algoritmo: byte_bpe_incremental.
- Modo: PRODUCTION_TRAIN_SPLIT_ONLY.
- Vocabulario: 32.768.
- Merges: 32.512.
- Tokenizer SHA-256: 4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5.
- Tokenizer hash: 9dffa5ecea621cb4dc50ad5d3e3f2a50e5272e149f0e5f558404696eda711437.
- Manifiesto del corpus SHA-256: 04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb.
- Split train SHA-256: eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc.
- Conteos declarados: 19.276 train, 1.829 validation, 1.146 test.
- train_only=true; validation_used=false; test_used=false; roundtrip_ok=true.

Estos hashes son los valores declarados por el manifiesto inspeccionado. La verificación byte a byte del archivo tokenizer debe ejecutarse en el entorno que lo descargue y lo utilice.

## Fuentes declaradas

El manifiesto enumera seis fuentes: cisa-kev, openai-gsm8k, python-docs-examples, rust-book-official, go-official-docs-examples y mitre-attack-stix-data. La autorización vigente permite ingestión y construcción train-only del tokenizer para estas fuentes. No autoriza entrenamiento ni evaluación.

## Lo que aún no está medido

La inspección recursiva del repositorio HF no encontró train.jsonl, manifest.json ni archivos JSONL del corpus. Por tanto:
- No se ha contado el número real de tokens del corpus train.
- No se debe inferir el conteo a partir de los 62.958.393 bytes declarados.
- No se debe reconstruir el tokenizer para resolver la ausencia del corpus.
- No se debe utilizar validation ni test para entrenar el tokenizer.
- GSM8K test permanece fuera de train y tokenizer.

## Condiciones para cerrar la auditoría de datos

1. Obtener el corpus train exacto y el manifiesto desde almacenamiento privado aprobado.
2. Comprobar su SHA-256 contra el manifiesto.
3. Verificar procedencia y que solo aparezcan las seis fuentes autorizadas.
4. Verificar aislamiento de grupos y ausencia de duplicados entre splits.
5. Ejecutar el tokenizer HF exacto sobre todos los registros train y guardar el total de tokens medido.
6. Mantener el corpus y los splits fuera del repositorio HF.
