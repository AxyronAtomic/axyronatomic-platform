> **ARCHIVAL EVIDENCE ONLY — 2026-11-13:** Google Colab T4 is no longer the first-training provider. Do not execute this plan or use it as a launch guide. First real training is prepared for OnlineGPU via SSH and persistent volume. See [GPU_TRAINING_RUNBOOK.md](../gpu-training-prep/GPU_TRAINING_RUNBOOK.md) (adjust relative path if already inside gpu-training-prep). Canonical Hugging Face destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# T4 SDPA dispatch profiling — no training

## Purpose

This diagnostic profiles the current native `AtomicTorchDecoder` and reports the
concrete PyTorch SDPA operator observed during a synthetic FP16-autocast
forward/backward pass. It does not infer a kernel from the requested backend.

## Run

From the repository root on a Tesla T4:

```bash
python training/native/t4_test/validate_t4_sdpa_dispatch_no_training.py --require-t4
```

Optional size controls are available: `--batch-size`, `--sequence-length`,
`--context-length`, `--layers`, `--width`, `--heads`, `--ff-width`,
and `--vocab-size`. Start with defaults; increase dimensions only after
reviewing available VRAM and the first report.

## Interpretation

- `attention_kernel_effective` reports the concrete profiler operator class:
  `flash`, `efficient`, `cudnn`, `math`, or `unknown`.
- `attention_kernel_effective_verified=true` means a matching concrete
  operator event was observed in this profiler capture.
- `unknown` is not a pass for kernel verification; inspect the event output
  and runtime version before making a claim.
- A math SDPA operator is a real dispatch result, but it is not FlashAttention.

## Safety boundary

This is a synthetic diagnostic only. It creates no optimizer, performs no
optimizer step, writes no checkpoint, does not update weights, and does not
start a training loop or consume the private corpus. Backward is used only to
exercise the gradient path and profiler dispatch. It does not deploy or touch
the VPS, databases, backups, or services.

The default tiny configuration is not evidence that a production-sized model
fits in T4 VRAM. Record peak allocated/reserved memory and treat larger-scale
capacity as a separate gate.
