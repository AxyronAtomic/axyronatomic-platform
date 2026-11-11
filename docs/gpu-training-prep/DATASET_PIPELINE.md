# Dataset Pipeline

Código: `training/native/atomic_native/data_pipeline.py`, `corpus.py`, `dataset.py`. Estado: **PROBADO_EN_CPU**; sin corpus de producción cargado.

## 1. Requisitos por documento

Cada línea JSONL debe contener `id`, `text`, `source`, `license`, `provenance`, `authorization`. `authorization` debe ser una referencia verificable con esquema (`contract:`, `record:`, `permission:`, `grant:`, `https:`, `urn:`, `mailto:`, `doi:`), no una etiqueta genérica. La validación de forma **no** equivale a suficiencia legal.

## 2. Etapas

1. **Ingesta streaming** (`iter_jsonl_documents`): valida forma y metadatos sin cargar todo el archivo.
2. **Normalización** (`corpus.normalize_text`): saltos de línea consistentes, sin espacios finales.
3. **Filtro de calidad** (`quality_reason`): longitud mínima/máxima, ratio de caracteres de control, racha de repetición, diversidad de caracteres.
4. **Deduplicación** (`DeduplicationIndex`): hash exacto del texto normalizado y near-dup por Jaccard de shingles con umbral configurable. El índice está acotado en memoria; no es LSH global.
5. **Tokenización** (`ByteBPETokenizer`) con separador de documento opcional.
6. **Packing** (`pack_documents`): concatena documentos y corta ventanas de `sequence_length`, descartando el resto. El dataset deriva `x = tokens[i:i+L]`, `y = tokens[i+1:i+L+1]`.
7. **Splits**: `corpus.build_manifest` asigna train/validation/test de forma determinista y `dataset.assert_no_contamination` prohíbe ids o textos compartidos.
8. **Dataloaders**: `PackedTokenDataset` (map-style) o `StreamingPackedDataset` (iterable, sharding por rank y worker, buffer de shuffle).
9. **Caché**: `save_packed_corpus`/`load_packed_corpus` con SHA-256; escritura atómica.
10. **Manifiesto de pipeline** (`build_pipeline_manifest`): une `code_sha`, hash de tokenizer, split, tokens, secuencias, hash del manifiesto de corpus y hash del contenido empaquetado.
11. **Registro append-only** (`DataRegistry`): añade versiones sin sobrescribir; rechaza nombres duplicados y manifiestos ya registrados; detecta manipulación posterior.

## 3. Configuración

```python
DataPipelineConfig(
    min_chars=16, max_chars=None,
    max_non_printable_ratio=0.1,
    max_repeated_char_run=200,
    min_unique_char_ratio=0.02,
    near_dup_shingle_size=5,
    near_dup_jaccard_threshold=0.9,
    max_near_dup_candidates=200,
    seed=42,
)
```

## 4. Uso

```python
from atomic_native.data_pipeline import (
    iter_jsonl_documents, deduplicate_documents, pack_documents,
    PackedTokenDataset, build_dataloader, build_pipeline_manifest, DataRegistry,
)
from atomic_native.tokenizer import ByteBPETokenizer

docs = list(iter_jsonl_documents("authorized.jsonl"))
kept, report = deduplicate_documents(docs)
tokenizer = ByteBPETokenizer.load("tokenizer.json")
packed = pack_documents(kept, tokenizer, 8192, separator_token_id=0,
                        source_manifest_hash=corpus_manifest_hash)
dataset = PackedTokenDataset(packed)
loader = build_dataloader(dataset, batch_size=8, num_workers=4, pin_memory=True)
manifest = build_pipeline_manifest(packed, split="train", code_sha=git_sha,
                                   source_manifest_hash=corpus_manifest_hash)
```

Training con streaming:

```python
from atomic_native.data_pipeline import StreamingPackedDataset
dataset = StreamingPackedDataset("authorized.jsonl", tokenizer, 8192,
                                 shuffle_buffer=10000, rank=rank, world_size=world_size)
```

## 5. Límites

- No se descarga ningún dataset; el operador aporta archivos locales autorizados.
- El tokenizer de producción (65.536) debe entrenarse sobre el corpus aprobado; un corpus pequeño no alcanza ese vocabulario.
- La deduplicación near-dup es heurística y acotada; para corpus masivos se recomienda MinHash/LSH externo verificable.
- El registro es local; para producción se debe respaldar junto con los checkpoints.
- Cualquier cambio de datos exige nueva versión de manifiesto; nunca se sobrescribe una versión histórica.
