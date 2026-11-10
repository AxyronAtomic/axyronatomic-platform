# AXYRON ATOMIC 2 — Native model training

This directory contains two distinct paths:

- The pure-Python reference model (`model.py`, `train.py`) is a contract test, not a useful language-model trainer.
- The optional PyTorch path (`torch_model.py`, `torch_train.py`) is the native decoder-only training engine.

Both paths are native-only. Trainable matrix weights are initialized locally from a deterministic normal distribution; no pretrained weights, adapters, teachers, distillation sources, external tokenizers, or ATOMIC 1.1 artifacts are loaded. A license label alone is not authorization.

## Model specialization

See [ATOMIC 2 specialization](../../docs/model-native/ATOMIC2_SPECIALIZATION.md): cybersecurity engineering, software engineering, and advanced reasoning. These are target capabilities, not verified model skills.

## What is implemented

- Causal decoder-only Transformer with token and position embeddings, pre-LayerNorm blocks, GELU feed-forward layers, and next-token cross-entropy.
- Deterministic, reproducible local initialization that does not consume the global PyTorch RNG state.
- Byte-level BPE tokenizer learned from the authorized training split only.
- Authorized JSONL ingestion with source, license, provenance, explicit authorization, normalization, exact-hash deduplication, deterministic split assignment, and train/validation/test contamination checks.
- AdamW training with warmup plus linear or cosine scheduling, gradient accumulation, gradient clipping, validation loss, and non-finite loss rejection.
- Optional mixed precision: `bf16` on CPU/CUDA, `fp16` on CUDA with a gradient scaler.
- Checkpoint save/resume with model, optimizer, scheduler, RNG state, tokenizer hash, corpus hash, config hash, and strict native-lineage checks.
- Checkpoint SHA-256 manifests and interruption checkpoints.
- Local inference with temperature, top-k, top-p, EOS, seed, and context truncation.
- Split evaluation plus a domain evaluation suite and JSON report writer.
- Resource estimates for target configurations, including an explicit 10B preset and hardware fit checks.

## Status boundary

The engine is implemented and automatically tested on CPU. A two-step ingest → train → checkpoint → infer → evaluate smoke pipeline runs in CI. No large-corpus training, GPU training, benchmark, or release has been performed. Randomly initialized weights do not possess the target capabilities.

## Install optional dependencies

    python -m pip install -r training/native/requirements-optional.txt

CI installs the CPU PyTorch wheel explicitly and fails if PyTorch is missing. Native tests do not silently skip when PyTorch is absent.

## Authorized corpus ingestion

The manifest CLI creates a corpus manifest from a text file with explicit metadata. Example values below are test placeholders, not authorization:

    PYTHONPATH=training/native python -m atomic_native.cli manifest \
      --text-file /path/to/approved-documents.txt \
      --out ./authorized-corpus-manifest.json \
      --license 'documented-license' \
      --provenance 'source-record-or-uri' \
      --authorization 'permission-record-reference'

For per-document JSONL ingestion with isolated splits:

    PYTHONPATH=training/native python -m atomic_native.dataset_cli ingest \
      --jsonl /path/to/authorized.jsonl --out-dir ./corpus --seed 42

Each row must contain `id`, `text`, `source`, `license`, `provenance`, and `authorization`. Verify and read split texts with:

    PYTHONPATH=training/native python -m atomic_native.dataset_cli verify --manifest ./corpus/manifest.json
    PYTHONPATH=training/native python -m atomic_native.dataset_cli texts --manifest ./corpus/manifest.json --split train

Only use a real permission record or other documented legal basis. Do not put private, confidential, personal, or unlicensed material in the corpus. Do not treat public availability as permission to train.

## Run a small experiment

    PYTHONPATH=training/native python -m atomic_native.torch_cli \
      --manifest /path/to/authorized-corpus-manifest.json \
      --out-dir ./out-atomic2 --vocab-size 2048 --context-length 512 \
      --layers 6 --width 256 --heads 8 --ff-width 1024 \
      --steps 1000 --batch-size 16 --grad-accum-steps 4 \
      --scheduler cosine --warmup-steps 100 --precision bf16

The CLI learns a byte-BPE tokenizer from the training split, saves it, and reads only the train and validation splits. Resume with the same manifest and `--resume ./out-atomic2/checkpoint-last.pt`; tokenizer, corpus, config, and lineage mismatches are rejected.

## Inference and evaluation

    PYTHONPATH=training/native python -m atomic_native.infer_cli \
      --checkpoint ./out-atomic2/checkpoint-last.pt \
      --tokenizer ./out-atomic2/tokenizer.json \
      --prompt 'Write a defensive input validation checklist:' \
      --max-new-tokens 128 --temperature 0.8 --top-k 40 --top-p 0.95 --seed 7

    PYTHONPATH=training/native python -m atomic_native.eval_cli \
      --checkpoint ./out-atomic2/checkpoint-last.pt \
      --tokenizer ./out-atomic2/tokenizer.json \
      --manifest /path/to/authorized-corpus-manifest.json \
      --suite /path/to/eval-suite.jsonl \
      --out ./out-atomic2/evaluation.json

The optional evaluation suite is JSONL with `id`, `domain` (`software_engineering`, `cybersecurity_defensive`, or `reasoning`), `prompt`, and `completion`. Scores are descriptive measurements, not proof of specialization.

A checkpoint hash proves byte integrity, not authorship. The checkpoint inspector reports `authenticity_verified=false` because no signing key is configured.

## Resource planning

Defaults are experimental, not a 10B or 250B model. Use `atomic_native.resource_estimate.estimate_decoder_resources` before selecting a target size. The 10B preset reports an FP32 AdamW lower bound above 100 GiB before activations, so a 16 GB T4 cannot full-train that configuration. Mixed precision, sharding, optimizer offload, and other strategies still need separate validated measurements. Scale only after measuring GPU memory, tokens/second, validation loss, held-out test generalization, and checkpoint recovery. CI does not launch GPU jobs.
