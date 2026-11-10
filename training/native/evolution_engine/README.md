# AXYRON ATOMIC — Autonomous Evolution Engine

Canonical identity and controlled architecture-growth entry points for the native model-training project.

- Evolution system: `AXYRON ATOMIC — Autonomous Evolution Engine`
- Exact model ID: `AxyronAtomic/AXYRON-ATOMIC-2`
- Hugging Face: https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-2
- Architecture and safety contract: [docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md](../../../docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md)

The first implemented evolution primitive is `atomic_native.growth.grow_native_model`. It supports context extension and depth expansion while preserving existing tensors and the previous-context function at initialization. It returns a growth manifest and explicitly requires optimizer/scheduler recreation.

This package does not yet implement the autonomous orchestrator, experiment search, checkpoint promotion, or unattended publishing.
