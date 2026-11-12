# First training V1 — rank snapshot schema hardening note

**Date:** 2026-11-12  
**Status:** schema validation hardened; runtime capture and distributed resume remain blocked.

## Change

`training/native/atomic_native/rank_checkpoint.py` now rejects:
- missing NumPy RNG state instead of silently accepting an incomplete rank snapshot;
- malformed Python RNG state unless it has the expected three-part structure, an integer version, a non-empty non-negative integer state vector and a null/numeric Gaussian cache.

`tests/model-native/test_rank_checkpoint_schema.py` adds regression cases for missing NumPy state and malformed Python RNG payloads.

## Safety boundary retained

This validator still does not capture real process RNG state, convert framework tensors, run collectives, write checkpoints or restore training state. It does not enable DDP/FSDP resume. The distributed-resume topology guard must remain active until per-rank capture, gather, serialization, restore and CPU/Gloo interruption tests are implemented and executed.

## Verification

The test cases are authored but were not executed in this session. No GPU, training run, VPS test or deployment was performed.
