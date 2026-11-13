> **LEGACY WORKFLOW NOTICE (2026-11-13):** This directory name is retained for backward compatibility. Google Colab T4 is not the selected first-training provider. The progressive runner now requires `AXYRON_GPU_PROVIDER=onlinegpu` and a persistent output directory inside `/mnt/vol` (or `AXYRON_PERSISTENT_VOLUME`). Use the OnlineGPU runbook; do not execute from Colab. HF destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# Progressive T4 training flow (manual, auditable)

- Engine audited commit: `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20` (native engine on `main`, PR #16 merged in `c6e8009724eded2cb96c709bb6256b64eb43860e`).
- Prep/scripts commit: use the full SHA of the published commit containing this directory (set explicitly; never assume).
- Purpose: reproducible **manual** progressive training/evidence flow for AXYRON ATOMIC 2 on Colab NVIDIA T4, with optional verified Hugging Face publishing. **Not executed in CI/this environment.**

Files: `progressive_train.py`, `config.py`, `evidence.py`, `publish_hf.py`, `progressive_plan.example.json`, `AXYRON_ATOMIC2_T4_progressive_manual.ipynb`.

Run only on real T4 with persistent Drive `OUT_DIR`, authorized manifest, and verified commits. No auto-training, no secrets in files/logs, no capability claims without real evidence.
