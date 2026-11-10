# Phase 11 — AXYRON ATOMIC 2 native model

## Intended model specialization

The target specialization is cybersecurity engineering, software engineering, and advanced reasoning. See [ATOMIC2_SPECIALIZATION.md](ATOMIC2_SPECIALIZATION.md) for the domain priorities, dataset requirements, and evaluation gates. These are intended capabilities, not claims about a trained model.

## Implemented engineering scaffold

- Native decoder-only Transformer in PyTorch with causal self-attention and next-token loss.
- Trainable matrix weights are initialized locally from a deterministic normal distribution; LayerNorm scales use ones and biases use zeros. No pretrained model import or teacher path.
- Deterministic byte-level BPE tokenizer trained from the authorized training split only.
- Corpus manifest with train/validation/test split, normalization, exact SHA-256 deduplication, per-document hashes, license, source, provenance, and explicit authorization metadata.
- Manifest and document hashes verified before PyTorch training; test split is not read by the training CLI.
- AdamW training loop, gradient clipping, validation loss, checkpoint save/resume, checkpoint digest verification, and strict native-lineage checks.
- Checkpoint lineage records `base_weights=null`, `teacher_model=null`, `atomic_1_1_used=false`, and `pretrained_weights_used=false`.

## Required gates before a real experiment

1. Build and review a legally authorized corpus manifest. Metadata fields do not independently prove that permission exists.
2. Complete CI and code review for the native training branch.
3. Run a small, explicitly approved dry-run on an available non-production compute environment.
4. Measure peak GPU memory, tokens/second, checkpoint size, recovery, train/validation loss, and held-out test metrics.
5. Use measurements to plan scale-up; do not assume that 10B parameters fit a T4 or any particular GPU.

## Limitations

- Defaults are a small experimental configuration, not a 10B or 250B model.
- No large-corpus training, GPU training, benchmark, or native model release has been performed or verified.
- The pure-Python trainer remains reference-only and is not the production trainer.
- Distributed training, mixed precision, gradient accumulation, efficient packed/streaming datasets, and production-grade evaluation remain future work.
- No training job is launched by CI. No paid GPU or external service is invoked.
