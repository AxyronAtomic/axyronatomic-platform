> **OWNER CORRECTION — 2026-11-18:** GPU.ai is the sole approved GPU provider. There is no fixed cumulative USD 25 GPU spending cap; spending is authorized up to the funds actually available. Training, formal evaluation and publication remain separate approvals. Canonical Hugging Face repository: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` (private). Follow [GPU.ai preparation runbook](./AXYRON_GPUAI_PREP_AND_LAUNCH_RUNBOOK.md); previous OnlineGPU/T4/Colab plans are historical only.

# AxyronAtomic-v1.0-APEX-AEE

**Official model name:** **AxyronAtomic-v1.0-APEX-AEE**  
**Hugging Face artifact repository ID:** [`AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE)  
**Platform repository:** `AxyronAtomic/axyronatomic-platform`  
**Model repository:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`

## Official scale targets

- **Model size:** 250B parameters.
- **Context window:** 125,000 tokens (125K).
- These are final design targets, not claims about an existing trained model. The current experimental implementation does not yet validate 125K context. Long-context architecture, positional encoding, efficient attention, training curriculum, full-window retrieval/quality tests, and multi-GPU distributed training must be implemented and measured before claiming support.

## Purpose

**AxyronAtomic-v1.0-APEX-AEE** is the official name of the native language model. The autonomous evolution engine is the separate software system being developed to manage experiments around that model. The model name must not be confused with a claim that the orchestration software is already autonomous or complete.

The separate evolution system is intended to plan reproducible experiments, enforce lineage and data boundaries, measure resources, evaluate results, preserve verified checkpoints, compare candidate generations, and prepare releases only when explicit gates pass. These capabilities must be implemented and verified individually; a successful process exit alone is not evidence of model quality.

## System identity

- Official model name: **`AxyronAtomic-v1.0-APEX-AEE`**
- Hugging Face artifact repository ID (not the display name): **`AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`**
- Training implementation: native PyTorch engine under `training/native/`
- GPU.ai es el único proveedor GPU autorizado; las rutas T4/Colab y los planes anteriores de OnlineGPU son históricos y no son rutas de ejecución.

The model name and Hugging Face repository ID are separate values. Always use the exact official model name in user-facing labels. The Hugging Face repository ID is case-sensitive; do not silently replace it with `Korzadi/AXYRON-ATOMIC-2` or another namespace.

## Logical components

| Component | Responsibility | Required evidence |
|---|---|---|
| Evolution Orchestrator | Coordinates one bounded evolution cycle and its state transitions | Immutable cycle record and decision log |
| Experiment Manager | Creates reproducible experiment IDs and freezes configurations | Config hash, parent experiment, seed |
| Training Controller | Invokes the approved native training entry point | Training logs, exit status, checkpoint manifest |
| Evaluation Engine | Runs train/validation reporting and isolated final test evaluation | Split-specific metrics and suite version |
| Architecture Planner | Proposes model dimensions and training configurations | Proposal plus resource estimate |
| Resource Manager | Enforces GPU type, VRAM headroom, time and budget limits | Pre/post snapshots and measured peaks |
| Checkpoint Manager | Tracks candidate, champion and rollback checkpoints | SHA-256, manifest and lineage |
| Lineage & Evidence Manager | Verifies corpus, tokenizer, code, configuration and checkpoint provenance | Signed/hashed evidence bundle |
| Release Manager | Prepares immutable model snapshots for explicit release approval | Release report and destination revision |

These are logical boundaries. They do not imply that all components are implemented or autonomous today.

## Artifact locations and Hugging Face release order

The source repository and the model repository are separate by design:

- GitHub `AxyronAtomic/axyronatomic-platform`: native architecture and model code, training/evaluation engine, tokenizer implementation, tests, notebooks, reproducible configurations, CI and release tooling.
- Hugging Face organization `AxyronAtomic`, exact model ID `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`: final approved model weights and their config, tokenizer artifacts, generation settings, model card, lineage/provenance and evaluation bundle.
- GPU.ai with persistent provider volume: only after live verification of provider capabilities, available funds and separate execution approvals.

Large model weights and training checkpoints do not belong in the platform Git repository. The Hugging Face repository is the canonical destination for released model artifacts, not a replacement for the GitHub source repository.

**Release order:** complete and audit the native model and evolution/training system first; freeze a reviewed source commit; then perform the separately authorized training and evaluation campaign; verify the final checkpoint and evidence; package the complete release; and only then request approval to publish under `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

The release gate defaults to false for architecture completion, training/evaluation completion and operator release approval. Enabling the publisher alone cannot bypass these conditions. Intermediate probes or unfinished model checkpoints must not be uploaded as the final model. See [MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md](./MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md) for the full artifact contract and checklist.

## Native architecture growth — first implementation

The native engine now includes `atomic_native.growth.grow_native_model`.

- Context extension enlarges the learned position table while copying every existing position vector unchanged.
- Depth expansion appends native Transformer blocks while preserving all existing blocks. New blocks start with zero residual output projections, preserving the previous-context function at initialization within floating-point tolerance.
- Context and depth may be increased together.
- The returned manifest records parent/child config hashes, parameter counts, changed dimensions and the required optimizer action.

Limits: this first implementation does not widen `d_model`, change attention heads, expand vocabulary, or replace the tokenizer. It does not migrate optimizer/scheduler state; recreate both before resuming training. New positions and layers still require actual training and evaluation. No GPU run is performed by this code.

```python
from atomic_native.growth import grow_native_model

grown_model, growth_manifest = grow_native_model(
    model, new_context_length=512, new_n_layers=4
)
# Recreate optimizer and scheduler before the next training stage.
```

### Growth checkpoint handoff

`atomic_native.growth.save_growth_checkpoint(parent_path, child_path, grown_model, growth_manifest)` adds a verified checkpoint handoff:

- Verifies the parent's checkpoint digest, native lineage, and configuration hash.
- Confirms every parent tensor is preserved in the grown model (the position table may only append rows).
- Writes a new standard resumable checkpoint and atomically reserves both output paths so neither an existing checkpoint nor its manifest can be overwritten.
- Carries forward tokenizer/corpus hashes and the parent training step.
- Records the parent checkpoint digest and growth manifest in the child checkpoint.
- Creates a fresh AdamW optimizer with empty moment state; scheduler state is deliberately reset. The next `train_native(..., resume=child_path)` stage reconstructs its scheduler for the new stage.

The parent checkpoint remains untouched. A checkpoint's integrity hash is not a cryptographic identity signature. This handoff does not launch training or claim the expanded model has learned longer context.

## Implemented experiment lifecycle contract

The initial deterministic experiment contract is implemented in `training/native/evolution_engine/experiment.py`.

- `ExperimentSpec` freezes a JSON-compatible configuration and validates the full source commit, seed, corpus hash, tokenizer hash and optional parent-checkpoint hash.
- The experiment ID is a deterministic SHA-256 over the canonical model identity, source revision, frozen configuration, seed and data/checkpoint lineage.
- The only permitted training split is `train`; candidate selection is restricted to `validation`. The final `test` split is intentionally excluded from the experiment's training and selection contract.
- `ExperimentRecord` is immutable and carries a revision counter and append-only decision-log tuple.
- `transition_experiment` enforces the lifecycle state machine. Entering `running` requires a separate explicit operator execution grant; approval alone cannot start compute.
- Terminal states cannot be reopened through this transition API.
- Marking training as completed, an experiment as evaluated, or a candidate as promoted requires a SHA-256 evidence reference. The contract records those references but does not itself verify the contents of external reports or decide whether their metrics pass policy.

**Scope limitation:** the experiment contract and local SQLite registry are implemented. The registry persists metadata and append-only state history, but does not schedule experiments or launch training. Candidate comparison and champion tracking are implemented as separate local SQLite/policy components described below; they do not verify checkpoint bytes or launch rollback.

## Implemented validation comparison and champion registry

`training/native/evolution_engine/evaluation.py` accepts immutable validation-only reports, binds each report digest to its experiment and checkpoint identities, and compares candidates under a versioned policy. The policy fixes the evaluation suite, primary metric, metric direction, minimum improvement, regression tolerance, and required metrics. Test-split reports, non-finite metrics, suite mismatches, and missing required metrics fail closed.

`training/native/evolution_engine/champion.py` persists the current champion pointer and append-only promotion history. Promotion requires a passing comparison, exact candidate/report/checkpoint digest matches, a current expected revision, a reason, and a separate explicit operator approval. The previous champion identity remains in the event history.

These components store metadata and evidence hashes only. They do not inspect checkpoint files, authenticate report producers, prove that metrics were honestly measured, automatically restore a prior checkpoint, or change the experiment lifecycle record. A caller must independently verify evidence before invoking promotion. The SQLite registries are local single-database components, not distributed or production high-availability services.

## Controlled evolution cycle

1. Read the latest complete experiment record.
2. Verify code, corpus, tokenizer, configuration and checkpoint lineage.
3. Compare candidate metrics against the current champion using the same evaluation suite.
4. Generate a bounded proposal using training and validation evidence only.
5. Estimate resource requirements and reject proposals outside configured limits.
6. Require an operator-approved execution grant before starting a new GPU run.
7. Execute the approved experiment and persist resumable state.
8. Run validation and the approved evaluation suites.
9. Use the test split only for final, isolated evaluation; never use test results to tune or select a candidate.
10. Promote a candidate only if all integrity, lineage, quality and regression gates pass.
11. Keep the previous champion available for rollback.
12. Prepare a release candidate; publication remains a separate, explicitly authorized action.

## Promotion policy

A candidate must not replace the champion solely because it has more parameters, lower training loss, or a successful process exit. Promotion requires:

- finite and complete training/validation metrics;
- no test-set contamination;
- matching authorized corpus and tokenizer lineage;
- verified checkpoint digest and native initialization lineage;
- reproducible configuration and source commit references;
- passing domain evaluation with a fixed, versioned suite;
- no unacceptable regression against the champion;
- measured resource usage within the approved budget;
- a complete evidence bundle.

Thresholds must be versioned in policy configuration. Missing metrics are **unknown**, not passing. A failed or incomplete gate means no promotion.

## Autonomy and hard safety boundaries

The initial implementation is **manual and approval-gated**. Future automation may analyze results and prepare proposals, but it must not:

- start paid GPU jobs or incur costs without explicit authorization;
- use the test split for training, tuning, or candidate selection;
- load external pretrained weights, adapters, teachers, distillation outputs, or ATOMIC 1.1 assets;
- change the model's native-lineage or data authorization rules;
- overwrite a checkpoint or published model revision;
- promote a candidate without passing the promotion policy;
- publish to Hugging Face without a separate explicit release authorization;
- merge pull requests, deploy services, or modify the VPS;
- access or print secrets.

No autonomous self-modification of the safety policy is permitted. Policy changes require reviewed source changes and tests.

## Current implementation status

This document establishes the target architecture and policy boundaries. It does **not** claim that the orchestrator, experiment scheduler, champion registry, automatic architecture search, or unattended evolution loop is implemented.

The experiment lifecycle, local persistent experiment registry, validation comparison policy, and local champion metadata registry now have implementations and CI coverage. The full orchestrator, resource-aware search, automatic checkpoint verification/rollback and unattended evolution loop remain unimplemented.

The existing native trainer and prior T4/Colab flow are separate historical components. The GPU.ai preparation runbook is not a training authorization; no training run, GPU execution, checkpoint promotion, or Hugging Face publication is implied by this architecture document.

## Hardware reality

The GPU.ai workflow requires live provider, hardware, billing and available-funds verification before any allocation. It does not establish that any target model scale is viable. The largest viable configuration must be determined through measured, reproducible runs. Different architecture sizes remain independent random-initialized experiments unless a tested weight-growth method is implemented.

## Future implementation sequence

1. Canonical identity and architecture contract.
2. Typed experiment and evidence schemas.
3. Deterministic experiment registry and state machine.
4. Evaluation comparison and regression policy.
5. Champion/rollback checkpoint registry.
6. Resource-aware proposal engine.
7. Approval-gated orchestration.
8. Release preparation and immutable publication workflow.
9. Only after extensive validation: optional unattended operation within explicit resource and approval limits.
