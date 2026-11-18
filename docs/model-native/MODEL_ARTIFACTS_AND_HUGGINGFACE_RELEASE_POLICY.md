# AxyronAtomic-v1.0-APEX-AEE

## Official model name and artifact repository

**Official model name (display name):** `AxyronAtomic-v1.0-APEX-AEE`  
**Hugging Face organization:** `AxyronAtomic`  
**Hugging Face artifact repository ID (technical destination, not the model's display name):** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`

**Hugging Face organization:** `AxyronAtomic`  
**Exact model repository ID:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`  
**Target model URL:** https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE  
**Private native model source repository:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`  
**Platform repository:** `AxyronAtomic/axyronatomic-platform`

## 1. GitHub and Hugging Face have different jobs

The model is **not supposed to live as large model-weight files in the Git source repository**.

| Destination | What belongs there |
|---|---|
| GitHub `AxyronAtomic/Axyronatomic-v1.0-APEX-AEE` (private) | Native model source code, architecture, tokenizer implementation, approved corpus tooling, training/evaluation engine, tests, reproducible configs, release tooling, documentation and model-specific CI |
| GitHub `AxyronAtomic/axyronatomic-platform` | Product orchestration, 30-worker AEE layer, ten specialized engines, application/API services, billing, GPU Bridge control plane and the platform-side model adapter |
| Hugging Face organization `AxyronAtomic` → `AxyronAtomic-v1.0-APEX-AEE` | Released model artifacts: trained weights/checkpoints selected for release, model config, tokenizer files, generation config, model card, provenance/lineage manifests and approved evaluation reports |
| GPU.ai GPU instance + persistent volume during an independently authorized experiment | Temporary/manual training execution, datasets permitted by the project, logs, intermediate checkpoints and recovery state; verified release candidates are packaged for Hugging Face after gates pass |

The private native-model GitHub repository is the source of truth for model implementation; the platform GitHub repository is the source of truth for product and orchestration code. Hugging Face is the canonical distribution destination for separately approved released model artifacts. Do not commit large weights, optimizer states, training checkpoints or datasets to either Git repository.

## 2. Canonical identity

The model's official and permanent name is **`AxyronAtomic-v1.0-APEX-AEE`**. Use this exact spelling, capitalization, and em dash in the model card, documentation, training reports, checkpoints' human-readable metadata, UI labels, and release notes. Do not call the model “AXYRON ATOMIC 2” as its official name. The string `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` is only the case-sensitive Hugging Face repository ID used to store and distribute its artifacts.

All code, manifests, notebooks, training plans, model cards and release metadata must distinguish the two canonical values:

- Official model name: `AxyronAtomic-v1.0-APEX-AEE`
- Hugging Face artifact repository ID: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`

The owning Hugging Face organization is `AxyronAtomic`. Do not create an alternate `korzadi` namespace, change capitalization, or publish a similarly named duplicate repository.

The model is intended to be a native AXYRON ATOMIC model: random native initialization and project-owned architecture. No external pretrained weights, external adapters, teachers, distillation, ATOMIC 1.1, or external tokenizer/vocabulary assets are permitted under the project's native-lineage rules.

## 3. Required order — no premature model upload

The project must complete the model implementation before the first real training campaign. The order is:

1. Finish the native model architecture and its supported growth operations.
2. Finish and audit checkpoint save/load, lineage, resume, tokenizer, corpus boundaries, training, evaluation, resource controls and recovery.
3. Finish the evolution workflow: experiment records, reproducible configuration, candidate/champion comparison, rollback and release evidence.
4. Run the full CPU test/CI suite and resolve all audit findings.
5. Freeze a reviewed training release and its exact source commit.
6. Only then start the explicitly authorized training campaign on GPU.ai. Verify the actual GPU tier, billing unit, price, available funds and persistent-volume capabilities live; use persistent storage for recovery-critical files and do not rely on ephemeral NVMe/container storage.
7. Train, validate and evaluate with disjoint train/validation/test splits. The test split is held out and used only for final evaluation.
8. Verify the final checkpoint, native lineage, corpus/tokenizer hashes, metrics, source commit, model dimensions and release evidence.
9. Package the complete model release bundle and review the model card and metadata.
10. Publish to `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` only after the explicit release gates and a separate operator approval.

No training run, upload, publication, or paid compute is authorized merely because this plan exists.

## 4. Hugging Face release bundle

A complete release should include, as applicable to the final implementation:

- trained native model weights in the selected supported format;
- exact model configuration and architecture metadata;
- tokenizer vocabulary/merges and tokenizer configuration learned only from the authorized training split;
- generation configuration and documented supported context limits;
- model card describing intended use, limitations, training methodology and actual verified capabilities;
- immutable source commit and training-run identifiers;
- checkpoint SHA-256 and native-lineage manifest;
- authorized corpus and tokenizer hashes (never private raw data unless separately approved);
- train/validation/final-test evaluation reports with suite versions and split boundaries;
- resource and hardware measurements, including measured peak VRAM where available;
- release version/tag and changelog.

Do not upload API keys, HF tokens, secrets, private user data, unapproved datasets, raw environment files, or unnecessary optimizer/scaler/RNG state. Recovery checkpoints may remain in the controlled training storage; only artifacts required by the approved release are published.

## 5. Mandatory release gate

Hugging Face publication is blocked unless all three conditions are explicitly true in the release plan:

- `model_architecture_complete`
- `training_and_evaluation_complete`
- `operator_release_approved`

The default values are all `false`. Merely enabling the publisher is insufficient. Checkpoint integrity, native lineage, corpus verification, test-split isolation, unique destination path and remote non-existence checks remain mandatory additional gates.

The current progressive publisher is a release mechanism prepared for a future approved release; it is not permission to upload intermediate checkpoints now. The first public model release must not be an unreviewed training probe or an incomplete architecture snapshot.

## 6. Current status

- The canonical Hugging Face organization and repository ID are defined in project configuration: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- The GitHub platform repository contains code and release tooling, not the final model weights.
- The owner confirms that the canonical Hugging Face repository has been created. Its privacy, permissions, settings and contents have not yet been independently verified; no model weights or final release are claimed to be published.
- The complete final model has not yet been declared ready.
- No final training campaign, checkpoint promotion, or Hugging Face upload is claimed by this policy.


## 7. Current canonical destination update — 2026-11-13

The owner has changed the sole canonical Hugging Face model repository to **`AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`**. This supersedes the previous technical destination `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`; the latter must not be used for new release plans, scripts, model cards, or uploads. Do not create a second repository. The display name remains **`AxyronAtomic-v1.0-APEX-AEE`**. The source repository remains `AxyronAtomic/axyronatomic-platform`.

The training execution provider is **GPU.ai** exclusively. Previous OnlineGPU and Google Colab T4 plans are historical and are not execution routes. Verify the selected GPU.ai SKU, billing unit, live price, available funds and storage/egress charges before allocation. There is no fixed cumulative USD 25 spending cap. Training, evaluation and publication still require separate explicit approvals. No instance, volume, credit purchase, upload or training is authorized by this identity update.
