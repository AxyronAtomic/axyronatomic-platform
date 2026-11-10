# AXYRON ATOMIC — Autonomous Evolution Engine

**Official model name:** `AXYRON ATOMIC — Autonomous Evolution Engine`  
**Hugging Face artifact repository ID (not the model name):** `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`

Native model training implementation.

This directory contains two distinct paths:

- The pure-Python reference model (`model.py`, `train.py`) is a contract test, not a useful language-model trainer.
- The optional PyTorch path (`torch_model.py`, `torch_train.py`) is the native decoder-only training engine.

Both paths are native-only. Trainable matrix weights are initialized locally from a deterministic normal distribution under the explicit `init=random` contract; no pretrained weights, adapters, teachers, distillation sources, external tokenizers, or ATOMIC 1.1 artifacts are loaded. A license label alone is not authorization.

## Model specialization

See [native model specialization](../../docs/model-native/ATOMIC2_SPECIALIZATION.md): cybersecurity engineering, software engineering, and advanced reasoning. These are target capabilities, not verified model skills.

## What is implemented

- Causal decoder-only Transformer with token and position embeddings, pre-LayerNorm blocks, GELU feed-forward layers, and next-token cross-entropy.
- Deterministic, reproducible local initialization that does not consume the global PyTorch RNG state.
- Byte-level BPE tokenizer learned from the authorized training split only.
- Authorized JSONL ingestion with separate license, source, provenance, and permission-reference fields, normalization, exact-hash deduplication, deterministic split assignment, and train/validation/test contamination checks.
- Protected manifest flow (`train_from_manifest` and `torch_cli`) that learns the tokenizer from train only, updates gradients from train only, uses validation for evaluation, and reserves test for final evaluation.
- AdamW training with warmup plus linear or cosine scheduling, gradient accumulation, gradient clipping, validation loss, and non-finite loss rejection.
- Optional autocast (`bf16` on CPU/CUDA, `fp16` on CUDA with a gradient scaler). Persistent parameters, gradients, and AdamW state remain FP32 in this implementation.
- Checkpoint save/resume with model, optimizer, scheduler, RNG state, GradScaler state when used, training configuration, tokenizer hash, corpus hash, config hash, and strict native-lineage checks.
- Checkpoint SHA-256 manifests and interruption checkpoints.
- Local inference with temperature, top-k, top-p, EOS, seed, and context truncation.
- Split evaluation plus a domain suite that computes completion-only token cross-entropy while using the prompt as context.
- Resource estimates for target configurations, including an explicit historical/intermediate 10B preset and hardware fit checks. Estimates are planning proxies, not measured peak memory.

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
      --authorization 'record:permission-record-reference'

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
      --out-dir ./out-axyron-atomic --vocab-size 2048 --context-length 512 \
      --layers 6 --width 256 --heads 8 --ff-width 1024 \
      --steps 1000 --batch-size 16 --grad-accum-steps 4 \
      --scheduler cosine --warmup-steps 100 --precision bf16

`train_from_manifest` and `torch_cli` are the protected official flow. They verify the manifest, reject split contamination, learn the byte-BPE tokenizer from the training split only, pass only train/validation texts to training, and record `corpus_verified=true`. The low-level `train_native` text API remains available for controlled experiments but cannot prove manifest provenance and cannot be marked corpus-verified by callers through public arguments; it records `corpus_verified=false`. Public checkpoint saving (`save_training_checkpoint`) likewise cannot declare `corpus_verified=true`. Resume with the same manifest and `--resume ./out-atomic2/checkpoint-last.pt`; tokenizer, corpus, config, training configuration, scaler state when applicable, and lineage mismatches are rejected.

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

Defaults are experimental, not a 10B or 250B model. The final target is 250B parameters with a 125,000-token (125K) context window; the existing 10B preset is an intermediate scaling benchmark only. The current experimental implementation does not yet prove 125K context support: long-context positional encoding, efficient attention, training curriculum, full-window retrieval/quality tests, and memory/throughput benchmarks remain required. Use `atomic_native.resource_estimate.estimate_decoder_resources` before selecting a target size. The estimate matches the current implementation: parameters, gradients, and AdamW moments remain FP32; autocast adds a conservative temporary cast-copy allowance but does not shrink persistent optimizer storage. On CUDA, the trainer can compare this estimate plus safety margin against total and real free memory before model creation; activations remain a planning proxy, not measured training peak memory. The historical 10B intermediate preset remains a planned configuration with a high FP32 AdamW lower bound, so a 16 GB T4 cannot full-train that configuration. Estimates and memory checks are not measured peak memory. The 250B target additionally requires a distributed architecture, sharded optimizer/parameters, interconnect strategy, checkpoint/recovery design, and multi-node measurements. Sharding, optimizer offload, and other strategies still need separate validated measurements. Scale only after measuring GPU memory, tokens/second, validation loss, held-out test generalization, and checkpoint recovery. CI does not launch GPU jobs.
