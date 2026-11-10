# AXYRON ATOMIC — Autonomous Evolution Engine

Official model name: **AXYRON ATOMIC — Autonomous Evolution Engine**. This package defines canonical identity and controlled architecture-growth entry points.

- Official model name: `AXYRON ATOMIC — Autonomous Evolution Engine`
- Hugging Face artifact repository ID (not the model name): `AxyronAtomic/AXYRON-ATOMIC-2`
- Hugging Face: https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-2
- Architecture and safety contract: [docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md](../../../docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md)

Implemented native growth APIs:

- `atomic_native.growth.grow_native_model`: extend context and/or depth while preserving existing tensors and the previous-context function at initialization.
- `atomic_native.growth.save_growth_checkpoint`: verify a parent checkpoint and lineage, preserve parent weights, write a separate resumable child checkpoint, record the parent digest and growth manifest, and reset optimizer/scheduler state for a new stage.

The parent checkpoint is never overwritten. The next explicit training stage can resume from the child checkpoint through the existing `train_native(..., resume=...)` flow.

This package does not yet implement the autonomous orchestrator, experiment search, checkpoint promotion, or unattended publishing. No GPU training is started by these APIs.

## Model artifact destination

The source and training system stay in GitHub. Final approved model weights and release artifacts belong in the Hugging Face organization `AxyronAtomic`, repository `AxyronAtomic/AXYRON-ATOMIC-2`. Do not publish intermediate checkpoints: architecture completion, the approved training/evaluation campaign, evidence verification and explicit operator release approval are all required first.

See [the artifact and Hugging Face release policy](../../../docs/model-native/MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md).


## Experiment lifecycle contract

`experiment.py` provides deterministic experiment IDs, deeply immutable specifications, strict train/validation split boundaries, immutable lifecycle records, and approval-gated state transitions. It is deliberately a pure contract layer: no persistence, job scheduling, training launch, metric collection, champion promotion, or publication is implemented by this module.
