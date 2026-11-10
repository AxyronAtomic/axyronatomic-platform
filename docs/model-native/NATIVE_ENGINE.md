# AXYRON ATOMIC 2 native engine

## Scope

This document describes the implemented native training and evaluation engine. It does not claim that a trained model, benchmark result, or release exists.

## Native-only invariants

1. All trainable matrix weights are initialized locally with `torch.manual_seed(config.seed)` and `nn.init.normal_`. LayerNorm scales start at one and biases at zero.
2. Model construction saves and restores the global PyTorch RNG state, so initialization is reproducible without perturbing unrelated sampling.
3. The tokenizer is a byte-level BPE learned only from the authorized training split.
4. No runtime module imports `transformers`, `safetensors`, `torch.hub`, `peft`, `vllm`, `timm`, or `from_pretrained` loaders.
5. Checkpoints record `initialization=random_normal`, `base_weights=null`, `teacher_model=null`, `atomic_1_1_used=false`, and `pretrained_weights_used=false`. Resume rejects forbidden lineage.
6. A license label is not authorization. Corpus ingestion requires a separate authorization record and rejects values that merely repeat a license identifier.

## Data path

`dataset_cli ingest` reads authorized JSONL, normalizes text, rejects missing metadata, deduplicates by exact SHA-256, assigns deterministic train/validation/test splits, verifies every record hash, and rejects cross-split ID or text contamination. Training loads only `train` and `validation`; the test split is reserved for evaluation.

## Training path

`torch_train.train_native` validates the corpus, checks hardware memory estimates, builds the tokenizer or accepts a prebuilt one, and trains with AdamW. It supports:

- linear or cosine learning-rate schedules with warmup;
- gradient accumulation;
- `fp32`, `bf16`, and CUDA `fp16` (with gradient scaling);
- deterministic seeds;
- gradient clipping and non-finite loss rejection;
- periodic and final checkpoints;
- interrupt checkpoints on `KeyboardInterrupt`;
- resume with model, optimizer, scheduler, and RNG state restoration;
- config, tokenizer, corpus, digest, and lineage verification.

## Evaluation path

`evaluate.evaluate_splits` reports loss and perplexity per split. `run_domain_suite` reports completion perplexity for software engineering, defensive cybersecurity, and reasoning rows, with an explicit disclaimer that random or undertrained weights do not demonstrate specialization. `write_evaluation_report` writes JSON, and `compare_checkpoints` flags loss regressions.

## Checkpoint trust model

The `.manifest.json` digest detects byte changes. It does not prove who created the file. `inspect_checkpoint` therefore reports `authenticity_verified=false` and states that no signing key is configured. Do not treat an integrity hash as a signature.

## Resource envelope

`resource_estimate.py` includes a 10B preset. It reports parameter count, FP16/BF16 weight size, FP32 AdamW training floor, checkpoint sizes, total estimate, and strategies. `validate_hardware` rejects a 16 GB device for the 10B preset unless the caller explicitly overrides with a documented reason.

## Verification

The native suite runs under the `native-torch` CI job with CPU PyTorch installed explicitly. It runs every `tests/model-native/test_*.py` file and a real two-step ingest → train → checkpoint → infer → evaluate smoke script. Missing PyTorch is a hard failure, not a skip.
