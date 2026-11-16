# AxyronAtomic-v1.0-APEX-AEE

**Official model name:** `AxyronAtomic-v1.0-APEX-AEE`  
**Hugging Face artifact repository ID (not the model name):** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`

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
- Optional scalable architecture (`position_encoding=rope`, `norm_type=rmsnorm`, `mlp_type=swiglu`, GQA, tied embeddings) with linear/NTK/dynamic RoPE scaling and KV-cached generation. Defaults preserve v1 behavior.
- Exact scale presets from `smoke_test` to `250B` in `scaling.py`; `250B` is locked pending acceptance evidence.
- Real DDP and FSDP wrapping, full state/optimizer gathering, rank partitioning, tensor-parallel linear primitives, and a plan that explicitly marks TP integration and pipeline parallelism as not implemented. DeepSpeed config generation exists but trainer integration does not.
- Foundational data pipeline (`data_pipeline.py`): streaming JSONL, quality filters, exact/near deduplication, packing, map/iterable datasets, multi-worker loaders, append-only registry, and hash-bound pipeline manifests.
- Long-context harness (`long_context.py`): progressive probes 8K to 125K, KV-cache equivalence, and passkey harness. Capability is not claimed without a trained model.
- Health monitoring, OOM/wall-clock recovery checkpoints, profile pre-flight gates, OnlineGPU-only launch commands, and a pinned GPU Dockerfile (image not built or verified).

## Status boundary

The engine is implemented and automatically tested on CPU. A tiny fixture pipeline (ingest → checkpoint → infer → evaluate) runs in CPU tests; it is not a training run or evidence for the real model. No large-corpus training, GPU training, benchmark, or release has been performed. Randomly initialized weights do not possess the target capabilities.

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
      --jsonl /path/to/authorized.jsonl --out-dir ./corpus --seed 42 \
      --manifest-format compact

The compact format writes a text-free `manifest.json` with per-split paths,
SHA-256 digests, byte/record counts and provenance. `verify` processes JSONL
progressively and detects duplicates without retaining corpus text in memory.
`--manifest-format legacy` remains available for small audited fixtures.

Each row must contain `id`, `text`, `source`, `license`, `provenance`, and `authorization`. Verify and read split texts with:

    PYTHONPATH=training/native python -m atomic_native.dataset_cli verify --manifest ./corpus/manifest.json
    PYTHONPATH=training/native python -m atomic_native.dataset_cli texts --manifest ./corpus/manifest.json --split train

Only use a real permission record or other documented legal basis. Do not put private, confidential, personal, or unlicensed material in the corpus. Do not treat public availability as permission to train.

**Corpus baseline (expanded, 2026-11-15):** see [`docs/model-native/CORPUS_AMPLIACION_PREPARACION_2026-11-15.md`](../../docs/model-native/CORPUS_AMPLIACION_PREPARACION_2026-11-15.md) for approved sources, snapshots/hashes, staging JSONL, and the current `data/domain/approved/` manifest state (includes CISA KEV, GSM8K train, Python docs, Rust Book, Go docs, MITRE ATT&CK STIX v20.1 with recorded Terms-of-Use acceptance). GEMSK TEST remains evaluation-only and separate.

## Run a small experiment

    PYTHONPATH=training/native python -m atomic_native.torch_cli \
      --manifest /path/to/authorized-corpus-manifest.json \
      --out-dir ./out-axyron-atomic --vocab-size 2048 --context-length 512 \
      --layers 6 --width 256 --heads 8 --ff-width 1024 \
      --steps 1000 --batch-size 16 --grad-accum-steps 4 \
      --scheduler cosine --warmup-steps 100 --precision bf16

`train_from_manifest` and `torch_cli` are the protected official flow. With a compact manifest they verify it progressively, stream only the hash-verified train/validation JSONL files, require a prebuilt tokenizer (`--tokenizer`) and record `corpus_verified=true`. With a legacy manifest they learn the tokenizer from the training split only. The test split is never passed to training. The low-level `train_native` text API remains available for controlled experiments but cannot prove manifest provenance and cannot be marked corpus-verified by callers through public arguments; it records `corpus_verified=false`. Public checkpoint saving (`save_training_checkpoint`) likewise cannot declare `corpus_verified=true`. Resume with the same manifest and `--resume ./out-atomic2/checkpoint-last.pt`; tokenizer, corpus, config, training configuration, scaler state when applicable, and lineage mismatches are rejected.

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

## Profile-driven training and pre-flight

The recommended GPU entry point is `atomic_native.train_cli`, which binds an exact scale preset to hyperparameters and refuses to start when preconditions fail.

    PYTHONPATH=training/native python3 -m atomic_native.train_cli \
      --profile 7B --strategy fsdp --device cuda \
      --manifest /mnt/vol/corpus.json \
      --tokenizer /mnt/vol/tokenizer.json \
      --out-dir /mnt/vol/run-7b --preflight

Use `torchrun --nproc_per_node=<N> --standalone -m atomic_native.train_cli ...` for multi-GPU. `--dry-run` prints the full launch plan without executing; it is the only mode allowed for the locked `250B` preset. `DDP` and `FSDP` are implemented; `--strategy zero` is rejected because the trainer does not integrate DeepSpeed. FSDP resume is rejected and reported as not verified.

Run the full CPU verification with:

    mods=$(ls tests/model-native/test_*.py | sed 's#/#.#g; s#\.py$##' | tr '\n' ' ')
    PYTHONPATH=training/native python3 -m unittest $mods

Generate reproducible CPU evidence with:

    PYTHONPATH=training/native python3 -m atomic_native.evidence --out /tmp/evidence.json

## Resource planning

Defaults are experimental, not a 10B or 250B model. The final target is 250B parameters with a 125,000-token (125K) context window. RoPE scaling, RMSNorm, SwiGLU, GQA, KV cache and a progressive context harness are now implemented, but 125K execution, retrieval quality, memory and throughput on GPU remain unverified. Use `atomic_native.scaling.estimate_preset_resources` for planning: parameters, gradients, and AdamW moments remain FP32; autocast adds a conservative temporary cast-copy allowance but does not shrink persistent optimizer storage. Activation estimates materialize attention and are conservative upper bounds, not measured peaks. On CUDA, the trainer compares the estimate plus safety margin against total and real free memory before model creation. The 250B preset is locked until multi-node FSDP/TP/PP execution, distributed recovery, measured memory/throughput, 125K validation, an audited production corpus/tokenizer and an approved budget exist. Scale only after measuring GPU memory, tokens/second, validation loss, held-out test generalization and checkpoint recovery. CI does not launch GPU jobs.

## First training V1 — explicit runner

`configs/training_axyron_first_training_v1.json` is the small **synthetic
fixture** used by `atomic_native.first_training`; it is not the production
launcher. The real first-training plan is
`configs/training_axyron_first_real_training_v1.json` and runs through
`python -m atomic_native.train_cli --profile first_training_moe`, subject to the
execution authorization, date (on or after 2026-12-01), budget, source-registry
and hardware gates. The fixture is initialized from random weights, uses the
native MoE decoder and the repository's compact corpus flow. The tokenizer is
learned only from the train split; validation is used during training and test
is evaluated only after training. The learned vocabulary may be smaller than the
requested maximum, so the fixture runner binds the model vocabulary to the
actual tokenizer size and records both values. Production paths require the
supplied tokenizer vocabulary to match the model exactly and fail closed.

Preview the plan without writing files or starting training:

    PYTHONPATH=training/native python -m atomic_native.first_training

Execute the experimental run on CPU explicitly:

    PYTHONPATH=training/native python -m atomic_native.first_training --execute --device cpu

Use CUDA only when an already-available device is free or separately approved:

    PYTHONPATH=training/native python -m atomic_native.first_training --execute --device cuda --confirm-free-gpu

The runner never provisions a GPU, contacts a provider, incurs a charge, deploys,
or publishes weights. It refuses to overwrite a non-empty output directory.
Artifacts are written under `runs/axyron_first_training_v1` by default:
compact train/validation/test files, tokenizer, run configuration, checkpoints,
and `first_training_report.json`. This fixture is not production data and the
result is not evidence of 250B/125K readiness or demonstrated specialization.
