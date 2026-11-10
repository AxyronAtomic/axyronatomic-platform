# Phase 11 native engine — verification evidence

## What this evidence proves

It proves that the native engine code executes on CPU and that its tests pass. It does not prove that AXYRON ATOMIC 2 is trained, capable, benchmarked, or released.

## Local CPU verification

Environment: Python 3.12 with `torch 2.15.0+cpu` in an isolated virtual environment.

    PYTHONPATH=training/native python -m unittest discover -s tests/model-native -p 'test_*.py' -v

Result: 51 tests, 0 failures, 0 skips. PyTorch tests import `torch` at module scope; they fail rather than silently skip when PyTorch is absent.

Coverage includes:

- config bounds and forbidden identity markers;
- deterministic local initialization and global RNG preservation;
- causal masking, parameter-count/resource-estimate agreement, input validation, top-k/top-p sampling;
- authorized JSONL ingestion, split isolation, deduplication, and contamination rejection;
- scheduler, warmup, gradient accumulation, checkpointing, resume, interruption, digest tampering, and forbidden lineage;
- checkpoint loading, tokenizer mismatch rejection, context truncation, and deterministic generation;
- split/domain evaluation, report writing, and invalid-suite rejection;
- a source scan for pretrained loaders and foreign model imports;
- a 10B resource estimate that rejects a 16 GB device without explicit override.

## Real smoke pipeline

    PYTHONPATH=training/native python tests/model-native/smoke_native_pipeline.py

Observed output from the local run:

    {"authenticity_verified": false, "checkpoint": "checkpoint-last.pt", "generated_tokens": 4, "integrity_verified": true, "ok": true, "parameters": 11920, "report_written": "evaluation.json", "split_losses": {"test": 5.708625, "train": 5.683128, "validation": 5.631317}, "step": 2, "test_split_used_for_training": false}

The smoke run ingests authorized fixture JSONL, learns a tokenizer from the training split, trains two CPU steps, verifies the checkpoint digest, generates tokens, evaluates train/validation/test, runs a three-domain suite, and writes a JSON report. Losses are those of a randomly initialized model after two steps; they are not capability results.

## Repository regression checks

The native work does not change the TypeScript workspaces. Local checks passed:

- `npm run typecheck`
- `npm test` (exit 0; database-dependent integration tests are skipped locally without `TEST_DATABASE_URL`)
- `npm run build`

## CI

The `native-torch` job installs the CPU PyTorch wheel explicitly, verifies `import torch`, compiles the engine, runs every `tests/model-native/test_*.py` file, and executes the smoke pipeline. CI status for the branch is reported on the pull request. No GPU, paid service, VPS, production database, or infrastructure change is involved.

## Explicit non-claims

- No pretrained weights, adapters, teachers, distillation, external tokenizers, or ATOMIC 1.1 artifacts are used.
- No large training run, GPU training run, benchmark, or model release has been performed.
- Random initialization plus passing tests is not evidence of cybersecurity, software-engineering, or reasoning capability.
- A checkpoint SHA-256 digest proves byte integrity, not authorship or trust.
