# Phase 11 native engine — verification evidence

## What this evidence proves

It proves that the corrected native engine code executes on CPU and that its tests pass. It does not prove that AXYRON ATOMIC — Autonomous Evolution Engine is trained, capable, benchmarked, or released.

## Corrective implementation evidence

### Domain evaluation

- `evaluate.completion_loss` computes `metric: completion_token_cross_entropy` on completion tokens only. Prompt tokens are context and excluded from loss.
- The function rejects prompts that exceed the model context limit, rejects completions that exceed the configured completion-token limit, rejects invalid contexts, and rejects samples with no evaluable completion tokens.
- Tests prove prompt tokens are not counted: a stub model assigns low loss to prompt targets and high loss to completion targets, and completion-only loss is greater than full-sequence loss. Tests also assert `prompt_tokens_included_in_loss=false`.

### Memory estimate and GPU pre-creation check

- `resource_estimate.py` matches the current implementation: parameters, gradients, and AdamW moments remain FP32; autocast does not shrink persistent storage.
- Estimates include FP32 weights, gradients, AdamW state, a mixed-precision temporary cast-copy allowance, activation proxy, inference checkpoint size, training checkpoint size, and safety margin.
- On CUDA, `torch_train.py` evaluates total and real free memory before model creation using `torch.cuda.mem_get_info`. Insufficient free memory rejects unless the documented override is used; the override does not change the estimate.
- Tests verify formulas for FP32 and mixed precision, insufficient/sufficient/override memory-fit cases, and that estimates remain unchanged by override. The 10B preset remains a planned configuration, not a measured training run. Activations and memory checks are planning proxies, not measured peak memory.

### GradScaler recovery

- Training checkpoints save `grad_scaler_state` when provided and restore it on resume when the checkpoint precision is FP16.
- Checkpoints also store training configuration, tokenizer hash, corpus hash, and native lineage. Resume rejects mismatched training configuration and rejects missing GradScaler state when required.
- CPU tests demonstrate serialization and restoration of an enabled `torch.amp.GradScaler('cpu')` state (scale and growth tracker), plus rejection of invalid recovery states. No CUDA FP16 training run was executed in this environment.

### Authorization and provenance

- Corpus records separate `license`, `source`, `provenance`, and `authorization`.
- Authorization must be a permission reference with a recognized scheme (`record:`, `contract:`, `permission:`, `grant:`, `license-grant:`, `evidence:`, `https://`, `urn:`, `mailto:`, `doi:`). Generic values, license labels, repeated metadata, and invalid references are rejected.
- The code validates format and separation only. Operators must retain the referenced permission or legal basis and assess legal sufficiency. No external corpus or unauthorized documents were added.

### Train/validation/test separation and corpus verification integrity

- `train_from_manifest` and `torch_cli` are the protected official flow: manifest verification, contamination checks, tokenizer learned from train only, train/validation only passed to training, and `corpus_verified=true` recorded only from an internal implementation path reached after that verification.
- The low-level public `train_native` API remains for controlled experiments but cannot accept or record caller-declared `corpus_verified`/internal verification arguments; it records `corpus_verified=false` and cannot prove manifest provenance. Public `save_training_checkpoint` cannot declare `corpus_verified=true`.
- No public module attribute exposes a verification token. This closes documented/public-API spoofing; it is not claimed as an absolute Python runtime security boundary.
- Tests cover tokenizer training on train only, official flow boundaries, low-level spoof rejection (including internal-argument attempts), public save spoof rejection, absence of public verification token, low-level unverified marking, training batches using the train split only, tampered-manifest rejection, and payload/manifest metadata consistency.

## Local verification

Environment: Python 3.12 with `torch 2.15.0+cpu` in an isolated virtual environment.

    PYTHONPATH=training/native python -m unittest discover -s tests/model-native -p 'test_*.py' -v

Result: 64 tests, 0 failures, 0 skips. PyTorch tests import `torch` at module scope; they fail rather than silently skip when PyTorch is absent.

### Smoke pipeline

    PYTHONPATH=training/native python tests/model-native/smoke_native_pipeline.py

Observed output:

    {"authenticity_verified": false, "checkpoint": "checkpoint-last.pt", "corpus_verified": true, "domain_metric": "completion_token_cross_entropy", "generated_tokens": 4, "integrity_verified": true, "ok": true, "parameters": 11920, "prompt_tokens_included_in_loss": false, "report_written": "evaluation.json", "split_losses": {"test": 5.708625, "train": 5.683128, "validation": 5.631317}, "step": 2, "test_split_used_for_training": false}

The smoke run uses the protected manifest flow, trains two CPU steps, verifies checkpoint integrity, generates tokens, evaluates train/validation/test, runs a three-domain completion-only suite, and writes a JSON report. Losses are from a randomly initialized model after two steps; they are not capability results.

### Repository regression checks

- `npm run typecheck` — pass (exit 0).
- `npm test` — pass (exit 0; database-dependent integration tests are skipped locally without `TEST_DATABASE_URL`).
- `npm run build` — pass (exit 0).

## CI

The `native-torch` job installs the CPU PyTorch wheel explicitly, verifies `import torch`, compiles the engine, runs every `tests/model-native/test_*.py` file, and executes the smoke pipeline. Latest integrity commit CI (push/PR): `native-torch` pass, `test` pass. No GPU, paid service, VPS, production database, or infrastructure change is involved.

## Explicit non-claims

- No pretrained weights, adapters, teachers, distillation, external tokenizers, or ATOMIC 1.1 artifacts are used.
- No large training run, GPU training run, benchmark, or model release has been performed.
- Random initialization plus passing tests is not evidence of cybersecurity, software-engineering, or reasoning capability.
- Resource estimates are planning proxies, not measured peak memory.
- A checkpoint SHA-256 digest proves byte integrity, not authorship or trust.
- CPU GradScaler serialization tests do not demonstrate a full CUDA FP16 training session.
- CUDA free-memory checks are pre-creation estimates/proxies when available, not measured training peak memory.
