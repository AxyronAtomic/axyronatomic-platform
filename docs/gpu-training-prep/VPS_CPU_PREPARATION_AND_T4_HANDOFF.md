> **SUPERSEDED 2026-11-13 — DO NOT FOLLOW THE COLAB STEPS:** This document is retained as historical context. The first-training route is now OnlineGPU via console + SSH and persistent volume `/mnt/vol`; Google Colab T4 is not used. Follow [GPU_TRAINING_RUNBOOK.md](GPU_TRAINING_RUNBOOK.md). Canonical Hugging Face destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# AXYRON ATOMIC — VPS CPU preparation and Colab T4 handoff

This workflow moves all CPU-suitable domain-data work to the VPS. Colab is reserved for the native CUDA model-training and evaluation stages.

## 1. Update the VPS from master

```bash
cd /home/korzadi/axyronatomic-platform
git switch master
git pull --ff-only origin master
```

Do not run a destructive reset if the working tree has local changes. Review `git status` first.

## 2. Optional source acquisition into review-only staging

The acquisition script downloads candidate snapshots; it does not approve them and must never write into the official `input` directory.

For the pinned CodeQL review workflow, the inventory records the complete `.ql`/`.qll` path set from Git tree metadata without downloading source blobs. The separate selected-file review tool now supports batches of up to **1,000 explicitly selected files**, with a hard aggregate download ceiling of **256 MiB** (and 2 MiB per file). The selection CSV must still be populated from the pinned inventory with exact path/blob-SHA pairs; this capacity increase does not auto-select, approve, or authorize any file. Review all 1,000 files individually before any eligibility decision.

```bash
python -m pip install datasets
python training/native/acquisition/acquire_initial_sources.py \
  --output data/domain/staging/initial_sources_v1
```

Inspect `acquisition_manifest.json` and every candidate. Confirm exact license scope, authorization, provenance, privacy, quality and suitability. Candidate rows are not approved training data. Create the two reviewed JSONL files only after this human review:

- `axyron_domain_corpus.jsonl`: at least 1,000 unique documents; at least 100 per canonical domain.
- `axyron_domain_eval.jsonl`: at least 150 independent cases; at least 50 per domain. Keep its group IDs and content separate from training.

Every row in both files must additionally contain `human_approval_status` set exactly to `APPROVED` and an `approval_reference` that matches a per-record entry in `approval_ledger.json`. The ledger binds record ID, role, content SHA-256, source/license/provenance/authorization, reviewer, timestamp and evidence URI/hash. The script verifies this linkage but cannot authenticate the reviewer, inspect private evidence, or certify legal sufficiency. Candidate staging rows are deliberately rejected; never mark them APPROVED without completing the actual review. See `docs/gpu-training-prep/HUMAN_APPROVAL_LEDGER.md` for the exact schema.

Each training row requires `id`, `text`, `source`, `license`, `provenance`, `authorization`, `domain`, `group_id`, `human_approval_status`, and `approval_reference`. Evaluation rows require `id`, `domain`, `prompt`, `completion`, `source`, `license`, `provenance`, `authorization`, `group_id`, `human_approval_status`, and `approval_reference`.

## 3. Audit the downloaded staging snapshot (read-only)

Before any manual review or corpus preparation, verify the local snapshot hashes and domain coverage:

```bash
python training/native/acquisition/audit_domain_staging.py \
  --staging-dir data/domain/staging/initial_sources_v1
```

The audit writes `staging_readiness_audit.json` in the staging directory. It is intentionally read-only and returns a non-zero exit code while blockers remain. It does not approve records or promote candidates. In the current acquisition design, GSM8K test rows are evaluation-only; independent evaluation coverage for software engineering and defensive cybersecurity must be supplied separately. Do not manufacture those evaluation cases by splitting or rewriting training candidates.

## 4. Run all CPU preparation on the VPS

Use a new or empty output directory. The script validates the reviewed inputs, rejects duplicates and obvious secret patterns, checks domain coverage and train/evaluation separation, writes and verifies the compact manifest, then trains ByteBPE on the train split only.

```bash
python training/native/acquisition/prepare_domain_vps.py \
  --corpus data/domain/approved/axyron_domain_corpus.jsonl \
  --evaluation data/domain/approved/axyron_domain_eval.jsonl \
  --approval-ledger data/domain/approved/approval_ledger.json \
  --output data/domain/runs/vps_prepared_v1 \
  --vocab-size 8192 \
  --seed 42
```

Expected output:

- `axyron_domain_vps_prepared.zip`
- `prepared/corpus/manifest.json` and `train.jsonl`, `validation.jsonl`, `test.jsonl`
- `prepared/tokenizer.json`
- `prepared/axyron_domain_eval.jsonl`
- `prepared/vps_preparation_report.json` (included in the ZIP; records preparation details but intentionally omits the ZIP's own hash)
- `vps_preparation_report.json` (outside the ZIP; records the final ZIP SHA-256 and byte size)

The external report is the authoritative bundle-integrity record. Keeping the ZIP hash outside the ZIP avoids a self-referential archive hash and ensures the archived preparation report is not silently changed after the archive is created.

A successful script run means only that CPU preparation and integrity checks completed. It does not certify legal rights, prove dataset quality, create model weights, or start GPU training.

## 5. Transfer the bundle to Google Drive

Upload both files to `MyDrive/axyron_atomic_domain_v1/input/`:

- `axyron_domain_vps_prepared.zip`
- `vps_preparation_report.json` (the external report at the output root, not the copy inside `prepared/`)

The notebook checks the ZIP SHA-256 against the external report before extraction. Do not edit either file after generation. Keep the VPS copies as the source of record.

Before enabling the real T4 run, the notebook also requires at least 50 independent evaluation cases in each of the three domains, unique evaluation IDs/group IDs, approved evaluation metadata, and the expected compact MoE settings (4 routed experts, 1 shared expert, top-2). These checks do not replace the human approval ledger or source-rights review.

## 6. Run the adapted Colab notebook

Open `training/native/t4_test/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` in Colab, select a Tesla T4 runtime, and execute cells in order.

Colab now:
1. Unpacks the VPS bundle from Drive.
2. Re-verifies the compact manifest and tokenizer hash.
3. Confirms the runtime is a Tesla T4.
4. Runs native from-scratch MoE training and independent domain evaluation on CUDA.
5. Saves checkpoints and reports to the persistent Drive runs folder.

The notebook does not re-acquire documents, revalidate/promote candidate sources, rebuild the compact manifest, or train ByteBPE. It does not automatically publish model weights; the release gate remains disabled by default.

## 7. Scope and architecture guardrails

The current T4 run remains a compact experimental domain-training configuration (6 layers, width 384, 4 routed + 1 shared experts, top-2 routed experts, 512 training context / 2,048 configured maximum, 3,000 steps). It is not the future 250B/125K target architecture. This change must not be represented as completing that target or as proof of production capability.


Filesystem safety: `prepare_domain_vps.py` requires the approval ledger to be a regular file and completes corpus, evaluation, and ledger validation before creating the output directory. Rejected inputs do not leave a partially initialized output directory.


### Reanudación segura en Colab T4

El notebook permite introducir la ruta de un `checkpoint-last.pt` anterior. Antes de reanudar verifica el manifiesto/hash del checkpoint, la huella de configuración y que el horizonte original del scheduler siga siendo 3.000 pasos. Continúa únicamente los pasos restantes y escribe los nuevos artefactos en un directorio de ejecución nuevo; no sobrescribe la ejecución anterior. Deja el campo vacío para iniciar desde cero. Los checkpoints de recuperación deben conservarse junto con su archivo `.manifest.json`. La reanudación no omite los controles de corpus, evaluación ni aprobación humana.