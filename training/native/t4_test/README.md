> **ARCHIVED FOR FIRST-TRAINING EXECUTION (2026-11-13):** Google Colab T4 is no longer the selected provider. These notebooks/scripts are retained only as historical synthetic validation evidence. Do not use them to launch the first real training. Current execution target: OnlineGPU via SSH and persistent volume; see [GPU Training Runbook](../../../docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md). Canonical HF destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# T4 GPU manual test preparation (audited, commit-coherent)

- **Audited native engine commit** (must be checked out as engine): `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20` (branch `feat/phase11-native-completion`, PR #16 merged into `main` as `c6e8009724eded2cb96c709bb6256b64eb43860e`)
- **T4 preparation commit** (contains these scripts/notebook/runbook): set explicitly to the full SHA of the published prep commit on PR #16. Prep commit must be a descendant of the audited engine commit.
- **Purpose**: prepare a **manual** Colab NVIDIA T4 (16 GB) validation of the audited native engine. **Not executed here. Not approved until checkout/coherence is resolved and real T4 evidence exists.**

## Coherence rule (mandatory)
- The notebook must use **two explicit checkouts**:
  - `ENGINE_DIR` at audited engine commit `7046540...` (native motor audited).
  - `PREP_DIR` at T4 prep commit (contains `training/native/t4_test/*` and runbook).
- Preflight (`check_t4_gpu.py`) verifies separately: engine HEAD == audited engine commit, prep HEAD == expected prep commit, audited engine commit is ancestor of prep commit, required T4 scripts exist in prep, audited engine files/blobs match `7046540...`, T4/CUDA present when required, and `OUT_DIR` is persistent when required. Any discrepancy stops execution (no silent fallback).

## Artifacts
- Entry point: `AXYRON_ATOMIC2_T4_manual_test.ipynb` (does not auto-run training).
- Scripts: `check_t4_gpu.py`, `generate_tiny_corpus.py`, `make_t4_experiment.py`, `run_t4_experiment.py`.
- Config: `t4_safe_config.json` (small experimental, not 10B: 2 layers, d_model 64).
- Plan: `docs/model-native/T4_GPU_TEST_PLAN.md`.
