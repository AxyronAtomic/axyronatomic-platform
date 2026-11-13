> **ARCHIVAL EVIDENCE ONLY — 2026-11-13:** Google Colab T4 is no longer the first-training provider. Do not execute this plan or use it as a launch guide. First real training is prepared for OnlineGPU via SSH and persistent volume. See [GPU_TRAINING_RUNBOOK.md](../gpu-training-prep/GPU_TRAINING_RUNBOOK.md) (adjust relative path if already inside gpu-training-prep). Canonical Hugging Face destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# T4 native model validation — no training

This is a **single synthetic forward/backward diagnostic** for the current
`AtomicTorchDecoder`. It is separate from the historical manual experiment
notebook, which pins the audited engine at
`7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20`.

## Exact source revision

- Repository: `AxyronAtomic/axyronatomic-platform`
- Main revision containing this diagnostic: `51c16ca7764b2445b5c6097ff6b15a2575018a3e`
- Model implementation is taken from the same checkout's `training/native/atomic_native/`.

Use an authenticated checkout of this private repository in Colab. Do not put
GitHub tokens, passwords, `.env` values, or private corpus content in notebook
cells or output.

## What the diagnostic does

- Requires CUDA; with `--require-t4`, checks NVIDIA T4 / compute capability 7.5.
- Creates a small native decoder with locally randomized weights.
- Runs one synthetic FP16-autocast forward pass and backward pass.
- Checks finite loss, finite gradients, and exact equality of parameters before
  and after the pass.
- Reports measured CUDA peak allocated/reserved memory.
- Reports attention backend metadata without claiming a specific CUDA kernel
  was dispatched.

## What it explicitly does not do

- No optimizer is created and no optimizer step is called.
- No training loop, corpus, validation split, or test split is used.
- No model weights are updated.
- No checkpoint, tokenizer, or evidence file is written by the script.
- No deployment, VPS, database, or service is touched.

## Run in Colab

From the repository root, after selecting a Tesla T4 runtime and checking out
the exact revision above:

```bash
python training/native/t4_test/validate_t4_model_no_training.py --require-t4
```

A successful report must include `"ok": true`, `"loss_finite": true`,
`"gradients_finite": true`, `"weights_unchanged": true`, and measured
`peak_allocated_gib` / `peak_reserved_gib` values.

This validates only the small configured diagnostic model. It does not prove
that a larger production configuration fits, that FlashAttention/SDPA selected
a particular internal kernel, or that a training run is approved or ready.
