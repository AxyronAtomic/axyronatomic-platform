# AXYRON ATOMIC — Autonomous Evolution Engine native engine

## Scope

This document describes the implemented native training and evaluation engine. It does not claim that a trained model, benchmark result, or release exists.

## Native-only invariants

1. All trainable matrix weights are initialized locally with `torch.manual_seed(config.seed)` and `nn.init.normal_`. LayerNorm scales start at one and biases at zero.
2. Model construction saves and restores the global PyTorch RNG state, so initialization is reproducible without perturbing unrelated sampling.
3. The tokenizer is a byte-level BPE learned only from the authorized training split.
4. No runtime module imports `transformers`, `safetensors`, `torch.hub`, `peft`, `vllm`, `timm`, or `from_pretrained` loaders.
5. Checkpoints record `initialization=random`, `base_weights=null`, `teacher_model=null`, `atomic_1_1_used=false`, and `pretrained_weights_used=false`. Resume rejects forbidden lineage and mismatched training configuration.
6. License, source, provenance, and permission reference are separate fields. The permission reference must use a recognized scheme (`record:`, `contract:`, `permission:`, `grant:`, `license-grant:`, `evidence:`, `https://`, `urn:`, `mailto:`, `doi:`). The code validates format and separation only; operators must retain the referenced evidence and assess legal sufficiency.

## Data path

`dataset_cli ingest` reads authorized JSONL, normalizes text, rejects missing/invalid metadata, deduplicates by exact SHA-256, assigns deterministic train/validation/test splits, verifies every record hash, and rejects cross-split ID or text contamination. `train_from_manifest` and `torch_cli` verify the manifest, learn the tokenizer from train only, pass only train/validation texts to training, and mark the run `corpus_verified=true`. The low-level public `train_native` API remains for controlled experiments and is always marked `corpus_verified=false`; callers cannot declare verified provenance through public arguments. Public checkpoint saving also cannot declare `corpus_verified=true`. The test split is reserved for evaluation.

## Training path

`torch_train.train_native` validates the corpus, checks hardware memory estimates, builds the tokenizer or accepts a prebuilt one, and trains with AdamW. It supports:

- linear or cosine learning-rate schedules with warmup;
- gradient accumulation;
- `fp32`, `bf16`, and CUDA `fp16` (with gradient scaling);
- deterministic seeds;
- gradient clipping and non-finite loss rejection;
- periodic and final checkpoints;
- interrupt checkpoints on `KeyboardInterrupt`;
- resume with model, optimizer, scheduler, RNG state, and GradScaler state restoration when applicable;
- config, tokenizer, corpus, digest, training configuration, and lineage verification.

## Evaluation path

`evaluate.evaluate_splits` reports loss and perplexity per split. `run_domain_suite` reports completion-only token cross-entropy (`metric: completion_token_cross_entropy`) for software engineering, defensive cybersecurity, and reasoning rows: the prompt provides context but prompt targets are excluded from loss. It validates prompt/completion length, context limits, and missing evaluable tokens. `write_evaluation_report` writes JSON, and `compare_checkpoints` flags loss regressions.

## Checkpoint trust model

The `.manifest.json` digest detects byte changes. It does not prove who created the file. `inspect_checkpoint` therefore reports `authenticity_verified=false` and states that no signing key is configured. Do not treat an integrity hash as a signature.

## Resource envelope

`resource_estimate.py` includes a historical/intermediate 10B preset; this is not the final model target. The final target is 250B parameters with a 125,000-token (125K) context window. Both are design targets, not current capabilities. The current experimental learned absolute position embeddings and attention implementation have not been validated at 125K. A scalable positional encoding, efficient attention, long-context training curriculum, and full-window evaluation are required in addition to distributed training. It reports parameter count, FP32 weights/gradients/AdamW state, mixed-precision overhead (without assuming persistent storage shrinks), activation proxy, checkpoint sizes, total estimate, and strategies. On CUDA, `torch_train.py` can compare the estimate plus safety margin against total and real free memory before model creation. `validate_hardware`/memory-fit checks reject insufficient free memory unless the documented override is used; the override does not change the estimate. Estimates and activation/memory checks are planning proxies, not measured peak memory.

## Verification

The native suite runs under the `native-torch` CI job with CPU PyTorch installed explicitly. It runs every `tests/model-native/test_*.py` file and a real two-step ingest → train → checkpoint → infer → evaluate smoke script. Missing PyTorch is a hard failure, not a skip.
