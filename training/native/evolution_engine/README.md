# AXYRON ATOMIC — Autonomous Evolution Engine

**Official model name:** `AXYRON ATOMIC — Autonomous Evolution Engine`  
**Hugging Face artifact repository ID:** `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`

## Controlled engine status

The native AEE is still under construction. Its components are local, approval-gated primitives; they do not constitute a fully autonomous or production-ready system.

- Core orchestration has a deterministic work-queue planner and contract-backed API core.
- Memory, research and learning have local, provenance-bound, approval-gated implementations.
- Optimization has a local constrained campaign planner and cost-aware ranking; it does not execute a search.
- PostgreSQL and SQLite both implement the AEE persistence contract.
- Dataset candidate manifests now bind an approved Learning proposal to source IDs, revisions, rights states and evidence hashes. Their SHA-256 digest is immutable; candidate approval revalidates every source and requires a separate operator approval.
- Dataset candidates are **provenance manifests only**. They do not copy text, create a training corpus, export examples, launch training or modify weights.
- Experiment, validation/evaluation, evolution and recovery controls remain local and approval-gated.
- Training is a separate native PyTorch pipeline initialized with random weights and its own tokenizer; no pretrained base, teacher, distillation source or ATOMIC 1.1 artifact is used.

## Dataset candidate lifecycle

1. An operator-approved Learning proposal is the only accepted input.
2. The registry snapshots memory/research source IDs, revisions, provenance and rights metadata.
3. It creates a deterministic manifest and SHA-256 candidate identity in pending state.
4. A separate operator decision approves, rejects or later revokes the candidate.
5. Approval rechecks proposal revision, source approval/expiry, research rights and manifest integrity. Any mismatch fails closed.

The registry is a local SQLite component, not a distributed production service. A future explicit export stage must independently define dataset schema, transformations, redaction, license policy, train/validation/test splitting and evidence; candidate approval alone must never authorize training.

See [the ten-engine implementation audit](../../../docs/model-native/AXYRON_AEE_IMPLEMENTATION_AUDIT.md) and [native training README](../README.md).
