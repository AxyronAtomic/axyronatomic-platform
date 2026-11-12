# First training V1 — rank-local capture and restore implementation design

**Date:** 2026-11-12  
**Status:** source audit and implementation specification; distributed resume remains disabled.

## Source facts confirmed

File: `training/native/atomic_native/torch_train.py`

1. `data_generator` is created per process with seed `config.seed + rank * 1_000_003`.
2. Its state is not passed to `_save_training_checkpoint`; no per-rank generator state is stored in the checkpoint.
3. `save_checkpoint` gathers model and optimizer state in distributed mode, then nonzero ranks return. Only rank 0 calls the checkpoint writer.
4. The writer captures Python, Torch CPU, NumPy and CUDA RNG state from the process that executes it: rank 0. This is not a rank-indexed RNG bundle.
5. `current_dataset_state()` includes rank/world size, but the writer receives only rank 0's dataset state. Streaming cursor state is therefore not a complete per-rank snapshot.
6. The existing rank snapshot validator is framework-neutral. It validates JSON-safe payload structure but does not capture framework state, perform collectives, serialize tensors, write checkpoints or restore state.
7. The topology guard continues to reject distributed resume before checkpoint restoration. Do not remove or weaken it.

## Required capture protocol

Introduce a versioned adapter in a separate module (proposed: `training/native/atomic_native/rank_checkpoint_torch.py`) with narrow responsibilities:

- Capture local Python RNG using `random.getstate()`.
- Capture local Torch CPU RNG using `torch.random.get_rng_state()`.
- Capture NumPy RNG using `numpy.random.get_state()`; fail closed when the configured resume policy requires NumPy and it is unavailable.
- Capture every local CUDA device RNG state with an explicit stable device identity; validate that the current local device topology matches the snapshot before restore.
- Capture `data_generator.get_state()` for the rank-local sampling generator.
- Capture streaming cursor from the rank-local iterator, not from a rank-0 global variable. Each rank snapshot records source fingerprint, stream-plan hash, tokenizer hash, sequence length and rank-local windows consumed.
- Include rank, world size, backend, strategy, global step and a topology fingerprint generated from a canonical, versioned topology descriptor.
- Convert tensor states to a safe CPU byte representation before gather. Never place CUDA tensors in object collectives.

The capture function must return an immutable snapshot object and must not write files or mutate training state.

## Collective and checkpoint protocol

1. At a checkpoint barrier, every rank captures its own local state after the same completed optimizer/scheduler step.
2. All ranks validate that step, world size, backend, strategy and topology fingerprint agree before gathering.
3. Gather serialized CPU-only rank snapshots in deterministic rank order. Prefer tensor collectives for byte payloads when practical; if object collectives are used, impose strict payload-size and type limits.
4. Rank 0 validates complete rank coverage and the bundle using `validate_rank_snapshot_bundle`.
5. Only after complete validation may rank 0 publish the rank bundle alongside the model/optimizer/scheduler checkpoint. The manifest binds the rank bundle hash and protocol version.
6. A checkpoint is marked distributed-resumable only when the rank bundle is complete and the selected strategy is explicitly supported.
7. Every rank participates in the checkpoint success/failure broadcast. If any rank fails capture or gather, no rank may report a successful checkpoint.

A partial temporary artifact must never be mistaken for a committed checkpoint. The existing atomic file replacement behavior should be retained and extended so checkpoint payload and manifest consistency is checked on load.

## Restore protocol

Before mutating model, optimizer, scheduler, scaler, RNG or data iterator:

1. Read and verify checkpoint digest and manifest.
2. Validate the full rank bundle and select exactly one snapshot for the current rank.
3. Compare world size, rank coverage, backend, strategy and topology fingerprint with the live distributed job.
4. Validate CUDA device mapping and stream/source/tokenizer fingerprints.
5. Validate generator state format and all required RNG sections.
6. Only after every precondition passes, restore model/optimizer/scheduler/scaler, then rank-local Python/Torch/NumPy/CUDA RNG, generator state and stream cursor in a documented order.
7. Synchronize ranks and verify the restored global step and rank-local cursor agreement before the first training batch.

Any missing rank, duplicate rank, changed world size, unsupported FSDP state, corrupt state or failed collective must reject resume before mutating training state.

## Streaming semantics

A rank-local stream cursor is required, but the current stream planner may intentionally shard work. Do not require equal `windows_consumed` values unless the sampler contract guarantees equal work. Instead:
- all ranks must agree on source, stream plan, tokenizer, sequence length and global optimizer step;
- each rank cursor must be within the rank's assigned shard bounds;
- shard identity and rank assignment must be included in the topology/stream identity;
- the global cursor invariants must prove no duplicate or skipped windows across rank partitions.

## Required CPU/Gloo test matrix before enabling DDP resume

- uninterrupted N-step run versus interrupted + resumed run produces identical sampled batch identities and matching model/optimizer/scheduler state within deterministic tolerance;
- each rank's Python, Torch CPU, NumPy and generator states are restored independently;
- missing, duplicate and out-of-range rank snapshots reject;
- changed world size/backend/strategy/topology rejects;
- corrupted rank RNG/generator bytes reject;
- missing or incompatible stream cursor rejects;
- rank-local stream cursors resume at the correct shard offsets;
- injected capture failure on one rank prevents bundle publication;
- injected gather failure does not leave a success manifest;
- crash before checkpoint manifest commit leaves no loadable checkpoint;
- restore validation failure leaves model/optimizer/scheduler/RNG unchanged;
- FSDP resume remains rejected until its own full-state and optimizer-state semantics are implemented and tested.

## Implementation order

1. Add pure topology descriptor/fingerprint and stream-shard identity helpers with unit tests.
2. Add framework adapter capture/encode/decode helpers and CPU-only tests.
3. Add rank collective gather and failure coordination behind an experimental feature gate.
4. Extend checkpoint writer/manifest with rank bundle hash and complete marker.
5. Add pre-mutation restore validation and rank-local restore.
6. Add CPU/Gloo integration tests and fault injection.
7. Keep DDP resume disabled until all tests pass; keep FSDP resume disabled separately.

## Non-claims

This document does not implement rank capture, gather, serialization, restore or distributed training. No training run or GPU was used. Existing distributed-resume rejection remains mandatory.
