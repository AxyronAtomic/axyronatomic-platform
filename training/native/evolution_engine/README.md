# AXYRON ATOMIC — Autonomous Evolution Engine

Canonical identity and controlled architecture-growth entry points for the native model-training project.

- Evolution system: `AXYRON ATOMIC — Autonomous Evolution Engine`
- Exact model ID: `AxyronAtomic/AXYRON-ATOMIC-2`
- Hugging Face: https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-2
- Architecture and safety contract: [docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md](../../../docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md)

Implemented native growth APIs:

- `atomic_native.growth.grow_native_model`: extend context and/or depth while preserving existing tensors and the previous-context function at initialization.
- `atomic_native.growth.save_growth_checkpoint`: verify a parent checkpoint and lineage, preserve parent weights, write a separate resumable child checkpoint, record the parent digest and growth manifest, and reset optimizer/scheduler state for a new stage.

The parent checkpoint is never overwritten. The next explicit training stage can resume from the child checkpoint through the existing `train_native(..., resume=...)` flow.

This package does not yet implement the autonomous orchestrator, experiment search, checkpoint promotion, or unattended publishing. No GPU training is started by these APIs.
