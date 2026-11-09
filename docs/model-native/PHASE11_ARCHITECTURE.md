# Phase 11 — AXYRON ATOMIC 2 native model (scaffold)

## Scope implemented in this branch
Isolated paths only: `training/native/`, `packages/model-native/`, `tests/model-native/`, `docs/model-native/`.

## Guarantees
- Decoder-only Transformer reference config (`AtomicModelConfig`) with explicit `init=random_normal`.
- No pretrained weights loaded/imported; no ATOMIC 1.1 teacher/corpus/base dependency in code paths.
- Deterministic seed handling for random init and corpus split.
- Byte-level BPE tokenizer trained from provided authorized texts (no pretrained vocab).
- Corpus manifest pipeline: normalization, min-length filter, exact dedupe by SHA-256, license/provenance required, train/val/test split, manifest hash.
- Tiny reference training loop (pure Python) saves native checkpoint + manifest with lineage flags.
- Evaluation helpers: perplexity, checkpoint metric comparison/regression marker.
- Lineage manifest records `base_weights=null`, `teacher_model=null`, `atomic_1_1_used=false`, `pretrained_weights_used=false`.

## Limitations (honest)
- Reference implementation is pure Python and **not** a production-speed/large-scale trainer.
- No real large-corpus training executed; tests use tiny synthetic/authorized sample texts.
- No GPU training executed/validated here.
- For scale: use optional deps (`numpy/torch/tokenizers`) on authorized CPU/GPU (e.g. Colab) with checkpoint resume; keep lineage rules unchanged.
