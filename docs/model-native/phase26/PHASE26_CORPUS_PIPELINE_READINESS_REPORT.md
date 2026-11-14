# Fase 26 — Infraestructura de datos del primer entrenamiento real (pipeline de corpus y contrato de tokenizer)

**Base autorizada:** `e43c31999e81c488e9bf38a7e7c8b56de79e3d7b` · **Rama:** `master` · **Modo:** ingeniería de software y validación estática · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Fase limitada a preparación técnica de datos. No se ejecutó construcción real de corpus, no se descargaron/procesaron masivamente datasets, no se generó tokenizer definitivo, no se inicializó modelo, no se ejecutó entrenamiento, no se generaron pesos/checkpoints, no se provisionó GPU, no se consumieron créditos/pagos y no se publicó nada en Hugging Face. El primer entrenamiento real permanece bloqueado hasta el **1 de diciembre de 2026** y requiere autorización expresa independiente.

## 1. Estado inicial verificado

- Git verificado: `master` = `main` = `origin/master` = `origin/main` = `e43c31999e81c488e9bf38a7e7c8b56de79e3d7b`; árbol limpio al inicio.
- Commit final de Fase 25: `e43c31999e81c488e9bf38a7e7c8b56de79e3d7b`.
- Configuración canónica sin cambios: `configs/training_axyron_first_real_training_v1.json` (`AxyronAtomic-v1.0-APEX-AEE`, preset `first_training_moe`, `native_byte_bpe`, vocab 8192, contexto 512, límite 8192, `execution_authorization.authorized=false`).
- Readiness previo (F25): Software 40/40, Datos 15/25 (60%), Operatividad 0/25, Autorizaciones 0/10; total 55.0%.

## 2. Componentes implementados y reutilizados

### Reutilizados (sin duplicación)
- `training/native/atomic_native/corpus.py`: normalización, validación de metadatos/autorización, manifiesto legacy y hashes.
- `training/native/atomic_native/compact_manifest.py`: manifiesto compacto v2, splits deterministas por `group_id`/id, SHA-256, verificación progresiva e iteración por split.
- `training/native/atomic_native/dataset.py`: aislamiento/contaminación legacy (`assert_no_contamination`).
- `training/native/atomic_native/source_authorization.py`: estados, bloqueos duros y gate de incorporación (fail-closed).
- `training/native/atomic_native/source_registry.py`: validación fail-closed de registry/licencias/autorizaciones.
- `training/native/atomic_native/tokenizer.py` / `tokenizer_cli.py`: ByteBPE determinista, contrato train-only y sidecar/verificación.
- `training/native/atomic_native/corpus_cli.py`: construcción/revisión existente desde fuentes aprobadas del registry (sin modificar autorizaciones).
- `training/native/atomic_native/phase11_pipeline_preparation.py`: preparación/gates F11 para CISA KEV y GSM8K (verificados).
- `training/native/atomic_native/cross_split_audit.py`: auditoría aproximada de near-duplicates (reutilizada con ajuste de importación para evitar dependencia de torch en colecciones sin PyTorch).

### Implementados/completados en F26
- `training/native/atomic_native/source_adapters.py`: adaptadores de ingesta local para fuentes autorizadas/preparadas (`prepared_jsonl`, `cisa_kev_raw`), enriqueciendo procedencia, fuente, licencia, versión, fecha de captura, dominio y destino.
- `training/native/atomic_native/storage.py`: abstracción de almacenamiento/relocalización (`ArtifactStorage`) con rutas seguras, escrituras atómicas y resolución relocatable de splits para almacenamiento externo/futura migración.
- `training/native/atomic_native/data_contract.py`: contrato de validación configuración↔manifiesto↔tokenizer (vocab 8192, contexto 512/8192, formato `atomic-byte-bpe-v1`, train-only, `execution_allowed=false`, manifiesto compacto).
- `training/native/atomic_native/corpus_pipeline.py`: orquestador reproducible y reanudable (sin red, sin corpus real masivo):
  - Normalización determinista (NFC, saltos de línea, recorte) y validación de esquema/metadatos.
  - Trazabilidad por documento: `id`, `source`, `source_id`, `license`, `provenance`, `authorization`, `domain`, `group_id`, `source_version`, `capture_date`, `sha256`.
  - Validación de contenido vacío/corrupto/incompatible y dominios permitidos (`cybersecurity_defensive`, `software_engineering`, `advanced_reasoning`/`reasoning`).
  - Deduplicación exacta (id/texto, SQLite de estado) y detección de duplicados potenciales (shingles bottom-k + Jaccard acotado).
  - Separación estricta train/validation/test por asignación determinista de `group_id`/id; soporte de destino aislado de evaluación.
  - Bloqueo de contaminación: GSM8K test solo en `evaluation_isolated`, nunca en train/validation/test/tokenizer/vocab/hiperparámetros.
  - Log de rechazos (`rejections.jsonl`) y checkpoint/reanudación idempotente (`state/pipeline.sqlite3`) sin duplicar registros.
  - Manifiestos reproducibles compactos v2 con hashes SHA-256 de splits, conteos, procedencia, semillas, política de split y verificación.
  - Verificación post-build de integridad y comprobaciones de contaminación exacta entre splits/evaluación.
- Ajuste de compatibilidad: `data_pipeline.py` ahora hace import perezoso de PyTorch para no romper utilidades sin torch; `compact_manifest.py` acepta conteo `input` consistente con pipelines que registran registros procesados limpios.

## 3. Fuentes autorizadas y límites

- Autorizadas para incorporación según estado existente (sin cambios de autorización): `cisa-kev` y `openai-gsm8k`.
- `cisa-kev`: dominio `cybersecurity_defensive`, licencia `CC0-1.0`, snapshots/hash verificados en preparación F11; metadata defensiva, sin payloads/enlaces de terceros no autorizados, sin sellos/logos ni implicación de respaldo.
- `openai-gsm8k`: dominio razonamiento avanzado, licencia MIT, revisión `740312add88f781978c0658806c59bc2815b9866`; train pool 7473 para partición interna train/validation futura autorizada; test **1319** aislado solo para evaluación final autorizada.
- `python-docs-examples`: `DEFER` (no incorporar). Resto de fuentes candidatas/bloqueadas (`rust-book-official`, `go-official-docs-examples`, `github-codeql-query-source`, `pysecpatch-72k`, `code-security-vulnerability-dataset`, `cyberset-code-filtered`) siguen no autorizadas/excluidas.
- `data/domain/sources.registry.json` permanece fail-closed (`sources: []`); no se promovieron fuentes ni se crearon aprobaciones.
- Staging existente (`data/domain/staging/initial_sources_v1/`) no fue modificado ni procesado masivamente.

## 4. Contratos de datos, procedencia e integridad

- Contrato canónico validado por `data_contract.py`: `native_byte_bpe`, formato `atomic-byte-bpe-v1`, `vocab_size=8192`, contexto 512, límite 8192, train-only, `execution_allowed=false`.
- Contrato de manifiesto: `atomic-compact-corpus-manifest-v2`, splits `train/validation/test`, hashes SHA-256 por split y manifiesto, política de dedupe/split, procedencia de fuentes y snapshot hashes en dataset/provenance.
- Trazabilidad mínima por registro preparado: fuente, source_id, licencia, autorización, procedencia, versión, fecha de captura, dominio, group_id, hash de texto.
- Integridad: verificación de manifiesto compacto, conteos coherentes, digests de splits, rechazo de registros inválidos, dedupe exacta y detección near-dup acotada.
- Reproducibilidad: semillas/ratios explícitos, normalización determinista, orden/estado persistido para reanudación, plan y reporte JSON serializables.

## 5. Protección contra contaminación de evaluación

- GSM8K test (`gsm8k-main-test-*`, 1319 en staging F11) queda en `evaluation_isolated` con uso `evaluation_only_never_train_never_tokenizer_never_vocab_selection_never_hyperparameters`.
- El pipeline bloquea salida fuera de evaluación aislada para registros de test GSM8K y permite deshabilitar train/validation/test/tokenizer/vocab/hiperparámetros por especificación de fuente.
- Se verifican ausencia de IDs/procedencias de test GSM8K en splits de corpus y ausencia de solapamiento exacto cross-split/evaluación en la salida sintética.
- `tokenizer_cli`/contratos existentes siguen exigiendo entrenamiento solo desde `train` y sin validation/test.

## 6. Pruebas ejecutadas y resultados

Entorno: Python 3.12.3, pytest 7.4.4. PyTorch no instalado; la colección global de `tests/model-native` falla por importación de módulos dependientes de torch (comportamiento esperado en este entorno).

| Comando | Resultado |
|---|---|
| `PYTHONPATH=training/native python3 -m pytest tests/model-native/test_phase26_corpus_pipeline_readiness.py -q` | **4 passed** |
| `PYTHONPATH=training/native python3 -m pytest tests/model-native/test_cross_split_audit.py tests/model-native/test_corpus_tokenizer_gates.py tests/model-native/test_corpus_report.py tests/model-native/test_source_authorization.py tests/model-native/test_source_registry_gate.py tests/model-native/test_phase11_manifest_io.py tests/model-native/test_native_dataset.py tests/model-native/test_phase11_pipeline_preparation.py -q` | **40 passed** |
| `PYTHONPATH=training/native python3 -m compileall training/native/atomic_native` | **OK** |

Cobertura F26 (fixtures sintéticos, sin corpus real): validación de contrato canónico, plan/build reproducible, procedencia/version/captura/hash, deduplicación exacta y log de rechazos, rechazo de documentos inválidos, separación de splits, bloqueo/aislamiento de GSM8K test, reanudación idempotente, manifiestos/verificación y compatibilidad manifiesto↔configuración.

`npm` typecheck/build global no ejecutado en esta fase por ausencia de cambios en paquetes TS/JS; la fase es de infraestructura Python de datos y validación estática.

## 7. Componentes pendientes de autorización / ejecución futura

- Autorización independiente de ejecución y ventana de entrenamiento (después de 2026-12-01) y autorización de GPU/presupuesto.
- Promoción de fuentes en `data/domain/sources.registry.json` con aprobaciones/evidencias requeridas por el gate fail-closed (actualmente `sources: []`).
- Construcción real y masiva del corpus aprobado, auditoría completa de near-duplicates sobre datos reales y emisión de corpus/manifiestos definitivos.
- Construcción/validación del tokenizer ByteBPE definitivo solo desde train real autorizado.
- Validación hardware/preflight de entrenamiento, inicialización del modelo y cualquier ejecución de entrenamiento (prohibidos).

## 8. Archivos modificados

- `training/native/atomic_native/corpus_pipeline.py` (nuevo)
- `training/native/atomic_native/source_adapters.py` (nuevo)
- `training/native/atomic_native/storage.py` (nuevo)
- `training/native/atomic_native/data_contract.py` (nuevo)
- `tests/model-native/test_phase26_corpus_pipeline_readiness.py` (nuevo)
- `training/native/atomic_native/cross_split_audit.py` (ajuste para independencia de torch/config local)
- `training/native/atomic_native/data_pipeline.py` (import perezoso de torch para compatibilidad sin PyTorch)
- `training/native/atomic_native/compact_manifest.py` (compatibilidad de validación de conteos)
- `docs/model-native/phase26/PHASE26_CORPUS_PIPELINE_READINESS_REPORT.md` (nuevo)

## 9. Riesgos y bloqueos

- **Torch ausente:** la suite completa Python con dependencias de entrenamiento no puede recolectarse localmente; se validaron suites no dependientes y F26.
- **Registry vacío:** aunque CISA/GSM8K tienen estados de autorización de incorporación, el `source_registry` no contiene fuentes `APPROVED` con metadatos completos para build productivo; los builders existentes seguirán bloqueados hasta completar registros aprobados.
- **Datos reales no construidos:** los módulos están validados con fixtures sintéticos; el corpus/tokenizer reales siguen pendientes y prohibidos.
- **Near-duplicate:** la detección es acotada/aproximada; no sustituye revisiones completas ni controles de grupo en corpus real.
- **Operatividad/Autorizaciones:** permanecen sin cambios por restricción de fase.

## 10. Porcentajes actualizados y justificados

Dimensiones separadas (evidencia verificable nueva):

| Dimensión | Antes | Después | Justificación |
|---|---:|---:|---|
| Software | 40/40 (100%) | 40/40 (100%) | Sin regresión verificada en suites no-torch afectadas; mejoras de compatibilidad técnica. |
| Datos | 15/25 (60%) | 17/25 (68%) | +2 por pipeline reproducible implementado (adaptadores, procedencia/version/captura, normalización, dedupe exacta+near-dup, clasificación/validación, rechazos, reanudación idempotente, separación/aislamiento GSM8K test, manifiestos compactos verificables, almacenamiento relocatable) y contrato manifiesto/config/tokenizer con pruebas sintéticas. No se otorgan puntos por corpus/tokenizer real, procesamiento masivo ni autorizaciones pendientes. |
| Operatividad | 0/25 (0%) | 0/25 (0%) | Sin cambios autorizados. |
| Autorizaciones | 0/10 (0%) | 0/10 (0%) | Sin nuevas autorizaciones. |

**Global:** **57.0%** (57/100). **Software + Datos:** **87.69%** (57/65). Entrenamiento real: **0%**.
