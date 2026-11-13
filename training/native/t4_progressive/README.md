> **ARCHIVED — DO NOT USE FOR THE FIRST REAL TRAINING RUN.** This directory is retained only for backward compatibility. Google Colab T4 is retired from the AXYRON first-training plan. The selected provider is OnlineGPU, and the official Hugging Face destination is `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# Legacy T4 progressive workflow

This workflow and its notebooks are historical validation artifacts. They are not the production training entry point.

## Current workflow

- Use the native production trainer: `python -m atomic_native.train_cli`.
- Use the OnlineGPU console and SSH; the repository currently does not provision OnlineGPU instances through its API.
- Mount durable storage at `/mnt/vol` and keep every run output/checkpoint inside that mount.
- Set `AXYRON_GPU_PROVIDER=onlinegpu` and `AXYRON_PERSISTENT_VOLUME=/mnt/vol` on the GPU host.
- The source registry currently contains **zero approved sources**. Production preflight must remain blocked until each source and corpus record has the required rights and owner authorization.
- The provisional RTX A4000 16 GB candidate is not a confirmed memory fit. Run the native hardware preflight on the exact selected GPU before training.
- Do not create or fund an instance, start training, or publish weights without the owner's separate approval. The current training window remains no earlier than 2026-12-01.

See `docs/gpu-training-prep/ONLINEGPU_FIRST_TRAINING_RUNBOOK.md` for the controlled preparation sequence and blockers.
