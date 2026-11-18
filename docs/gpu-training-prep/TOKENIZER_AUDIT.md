# Auditoría del tokenizer ByteBPE

## Estado

El propietario confirma que el tokenizer ya fue construido. En el repositorio se encuentra el manifiesto de build:

`data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json`

El árbol Git inspeccionado no contiene el archivo `axyron_byte_bpe_32768.json`; contiene el manifiesto que registra su ruta y hash. Por tanto, esta auditoría distingue entre **build registrado** y **artefacto binario/JSON disponible y verificado en el commit**.

## Datos registrados por el manifiesto

| Campo | Valor |
|---|---|
| Formato | `axyron-tokenizer-build-v1` |
| Algoritmo | `byte_bpe_incremental` |
| Modo | `PRODUCTION_TRAIN_SPLIT_ONLY` |
| Vocabulario objetivo | 32.768 |
| Merges | 32.512 |
| Documentos train usados | 7.386 |
| Documentos validation | 949 |
| Documentos test aislados | 917 |
| Roundtrip | `true` |
| Tokenizer SHA-256 | `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40` |
| Manifest SHA-256 asociado al build | `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33` |
| Fuentes declaradas en gate | `cisa-kev`, `openai-gsm8k` |
| Gate de autorización registrado | PASS |

El manifiesto registra que GSM8K test no fue usado para entrenar el tokenizer, seleccionar vocabulario ni tuning. Mantener esa separación.

## Discrepancia de integridad documental

El manifiesto de corpus actualmente rastreado en `data/domain/approved/manifest/manifest.json` declara SHA `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb`, con 22.251 registros (19.276 train, 1.829 validation y 1.146 test).

El manifiesto del tokenizer apunta a SHA `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33`, con 9.252 registros (7.386 train, 949 validation y 917 test). Son snapshots distintos. No afirmar que el tokenizer está vinculado al manifiesto actual hasta reconciliar la referencia y verificar el archivo real.

Además, `data/domain/sources.registry.json` contiene una entrada de `python-docs-examples` marcada APPROVED, mientras la decisión vigente del propietario es DEFERRED. No incorporar esa fuente; corregir la metadata del registro antes de cualquier ejecución.

## Controles pendientes para aceptar el artefacto en el entrenamiento

1. Localizar el tokenizer ya creado sin reconstruirlo.
2. Calcular su SHA-256 y compararlo con el manifiesto.
3. Determinar y fijar el manifiesto exacto de corpus usado durante su build.
4. Confirmar que el corpus asociado contiene solo las fuentes aprobadas para esta ejecución.
5. Verificar el tamaño efectivo del vocabulario y la correspondencia con la configuración del modelo.
6. Mantener validation/test fuera del entrenamiento del tokenizer.
7. Registrar ruta, SHA, corpus-manifest SHA y configuración como un conjunto inmutable.

## Implementación

El código del tokenizer está en `training/native/atomic_native/tokenizer.py`; el CLI en `training/native/atomic_native/tokenizer_cli.py`. El código y los tests prueban comportamiento del algoritmo, serialización y gates, pero no sustituyen la verificación del artefacto concreto que se utilizará en entrenamiento.

## Conclusión

El build está registrado y el propietario confirma que el corpus y tokenizer existen. La evidencia rastreada en Git todavía no demuestra que el archivo tokenizer esté presente ni que su manifiesto corresponda al corpus canónico actual. El trabajo correcto es reconciliar hashes y procedencia, no repetir el build ni declarar validación completa prematuramente.
