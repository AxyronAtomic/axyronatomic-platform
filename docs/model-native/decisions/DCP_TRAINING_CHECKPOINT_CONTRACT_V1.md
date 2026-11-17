# DCP Training Checkpoint Contract v1 (experimental)

## Scope
- Experimental only (`checkpoint_backend="dcp"` in `torch_train.py`). Legacy `.pt` flow remains default.
- Applies to single-process `torch_train.py` saves today; distributed/FSDP save paths are not supported yet.

## Pointer file (`<checkpoint>.pt.dcp.json`)
```json
{"format":"axyron-dcp-train-pointer-v1","dcp_dir":"<absolute_or_resolved_path>","step":<int>}
```

## Published DCP directory (`dcp_dir`)
Produced by `atomic_native.dcp_experimental.write_dcp_staging_experimental(..., publish_dir=...)`.

Required logical contents (via `load_dcp_experimental_dir` state template expectations):
- `model` state dict loadable into the training `nn.Module` (keys/structure compatible with current model class/config).
- `optimizer` state dict loadable into the current `torch.optim` instance (param groups/param ids compatible with the model+optimizer construction used at save time).
- `extra.payload` (JSON-serializable dict) with fields below.

## `extra.payload` required fields
- `format`: `"axyron-dcp-training-v1"`
- `step` (int), `global_step` (int; may equal `step`)
- `config` (dict, `asdict(AtomicModelConfig)`) and `config_hash` (str)
- `tokenizer_hash` (str), `corpus_hash` (str)
- `metrics` (dict)
- `training` (dict) including at least: `precision`, `grad_accum_steps`, `warmup_steps`, `scheduler_type`, `max_grad_norm`, `min_lr_ratio`, `grad_checkpointing`, `batch_size`, `sequence_length`, `learning_rate`, `dataset_manifest_hash`, `scheduler_total_steps`, `corpus_verified`
- `dataset_state` (dict or null) — opaque training dataset cursor/manifest state required for exact resume semantics when present
- `scheduler_state` (dict or null) — present if a scheduler was used at save; null only if none used
- `grad_scaler_state` (dict or null) — present if AMP/GradScaler state was used; null only if not used
- `rank_snapshot_bundle` (dict or null) — validated by existing rank snapshot validators when non-null

## Optional / not guaranteed in v1 (must be explicit on load)
- RNG restoration is **best-effort and minimal** in `torch_train.py` DCP load (python/torch CPU, numpy/cuda best-effort). In `strict_resume=True`, missing/restoring failures for python/torch CPU raise; numpy/cuda failures/warnings are recorded in `recovery.rng` but do not by themselves satisfy full reproducibility guarantees.
- Streaming dataset exact resume depends on `dataset_state` being present and compatible; if absent, caller must resume only with explicit non-strict semantics and accept non-reproducible continuation.

## Load behavior (v1)
- Validate pointer format and `dcp_dir` exists.
- Load `model` and `optimizer` from DCP into provided instances.
- Restore `scheduler_state` into provided scheduler if both non-null; in strict resume, if scheduler is required by `critical_state` and state is missing → error.
- Restore `grad_scaler_state` into provided scaler if applicable per training config/precision/`critical_state` rules; in strict resume, required-but-missing scaler state → error.
- Validate `rank_snapshot_bundle` if present.
- Return `(step, metrics, recovery, dataset_state)` where `dataset_state` may be `None`.

## Non-goals (v1)
- Distributed/DTensor/FSDP sharded resume (save rejects distributed mode in `torch_train.py`).
- Automatic migration of old `.pt` checkpoints to DCP.
- Full bitwise RNG reproducibility guarantees across all backends unless explicitly verified.
- Production-grade DCP training integration beyond the minimal experimental path described here.
- End-to-end resume of `train_from_manifest` (streaming) from a DCP pointer in this experimental path is not yet validated; use legacy `.pt` checkpoints for streaming resume until tested.
