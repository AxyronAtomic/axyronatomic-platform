"""Reproducible native PyTorch training with resumable, lineage-checked checkpoints."""
from __future__ import annotations

import hashlib
import json
import math
import os
import random
import stat
import time
from datetime import datetime, timezone
import tempfile
import fcntl
from contextlib import contextmanager
import uuid
from dataclasses import asdict, replace

try:
    import torch
    import torch.nn.functional as F
except ImportError as exc:  # pragma: no cover
    raise ImportError("PyTorch is required: install training/native/requirements-optional.txt") from exc

from .torch_model import AtomicTorchDecoder, initialize_fsdp_meta_module
from .config import AtomicModelConfig, sha256_text, stable_json
from .corpus import load_manifest, verify_manifest
from .dataset import assert_no_contamination
from .compact_manifest import (
    COMPACT_MANIFEST_FORMAT,
    is_compact_manifest,
    load_compact_manifest,
    verify_compact_manifest,
    iter_compact_split,
)
from .data_pipeline import (
    StreamBatchIterator,
    StreamingTokenWindows,
    resolve_stream_source,
)
from .lineage import write_lineage
from .resource_estimate import evaluate_memory_fit, estimate_for_config, validate_hardware
from .tokenizer import ByteBPETokenizer
from .distributed_train import (
    clip_grad_norm_tensor_parallel,
    DistributedConfig,
    init_process_group,
    wrap_model,
    load_full_state_dict,
    load_full_optimizer_state_dict,
    gather_full_state_dict,
    gather_full_optimizer_state_dict,
    all_reduce_mean_value,
    any_rank_true,
    all_gather_objects,
    cleanup_process_group,
)

try:
    import torch.distributed as dist
except Exception:  # pragma: no cover
    dist = None
from .health import TrainingHealthMonitor
from .preventive_stop import (
    PreventiveStopError,
    authorize_checkpoint_resume,
    authorize_training_start,
    read_budget_state,
    write_preventive_stop_marker,
)
from .rank_checkpoint import validate_rank_snapshot_bundle
from .rank_checkpoint_torch import (
    capture_rank_local_snapshot, prepare_rank_local_restore, restore_rank_local_rng,
)

CHECKPOINT_FORMAT = "axyron-atomic2-torch-checkpoint-v1"


@contextmanager
def _checkpoint_store_lock(path, *, exclusive=False, nonblocking=False):
    """Coordinate cooperative checkpoint readers/writers with future cleaners."""
    lock_path = os.path.abspath(path) + ".lock"
    os.makedirs(os.path.dirname(lock_path), exist_ok=True)
    flags = os.O_CREAT | os.O_RDWR
    if hasattr(os, "O_CLOEXEC"):
        flags |= os.O_CLOEXEC
    descriptor = os.open(lock_path, flags, 0o600)
    operation = fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH
    if nonblocking:
        operation |= fcntl.LOCK_NB
    try:
        fcntl.flock(descriptor, operation)
        yield
    finally:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_UN)
        finally:
            os.close(descriptor)



def seed_everything(seed):
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def resolve_device(device):
    requested = device or ("cuda" if torch.cuda.is_available() else "cpu")
    parsed = torch.device(requested)
    if parsed.type == "cuda" and not torch.cuda.is_available():
        raise ValueError("cuda_device_requested_but_unavailable")
    if parsed.type == "mps" and not (getattr(torch.backends, "mps", None) and torch.backends.mps.is_available()):
        raise ValueError("mps_device_requested_but_unavailable")
    if parsed.type not in ("cpu", "cuda", "mps"):
        raise ValueError(f"unsupported_device:{parsed.type}")
    return str(parsed)


def precision_dtype(precision, device):
    if precision == "fp32":
        return None
    if precision == "bf16":
        return torch.bfloat16
    if precision == "fp16":
        if torch.device(device).type != "cuda":
            raise ValueError("fp16_precision_requires_cuda")
        return torch.float16
    raise ValueError("unsupported_precision")


def encode_texts(tokenizer, texts):
    ids = []
    for index, text in enumerate(texts):
        if index:
            ids.extend(tokenizer.encode("\n\n"))
        ids.extend(tokenizer.encode(text))
    if len(ids) < 2:
        raise ValueError("training_corpus_too_small")
    return torch.tensor(ids, dtype=torch.long)


def sample_batch(data, batch_size, context_length, device, generator=None):
    if data.numel() <= context_length:
        raise ValueError("token_stream_must_exceed_context_length")
    starts = torch.randint(0, data.numel() - context_length, (batch_size,), generator=generator)
    x = torch.stack([data[i:i+context_length] for i in starts])
    y = torch.stack([data[i+1:i+context_length+1] for i in starts])
    return x.to(device), y.to(device)


@torch.no_grad()
def evaluate_loss(model, train_data, val_data, context_length, batch_size, batches, device,
                  generator=None, reduce_distributed=False):
    model.eval()
    result = {}
    for name, data in (("train", train_data), ("validation", val_data)):
        if data is None or data.numel() <= context_length:
            result[name] = None
            continue
        losses = []
        for _ in range(batches):
            x, y = sample_batch(data, batch_size, context_length, device, generator=generator)
            # Evaluation reports language-model loss only. The router auxiliary
            # objective is a training regularizer and must not affect perplexity.
            _, loss = model(x, y)
            if not torch.isfinite(loss).item():
                raise ValueError("non_finite_evaluation_loss")
            losses.append(float(loss.item()))
        mean = sum(losses) / len(losses)
        if reduce_distributed:
            mean = all_reduce_mean_value(mean)
        result[name] = mean
    model.train()
    return result


@torch.no_grad()
def evaluate_stream_loss(model, spec, tokenizer, context_length, batch_size, batches, device,
                         *, separator_text="\n\n", reduce_distributed=False,
                         max_windows=None, require_full_batches=False):
    """Evaluate on a fresh deterministic stream without materializing the split.

    Distributed callers must pass the same ``batches`` on every rank. The
    balanced stream plan guarantees that each rank can produce those calls;
    ``require_full_batches`` additionally rejects a short final batch.
    """
    model.eval()
    stream = StreamingTokenWindows(spec, tokenizer, separator_text=separator_text)
    iterator = StreamBatchIterator(
        stream, batch_size=batch_size, context_length=context_length, device=device,
        max_windows=max_windows,
    )
    weighted_loss = 0.0
    evaluated_examples = 0
    evaluated_batches = 0
    for _ in range(batches):
        try:
            x, y = iterator.next_batch(allow_partial=not require_full_batches)
        except ValueError as exc:
            if str(exc) != "streaming_dataset_exhausted" or require_full_batches:
                raise
            break
        # Keep validation/test loss comparable across models: report the
        # token-prediction objective, not the MoE router training regularizer.
        _, loss = model(x, y)
        if not torch.isfinite(loss).item():
            raise ValueError("non_finite_evaluation_loss")
        examples = int(x.shape[0])
        weighted_loss += float(loss.item()) * examples
        evaluated_examples += examples
        evaluated_batches += 1
    if evaluated_batches != batches or evaluated_examples < 1:
        raise ValueError("streaming_evaluation_batch_count_mismatch")
    mean = weighted_loss / evaluated_examples
    if reduce_distributed:
        mean = all_reduce_mean_value(mean)
    model.train()
    return mean


def _stream_stats_or_error(spec, tokenizer):
    try:
        return StreamingTokenWindows(spec, tokenizer).window_stats()
    except Exception as exc:  # pragma: no cover - surfaced through a collective
        return {
            "rank": int(spec.rank),
            "world_size": int(spec.world_size),
            "error": f"{type(exc).__name__}:{exc}",
        }


def plan_balanced_streams(train_spec, validation_spec, tokenizer, distributed_state, *,
                          steps, batch_size, grad_accum_steps, initial_train_windows,
                          eval_batches, output_dir, separator_text="\n\n"):
    """Agree on one full-window budget and one evaluation-call count per rank.

    Every rank counts its own deterministic shard, then a collective exposes
    all counts. Training truncates each shard to the global minimum window
    count, so every rank executes exactly the same optimizer microbatches.
    Evaluation uses the same number of forward calls on every rank, with an
    optional partial final batch.
    """
    local = {
        "rank": int(distributed_state.rank),
        "world_size": int(distributed_state.world_size),
        "train": _stream_stats_or_error(train_spec, tokenizer),
        "validation": _stream_stats_or_error(validation_spec, tokenizer),
    }
    gathered = all_gather_objects(local) if distributed_state.is_distributed else [local]
    gathered = sorted(gathered, key=lambda item: int(item.get("rank", -1)))
    world_size = int(distributed_state.world_size)
    if len(gathered) != world_size or [int(item.get("rank", -1)) for item in gathered] != list(range(world_size)):
        raise ValueError("distributed_stream_plan_rank_mismatch")
    for item in gathered:
        for split in ("train", "validation"):
            if item[split].get("error"):
                raise ValueError(
                    f"distributed_stream_plan_failure:{split}:rank={item['rank']}:{item[split]['error']}"
                )
    train_counts = [int(item["train"]["windows"]) for item in gathered]
    validation_counts = [int(item["validation"]["windows"]) for item in gathered]
    minimum_train = min(train_counts)
    minimum_validation = min(validation_counts)
    balanced_windows = minimum_train
    required_train = int(initial_train_windows) + int(steps) * int(batch_size) * int(grad_accum_steps)
    if minimum_train < required_train:
        prefix = "distributed_stream" if world_size > 1 else "stream"
        raise ValueError(
            f"{prefix}_insufficient_train_windows:"
            f"required={required_train}:minimum={minimum_train}:per_rank={train_counts}"
        )
    train_eval_batches = min(int(eval_batches), math.ceil(minimum_train / int(batch_size)))
    validation_eval_batches = min(int(eval_batches), math.ceil(minimum_validation / int(batch_size)))
    train_eval_windows = min(minimum_train, train_eval_batches * int(batch_size))
    validation_eval_windows = min(
        minimum_validation, validation_eval_batches * int(batch_size),
    )
    if train_eval_batches < 1 or validation_eval_batches < 1:
        prefix = "distributed_stream" if world_size > 1 else "stream"
        raise ValueError(
            f"{prefix}_insufficient_evaluation_windows:"
            f"train={minimum_train}:validation={minimum_validation}:batch_size={batch_size}"
        )
    partition = {
        "format": "atomic-balanced-stream-partition-v1",
        "world_size": world_size,
        "train": {
            "source_fingerprint": train_spec.fingerprint(),
            "per_rank": [item["train"] for item in gathered],
            "minimum_windows": minimum_train,
            "balanced_windows": balanced_windows,
            "policy": "truncate-tail-to-global-minimum-windows",
        },
        "validation": {
            "source_fingerprint": validation_spec.fingerprint(),
            "per_rank": [item["validation"] for item in gathered],
            "minimum_windows": minimum_validation,
            "balanced_evaluation_windows": validation_eval_windows,
            "policy": "truncate-evaluation-to-global-minimum-windows",
        },
        "evaluation": {
            "train_windows": train_eval_windows,
            "validation_windows": validation_eval_windows,
            "policy": "equal-window-count-per-rank",
        },
    }
    plan_fingerprint = sha256_text(stable_json(partition))
    plan = {
        "format": "atomic-balanced-stream-plan-v1",
        "plan_sha256": plan_fingerprint,
        "partition": partition,
        "training": {
            "initial_windows_consumed": int(initial_train_windows),
            "required_windows": required_train,
            "balanced_windows": balanced_windows,
            "steps": int(steps),
            "batch_size": int(batch_size),
            "grad_accum_steps": int(grad_accum_steps),
            "microbatches": int(steps) * int(grad_accum_steps),
            "discarded_windows_per_rank": [
                count - balanced_windows for count in train_counts
            ],
        },
        "evaluation": {
            "train_batches": int(train_eval_batches),
            "validation_batches": int(validation_eval_batches),
            "train_windows": train_eval_windows,
            "validation_windows": validation_eval_windows,
            "requested_batches": int(eval_batches),
            "partial_final_batch_allowed": True,
        },
    }
    os.makedirs(output_dir, exist_ok=True)
    temporary = os.path.join(output_dir, f".stream-plan-{os.getpid()}.tmp")
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(plan, handle, indent=2, sort_keys=True)
        handle.write("\n")
    os.replace(temporary, os.path.join(output_dir, "stream-plan.json"))
    return plan


def build_scheduler(optimizer, total_steps, warmup_steps, scheduler_type, min_lr_ratio=0.1):
    if warmup_steps < 0:
        raise ValueError("warmup_steps_must_not_be_negative")
    if scheduler_type not in ("cosine", "linear", "constant"):
        raise ValueError("unsupported_scheduler_type")
    if not 0.0 <= min_lr_ratio <= 1.0:
        raise ValueError("invalid_min_lr_ratio")

    def lr_lambda(step):
        if warmup_steps and step < warmup_steps:
            return max(1e-8, float(step + 1) / float(warmup_steps))
        progress = (step - warmup_steps) / max(1, total_steps - warmup_steps)
        progress = min(1.0, max(0.0, progress))
        if scheduler_type == "cosine":
            return min_lr_ratio + (1.0 - min_lr_ratio) * 0.5 * (1.0 + math.cos(math.pi * progress))
        if scheduler_type == "linear":
            return min_lr_ratio + (1.0 - min_lr_ratio) * (1.0 - progress)
        return 1.0

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)
    # Keep the horizon and construction metadata on the scheduler so checkpoint
    # saving can persist them without requiring callers to repeat the values.
    scheduler.total_steps = int(total_steps)
    scheduler.warmup_steps = int(warmup_steps)
    scheduler.scheduler_type = scheduler_type
    scheduler.min_lr_ratio = float(min_lr_ratio)
    return scheduler


def _authenticity_record():
    return {
        "verified": False,
        "reason": "no_signing_key_configured",
        "note": "A SHA-256 digest proves integrity of the bytes, not who created the checkpoint.",
    }


class _CheckpointShim:
    """Expose a gathered state_dict plus model metadata to the checkpoint writer."""

    def __init__(self, state_dict, source_model):
        self._state_dict = state_dict
        self.gradient_checkpointing = bool(getattr(source_model, "gradient_checkpointing", False))
        for attribute in (
            "attention_backend_requested", "attention_backend_selected",
            "attention_backend_effective", "attention_backend_effective_verified",
        ):
            setattr(self, attribute, getattr(source_model, attribute, None))

    def state_dict(self):
        return self._state_dict


class _OptimizerShim:
    def __init__(self, state_dict):
        self._state_dict = state_dict

    def state_dict(self):
        return self._state_dict


def _atomic_replace(path, writer):
    """Write one artifact beside its destination, fsync it, then atomically replace."""
    directory = os.path.dirname(path) or "."
    os.makedirs(directory, exist_ok=True)
    descriptor, temporary_path = tempfile.mkstemp(prefix=".atomic-tmp-", dir=directory)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            writer(handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary_path, path)
        # A successful return promises the directory entry was synced.
        _fsync_directory(directory)
    except Exception:
        try:
            os.unlink(temporary_path)
        except FileNotFoundError:
            pass
        raise

def _fsync_directory(directory):
    """Persist directory-entry changes; surface failures instead of claiming durability."""
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    directory_fd = os.open(directory, flags)
    try:
        os.fsync(directory_fd)
    finally:
        os.close(directory_fd)


def _publish_checkpoint_pointer(path, generation_path):
    """Atomically switch the public checkpoint path to a complete immutable generation."""
    directory = os.path.dirname(path) or "."
    relative_target = os.path.relpath(generation_path, directory)
    descriptor, temporary_path = tempfile.mkstemp(prefix=".checkpoint-link-", dir=directory)
    os.close(descriptor)
    os.unlink(temporary_path)
    try:
        os.symlink(relative_target, temporary_path)
        os.replace(temporary_path, path)
        _fsync_directory(directory)
    except Exception:
        try:
            os.unlink(temporary_path)
        except FileNotFoundError:
            pass
        raise


def checkpoint_artifact_paths(path):
    """Return ``(payload_path, manifest_path, generation_target)`` for a checkpoint pointer.

    Public, read-only helper so verification and audit tooling resolve the same
    immutable generation files the loader uses instead of assuming the manifest
    sits next to the public symlink.
    """
    return _checkpoint_artifact_paths(path)


def _checkpoint_artifact_paths(path):
    """Resolve one immutable generation, or accept a legacy regular-file checkpoint."""
    if not os.path.islink(path):
        manifest_path = path + ".manifest.json"
        # Legacy artifacts must be ordinary files too. In particular, do not
        # follow caller-controlled symlinks outside the checkpoint store.
        try:
            payload_mode = os.lstat(path).st_mode
            manifest_mode = os.lstat(manifest_path).st_mode
        except OSError as exc:
            raise ValueError("checkpoint_legacy_artifact_missing_or_unreadable") from exc
        if not stat.S_ISREG(payload_mode) or not stat.S_ISREG(manifest_mode):
            raise ValueError("checkpoint_legacy_artifact_not_regular")
        return path, manifest_path, None
    try:
        target = os.readlink(path)
    except OSError as exc:
        raise ValueError("checkpoint_generation_pointer_unreadable") from exc
    if os.path.isabs(target):
        # Absolute symlinks are never valid generation pointers. Report them
        # as rejected legacy symlink artifacts rather than treating an
        # arbitrary external target as a generation-store reference.
        raise ValueError("checkpoint_legacy_artifact_not_regular")
    normalized = os.path.normpath(target)
    expected_directory = "." + os.path.basename(path) + ".generations"
    if os.path.dirname(normalized) != expected_directory or os.path.basename(normalized) in ("", ".", ".."):
        raise ValueError("checkpoint_generation_pointer_invalid")
    directory = os.path.dirname(path) or "."
    generation_path = os.path.join(directory, normalized)
    generation_root = os.path.abspath(os.path.join(directory, expected_directory))
    if os.path.commonpath((os.path.abspath(generation_path), generation_root)) != generation_root:
        raise ValueError("checkpoint_generation_pointer_outside_store")
    generation_name = os.path.basename(normalized)
    if not generation_name.startswith(os.path.basename(path) + ".") or not generation_name.endswith(".pt"):
        raise ValueError("checkpoint_generation_filename_invalid")
    manifest_path = generation_path + ".manifest.json"
    try:
        root_mode = os.lstat(generation_root).st_mode
        payload_mode = os.lstat(generation_path).st_mode
        manifest_mode = os.lstat(manifest_path).st_mode
    except OSError as exc:
        raise ValueError("checkpoint_generation_artifact_missing_or_unreadable") from exc
    if not stat.S_ISDIR(root_mode):
        raise ValueError("checkpoint_generation_store_must_be_directory")
    if not stat.S_ISREG(payload_mode) or not stat.S_ISREG(manifest_mode):
        raise ValueError("checkpoint_generation_artifact_not_regular")
    return generation_path, manifest_path, normalized


def _save_training_checkpoint_unlocked(path, model, optimizer, *, step, config, tokenizer_hash, corpus_hash,
                              metrics, scheduler=None, scaler=None, precision="fp32",
                              grad_accum_steps=1, warmup_steps=0, scheduler_type="cosine",
                              max_grad_norm=1.0, min_lr_ratio=0.1, corpus_verified=False,
                              include_rng=True, growth_metadata=None, grad_checkpointing=None,
                              batch_size=None, learning_rate=None, dataset_manifest_hash=None,
                              dataset_state=None, scheduler_total_steps=None,
                              rank_snapshot_bundle=None):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    m = metrics if isinstance(metrics, dict) else {}
    rank_snapshot_bundle_sha256 = (
        sha256_text(stable_json(rank_snapshot_bundle)) if rank_snapshot_bundle is not None else None
    )
    training_meta = {
        "precision": precision,
        "grad_accum_steps": int(grad_accum_steps),
        "warmup_steps": int(warmup_steps),
        "scheduler_type": scheduler_type,
        "max_grad_norm": float(max_grad_norm),
        "min_lr_ratio": float(min_lr_ratio),
        "grad_checkpointing": bool(grad_checkpointing if grad_checkpointing is not None else getattr(model, "gradient_checkpointing", m.get("grad_checkpointing", False))),
        "batch_size": int(batch_size if batch_size is not None else m.get("batch_size", 0) or 0),
        "sequence_length": int(getattr(config, "context_length", 0) or 0),
        "learning_rate": float(learning_rate if learning_rate is not None else m.get("learning_rate_config", m.get("learning_rate", 0.0)) or 0.0),
        "dataset_manifest_hash": dataset_manifest_hash or m.get("dataset_manifest_hash"),
        "scheduler_total_steps": scheduler_total_steps,
        "total_steps": scheduler_total_steps,
        "corpus_verified": bool(corpus_verified),
        "attention_backend_requested": getattr(model, "attention_backend_requested", None),
        "attention_backend_selected": getattr(model, "attention_backend_selected", None),
        "attention_backend_effective": getattr(model, "attention_backend_effective", None),
        "attention_backend_effective_verified": bool(getattr(model, "attention_backend_effective_verified", False)),
    }
    rng_info = {
        "python_available": True,
        "torch_cpu_available": True,
        "numpy_available": False,
        "cuda_available": bool(torch.cuda.is_available()),
        "cuda_device_count": int(torch.cuda.device_count()) if torch.cuda.is_available() else 0,
        "cuda_capture": None,
        "numpy_capture_error": None,
        "cuda_capture_error": None,
    }
    payload = {
        "format": CHECKPOINT_FORMAT,
        "model_name": config.model_name,
        "architecture": config.architecture,
        "architecture_family": "sparse_moe" if config.uses_moe else "dense",
        "moe": {
            "enabled": bool(config.uses_moe),
            "routed_experts": int(config.n_routed_experts),
            "shared_experts": int(config.n_shared_experts),
            "activated_routed_experts_per_token": int(config.n_activated_experts),
        },
        "step": int(step),
        "global_step": int(step),
        "config": asdict(config),
        "config_hash": config.config_hash(),
        "model_state": model.state_dict(),
        "optimizer_state": optimizer.state_dict(),
        "scheduler_state": scheduler.state_dict() if scheduler is not None else None,
        "grad_scaler_state": scaler.state_dict() if scaler is not None else None,
        "tokenizer_hash": tokenizer_hash,
        "corpus_hash": corpus_hash,
        "dataset_manifest_hash": training_meta.get("dataset_manifest_hash"),
        "dataset_state": dataset_state,
        "rank_snapshot_bundle": rank_snapshot_bundle,
        "rank_snapshot_bundle_sha256": rank_snapshot_bundle_sha256,
        "metrics": metrics,
        "training": training_meta,
        "lineage": {
            "initialization": "random",
            "base_weights": None,
            "teacher_model": None,
            "atomic_1_1_used": False,
            "pretrained_weights_used": False,
            "corpus_verified": bool(corpus_verified),
            "corpus_api": "verified_manifest" if corpus_verified else "caller_supplied_texts",
            "dataset_manifest_hash": training_meta.get("dataset_manifest_hash"),
            "config_hash": config.config_hash(),
        },
        "authenticity": _authenticity_record(),
        "growth": growth_metadata,
        "critical_state": {
            "has_model_state": True,
            "has_optimizer_state": True,
            "has_scheduler_state": scheduler is not None and scheduler.state_dict() is not None,
            "has_grad_scaler_state": scaler is not None and scaler.state_dict() is not None,
            "has_rng_python": bool(include_rng),
            "has_rng_torch_cpu": bool(include_rng),
            "has_rng_numpy": False,
            "has_rng_cuda": False,
            "scheduler_required": scheduler is not None,
            "grad_scaler_required": scaler is not None,
            "has_rank_snapshot_bundle": rank_snapshot_bundle is not None,
        },
    }
    if include_rng:
        payload["rng_state"] = torch.random.get_rng_state()
        payload["python_rng_state"] = random.getstate()
        try:
            import numpy as np
            numpy_state = np.random.get_state()
            payload["numpy_rng_state"] = {
                "algorithm": str(numpy_state[0]),
                "keys": [int(value) for value in numpy_state[1]],
                "position": int(numpy_state[2]),
                "has_gauss": int(numpy_state[3]),
                "cached_gaussian": float(numpy_state[4]),
            }
            rng_info["numpy_available"] = True
            payload["critical_state"]["has_rng_numpy"] = True
        except Exception as e:
            payload["numpy_rng_state"] = None
            rng_info["numpy_available"] = False
            rng_info["numpy_capture_error"] = f"{type(e).__name__}:{e}"
        if torch.cuda.is_available():
            try:
                payload["cuda_rng_state"] = [torch.cuda.get_rng_state(i) for i in range(torch.cuda.device_count())]
                rng_info["cuda_capture"] = "per_device"
                payload["critical_state"]["has_rng_cuda"] = True
            except Exception as e1:
                try:
                    payload["cuda_rng_state"] = torch.cuda.get_rng_state_all()
                    rng_info["cuda_capture"] = "all"
                    payload["critical_state"]["has_rng_cuda"] = True
                    rng_info["cuda_capture_error"] = f"per_device_failed:{type(e1).__name__}"
                except Exception as e2:
                    payload["cuda_rng_state"] = None
                    rng_info["cuda_capture"] = "failed"
                    rng_info["cuda_capture_error"] = f"{type(e1).__name__}:{e1};{type(e2).__name__}:{e2}"
        else:
            payload["cuda_rng_state"] = None
            rng_info["cuda_capture"] = "cuda_unavailable"
        payload["rng_capture"] = rng_info
    checkpoint_directory = os.path.dirname(path) or "."
    checkpoint_name = os.path.basename(path)
    generation_directory_name = "." + checkpoint_name + ".generations"
    generation_directory = os.path.join(checkpoint_directory, generation_directory_name)
    os.makedirs(generation_directory, exist_ok=True)
    # Persist a newly created generation directory before publishing files inside it.
    _fsync_directory(checkpoint_directory)
    generation_name = checkpoint_name + "." + uuid.uuid4().hex + ".pt"
    generation_path = os.path.join(generation_directory, generation_name)

    # Build the immutable generation completely before changing the public path.
    _atomic_replace(generation_path, lambda handle: torch.save(payload, handle))
    with open(generation_path, "rb") as checkpoint_file:
        digest = hashlib.sha256()
        for chunk in iter(lambda: checkpoint_file.read(1024 * 1024), b""):
            digest.update(chunk)
        digest = digest.hexdigest()
    manifest = {
        "format": payload["format"], "model_name": payload["model_name"],
        "step": step, "global_step": int(step),
        "tokenizer_hash": tokenizer_hash, "corpus_hash": corpus_hash,
        "config_hash": config.config_hash(),
        "dataset_manifest_hash": payload.get("dataset_manifest_hash"),
        "dataset_state": payload.get("dataset_state"),
        "rank_snapshot_bundle_sha256": rank_snapshot_bundle_sha256,
        "checkpoint_sha256": digest, "metrics": metrics, "lineage": payload["lineage"],
        "training": payload["training"], "authenticity": payload["authenticity"],
        "growth": payload["growth"],
        "critical_state": payload.get("critical_state"),
        "publication_format": "atomic-checkpoint-generation-v1",
        "checkpoint_file": os.path.relpath(generation_path, checkpoint_directory),
    }
    manifest_bytes = json.dumps(manifest, indent=2, sort_keys=True).encode("utf-8")
    _atomic_replace(generation_path + ".manifest.json", lambda handle: handle.write(manifest_bytes))

    # Publish only after the immutable payload and its manifest are both durable.
    _publish_checkpoint_pointer(path, generation_path)
    return digest



def _save_training_checkpoint(path, model, optimizer, **kwargs):
    """Publish while excluding any cooperative generation cleaner."""
    with _checkpoint_store_lock(path):
        return _save_training_checkpoint_unlocked(path, model, optimizer, **kwargs)

def save_training_checkpoint(path, model, optimizer, *, step, config, tokenizer_hash, corpus_hash,
                             metrics, scheduler=None, scaler=None, precision="fp32",
                             grad_accum_steps=1, warmup_steps=0, scheduler_type="cosine",
                             max_grad_norm=1.0, min_lr_ratio=0.1, include_rng=True,
                             grad_checkpointing=None, batch_size=None, learning_rate=None, dataset_manifest_hash=None,
                             dataset_state=None, scheduler_total_steps=None, total_steps=None, **kwargs):
    """Public low-level checkpoint save. It cannot mark a corpus as verified.

    ``total_steps`` is accepted as the historical name of the scheduler horizon
    and is stored alongside ``scheduler_total_steps`` for backward compatibility.
    """
    if "corpus_verified" in kwargs:
        raise ValueError("save_training_checkpoint_cannot_mark_corpus_verified")
    if kwargs:
        raise TypeError(f"save_training_checkpoint_got_unexpected_arguments:{','.join(sorted(kwargs))}")
    if total_steps is None and scheduler_total_steps is None and scheduler is not None:
        scheduler_total_steps = getattr(scheduler, "total_steps", None)
    if total_steps is not None:
        if (not isinstance(total_steps, int) or isinstance(total_steps, bool) or total_steps < 1):
            raise ValueError("invalid_total_steps")
        if scheduler_total_steps is not None and scheduler_total_steps != total_steps:
            raise ValueError("conflicting_total_steps_and_scheduler_total_steps")
        scheduler_total_steps = total_steps
    return _save_training_checkpoint(
        path, model, optimizer, step=step, config=config, tokenizer_hash=tokenizer_hash,
        corpus_hash=corpus_hash, metrics=metrics, scheduler=scheduler, scaler=scaler,
        precision=precision, grad_accum_steps=grad_accum_steps, warmup_steps=warmup_steps,
        scheduler_type=scheduler_type, max_grad_norm=max_grad_norm,
        min_lr_ratio=min_lr_ratio, corpus_verified=False, include_rng=include_rng,
        grad_checkpointing=grad_checkpointing, batch_size=batch_size, learning_rate=learning_rate, dataset_manifest_hash=dataset_manifest_hash,
        dataset_state=dataset_state, scheduler_total_steps=scheduler_total_steps,
    )


def _read_verified_payload_unlocked(path):
    checkpoint_path, manifest_path, generation_target = _checkpoint_artifact_paths(path)
    if not os.path.exists(manifest_path):
        raise ValueError("checkpoint_manifest_missing")
    try:
        with open(manifest_path, "r", encoding="utf-8") as manifest_file:
            checkpoint_manifest = json.load(manifest_file)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("checkpoint_manifest_invalid_json") from exc
    if not isinstance(checkpoint_manifest, dict):
        raise ValueError("checkpoint_manifest_must_be_object")

    # Hash and deserialize the same open file descriptor. This avoids loading a
    # second full copy of a potentially multi-gigabyte checkpoint into RAM and
    # prevents a path replacement between verification and deserialization.
    if generation_target is not None and checkpoint_manifest.get("checkpoint_file") != generation_target:
        raise ValueError("checkpoint_generation_manifest_pointer_mismatch")
    if generation_target is not None and checkpoint_manifest.get("publication_format") != "atomic-checkpoint-generation-v1":
        raise ValueError("checkpoint_generation_manifest_format_invalid")

    with open(checkpoint_path, "rb") as checkpoint_file:
        digest = hashlib.sha256()
        for chunk in iter(lambda: checkpoint_file.read(1024 * 1024), b""):
            digest.update(chunk)
        actual_digest = digest.hexdigest()
        if checkpoint_manifest.get("checkpoint_sha256") != actual_digest:
            raise ValueError("checkpoint_digest_mismatch")
        checkpoint_file.seek(0)
        payload = torch.load(checkpoint_file, map_location="cpu", weights_only=True)

    if not isinstance(payload, dict):
        raise ValueError("checkpoint_payload_must_be_object")
    if payload.get("format") != CHECKPOINT_FORMAT:
        raise ValueError("unsupported_checkpoint_format")

    # A rank snapshot bundle is integrity-critical checkpoint state. Validate
    # its canonical digest against both the payload and sidecar manifest before
    # any model/optimizer/RNG restoration can begin.
    rank_bundle = payload.get("rank_snapshot_bundle")
    payload_bundle_digest = payload.get("rank_snapshot_bundle_sha256")
    manifest_bundle_digest = checkpoint_manifest.get("rank_snapshot_bundle_sha256")
    if rank_bundle is None:
        if payload_bundle_digest is not None or manifest_bundle_digest is not None:
            raise ValueError("checkpoint_rank_snapshot_bundle_incomplete")
    else:
        if (
            not isinstance(payload_bundle_digest, str)
            or len(payload_bundle_digest) != 64
            or any(char not in "0123456789abcdef" for char in payload_bundle_digest)
        ):
            raise ValueError("checkpoint_rank_snapshot_bundle_digest_missing_or_invalid")
        actual_bundle_digest = sha256_text(stable_json(rank_bundle))
        if actual_bundle_digest != payload_bundle_digest:
            raise ValueError("checkpoint_rank_snapshot_bundle_digest_mismatch")
        if manifest_bundle_digest != payload_bundle_digest:
            raise ValueError("checkpoint_manifest_rank_snapshot_bundle_digest_mismatch")
        validate_rank_snapshot_bundle(rank_bundle)

    step = payload.get("step")
    if not isinstance(step, int) or isinstance(step, bool) or step < 0:
        raise ValueError("invalid_checkpoint_step")
    if rank_bundle is not None and rank_bundle.get("step") != step:
        raise ValueError("checkpoint_rank_snapshot_step_mismatch")
    for field in ("tokenizer_hash", "corpus_hash"):
        value = payload.get(field)
        if not isinstance(value, str) or len(value) != 64 or any(char not in "0123456789abcdef" for char in value.lower()):
            raise ValueError(f"invalid_checkpoint_{field}")
    if not isinstance(payload.get("config"), dict) or not isinstance(payload.get("training"), dict):
        raise ValueError("checkpoint_config_and_training_metadata_required")
    lineage = payload.get("lineage") or {}
    if lineage.get("initialization") != "random" or lineage.get("base_weights") is not None:
        raise ValueError("checkpoint_lineage_not_native")
    if lineage.get("teacher_model") is not None or lineage.get("atomic_1_1_used") is not False or lineage.get("pretrained_weights_used") is not False:
        raise ValueError("checkpoint_contains_forbidden_model_lineage")
    expected_manifest = {
        "format": payload.get("format"),
        "model_name": payload.get("model_name"),
        "step": payload.get("step"),
        "tokenizer_hash": payload.get("tokenizer_hash"),
        "corpus_hash": payload.get("corpus_hash"),
        "lineage": payload.get("lineage"),
        "dataset_state": payload.get("dataset_state"),
        "training": payload.get("training"),
        "metrics": payload.get("metrics"),
        "authenticity": payload.get("authenticity"),
        "growth": payload.get("growth"),
    }
    for key, value in expected_manifest.items():
        if checkpoint_manifest.get(key) != value:
            raise ValueError(f"checkpoint_manifest_payload_mismatch:{key}")
    return payload, checkpoint_manifest, actual_digest



def _read_verified_payload(path):
    """Hold a shared store lock through verification and deserialization."""
    with _checkpoint_store_lock(path):
        return _read_verified_payload_unlocked(path)

def _resolve_dcp_checkpoint(path, *, for_restore: bool):
    """Unified DCP resolution/verification policy for read and load.

    Policy (fail-closed, no silent corruption rollback):
    - Pointer must be valid JSON/object/format.
    - If pointer target generation is missing/unavailable: select the latest
      complete verified generation in the same publish root (deterministic) and
      record recovery metadata (explicit, not silent). This covers incomplete/
      uncommitted/missing target directory cases.
    - If pointer target exists but fails integrity/manifest verification or
      payload coherence checks: FAIL CLOSED (corruption/inconsistency must not be
      hidden by automatic rollback).
    - If no complete verified recoverable generation exists: FAIL CLOSED.
    Resolution is performed under the checkpoint store lock so read/load observe
    a consistent store state.
    """
    pstr = str(path)
    dcp_ptr_path = None
    if pstr.endswith(".dcp.json") and os.path.exists(pstr):
        dcp_ptr_path = pstr
    elif not pstr.endswith(".dcp.json") and os.path.exists(pstr + ".dcp.json"):
        dcp_ptr_path = pstr + ".dcp.json"
    if not dcp_ptr_path:
        return None

    from . import dcp_experimental
    lock_base = pstr[:-9] if pstr.endswith(".dcp.json") else pstr
    with _checkpoint_store_lock(lock_base):
        try:
            with open(dcp_ptr_path, "r", encoding="utf-8") as f:
                ptr = json.load(f)
        except Exception as e:
            raise ValueError(f"dcp_pointer_invalid:{e}") from e
        if not isinstance(ptr, dict) or ptr.get("format") != "axyron-dcp-train-pointer-v1":
            raise ValueError("dcp_pointer_format_invalid")
        dcp_dir = ptr.get("dcp_dir")
        recovered = False
        recovery_reason = None

        def _pub_root_for(candidate):
            if isinstance(candidate, str) and candidate:
                return os.path.dirname(candidate.rstrip("/"))
            return os.path.join(os.path.dirname(os.path.abspath(dcp_ptr_path)), ".dcp_train_published")

        def _rollback_missing():
            nonlocal dcp_dir, ptr, recovered, recovery_reason
            pub_root = _pub_root_for(dcp_dir)
            latest = dcp_experimental.resolve_latest_complete_dcp_generation(pub_root) if os.path.isdir(pub_root) else None
            if latest is None:
                raise ValueError("dcp_checkpoint_dir_missing_or_invalid")
            dcp_dir = latest["path"]
            ptr = dict(ptr)
            ptr["dcp_dir"] = dcp_dir
            ptr["generation_id"] = latest.get("generation_id")
            ptr["step"] = latest.get("step")
            recovered = True
            recovery_reason = "pointer_target_missing_selected_latest_verified_complete"

        target_missing = (not isinstance(dcp_dir, str)) or (not os.path.isdir(dcp_dir))
        if target_missing:
            _rollback_missing()

        # Integrity verification is fail-closed for existing/corrupt targets.
        try:
            dcp_manifest = dcp_experimental.verify_dcp_experimental_dir(dcp_dir)
        except Exception as e:
            raise ValueError(f"dcp_integrity_verification_failed:{e}") from e

        payload_path = os.path.join(dcp_dir, "train_payload.json")
        try:
            with open(payload_path, "r", encoding="utf-8") as f:
                extra = json.load(f)
        except Exception as e:
            raise ValueError(f"dcp_train_payload_invalid:{e}") from e
        if not isinstance(extra, dict):
            raise ValueError("dcp_train_payload_invalid")

        # Coherence checks: fail closed on inconsistency (no silent rollback).
        if ptr.get("generation_id") is not None and dcp_manifest.get("generation_id") not in (None, ptr.get("generation_id")):
            raise ValueError("dcp_pointer_generation_mismatch")
        if (not recovered) and ptr.get("step") is not None and int(ptr.get("step")) != int(extra.get("step", -1)):
            raise ValueError("dcp_pointer_step_mismatch")

        payload = {
            "format": CHECKPOINT_FORMAT,
            "step": int(extra.get("step", 0)),
            "config": extra.get("config"),
            "config_hash": extra.get("config_hash"),
            "tokenizer_hash": extra.get("tokenizer_hash"),
            "corpus_hash": extra.get("corpus_hash"),
            "metrics": extra.get("metrics") or {},
            "training": extra.get("training") or {},
            "lineage": extra.get("lineage") or {},
            "authenticity": extra.get("authenticity") or {},
            "dataset_manifest_hash": extra.get("dataset_manifest_hash"),
            "dataset_state": extra.get("dataset_state"),
            "rank_snapshot_bundle": extra.get("rank_snapshot_bundle"),
            "scheduler_state": extra.get("scheduler_state"),
            "grad_scaler_state": extra.get("grad_scaler_state"),
            "critical_state": extra.get("critical_state") or {},
            "python_rng_state": extra.get("python_rng_state"),
            "rng_state": extra.get("rng_state"),
            "numpy_rng_state": extra.get("numpy_rng_state"),
            "cuda_rng_state": extra.get("cuda_rng_state"),
            "rng_capture": extra.get("rng_capture") or {},
            "distributed_topology": extra.get("distributed_topology"),
        }
        return {
            "pointer_path": dcp_ptr_path,
            "pointer": ptr,
            "dcp_dir": dcp_dir,
            "manifest": dcp_manifest,
            "payload": payload,
            "extra": extra,
            "recovered": recovered,
            "recovery_reason": recovery_reason,
        }


def read_training_checkpoint(path):
    resolved = _resolve_dcp_checkpoint(path, for_restore=False)
    if resolved is not None:
        payload = resolved["payload"]
        dcp_manifest = resolved["manifest"]
        recovery = {"recovered": bool(resolved.get("recovered")), "reason": resolved.get("recovery_reason")}
        return {
            "payload": payload,
            "manifest": {"authenticity": {"verified": False}, "dcp_manifest": {"format": dcp_manifest.get("format"), "generation_id": dcp_manifest.get("generation_id"), "world_size": dcp_manifest.get("world_size"), "files_count": len(dcp_manifest.get("files") or [])}},
            "checkpoint_sha256": None,
            "integrity_verified": True,
            "authenticity_verified": False,
            "corpus_verified": bool((payload.get("training") or {}).get("corpus_verified", False)),
            "training": payload.get("training") or {},
            "dcp_recovery": recovery,
        }
    payload, checkpoint_manifest, digest = _read_verified_payload(path)
    return {
        "payload": payload,
        "manifest": checkpoint_manifest,
        "checkpoint_sha256": digest,
        "integrity_verified": True,
        "authenticity_verified": bool(checkpoint_manifest.get("authenticity", {}).get("verified")),
        "corpus_verified": bool((payload.get("training") or {}).get("corpus_verified", False)),
        "training": payload.get("training") or {},
    }


def _require_checkpoint_field(payload, key, compat_legacy=True):
    if key not in payload or payload.get(key) is None:
        # legacy v1 checkpoints may omit some fields; be explicit
        raise ValueError(f"checkpoint_missing_required_state:{key}")
    return payload[key]


def load_training_checkpoint(path, model, optimizer, *, tokenizer_hash, corpus_hash, config,
                             device, scheduler=None, scaler=None, training_config=None,
                             allow_legacy_incomplete=False, strict_resume=True,
                             expected_distributed_topology=None):
    """Load and validate a training checkpoint. Returns (step, metrics, recovery, dataset_state) for DCP; (step, metrics, recovery) for legacy."""
    if allow_legacy_incomplete and strict_resume:
        strict_resume = False

    resolved_dcp = _resolve_dcp_checkpoint(path, for_restore=True)
    if resolved_dcp is not None:
        from . import dcp_experimental
        ptr = resolved_dcp["pointer"]
        dcp_dir = resolved_dcp["dcp_dir"]
        dcp_manifest = resolved_dcp["manifest"]
        extra = resolved_dcp.get("extra") or {}
        if not isinstance(extra, dict):
            extra = {}
        try:
            current_ws = dist.get_world_size() if (dist.is_available() and dist.is_initialized()) else None
        except Exception:
            current_ws = None
        ckpt_ws = dcp_manifest.get("world_size") if isinstance(dcp_manifest, dict) else None
        if current_ws is not None and isinstance(ckpt_ws, int) and ckpt_ws != int(current_ws):
            raise ValueError(f"dcp_topology_incompatible:world_size:{ckpt_ws}!={int(current_ws)}")
        if expected_distributed_topology is not None and extra.get("distributed_topology") is not None:
            expected = {k: expected_distributed_topology.get(k) for k in ("world_size","data_parallel_size","tensor_parallel_size","pipeline_parallel_size")}
            actual = {k: (extra.get("distributed_topology") or {}).get(k) for k in expected}
            if expected != actual:
                raise ValueError("dcp_resume_distributed_topology_mismatch")
        # Collective load: all ranks must participate when distributed is active.
        # Only bootstrap a temporary single-process group for standalone loads.
        _dcp_inited_here2 = False
        if not (dist.is_available() and dist.is_initialized()):
            os.environ.setdefault("MASTER_ADDR", "127.0.0.1")
            os.environ.setdefault("MASTER_PORT", "29611")
            os.environ["RANK"] = "0"
            os.environ["WORLD_SIZE"] = "1"
            os.environ["LOCAL_RANK"] = "0"
            dist.init_process_group("gloo", rank=0, world_size=1)
            _dcp_inited_here2 = True
        try:
            ws = dist.get_world_size() if (dist.is_available() and dist.is_initialized()) else None
            tmpl = {"model": model}
            if optimizer is not None:
                tmpl["optimizer"] = optimizer
            load_err = None
            try:
                from torch.distributed.checkpoint.state_dict import (
                    get_model_state_dict, get_optimizer_state_dict,
                    set_model_state_dict, set_optimizer_state_dict,
                )
                try:
                    msd = get_model_state_dict(model)
                except TypeError:
                    msd = get_model_state_dict(model=model)
                osd = None
                if optimizer is not None:
                    try:
                        osd = get_optimizer_state_dict(model, optimizer)
                    except TypeError:
                        osd = get_optimizer_state_dict(model=model, optimizers=optimizer)
                state_tmpl = {"model": msd}
                if osd is not None:
                    state_tmpl["optimizer"] = osd
                dcp_experimental.load_dcp_experimental_dir(path=dcp_dir, state_dict_template=state_tmpl, expected_world_size=ws)
                try:
                    set_model_state_dict(model, msd)
                except TypeError:
                    set_model_state_dict(model=model, model_state_dict=msd)
                if osd is not None and optimizer is not None:
                    try:
                        set_optimizer_state_dict(model, optimizer, osd)
                    except TypeError:
                        set_optimizer_state_dict(model=model, optimizers=optimizer, optim_state_dict=osd)
            except Exception as e:
                load_err = e
            if load_err is not None:
                if _dcp_inited_here2:
                    # Standalone temp group: safe to try direct load as fallback.
                    try:
                        dcp_experimental.load_dcp_experimental_dir(path=dcp_dir, state_dict_template=tmpl, expected_world_size=ws)
                        load_err = None
                    except Exception as e2:
                        load_err = e2
                if load_err is not None:
                    raise ValueError(f"dcp_distributed_load_failed:{type(load_err).__name__}:{load_err}") from load_err
        finally:
            if _dcp_inited_here2 and dist.is_available() and dist.is_initialized():
                try:
                    dist.destroy_process_group()
                except Exception:
                    pass
        payload = {
            "format": CHECKPOINT_FORMAT,
            "step": int(extra.get("step", 0)),
            "config": extra.get("config"),
            "config_hash": extra.get("config_hash"),
            "tokenizer_hash": extra.get("tokenizer_hash"),
            "corpus_hash": extra.get("corpus_hash"),
            "metrics": extra.get("metrics") or {},
            "training": extra.get("training") or {},
            "lineage": extra.get("lineage") or {},
            "authenticity": extra.get("authenticity") or {},
            "growth": extra.get("growth"),
            "dataset_manifest_hash": extra.get("dataset_manifest_hash"),
            "dataset_state": extra.get("dataset_state"),
            "rank_snapshot_bundle": extra.get("rank_snapshot_bundle"),
            "scheduler_state": extra.get("scheduler_state"),
            "grad_scaler_state": extra.get("grad_scaler_state"),
            "critical_state": extra.get("critical_state") or {},
            "python_rng_state": extra.get("python_rng_state"),
            "rng_state": extra.get("rng_state"),
            "numpy_rng_state": extra.get("numpy_rng_state"),
            "cuda_rng_state": extra.get("cuda_rng_state"),
            "rng_capture": extra.get("rng_capture") or {},
            "distributed_topology": extra.get("distributed_topology"),
        }
        if payload.get("tokenizer_hash") != tokenizer_hash or payload.get("corpus_hash") != corpus_hash:
            raise ValueError("dcp_resume_artifact_hash_mismatch")
        stored_hash = payload.get("config_hash") or (payload.get("lineage") or {}).get("config_hash")
        if asdict(config) != payload.get("config"):
            if stored_hash and stored_hash == config.config_hash():
                pass
            else:
                raise ValueError("dcp_resume_model_config_mismatch")
        if strict_resume and training_config is None:
            raise ValueError("resume_requires_training_config_in_strict_mode")
        if strict_resume and optimizer is None:
            raise ValueError("resume_requires_optimizer")
        recovery_warnings = ["dcp_checkpoint_loaded_rng_restored_minimal"]
        if strict_resume:
            recovery_warnings.append("dcp_strict_resume_rng_restored_minimal")
        if resolved_dcp.get("recovered"):
            recovery_warnings.append(f"dcp_generation_recovered:{resolved_dcp.get('recovery_reason')}")
        recovery_mode = "dcp_experimental"
        stored_training = payload.get("training") or {}
        if training_config is not None and "precision" in training_config and training_config.get("precision") != stored_training.get("precision", "fp32"):
            raise ValueError(f"dcp_resume_training_config_mismatch:precision:expected={stored_training.get('precision')}:got={training_config.get('precision')}")
        cs = payload.get("critical_state") or {}
        if cs.get("scheduler_required") and scheduler is None:
            raise ValueError("dcp_resume_requires_scheduler")
        if scheduler is not None and payload.get("scheduler_state") is not None:
            try:
                scheduler.load_state_dict(payload["scheduler_state"])
            except Exception as e:
                raise ValueError(f"dcp_scheduler_state_load_failed:{e}") from e
        elif scheduler is not None and payload.get("scheduler_state") is None:
            if strict_resume and cs.get("scheduler_required"):
                raise ValueError("dcp_resume_missing_scheduler_state")
            recovery_warnings.append("dcp_scheduler_state_missing_scheduler_unchanged")
        stored_precision = stored_training.get("precision", "fp32")
        scaler_required = (stored_precision == "fp16") or bool(training_config and training_config.get("precision") == "fp16") or bool(cs.get("grad_scaler_required"))
        if scaler_required:
            if scaler is None:
                raise ValueError("dcp_resume_requires_grad_scaler")
            if payload.get("grad_scaler_state") is None:
                if strict_resume:
                    raise ValueError("dcp_resume_missing_grad_scaler_state")
                recovery_warnings.append("dcp_grad_scaler_state_missing")
            else:
                try:
                    scaler.load_state_dict(payload["grad_scaler_state"])
                except Exception as e:
                    raise ValueError(f"dcp_grad_scaler_state_load_failed:{e}") from e
        elif scaler is not None:
            raise ValueError("resume_grad_scaler_not_applicable")
        rsb = payload.get("rank_snapshot_bundle")
        if rsb is not None:
            try:
                from .rank_checkpoint import validate_rank_snapshot_bundle
                validate_rank_snapshot_bundle(rsb)
            except Exception as e:
                raise ValueError(f"dcp_rank_snapshot_bundle_invalid:{e}") from e
        rng_status = {"python": "NOT_PRESENT", "torch_cpu": "NOT_PRESENT", "numpy": "NOT_PRESENT", "cuda": "NOT_PRESENT", "reproducibility": "PARTIAL", "details": []}
        try:
            if payload.get("python_rng_state") is not None:
                st = payload["python_rng_state"]
                random.setstate((st[0], tuple(st[1]), st[2]))
                rng_status["python"] = "RESTORED"
            else:
                rng_status["python"] = "MISSING"
                if strict_resume:
                    raise ValueError("dcp_resume_missing_rng_state:python")
        except ValueError:
            raise
        except Exception as e:
            rng_status["python"] = "FAILED"
            rng_status["details"].append(f"python_rng_restore_failed:{e}")
            if strict_resume:
                raise ValueError(f"dcp_resume_rng_restore_failed_python:{e}") from e
        try:
            if payload.get("rng_state") is not None:
                torch.random.set_rng_state(torch.tensor(payload["rng_state"], dtype=torch.uint8))
                rng_status["torch_cpu"] = "RESTORED"
            else:
                rng_status["torch_cpu"] = "MISSING"
                if strict_resume:
                    raise ValueError("dcp_resume_missing_rng_state:torch_cpu")
        except ValueError:
            raise
        except Exception as e:
            rng_status["torch_cpu"] = "FAILED"
            rng_status["details"].append(f"torch_cpu_rng_restore_failed:{e}")
            if strict_resume:
                raise ValueError(f"dcp_resume_rng_restore_failed_torch_cpu:{e}") from e
        try:
            if payload.get("numpy_rng_state") is not None:
                import numpy as _np
                ns = payload["numpy_rng_state"]
                if isinstance(ns, dict):
                    algo = ns.get("algo", ns.get("algorithm"))
                    state = ns.get("state", ns.get("keys"))
                    pos = ns.get("pos", ns.get("position", 0))
                    has_gauss = ns.get("has_gauss", 0)
                    cached = ns.get("cached_gaussian", 0.0)
                else:
                    # legacy/tuple form: (algorithm, keys, position, has_gauss, cached_gaussian)
                    algo, state, pos, has_gauss, cached = ns[0], ns[1], ns[2], ns[3], ns[4]
                _np.random.set_state((str(algo), _np.array(state, dtype=_np.uint32), int(pos), int(has_gauss), float(cached)))
                rng_status["numpy"] = "RESTORED"
            else:
                rng_status["numpy"] = "NOT_VERIFIABLE"
        except Exception as e:
            rng_status["numpy"] = "FAILED"
            rng_status["details"].append(f"numpy_rng_restore_failed:{e}")
            if strict_resume:
                raise ValueError(f"dcp_resume_rng_restore_failed_numpy:{e}") from e
        try:
            if payload.get("cuda_rng_state") is not None and torch.cuda.is_available():
                states = [torch.tensor(s, dtype=torch.uint8) for s in payload["cuda_rng_state"]]
                torch.cuda.set_rng_state_all(states)
                rng_status["cuda"] = "RESTORED"
            else:
                rng_status["cuda"] = "BLOCKED" if not torch.cuda.is_available() else "MISSING"
        except Exception as e:
            rng_status["cuda"] = "FAILED"
            rng_status["details"].append(f"cuda_rng_restore_failed:{e}")
            if strict_resume:
                raise ValueError(f"dcp_resume_rng_restore_failed_cuda:{e}") from e
        if strict_resume and (rng_status["python"] != "RESTORED" or rng_status["torch_cpu"] != "RESTORED"):
            raise ValueError("dcp_resume_rng_not_fully_restored_strict")
        recovery = {
            "mode": recovery_mode,
            "strict_resume": bool(strict_resume),
            "allow_legacy_incomplete": bool(allow_legacy_incomplete),
            "is_reproducible_resume": False,
            "reproducibility_state": "PARTIAL",
            "rng": rng_status,
            "warnings": recovery_warnings,
            "incomplete": True,
        }
        return int(payload["step"]), payload.get("metrics") or {}, recovery, payload.get("dataset_state")

    payload, _, _ = _read_verified_payload(path)
    recovery_warnings = []
    recovery_mode = "strict" if strict_resume else "legacy_explicit_incomplete"
    if strict_resume and training_config is None:
        raise ValueError("resume_requires_training_config_in_strict_mode")
    if payload.get("tokenizer_hash") != tokenizer_hash or payload.get("corpus_hash") != corpus_hash:
        raise ValueError("resume_artifact_hash_mismatch")
    stored_hash = payload.get("config_hash") or (payload.get("lineage") or {}).get("config_hash")
    if asdict(config) != payload.get("config"):
        if stored_hash and stored_hash == config.config_hash():
            pass
        else:
            raise ValueError("resume_model_config_mismatch")
    stored_training = payload.get("training") or {}
    step = payload.get("step")
    if not isinstance(step, int) or step < 0:
        raise ValueError("invalid_checkpoint_step")
    if strict_resume and optimizer is None:
        raise ValueError("resume_requires_optimizer")
    _require_checkpoint_field(payload, "config")
    _require_checkpoint_field(payload, "model_state")
    _require_checkpoint_field(payload, "optimizer_state")
    lineage = payload.get("lineage") or {}
    if lineage.get("initialization") != "random":
        raise ValueError("checkpoint_lineage_not_native")
    stored_precision = stored_training.get("precision", "fp32")
    if training_config is not None:
        if "precision" in training_config and training_config.get("precision") != stored_precision:
            raise ValueError(f"resume_training_config_mismatch:precision:expected={stored_precision}:got={training_config.get('precision')}")
        if strict_resume:
            required_tc_keys = (
                "precision", "grad_accum_steps", "warmup_steps", "learning_rate",
                "scheduler_type", "max_grad_norm", "min_lr_ratio", "grad_checkpointing",
                "batch_size", "sequence_length", "corpus_verified",
            )
            for key in required_tc_keys:
                if key not in training_config:
                    raise ValueError(f"resume_training_config_missing_current_keys:{key}")
                if key not in stored_training:
                    raise ValueError(f"resume_training_config_missing_in_checkpoint:{key}")
                if training_config.get(key) != stored_training.get(key):
                    raise ValueError(f"resume_training_config_mismatch:{key}")
            # total_steps/scheduler_total_steps: accept historical naming, require comparability when strict
            cur_total = training_config.get("total_steps", training_config.get("scheduler_total_steps"))
            stored_total = stored_training.get("total_steps", stored_training.get("scheduler_total_steps"))
            if cur_total is None:
                raise ValueError("resume_training_config_missing_current_keys:total_steps")
            if stored_total is None:
                raise ValueError("resume_training_config_missing_in_checkpoint:total_steps")
            if cur_total != stored_total:
                raise ValueError("resume_training_config_mismatch:total_steps")
    scaler_required = (stored_precision == "fp16") or bool(training_config and training_config.get("precision") == "fp16")
    # scheduler/scaler/optimizer presence and state checks (strict)
    _sched_type = None
    if isinstance(training_config, dict):
        _sched_type = training_config.get("scheduler_type")
    if _sched_type is None:
        _sched_type = stored_training.get("scheduler_type")
    _scheduler_expected = bool(_sched_type) and _sched_type != "none"
    if scaler_required:
        if scaler is None:
            raise ValueError("resume_requires_grad_scaler")
        if payload.get("grad_scaler_state") is None:
            if strict_resume:
                raise ValueError("resume_missing_grad_scaler_state")
            recovery_warnings.append("legacy_grad_scaler_state_missing")
        else:
            try:
                scaler.load_state_dict(payload["grad_scaler_state"])
            except Exception as e:
                if strict_resume:
                    raise
                recovery_warnings.append(f"legacy_grad_scaler_restore_failed:{e}")
    else:
        if scaler is not None:
            raise ValueError("resume_grad_scaler_not_applicable")
    if strict_resume and _scheduler_expected and scheduler is None:
        raise ValueError("resume_requires_scheduler")
    if scheduler is not None:
        if payload.get("scheduler_state") is not None:
            scheduler.load_state_dict(payload["scheduler_state"])
        else:
            if strict_resume and _scheduler_expected:
                raise ValueError("resume_missing_scheduler_state")
            if strict_resume and not _scheduler_expected:
                raise ValueError("resume_requires_scheduler")
            recovery_warnings.append("legacy_scheduler_state_missing")
    load_full_state_dict(model, payload["model_state"])
    if optimizer is not None:
        load_full_optimizer_state_dict(model, optimizer, payload["optimizer_state"])
    rng_status = {"python": "NOT_PRESENT", "torch_cpu": "NOT_PRESENT", "numpy": "NOT_PRESENT", "cuda": "NOT_PRESENT", "reproducibility": "PARTIAL", "details": []}
    # Python RNG
    try:
        py_state = payload.get("python_rng_state")
        if py_state is not None:
            if isinstance(py_state, (list, tuple)) and len(py_state) == 3 and isinstance(py_state[1], list):
                random.setstate((py_state[0], tuple(py_state[1]), py_state[2]))
            else:
                random.setstate(py_state)
            rng_status["python"] = "RESTORED"
        else:
            rng_status["python"] = "MISSING"
            if strict_resume:
                raise ValueError("resume_missing_rng_state:python")
            recovery_warnings.append("legacy_python_rng_state_missing")
    except ValueError:
        raise
    except Exception as e:
        rng_status["python"] = "FAILED"
        rng_status["details"].append(f"python_rng_restore_failed:{e}")
        if strict_resume:
            raise ValueError(f"resume_rng_restore_failed_python:{e}") from e
        recovery_warnings.append("legacy_python_rng_restore_failed")
    # Torch CPU RNG
    try:
        tr_state = payload.get("rng_state")
        if tr_state is not None:
            if isinstance(tr_state, torch.Tensor):
                torch.random.set_rng_state(tr_state.to(dtype=torch.uint8).cpu())
            else:
                torch.random.set_rng_state(torch.tensor(tr_state, dtype=torch.uint8))
            rng_status["torch_cpu"] = "RESTORED"
        else:
            rng_status["torch_cpu"] = "MISSING"
            if strict_resume:
                raise ValueError("resume_missing_rng_state:torch_cpu")
            recovery_warnings.append("legacy_torch_cpu_rng_state_missing")
    except ValueError:
        raise
    except Exception as e:
        rng_status["torch_cpu"] = "FAILED"
        rng_status["details"].append(f"torch_cpu_rng_restore_failed:{e}")
        if strict_resume:
            raise ValueError(f"resume_rng_restore_failed_torch_cpu:{e}") from e
        recovery_warnings.append("legacy_torch_cpu_rng_restore_failed")
    # NumPy RNG
    np_state = payload.get("numpy_rng_state")
    if np_state is not None:
        try:
            import numpy as _np
        except Exception:
            rng_status["numpy"] = "NOT_VERIFIABLE"
            if strict_resume:
                raise ValueError("resume_rng_restore_failed_numpy_unavailable")
            recovery_warnings.append("legacy_numpy_rng_not_verifiable")
        else:
            try:
                if isinstance(np_state, dict):
                    algo = np_state.get("algo", np_state.get("algorithm"))
                    state = np_state.get("state", np_state.get("keys"))
                    pos = np_state.get("pos", np_state.get("position", 0))
                    has_gauss = np_state.get("has_gauss", 0)
                    cached = np_state.get("cached_gaussian", 0.0)
                else:
                    algo, state, pos, has_gauss, cached = np_state[0], np_state[1], np_state[2], np_state[3], np_state[4]
                _np.random.set_state((str(algo), _np.array(state, dtype=_np.uint32), int(pos), int(has_gauss), float(cached)))
                rng_status["numpy"] = "RESTORED"
            except Exception as e:
                rng_status["numpy"] = "FAILED"
                rng_status["details"].append(f"numpy_rng_restore_failed:{e}")
                if strict_resume:
                    raise ValueError(f"resume_rng_restore_failed_numpy:{e}") from e
                recovery_warnings.append("legacy_numpy_rng_restore_failed")
    else:
        rng_status["numpy"] = "NOT_VERIFIABLE"
        recovery_warnings.append("legacy_numpy_rng_state_missing")
    # CUDA RNG
    cuda_state = payload.get("cuda_rng_state")
    if cuda_state is not None:
        if not torch.cuda.is_available():
            rng_status["cuda"] = "NOT_VERIFIABLE"
            if strict_resume:
                raise ValueError("resume_rng_cuda_not_verifiable_no_cuda")
            recovery_warnings.append("legacy_cuda_rng_not_verifiable")
        else:
            try:
                if isinstance(cuda_state, list):
                    states = []
                    for s in cuda_state:
                        states.append(s.to(dtype=torch.uint8).cpu() if isinstance(s, torch.Tensor) else torch.tensor(s, dtype=torch.uint8))
                    if len(states) != torch.cuda.device_count():
                        raise ValueError("resume_cuda_rng_device_count_mismatch")
                    # prefer set_rng_state_all when available
                    if hasattr(torch.cuda, 'set_rng_state_all'):
                        torch.cuda.set_rng_state_all(states)
                    else:
                        for i, st in enumerate(states):
                            torch.cuda.set_rng_state(st, i)
                else:
                    st = cuda_state.to(dtype=torch.uint8).cpu() if isinstance(cuda_state, torch.Tensor) else torch.tensor(cuda_state, dtype=torch.uint8)
                    if torch.cuda.device_count() != 1:
                        raise ValueError("resume_cuda_rng_device_count_mismatch")
                    torch.cuda.set_rng_state(st)
                rng_status["cuda"] = "RESTORED"
            except ValueError as e:
                rng_status["cuda"] = "FAILED"
                rng_status["details"].append(f"cuda_rng_restore_failed:{e}")
                if strict_resume:
                    msg = str(e)
                    if "resume_cuda_rng_device_count_mismatch" in msg:
                        raise ValueError(f"resume_rng_restore_failed_cuda:{msg}") from e
                    raise
                recovery_warnings.append("legacy_cuda_rng_restore_failed")
            except Exception as e:
                rng_status["cuda"] = "FAILED"
                rng_status["details"].append(f"cuda_rng_restore_failed:{e}")
                if strict_resume:
                    raise ValueError(f"resume_rng_restore_failed_cuda:{e}") from e
                recovery_warnings.append("legacy_cuda_rng_restore_failed")
    else:
        rng_status["cuda"] = "NOT_VERIFIABLE" if torch.cuda.is_available() else "BLOCKED"
        recovery_warnings.append("legacy_cuda_rng_state_missing")
    recovery = {
        "mode": recovery_mode,
        "strict_resume": bool(strict_resume),
        "allow_legacy_incomplete": bool(allow_legacy_incomplete),
        "is_reproducible_resume": False,
        "reproducibility_state": "PARTIAL",
        "rng": rng_status,
        "warnings": recovery_warnings,
        "incomplete": True if recovery_warnings or not strict_resume else False,
    }
    ds = payload.get("dataset_state")
    return int(payload["step"]), payload.get("metrics") or {}, recovery, ds


def _validate_resume_topology(resume_path, distributed_state, *, checkpoint_backend_hint=None):
    """Fail closed for unverified distributed resume paths.

    Legacy/full-gather distributed resume remains NOT_VERIFIED. A collective DCP
    resume path is permitted only when explicitly selected and the checkpoint is a
    DCP pointer; strict preflight (rank snapshot/topology/stream cursor) and
    collective load still gate correctness.
    """
    if not (resume_path and bool(getattr(distributed_state, "is_distributed", False))):
        return
    pstr = str(resume_path)
    is_dcp = pstr.endswith('.dcp.json') or os.path.exists(pstr + '.dcp.json')
    if checkpoint_backend_hint == 'dcp' or is_dcp:
        return
    raise NotImplementedError("distributed_resume_not_verified")


def _validate_resume_rank_snapshot_preflight(
    resume_payload, distributed_state, *, device, strategy, streaming,
    train_stream_spec, tokenizer_hash, sequence_length, data_parallel_size,
    tensor_parallel_size=1, pipeline_parallel_size=1,
):
    """Validate the current process' saved snapshot before checkpoint state mutates.

    This is preflight only: it deliberately does not restore RNG, generator or
    iterator state. Distributed resume remains blocked by the topology guard.
    """
    if not isinstance(resume_payload, dict):
        raise ValueError("resume_payload_must_be_object")
    bundle = resume_payload.get("rank_snapshot_bundle")
    if bundle is None:
        return None  # explicitly supported legacy/single-process checkpoint
    backend_name = getattr(distributed_state, "backend", None) or "single-process"
    strategy_name = strategy or "none"
    topology_fingerprint = sha256_text(stable_json({
        "world_size": int(distributed_state.world_size),
        "backend": backend_name,
        "strategy": strategy_name,
        "device_type": torch.device(device).type,
        "pipeline_parallel_size": int(pipeline_parallel_size),
        "data_parallel_size": int(data_parallel_size),
        "tensor_parallel_size": int(tensor_parallel_size),
    }))
    expected_stream_cursor = None
    if streaming:
        dataset_state = resume_payload.get("dataset_state")
        if not isinstance(dataset_state, dict):
            raise ValueError("resume_missing_dataset_state_for_streaming")
        expected_stream_cursor = {
            "source_fingerprint": train_stream_spec.fingerprint(),
            "stream_plan_hash": dataset_state.get("stream_plan_sha256"),
            "tokenizer_hash": tokenizer_hash,
            "sequence_length": int(sequence_length),
            "windows_consumed": dataset_state.get("windows_consumed"),
        }
    return prepare_rank_local_restore(
        bundle,
        rank=int(distributed_state.rank),
        world_size=int(distributed_state.world_size),
        backend=backend_name,
        strategy=strategy_name,
        topology_fingerprint=topology_fingerprint,
        step=int(resume_payload.get("step", -1)),
        expected_stream_cursor=expected_stream_cursor,
    )


def _checkpoint_candidates_present(output_dir):
    if not output_dir or not os.path.isdir(output_dir):
        return False
    try:
        for name in os.listdir(output_dir):
            if name in ("checkpoint-last.pt", "checkpoint-interrupt.pt"):
                return True
            if name.startswith("checkpoint-") and (name.endswith(".pt") or name.endswith(".dcp.json")):
                return True
            if name.endswith(".dcp.json"):
                return True
    except Exception:
        return False
    return False


def discover_latest_checkpoint(output_dir):
    """Return the highest-step fully verified checkpoint in output_dir, or None.

    Every candidate is read and verified; corrupted, incomplete or unreadable
    candidates are skipped and never selected. Among verified checkpoints the
    highest committed step wins (mtime only breaks ties), so an older copied
    file with a newer timestamp cannot shadow a newer committed step.
    """
    if not output_dir or not os.path.isdir(output_dir):
        return None
    candidates = []  # (mtime, step_hint, path)
    try:
        for name in os.listdir(output_dir):
            full = os.path.join(output_dir, name)
            step_hint = -1
            if name == "checkpoint-last.pt" or name == "checkpoint-interrupt.pt":
                pass
            elif name.startswith("checkpoint-") and name.endswith(".pt"):
                mid = name[len("checkpoint-"):-3]
                if mid.isdigit():
                    step_hint = int(mid)
                else:
                    continue
            elif name.endswith(".dcp.json"):
                pass
            else:
                continue
            try:
                mt = os.path.getmtime(full)
            except Exception:
                mt = 0
            candidates.append((mt, step_hint, full))
    except Exception:
        return None
    verified = []  # (step, mtime, path)
    for mt, _sh, path in candidates:
        try:
            info = read_training_checkpoint(path)
            payload = info.get("payload") or {}
            st = payload.get("step")
            if isinstance(st, int) and not isinstance(st, bool) and st >= 0:
                verified.append((st, mt, path))
        except Exception:
            continue
    if not verified:
        return None
    verified.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return verified[0][2]


def _validate_resume_budget_alignment(resume_step, budget_directory, *, label):
    """Reject a checkpoint whose committed step exceeds a visible budget record.

    A checkpoint ahead of the budget state means the two records describe
    different run histories; continuing would silently under-count spend or
    resume past a stop boundary. Missing state is allowed, corrupt state and
    step skew fail closed.
    """
    state = read_budget_state(budget_directory)
    if not isinstance(state, dict):
        return
    last_step = state.get("last_step")
    if (isinstance(last_step, int) and not isinstance(last_step, bool)
            and last_step >= 0 and int(resume_step) > last_step):
        scope = f"{label}_" if label else ""
        raise ValueError(
            f"resume_checkpoint_step_exceeds_{scope}budget_state_last_step"
        )



def _collective_authorize_training_start(output_dir, *, allow_resume_after_preventive_stop,
                                         override_reference, distributed_state, context):
    local_error = None
    info = None
    try:
        info = authorize_training_start(
            output_dir,
            allow_resume_after_preventive_stop=allow_resume_after_preventive_stop,
            override_reference=override_reference,
            rank=int(distributed_state.rank),
            context=context,
        )
    except Exception as exc:
        local_error = str(exc) or f"{type(exc).__name__}:preventive_stop_check_failed"
    if distributed_state.is_distributed and dist.is_available() and dist.is_initialized():
        try:
            any_preventive_block = any_rank_true(local_error is not None)
            if any_preventive_block:
                messages = all_gather_objects(local_error)
                local_error = next(
                    (message for message in messages if message),
                    "training_stopped_preventive_resume_blocked:peer_rank_reported_stop",
                )
        except Exception as exc:
            raise RuntimeError(
                f"preventive_stop_coordination_failed:{type(exc).__name__}:{exc}"
            ) from None
    if local_error is not None:
        raise PreventiveStopError(local_error)
    return info


def _train_native_impl(config, tokenizer, train_texts, validation_texts, *, output_dir,
                       steps=1000, batch_size=16, learning_rate=3e-4, eval_interval=100,
                       eval_batches=10, checkpoint_interval=500, resume=None, device=None,
                       corpus_manifest_hash=None, warmup_steps=0,
                       scheduler_type="cosine", grad_accum_steps=1, precision="fp32",
                       max_grad_norm=1.0, min_lr_ratio=0.1, enforce_memory_check=True,
                       allow_memory_override=False, save_interrupt=True, grad_checkpointing=False,
                       attention_backend="sdpa", strict_attention_backend=False,
                       distributed_config=None, health_monitor=None,
                       enable_health_checks=True, max_wall_clock_seconds=None,
                       gpu_hourly_cost=None, save_interrupt_on_oom=True,
                       train_stream_spec=None, validation_stream_spec=None,
                       scheduler_total_steps=None, authorization_revalidator=None,
                       checkpoint_backend="legacy",
                       session_budget_usd=None, project_budget_usd=None,
                       project_budget_ledger=None, budget_margin_ratio=0.10,
                       budget_margin_usd=0.05,
                       grad_checkpoint_every_n_layers=1, grad_checkpoint_last_n_layers=0,
                       auto_resume=False,
                       persistent_backend=None, persistent_local_dir=None, persistent_s3_uri=None,
                       persistent_s3_endpoint_url=None, persistent_s3_region=None,
                       allow_resume_after_preventive_stop=False,
                       preventive_stop_override_reference=None,
                       _corpus_verified=False):
    """Internal training implementation.

    ``_corpus_verified`` is controlled only by internal flows after manifest
    verification. Public callers must use ``train_native`` or ``train_from_manifest``.
    """
    corpus_verified = bool(_corpus_verified)
    if corpus_verified and not corpus_manifest_hash:
        raise ValueError("verified_corpus_requires_manifest_hash")
    if steps < 1 or batch_size < 1 or learning_rate <= 0:
        raise ValueError("steps_batch_size_and_learning_rate_must_be_positive")
    if eval_interval < 1 or eval_batches < 1:
        raise ValueError("evaluation_intervals_must_be_positive")
    if checkpoint_interval < 0:
        raise ValueError("checkpoint_interval_must_not_be_negative")
    if grad_accum_steps < 1:
        raise ValueError("grad_accum_steps_must_be_positive")
    if max_grad_norm <= 0:
        raise ValueError("max_grad_norm_must_be_positive")
    if max_wall_clock_seconds is not None and (
            not isinstance(max_wall_clock_seconds, (int, float))
            or isinstance(max_wall_clock_seconds, bool)
            or not math.isfinite(max_wall_clock_seconds)
            or max_wall_clock_seconds <= 0):
        raise ValueError("invalid_max_wall_clock_seconds")
    if gpu_hourly_cost is not None and (
            not isinstance(gpu_hourly_cost, (int, float))
            or isinstance(gpu_hourly_cost, bool)
            or not math.isfinite(gpu_hourly_cost)
            or gpu_hourly_cost < 0):
        raise ValueError("invalid_gpu_hourly_cost")
    for name, value in (
        ("session_budget_usd", session_budget_usd),
        ("project_budget_usd", project_budget_usd),
        ("budget_margin_ratio", budget_margin_ratio),
        ("budget_margin_usd", budget_margin_usd),
    ):
        if value is not None and (
                not isinstance(value, (int, float))
                or isinstance(value, bool)
                or not math.isfinite(value)
                or value < 0):
            raise ValueError(f"invalid_{name}")
    os.makedirs(output_dir, exist_ok=True)
    preventive_override_info = None
    config.validate()
    dconfig = distributed_config or DistributedConfig()
    dconfig.validate()
    if getattr(dconfig, "pipeline_parallel_size", 1) != 1:
        if checkpoint_backend != "dcp":
            raise ValueError("pipeline_parallel_requires_dcp_checkpoint")
        if dconfig.tensor_parallel_size != 1 or dconfig.data_parallel_size != 1:
            raise ValueError("pipeline_parallel_composed_parallelism_not_implemented")
        if dconfig.strategy in ("fsdp", "zero"):
            raise ValueError("pipeline_parallel_strategy_not_supported")
    streaming = train_stream_spec is not None or validation_stream_spec is not None
    if streaming:
        if train_stream_spec is None or validation_stream_spec is None:
            raise ValueError("streaming_requires_train_and_validation_sources")
        if train_stream_spec.split != "train" or validation_stream_spec.split != "validation":
            raise ValueError("stream_source_split_mismatch")
        if train_stream_spec.sequence_length != config.context_length or validation_stream_spec.sequence_length != config.context_length:
            raise ValueError("stream_sequence_length_must_match_context_length")
        train_data = val_data = None
    else:
        if not validation_texts:
            raise ValueError("validation_corpus_required")
        train_data = encode_texts(tokenizer, train_texts)
        val_data = encode_texts(tokenizer, validation_texts)
        if train_data.numel() <= config.context_length:
            raise ValueError("training_tokens_must_exceed_context_length")
        if val_data.numel() <= config.context_length:
            raise ValueError("validation_tokens_must_exceed_context_length")
    device = resolve_device(device)
    distributed_state = init_process_group(dconfig, device=device)
    preventive_override_info = _collective_authorize_training_start(
        output_dir,
        allow_resume_after_preventive_stop=allow_resume_after_preventive_stop,
        override_reference=preventive_stop_override_reference,
        distributed_state=distributed_state,
        context="train_native",
    )
    if distributed_state.is_distributed and distributed_state.device.startswith("cuda"):
        device = distributed_state.device
    data_rank = int(getattr(distributed_state, "dp_rank", distributed_state.rank))
    data_world_size = int(getattr(distributed_state, "dp_world_size", distributed_state.world_size))
    if streaming:
        train_stream_spec = replace(
            train_stream_spec, rank=data_rank,
            world_size=data_world_size,
        )
        validation_stream_spec = replace(
            validation_stream_spec, rank=data_rank,
            world_size=data_world_size,
        )
    seed_everything(config.seed)
    dtype = precision_dtype(precision, device)
    # resolve attention backend selection (runtime dispatch not verified for native model)
    from .resource_estimate import resolve_attention_backend
    backend_selection = resolve_attention_backend(attention_backend, device=device, precision=precision, strict=strict_attention_backend, n_heads=getattr(config, "n_heads", 1), head_dim=getattr(config, "head_dim", 0), sequence_length=getattr(config, "context_length", 0))
    memory_check = None
    estimate = estimate_for_config(config, batch_size=batch_size, precision=precision, grad_accum_steps=grad_accum_steps, grad_checkpointing=grad_checkpointing, attention_backend=attention_backend, device=device, strict_backend=strict_attention_backend)
    backend_selection = estimate.backend_selection
    if enforce_memory_check and torch.device(device).type == "cuda":
        device_index = torch.device(device).index
        if device_index is None:
            device_index = torch.cuda.current_device()
        free_bytes, total_bytes = torch.cuda.mem_get_info(device_index)
        gib = 1024 ** 3
        memory_check = evaluate_memory_fit(
            estimate,
            total_memory_gib=total_bytes / gib,
            free_memory_gib=free_bytes / gib,
            safety_margin=0.1,
            allow_override=allow_memory_override,
        )
    elif enforce_memory_check and torch.device(device).type != "cuda":
        memory_check = {"class":"estimated_memory_fit","sufficient":None,"reason":"cuda_memory_not_measurable_on_non_cuda_device","estimate": estimate.to_dict(), "attention_backend": backend_selection, "is_measured": False}
    fsdp_param_init_fn = None
    use_fsdp_meta_init = (
        dconfig.strategy == "fsdp"
        and distributed_state.is_distributed
        and torch.device(device).type == "cuda"
    )
    if use_fsdp_meta_init:
        # Keep the full 30B parameter set on meta; FSDP materializes one
        # auto-wrapped module at a time directly on its owning GPU before sharding.
        with torch.device("meta"):
            base_model = AtomicTorchDecoder(
                config, attention_backend=backend_selection.get("selected")
            )
        fsdp_param_init_fn = lambda module: initialize_fsdp_meta_module(
            module, device=device, init_std=config.init_std,
        )
    else:
        base_model = AtomicTorchDecoder(
            config, attention_backend=backend_selection.get("selected")
        ).to(device)
    base_model.gradient_checkpointing = bool(grad_checkpointing)
    try:
        base_model.gradient_checkpointing_every_n_layers = max(1, int(grad_checkpoint_every_n_layers))
        base_model.gradient_checkpointing_last_n_layers = max(0, int(grad_checkpoint_last_n_layers))
    except Exception:
        pass
    # align recorded effective backend with selection (runtime dispatch not verified)
    base_model.attention_backend_requested = backend_selection.get("requested")
    base_model.attention_backend_selected = backend_selection.get("selected")
    base_model.attention_backend_effective = backend_selection.get("effective")
    base_model.attention_backend_effective_verified = bool(backend_selection.get("effective_verified", False))
    if getattr(distributed_state, "is_tensor_parallel", False):
        base_model.tensor_parallelize(
            int(distributed_state.tp_world_size), int(distributed_state.tp_rank),
            group=getattr(distributed_state, "tp_group", None),
        )
    if getattr(distributed_state, "is_tensor_parallel", False) and checkpoint_backend != "dcp":
        raise ValueError("tensor_parallel_requires_dcp_checkpoint")
    pipeline_runtime = None
    model = None
    if getattr(distributed_state, "is_pipeline_parallel", False):
        if grad_checkpointing:
            raise ValueError("pipeline_parallel_grad_checkpointing_not_implemented")
        if grad_accum_steps != 1:
            raise ValueError("pipeline_parallel_grad_accum_steps_not_supported")
        if streaming and train_stream_spec is not None:
            # Each PP stage participates in the same microbatch schedule; only
            # stage 0 consumes input IDs and last stage consumes targets/loss.
            # Do not shard the stream by PP rank.
            train_stream_spec = replace(train_stream_spec, rank=data_rank, world_size=data_world_size)
            validation_stream_spec = replace(validation_stream_spec, rank=data_rank, world_size=data_world_size)
        stage_count = int(distributed_state.pp_world_size)
        stage_index = int(distributed_state.pp_rank)
        stage_model = base_model.build_pipeline_stage(stage_index, stage_count).to(device)
        from torch.distributed.pipelining import PipelineStage, ScheduleGPipe
        pp_group = getattr(distributed_state, "pp_group", None) or dist.group.WORLD
        pipe_stage = PipelineStage(stage_model, stage_index, stage_count, device=torch.device(device), group=pp_group)
        n_microbatches = int(batch_size)
        if n_microbatches < 1:
            raise ValueError("pipeline_parallel_requires_positive_batch_size")
        def _pp_loss_fn(output, target):
            # output from last stage is logits tensor (or tuple with logits)
            logits = output[0] if isinstance(output, (tuple, list)) else output
            loss = F.cross_entropy(logits.reshape(-1, logits.size(-1)), target.reshape(-1))
            aux = getattr(stage_model, "last_aux_loss", None)
            if aux is not None:
                loss = loss + aux
            return loss
        schedule = ScheduleGPipe(pipe_stage, n_microbatches=n_microbatches, loss_fn=_pp_loss_fn)
        pipeline_runtime = {
            "stage": pipe_stage,
            "schedule": schedule,
            "stage_model": stage_model,
            "stage_index": stage_index,
            "stage_count": stage_count,
            "pp_group": pp_group,
            "n_microbatches": n_microbatches,
            "last_stage": stage_index == stage_count - 1,
            "first_stage": stage_index == 0,
        }
        model = stage_model
    else:
        model = wrap_model(base_model, distributed_state, dconfig, device=device,
                             precision=precision, param_init_fn=fsdp_param_init_fn)
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate, betas=(0.9, 0.95), weight_decay=0.1)
    data_generator = torch.Generator()
    data_generator.manual_seed(config.seed + data_rank * 1_000_003)
    health = health_monitor
    if health is None and enable_health_checks:
        health = TrainingHealthMonitor()
    if streaming:
        corpus_hash = sha256_text(
            "atomic-stream-corpus-v1\n"
            + (corpus_manifest_hash or "unmanifested")
            + "\n" + train_stream_spec.fingerprint()
            + "\n" + validation_stream_spec.fingerprint()
        )
    else:
        corpus_hash = sha256_text((corpus_manifest_hash or "unmanifested") + "\n" + "\n".join(train_texts) + "\n--VALIDATION--\n" + "\n".join(validation_texts or []))
    tokenizer_hash = tokenizer.hash()
    # Auto-discover latest valid checkpoint when requested and no explicit resume path.
    if auto_resume and not resume:
        try:
            found = discover_latest_checkpoint(output_dir)
        except Exception as exc:
            raise ValueError(f"auto_resume_checkpoint_discovery_failed:{type(exc).__name__}") from exc
        if found:
            resume = found
        elif _checkpoint_candidates_present(output_dir):
            raise ValueError("auto_resume_no_valid_checkpoint:incomplete_or_corrupt_checkpoint_present")
    resume_dataset_state = None
    if resume:
        resume_source_dir = os.path.dirname(os.path.abspath(resume))
        if os.path.abspath(resume_source_dir) != os.path.abspath(output_dir):
            resume_override_info = _collective_authorize_training_start(
                resume_source_dir,
                allow_resume_after_preventive_stop=allow_resume_after_preventive_stop,
                override_reference=preventive_stop_override_reference,
                distributed_state=distributed_state,
                context="resume_source",
            )
            if resume_override_info is not None and preventive_override_info is None:
                preventive_override_info = resume_override_info
        resume_payload = read_training_checkpoint(resume)["payload"]
        if preventive_override_info is None:
            checkpoint_override_info = authorize_checkpoint_resume(
                output_dir,
                checkpoint=resume_payload,
                allow_resume_after_preventive_stop=allow_resume_after_preventive_stop,
                override_reference=preventive_stop_override_reference,
                rank=int(distributed_state.rank),
                context="resume_checkpoint",
            )
            if checkpoint_override_info is not None:
                preventive_override_info = checkpoint_override_info
        start_step = int(resume_payload.get("step", 0))
        resume_dataset_state = resume_payload.get("dataset_state")
        # The checkpoint and both the destination and source budget records must
        # describe the same history before any state is loaded or advanced.
        _validate_resume_budget_alignment(start_step, output_dir, label="")
        if os.path.abspath(resume_source_dir) != os.path.abspath(output_dir):
            _validate_resume_budget_alignment(
                start_step, resume_source_dir, label="resume_source"
            )
    else:
        resume_payload = None
        start_step = 0
    initial_windows_consumed = 0
    if streaming and resume_dataset_state is not None:
        if not isinstance(resume_dataset_state, dict):
            raise ValueError("invalid_resume_dataset_state")
        if resume_dataset_state.get("format") != "atomic-stream-dataset-state-v1":
            raise ValueError("unsupported_resume_dataset_state_format")
        if resume_dataset_state.get("source_fingerprint") != train_stream_spec.fingerprint():
            raise ValueError("resume_stream_source_fingerprint_mismatch")
        if resume_dataset_state.get("world_size") != int(distributed_state.world_size):
            raise ValueError("resume_stream_world_size_mismatch")
        initial_windows_consumed = resume_dataset_state.get("windows_consumed")
        if not isinstance(initial_windows_consumed, int) or isinstance(initial_windows_consumed, bool) or initial_windows_consumed < 0:
            raise ValueError("invalid_resume_windows_consumed")
    elif streaming and resume and resume_dataset_state is None:
        raise ValueError("resume_missing_dataset_state_for_streaming")
    elif not streaming and resume_dataset_state is not None:
        raise ValueError("resume_dataset_state_requires_streaming_mode")
    requested_end_step = start_step + steps
    saved_scheduler_total_steps = None
    if resume_payload is not None:
        saved_scheduler_total_steps = (resume_payload.get("training") or {}).get("scheduler_total_steps")
        if saved_scheduler_total_steps is not None and (
            not isinstance(saved_scheduler_total_steps, int) or isinstance(saved_scheduler_total_steps, bool)
        ):
            raise ValueError("invalid_checkpoint_scheduler_total_steps")
    if scheduler_total_steps is not None:
        if (not isinstance(scheduler_total_steps, int) or isinstance(scheduler_total_steps, bool)
                or scheduler_total_steps < requested_end_step):
            raise ValueError("invalid_scheduler_total_steps")
        if saved_scheduler_total_steps is not None and scheduler_total_steps != saved_scheduler_total_steps:
            raise ValueError("resume_scheduler_horizon_mismatch")
        total_steps = scheduler_total_steps
    elif saved_scheduler_total_steps is not None:
        if saved_scheduler_total_steps < requested_end_step:
            raise ValueError("resume_exceeds_scheduler_horizon")
        total_steps = saved_scheduler_total_steps
    else:
        total_steps = requested_end_step
    scheduler = build_scheduler(optimizer, total_steps, warmup_steps, scheduler_type, min_lr_ratio)
    use_scaler = precision == "fp16"
    scaler = torch.amp.GradScaler("cuda", enabled=use_scaler) if use_scaler else None
    training_config = {
        "precision": precision,
        "grad_accum_steps": int(grad_accum_steps),
        "warmup_steps": int(warmup_steps),
        "scheduler_type": scheduler_type,
        "max_grad_norm": float(max_grad_norm),
        "min_lr_ratio": float(min_lr_ratio),
        "grad_checkpointing": bool(grad_checkpointing),
        "batch_size": int(batch_size),
        "sequence_length": int(config.context_length),
        "learning_rate": float(learning_rate),
        "device": str(device),
        "attention_backend_requested": backend_selection.get("requested"),
        "attention_backend_selected": backend_selection.get("selected"),
        "attention_backend_effective": backend_selection.get("effective"),
        "attention_backend_effective_verified": bool(backend_selection.get("effective_verified", False)),
        "corpus_verified": bool(corpus_verified),
        "scheduler_total_steps": int(total_steps),
        "total_steps": int(total_steps),
        "grad_checkpoint_every_n_layers": int(grad_checkpoint_every_n_layers),
        "grad_checkpoint_last_n_layers": int(grad_checkpoint_last_n_layers),
    }
    distributed_info = distributed_state.to_dict()
    recovery_info = None
    os.makedirs(output_dir, exist_ok=True)
    budget_controller = None
    if (session_budget_usd is not None) or (project_budget_usd is not None) or (project_budget_ledger is not None):
        from .training_budget import BudgetController, BudgetState, load_project_accumulated_spent
        ledger_path = project_budget_ledger or os.path.join(output_dir, "budget_ledger.jsonl")
        # Single-writer: only rank 0 reads/writes budget state/ledger to avoid races.
        if distributed_state.rank == 0:
            project_acc = load_project_accumulated_spent(ledger_path) if project_budget_usd is not None else 0.0
            bs = BudgetState(
                session_budget_usd=session_budget_usd,
                project_budget_usd=project_budget_usd,
                project_accumulated_spent_usd=project_acc,
                accumulated_project_spent_usd_before_session=project_acc,
                gpu_hourly_cost_usd=gpu_hourly_cost,
                cost_pricing_unit="per_billed_unit_hour_operator_supplied_unverified",
                billed_unit_count=max(1, int(getattr(distributed_state, "world_size", 1) or 1)),
                world_size=max(1, int(getattr(distributed_state, "world_size", 1) or 1)),
                preventive_margin_ratio=float(budget_margin_ratio),
                preventive_margin_usd=float(budget_margin_usd),
                status="running",
            )
            budget_controller = BudgetController(output_dir, bs, ledger_path=ledger_path)
            budget_controller.persist()
    persistent_storage = None
    try:
        from .persistent_storage import PersistentStorage
        persistent_storage = PersistentStorage.from_env_or_args(
            backend=persistent_backend, local_mirror_dir=persistent_local_dir,
            s3_uri=persistent_s3_uri, s3_endpoint_url=persistent_s3_endpoint_url,
            s3_region=persistent_s3_region,
        )
    except Exception:
        persistent_storage = None
    stream_plan = None
    if streaming:
        stream_plan = plan_balanced_streams(
            train_stream_spec, validation_stream_spec, tokenizer, distributed_state,
            steps=steps, batch_size=batch_size, grad_accum_steps=grad_accum_steps,
            initial_train_windows=initial_windows_consumed, eval_batches=eval_batches,
            output_dir=output_dir,
        )
        if resume_dataset_state is not None:
            stored_plan = resume_dataset_state.get("stream_plan_sha256")
            if stored_plan is not None and stored_plan != stream_plan["plan_sha256"]:
                raise ValueError("resume_stream_plan_mismatch")
            stored_balanced = resume_dataset_state.get("balanced_windows")
            if stored_balanced is not None and int(stored_balanced) != int(stream_plan["training"]["balanced_windows"]):
                raise ValueError("resume_stream_balanced_windows_mismatch")
            if int(initial_windows_consumed) > int(stream_plan["training"]["balanced_windows"]):
                raise ValueError("resume_windows_exceed_balanced_stream")
    if resume:
        _validate_resume_topology(resume, distributed_state, checkpoint_backend_hint=checkpoint_backend)
        # Validate rank-indexed RNG/generator/stream metadata before the loader
        # mutates model, optimizer, scheduler or process RNG state.
        rank_restore_snapshot = _validate_resume_rank_snapshot_preflight(
            resume_payload, distributed_state, device=device,
            strategy=(distributed_state.strategy or dconfig.strategy or "none"),
            streaming=streaming, train_stream_spec=train_stream_spec,
            tokenizer_hash=tokenizer_hash, sequence_length=config.context_length,
            data_parallel_size=dconfig.data_parallel_size,
            tensor_parallel_size=dconfig.tensor_parallel_size,
            pipeline_parallel_size=dconfig.pipeline_parallel_size,
        )
        # All stream source/plan/cursor checks have completed before checkpoint state is loaded.
        expected_distributed_topology = {
            "world_size": int(distributed_state.world_size),
            "data_parallel_size": int(getattr(distributed_state, "dp_world_size", dconfig.data_parallel_size)),
            "tensor_parallel_size": int(getattr(distributed_state, "tp_world_size", dconfig.tensor_parallel_size)),
            "pipeline_parallel_size": int(getattr(distributed_state, "pp_world_size", dconfig.pipeline_parallel_size)),
        }
        resume_result = load_training_checkpoint(resume, model, optimizer, tokenizer_hash=tokenizer_hash,
            corpus_hash=corpus_hash, config=config, device=device, scheduler=scheduler,
            scaler=scaler, training_config=training_config, strict_resume=True,
            expected_distributed_topology=expected_distributed_topology)
        # The topology guard above currently permits only single-process resume.
        # Apply the validated rank-local RNG and sampler generator only after the
        # model/optimizer/scheduler checkpoint load has completed successfully.
        if rank_restore_snapshot is not None:
            restore_rank_local_rng(rank_restore_snapshot, data_generator=data_generator)
        start_step = int(resume_result[0])
        recovery_info = resume_result[2]
        ds = resume_result[3] if len(resume_result) >= 4 else None
        if isinstance(ds, dict) and "windows_consumed" in ds:
            initial_windows_consumed = int(ds.get("windows_consumed") or 0)
    history = []
    interrupted = False
    preventive_stop_recorded = False
    last_step = start_step
    run_started = time.time()
    tokens_per_step = batch_size * config.context_length * grad_accum_steps * max(1, data_world_size)

    if streaming:
        train_stream = StreamingTokenWindows(train_stream_spec, tokenizer)
        balanced_windows = int(stream_plan["training"]["balanced_windows"])
        remaining_windows = balanced_windows - int(initial_windows_consumed)
        train_batcher = StreamBatchIterator(
            train_stream, batch_size=batch_size, context_length=config.context_length,
            device=device, skip_windows=initial_windows_consumed,
            max_windows=remaining_windows,
        )
        windows_consumed = train_batcher.windows_consumed
        committed_windows_consumed = windows_consumed
    else:
        train_batcher = None
        windows_consumed = 0
        committed_windows_consumed = 0

    def current_dataset_state():
        if not streaming:
            return None
        return {
            "format": "atomic-stream-dataset-state-v1",
            "source_fingerprint": train_stream_spec.fingerprint(),
            "split": "train",
            "windows_consumed": int(committed_windows_consumed),
            "sequence_length": int(config.context_length),
            "tokenizer_hash": tokenizer_hash,
            "manifest_hash": corpus_manifest_hash,
            "rank": int(distributed_state.rank),
            "world_size": int(distributed_state.world_size),
            "stream_plan_sha256": stream_plan["plan_sha256"] if stream_plan else None,
            "balanced_windows": int(stream_plan["training"]["balanced_windows"]) if stream_plan else None,
            "required_windows": int(stream_plan["training"]["required_windows"]) if stream_plan else None,
        }

    def save_checkpoint(path, step, metrics):
        if authorization_revalidator is not None:
            authorization_revalidator()
        backend_name = distributed_state.backend or "single-process"
        strategy_name = distributed_state.strategy or dconfig.strategy or "none"
        topology_fingerprint = sha256_text(stable_json({
            "world_size": int(distributed_state.world_size),
            "backend": backend_name,
            "strategy": strategy_name,
            "device_type": torch.device(device).type,
            "pipeline_parallel_size": int(dconfig.pipeline_parallel_size),
            "data_parallel_size": int(dconfig.data_parallel_size),
            "tensor_parallel_size": int(dconfig.tensor_parallel_size),
        }))
        stream_cursor = None
        if streaming:
            stream_cursor = {
                "source_fingerprint": train_stream_spec.fingerprint(),
                "stream_plan_hash": stream_plan["plan_sha256"],
                "tokenizer_hash": tokenizer_hash,
                "sequence_length": int(config.context_length),
                "windows_consumed": int(committed_windows_consumed),
            }
        try:
            local_capture = {
                "ok": True,
                "snapshot": capture_rank_local_snapshot(
                    step=int(step), rank=int(distributed_state.rank),
                    world_size=int(distributed_state.world_size), backend=backend_name,
                    strategy=strategy_name, topology_fingerprint=topology_fingerprint,
                    data_generator=data_generator, stream_cursor=stream_cursor,
                ),
            }
        except Exception as capture_error:
            # Report capture failure through the same collective so healthy
            # peers do not wait forever at all_gather_objects while one rank
            # has already raised locally.
            local_capture = {
                "ok": False,
                "rank": int(distributed_state.rank),
                "error": f"{type(capture_error).__name__}:{capture_error}",
            }
        gathered_capture_results = all_gather_objects(local_capture)
        capture_failures = [item for item in gathered_capture_results if not item.get("ok")]
        if capture_failures:
            failed_ranks = ",".join(str(item.get("rank")) for item in capture_failures)
            raise RuntimeError(f"rank_snapshot_capture_failed:ranks={failed_ranks}")
        gathered_snapshots = [item["snapshot"] for item in gathered_capture_results]
        rank_snapshot_bundle = validate_rank_snapshot_bundle({
            "format": "atomic-rank-snapshot-v1",
            "step": int(step),
            "world_size": int(distributed_state.world_size),
            "backend": backend_name,
            "strategy": strategy_name,
            "topology_fingerprint": topology_fingerprint,
            "complete": True,
            "capture_protocol_version": 1,
            "snapshots": gathered_snapshots,
        })
        if getattr(distributed_state, "is_pipeline_parallel", False) and checkpoint_backend != "dcp":
            raise ValueError("pipeline_parallel_requires_dcp_checkpoint")
        if dconfig.strategy == "fsdp" and distributed_state.is_distributed and checkpoint_backend != "dcp":
            raise ValueError("fsdp_requires_dcp_checkpoint_for_sharded_distributed_save")
        if checkpoint_backend == "dcp":
            # Collective DCP path: avoid full-state gather (critical for FSDP/sharded 30B path).
            state = None
            optim_state = None
        elif distributed_state.is_distributed:
            state = gather_full_state_dict(model)
            optim_state = gather_full_optimizer_state_dict(model, optimizer)
        else:
            state = model.state_dict()
            optim_state = optimizer.state_dict()

        # Revalidate after potentially expensive state gathering and before
        # any rank can publish the checkpoint. Every rank participates in the
        # status collective so a local grant failure cannot strand peers.
        if authorization_revalidator is not None:
            try:
                authorization_revalidator()
                authorization_status = {"ok": True, "rank": int(distributed_state.rank)}
            except Exception as authorization_error:
                authorization_status = {
                    "ok": False,
                    "rank": int(distributed_state.rank),
                    "error": f"{type(authorization_error).__name__}:{authorization_error}",
                }
            authorization_statuses = all_gather_objects(authorization_status)
            authorization_failures = [
                item for item in authorization_statuses if not item.get("ok")
            ]
            if authorization_failures:
                failed_ranks = ",".join(
                    str(item.get("rank")) for item in authorization_failures
                )
                raise RuntimeError(
                    f"checkpoint_authorization_revalidation_failed:ranks={failed_ranks}"
                )

        if checkpoint_backend == "legacy":
            if distributed_state.rank != 0:
                return None
            shim = _CheckpointShim(state, base_model)
            optim_shim = _OptimizerShim(optim_state)
            saved = _save_training_checkpoint(
                path, shim, optim_shim, step=step, config=config, tokenizer_hash=tokenizer_hash,
                corpus_hash=corpus_hash, metrics=metrics, scheduler=scheduler, scaler=scaler,
                precision=precision, grad_accum_steps=grad_accum_steps, warmup_steps=warmup_steps,
                scheduler_type=scheduler_type, max_grad_norm=max_grad_norm, min_lr_ratio=min_lr_ratio,
                corpus_verified=corpus_verified, grad_checkpointing=grad_checkpointing,
                batch_size=batch_size, learning_rate=learning_rate,
                dataset_manifest_hash=corpus_manifest_hash,
                dataset_state=current_dataset_state(),
                scheduler_total_steps=int(total_steps),
                rank_snapshot_bundle=rank_snapshot_bundle,
            )
            if persistent_storage and persistent_storage.enabled:
                try:
                    persistent_storage.sync_checkpoint_artifacts(output_dir, saved)
                except Exception:
                    pass
            return saved
        if getattr(distributed_state, "is_pipeline_parallel", False) and checkpoint_backend != "dcp":
            raise ValueError("pipeline_parallel_requires_dcp_checkpoint")
        if checkpoint_backend == "dcp":
            # Collective DCP save: all ranks must call. In single-process mode we
            # bootstrap a temporary local group; in distributed mode we use the
            # existing process group and must NOT destroy it.
            from . import dcp_experimental
            _dcp_inited_here = False
            if not (dist.is_available() and dist.is_initialized()):
                os.environ.setdefault("MASTER_ADDR", "127.0.0.1")
                os.environ.setdefault("MASTER_PORT", "29610")
                os.environ["RANK"] = "0"
                os.environ["WORLD_SIZE"] = "1"
                os.environ["LOCAL_RANK"] = "0"
                dist.init_process_group("gloo", rank=0, world_size=1)
                _dcp_inited_here = True
            try:
                extra = {
                    "format": "axyron-dcp-training-v1",
                    "step": int(step),
                    "global_step": int(step),
                    "config": asdict(config),
                    "config_hash": config.config_hash(),
                    "tokenizer_hash": tokenizer_hash,
                    "corpus_hash": corpus_hash,
                    "metrics": metrics,
                    "training": {
                        "precision": precision,
                        "grad_accum_steps": int(grad_accum_steps),
                        "warmup_steps": int(warmup_steps),
                        "scheduler_type": scheduler_type,
                        "max_grad_norm": float(max_grad_norm),
                        "min_lr_ratio": float(min_lr_ratio),
                        "grad_checkpointing": bool(grad_checkpointing),
                        "batch_size": int(batch_size),
                        "sequence_length": int(getattr(config, "context_length", 0) or 0),
                        "learning_rate": float(learning_rate),
                        "dataset_manifest_hash": corpus_manifest_hash,
                        "scheduler_total_steps": int(total_steps),
                        "corpus_verified": bool(corpus_verified),
                    },
                    "scheduler_state": scheduler.state_dict() if scheduler is not None else None,
                    "grad_scaler_state": scaler.state_dict() if scaler is not None else None,
                    "dataset_state": current_dataset_state(),
                    "rank_snapshot_bundle": rank_snapshot_bundle,
                    "distributed_topology": {
                        "backend": backend_name, "strategy": strategy_name,
                        "world_size": int(distributed_state.world_size),
                        "pipeline_parallel_size": int(dconfig.pipeline_parallel_size),
                        "data_parallel_size": int(dconfig.data_parallel_size),
                        "tensor_parallel_size": int(dconfig.tensor_parallel_size),
                        "topology_fingerprint": topology_fingerprint,
                    },
                    "rng_capture": {
                        "python_available": True,
                        "torch_cpu_available": True,
                        "numpy_available": False,
                        "cuda_available": bool(torch.cuda.is_available()),
                        "numpy_capture_error": None,
                        "cuda_capture_error": None,
                    },
                    "python_rng_state": None,
                    "lineage": {
                        "initialization": "random",
                        "initialization_source": "native_random_init",
                        "config_hash": config.config_hash(),
                        "model_family": getattr(config, "model_name", "atomic-gpt"),
                    },
                    "critical_state": {
                        "scheduler_required": scheduler is not None,
                        "grad_scaler_required": scaler is not None,
                    },
                }
                try:
                    _py = random.getstate()
                    gauss_next = _py[2]
                    extra["python_rng_state"] = [_py[0], list(_py[1]), gauss_next]
                except Exception:
                    extra["python_rng_state"] = None
                try:
                    _trs = torch.random.get_rng_state().tolist()
                    extra["rng_state"] = [int(x) for x in _trs]
                except Exception:
                    extra["rng_state"] = None
                try:
                    import numpy as _np
                    _ns = _np.random.get_state()
                    extra["numpy_rng_state"] = {
                        "algorithm": str(_ns[0]),
                        "keys": [int(x) for x in _ns[1].tolist()],
                        "position": int(_ns[2]),
                        "has_gauss": int(_ns[3]),
                        "cached_gaussian": float(_ns[4]),
                    }
                    extra["rng_capture"]["numpy_available"] = True
                except Exception as _e:
                    extra["rng_capture"]["numpy_capture_error"] = str(_e)
                    extra["numpy_rng_state"] = None
                if torch.cuda.is_available():
                    try:
                        extra["cuda_rng_state"] = [list(t.tolist()) for t in torch.cuda.get_rng_state_all()]
                    except Exception as _e:
                        extra["rng_capture"]["cuda_capture_error"] = str(_e)
                        extra["cuda_rng_state"] = None
                else:
                    extra["cuda_rng_state"] = None
                pub_root = os.path.join(output_dir, ".dcp_train_published")
                os.makedirs(pub_root, exist_ok=True)
                # Use distributed-checkpoint state-dict APIs when available to avoid
                # full-state gather for FSDP/sharded models; fall back to direct objects.
                _dcp_model = model
                _dcp_optim = optimizer
                try:
                    from torch.distributed.checkpoint.state_dict import get_model_state_dict, get_optimizer_state_dict
                    _dcp_model = get_model_state_dict(model)
                    _dcp_optim = get_optimizer_state_dict(model, optimizer) if optimizer is not None else None
                except Exception as exc:
                    if dconfig.strategy == "fsdp" and distributed_state.is_distributed:
                        raise RuntimeError("dcp_fsdp_sharded_state_dict_api_unavailable") from exc
                    _dcp_model = model.state_dict()
                    _dcp_optim = optimizer.state_dict() if optimizer is not None else None
                topology_meta = {
                    "backend": backend_name,
                    "strategy": strategy_name,
                    "world_size": int(distributed_state.world_size),
                    "rank_count": int(distributed_state.world_size),
                    "device_type": torch.device(device).type,
                    "pipeline_parallel_size": int(dconfig.pipeline_parallel_size),
                    "data_parallel_size": int(dconfig.data_parallel_size),
                    "tensor_parallel_size": int(dconfig.tensor_parallel_size),
                    "topology_fingerprint": topology_fingerprint,
                }
                res = dcp_experimental.write_dcp_staging_experimental(
                    root_dir=os.path.join(output_dir, ".dcp_train_staging"),
                    model=_dcp_model,  # state dict or model
                    optimizer=_dcp_optim,
                    extra_state=None,
                    publish_dir=pub_root,
                    pre_publish_files={"train_payload.json": extra},
                    topology=topology_meta,
                )
                ppath = res.get("published_path")
                if not ppath:
                    raise RuntimeError("dcp_publish_path_missing")
                ptr = None
                if (not distributed_state.is_distributed) or distributed_state.rank == 0:
                    # train_payload.json is hash-covered in DCP manifest (written pre-publish).
                    ptr = path + ".dcp.json"
                    tmp_ptr = ptr + ".tmp"
                    with open(tmp_ptr, "w", encoding="utf-8") as f:
                        json.dump({"format": "axyron-dcp-train-pointer-v1", "dcp_dir": ppath, "step": int(step), "generation_id": res.get("generation_id")}, f, indent=2)
                        f.write("\n")
                        f.flush()
                        os.fsync(f.fileno())
                    os.replace(tmp_ptr, ptr)
                # ensure all ranks see published metadata before proceeding
                if dist.is_available() and dist.is_initialized():
                    try:
                        dist.barrier()
                    except Exception:
                        pass
                if persistent_storage and persistent_storage.enabled and ((not distributed_state.is_distributed) or distributed_state.rank == 0):
                    try:
                        persistent_storage.sync_checkpoint_artifacts(output_dir, ptr or (path + ".dcp.json"))
                    except Exception:
                        pass
                if dist.is_available() and dist.is_initialized():
                    try:
                        dist.barrier()
                    except Exception:
                        pass
                return ptr
            finally:
                if _dcp_inited_here and dist.is_available() and dist.is_initialized():
                    try:
                        dist.destroy_process_group()
                    except Exception:
                        pass
        raise ValueError(f"unsupported_checkpoint_backend:{checkpoint_backend}")

    # A checkpoint may only be published at a committed optimizer/scheduler
    # boundary. KeyboardInterrupt during a microbatch or optimizer update must
    # leave the previous durable checkpoint untouched.
    step_update_in_progress = False
    try:
        for step in range(start_step + 1, start_step + steps + 1):
            stop_reason = None
            # Collective-safe stop evaluation: every rank must participate in the
            # same reductions/barriers. Only rank 0 owns budget controller state,
            # but its stop decision must be propagated to all ranks fail-closed.
            local_wall_stop = bool(max_wall_clock_seconds is not None and (time.time() - run_started) >= max_wall_clock_seconds)
            if any_rank_true(local_wall_stop):
                stop_reason = "max_wall_clock_seconds"
            local_budget_stop = False
            local_budget_reasons: list[str] = []
            local_budget_est = None
            if stop_reason is None and budget_controller is not None and distributed_state.rank == 0:
                try:
                    local_budget_est = budget_controller.estimate_cost_usd(time.time() - run_started)
                    local_budget_stop, local_budget_reasons = budget_controller.should_stop(local_budget_est)
                except Exception as budget_exc:
                    # Fail closed: budget accounting/evaluation error must stop rather than continue unbounded.
                    local_budget_stop = True
                    local_budget_reasons = [f"budget_controller_error:{type(budget_exc).__name__}"]
                    local_budget_est = None
            # All ranks participate even when only rank 0 evaluates controller.
            if stop_reason is None and any_rank_true(bool(local_budget_stop if distributed_state.rank == 0 and budget_controller is not None else False)):
                stop_reason = ",".join(local_budget_reasons) if (distributed_state.rank == 0 and local_budget_reasons) else "budget_preventive_limit_reached"
                if distributed_state.rank == 0 and budget_controller is not None:
                    try:
                        est_rec = local_budget_est if local_budget_est is not None else budget_controller.estimate_cost_usd(time.time() - run_started)
                        budget_controller.record_stop(est_rec, stop_reason, step=max(start_step, last_step), tokens=0)
                    except Exception:
                        pass
            # Ensure all ranks observe a consistent non-empty stop reason string.
            if stop_reason is not None and dist.is_available() and dist.is_initialized():
                try:
                    reason_box = [str(stop_reason) if distributed_state.rank == 0 else None]
                    dist.broadcast_object_list(reason_box, src=0)
                    if reason_box[0]:
                        stop_reason = str(reason_box[0])
                except Exception:
                    # Coordination degraded: keep fail-closed stop on all ranks.
                    stop_reason = stop_reason or "distributed_stop_coordination_failed"
            if stop_reason is not None:
                # Safe boundary: between committed steps (step_update_in_progress is False here).
                # All ranks must participate in any collective checkpoint save.
                interrupted = True
                save_step = max(start_step, last_step)
                is_budget_preventive = ("budget" in str(stop_reason)) or ("preventive" in str(stop_reason))
                preventive_stop_recorded = bool(preventive_stop_recorded or is_budget_preventive)
                if is_budget_preventive and distributed_state.rank == 0:
                    try:
                        write_preventive_stop_marker(
                            output_dir,
                            reason=str(stop_reason),
                            step=int(save_step),
                            session_id=(budget_controller.state.session_id if budget_controller is not None else None),
                        )
                    except Exception:
                        pass
                if save_interrupt and not step_update_in_progress:
                    metrics_stop = {
                        "interrupted": True,
                        "reason": stop_reason,
                        "budget_preventive": is_budget_preventive,
                        "grad_checkpointing": grad_checkpointing,
                        "batch_size": batch_size,
                        "sequence_length": config.context_length,
                        "learning_rate_config": learning_rate,
                    }
                    # Prefer DCP for distributed/FSDP or when explicitly requested; legacy only when safe.
                    dcp_required = (checkpoint_backend == "dcp") or (dconfig.strategy == "fsdp" and distributed_state.is_distributed)
                    # Stop requested: perform only the controlled checkpoint/save work, no further training steps.
                    if dcp_required:
                        try:
                            save_checkpoint(os.path.join(output_dir, "checkpoint-last.pt"), save_step, metrics_stop)
                        except Exception:
                            # last committed periodic checkpoint remains durable; do not mask stop
                            pass
                    elif not distributed_state.is_distributed:
                        try:
                            save_checkpoint(os.path.join(output_dir, "checkpoint-interrupt.pt"), save_step, metrics_stop)
                        except Exception:
                            pass
                    # else: distributed non-FSDP legacy interrupt save is not a verified collective boundary; skip
                if dist.is_available() and dist.is_initialized():
                    try:
                        dist.barrier()
                    except Exception:
                        pass
                break
            step_update_in_progress = True
            model.train()
            optimizer.zero_grad(set_to_none=True)
            accumulated_loss = 0.0
            grad_norm = 0.0
            step_started = time.time()
            try:
                for _ in range(grad_accum_steps):
                    if streaming:
                        x, y = train_batcher.next_batch()
                        windows_consumed = train_batcher.windows_consumed
                    elif distributed_state.is_distributed:
                        x, y = sample_batch(train_data, batch_size, config.context_length, device,
                                            generator=data_generator)
                    else:
                        x, y = sample_batch(train_data, batch_size, config.context_length, device)
                    if pipeline_runtime is not None:
                        sched = pipeline_runtime["schedule"]
                        if pipeline_runtime["first_stage"]:
                            if pipeline_runtime["last_stage"]:
                                out = sched.step(x, target=y, losses=[])
                            else:
                                out = sched.step(x)
                        elif pipeline_runtime["last_stage"]:
                            out = sched.step(target=y, losses=[])
                        else:
                            out = sched.step()
                        # Loss is computed on the last stage only; broadcast a scalar
                        # so all PP ranks can report consistent training metrics.
                        step_loss_t = torch.zeros((), device=torch.device("cpu"), dtype=torch.float32)
                        if pipeline_runtime["last_stage"]:
                            losses = []
                            if isinstance(out, dict):
                                losses = out.get("losses") or []
                            elif isinstance(out, (tuple, list)):
                                # schedule may return merged losses/output depending on API
                                for item in out:
                                    if torch.is_tensor(item) and item.numel() == 1:
                                        losses.append(item)
                            if losses:
                                vals = [l.detach().float().reshape(()) for l in losses if torch.is_tensor(l)]
                                if vals:
                                    step_loss_t = torch.stack(vals).mean().to(torch.float32).cpu()
                        if dist.is_available() and dist.is_initialized():
                            dist.broadcast(step_loss_t, src=(pipeline_runtime["stage_count"] - 1), group=pipeline_runtime.get("pp_group"))
                        try:
                            from .distributed_train import reduce_pipeline_aux_metrics
                            reduce_pipeline_aux_metrics(model, pipeline_runtime.get("pp_group"))
                        except Exception:
                            pass
                        accumulated_loss += float(step_loss_t.item())
                    else:
                        with torch.autocast(device_type=torch.device(device).type, dtype=dtype, enabled=dtype is not None):
                            _, loss = model(x, y)
                            aux = getattr(model, "last_aux_loss", None)
                            if aux is None:
                                aux = getattr(getattr(model, "module", None), "last_aux_loss", None)
                            if aux is not None:
                                loss = loss + aux
                        if not torch.isfinite(loss).item():
                            raise ValueError("non_finite_training_loss")
                        scaled_loss = loss / grad_accum_steps
                        if scaler is not None:
                            scaler.scale(scaled_loss).backward()
                        else:
                            scaled_loss.backward()
                        accumulated_loss += float(loss.item())
                if scaler is not None:
                    scaler.unscale_(optimizer)
                if distributed_state.is_distributed and dconfig.strategy == "fsdp":
                    grad_norm = float(model.clip_grad_norm_(max_grad_norm))
                elif getattr(distributed_state, "is_tensor_parallel", False):
                    grad_norm = clip_grad_norm_tensor_parallel(
                        model.parameters(), max_grad_norm, tp_group=getattr(distributed_state, "tp_group", None)
                    )
                else:
                    grad_norm = float(torch.nn.utils.clip_grad_norm_(model.parameters(), max_grad_norm))
                if health is not None:
                    health.observe_grad_norm(step, grad_norm)
                if authorization_revalidator is not None:
                    try:
                        authorization_revalidator()
                        optimizer_authorization_status = {
                            "ok": True, "rank": int(distributed_state.rank)
                        }
                    except Exception as authorization_error:
                        optimizer_authorization_status = {
                            "ok": False,
                            "rank": int(distributed_state.rank),
                            "error": f"{type(authorization_error).__name__}:{authorization_error}",
                        }
                    if distributed_state.is_distributed:
                        optimizer_authorization_statuses = all_gather_objects(
                            optimizer_authorization_status
                        )
                        optimizer_authorization_failures = [
                            item for item in optimizer_authorization_statuses
                            if not item.get("ok")
                        ]
                    else:
                        optimizer_authorization_failures = (
                            [] if optimizer_authorization_status["ok"]
                            else [optimizer_authorization_status]
                        )
                    if optimizer_authorization_failures:
                        failed_ranks = ",".join(
                            str(item.get("rank"))
                            for item in optimizer_authorization_failures
                        )
                        raise RuntimeError(
                            "optimizer_authorization_revalidation_failed:"
                            f"ranks={failed_ranks}"
                        )
                if scaler is not None:
                    scaler.step(optimizer)
                    scaler.update()
                else:
                    optimizer.step()
            except torch.cuda.OutOfMemoryError as oom:
                # The current optimizer step may be only partially executed.
                # Never publish it under the previous global-step/cursor metadata;
                # recovery must use the last checkpoint from a committed boundary.
                raise RuntimeError(
                    "cuda_out_of_memory:reduce_batch_size_or_sequence_length_or_enable_grad_checkpointing:"
                    f"{oom}"
                ) from oom
            scheduler.step()
            last_step = step
            if streaming:
                committed_windows_consumed = windows_consumed
            step_update_in_progress = False
            if budget_controller is not None and distributed_state.rank == 0:
                try:
                    budget_controller.state.steps_completed = int(step - start_step)
                    budget_controller.state.tokens_processed = int(tokens_per_step * (step - start_step))
                    budget_controller.state.estimated_spent_usd = float(budget_controller.estimate_cost_usd(time.time() - run_started))
                    budget_controller.state.last_step = int(step)
                    budget_controller.persist()
                    budget_controller.append_ledger({"event":"step","step":int(step),"estimated_spent_usd":budget_controller.state.estimated_spent_usd})
                except Exception:
                    pass
            raw_mean = accumulated_loss / grad_accum_steps
            if distributed_state.is_distributed and getattr(distributed_state, "dp_world_size", 1) > 1:
                t = torch.tensor([float(raw_mean)], dtype=torch.float64, device=(torch.device("cuda", torch.cuda.current_device()) if str(dist.get_backend()).lower()=="nccl" else torch.device("cpu")))
                dist.all_reduce(t, op=dist.ReduceOp.SUM, group=getattr(distributed_state, "dp_group", None))
                mean_loss = float((t / float(distributed_state.dp_world_size)).item())
            elif distributed_state.is_distributed:
                mean_loss = float(raw_mean)
            else:
                mean_loss = raw_mean
            if health is not None:
                health.observe_loss(step, mean_loss)
            elapsed = time.time() - run_started
            step_seconds = max(1e-9, time.time() - step_started)
            metrics_common = {
                "step": step,
                "train_batch_loss": mean_loss,
                "learning_rate": float(scheduler.get_last_lr()[0]),
                "grad_norm": grad_norm,
                "seconds": step_seconds,
                "elapsed_seconds": elapsed,
                "tokens_processed": tokens_per_step * (step - start_step),
                "tokens_per_second": tokens_per_step / step_seconds,
                "world_size": distributed_state.world_size,
                "rank": int(distributed_state.rank),
                "rank_windows_consumed": int(windows_consumed),
            }
            if max_wall_clock_seconds is not None:
                metrics_common["eta_seconds"] = max(0.0, float(max_wall_clock_seconds) - elapsed)
            if gpu_hourly_cost is not None:
                metrics_common["estimated_cost_usd"] = (
                    elapsed / 3600.0
                ) * float(gpu_hourly_cost) * max(1, distributed_state.world_size)
                metrics_common["cost_basis"] = "user_supplied_gpu_hourly_cost"
            if step % eval_interval == 0 or step == total_steps:
                if pipeline_runtime is not None:
                    # Pipeline evaluation uses manual forward-only pass per stage to
                    # avoid ScheduleGPipe's backward-coupled step() in eval mode.
                    model.eval()
                    pp_group = pipeline_runtime.get("pp_group")
                    stage_index = int(pipeline_runtime["stage_index"])
                    stage_count = int(pipeline_runtime["stage_count"])
                    n_mb = int(pipeline_runtime.get("n_microbatches", batch_size))
                    def _pp_eval_once(data, batches, generator=None):
                        vals = []
                        for _ in range(max(1, int(batches))):
                            if generator is not None:
                                x_b, y_b = sample_batch(data, batch_size, config.context_length, device, generator=generator)
                            else:
                                x_b, y_b = sample_batch(data, batch_size, config.context_length, device)
                            # split into microbatches along batch dim
                            x_chunks = list(torch.tensor_split(x_b, n_mb, dim=0))
                            y_chunks = list(torch.tensor_split(y_b, n_mb, dim=0))
                            losses_mb = []
                            with torch.no_grad():
                                for mb_i in range(n_mb):
                                    if stage_index == 0:
                                        hidden = pipeline_runtime["stage_model"](x_chunks[mb_i])
                                        # send to next stage(s) sequentially
                                        if stage_count == 2:
                                            dist.send(hidden.contiguous(), dst=dist.get_global_rank(pp_group, 1) if hasattr(dist,'get_global_rank') else 1, group=pp_group)
                                        else:
                                            # generic linear pipeline
                                            nxt = dist.get_global_rank(pp_group, 1) if hasattr(dist,'get_global_rank') else 1
                                            dist.send(torch.tensor(list(hidden.shape), device=hidden.device, dtype=torch.long), dst=nxt, group=pp_group)
                                            dist.send(hidden.contiguous(), dst=nxt, group=pp_group)
                                    elif stage_index == stage_count - 1:
                                        if stage_count == 2:
                                            # receive from stage 0; infer shape from first stage by probing? easier: receive into expected shape
                                            # expected hidden shape: [mb, seq, d_model]
                                            h_shape = (x_chunks[mb_i].shape[0], x_chunks[mb_i].shape[1], config.d_model)
                                            hidden = torch.empty(h_shape, device=torch.device(device), dtype=next(pipeline_runtime["stage_model"].parameters()).dtype)
                                            src = dist.get_global_rank(pp_group, stage_index - 1) if hasattr(dist,'get_global_rank') else stage_index - 1
                                            dist.recv(hidden, src=src, group=pp_group)
                                        else:
                                            src = dist.get_global_rank(pp_group, stage_index - 1) if hasattr(dist,'get_global_rank') else stage_index - 1
                                            shape_t = torch.empty(3, device=torch.device(device), dtype=torch.long)
                                            dist.recv(shape_t, src=src, group=pp_group)
                                            h_shape = tuple(int(v) for v in shape_t.tolist())
                                            hidden = torch.empty(h_shape, device=torch.device(device), dtype=next(pipeline_runtime["stage_model"].parameters()).dtype)
                                            dist.recv(hidden, src=src, group=pp_group)
                                        logits = pipeline_runtime["stage_model"](hidden)
                                        loss = F.cross_entropy(logits.reshape(-1, logits.size(-1)), y_chunks[mb_i].reshape(-1))
                                        aux = getattr(pipeline_runtime["stage_model"], "last_aux_loss", None)
                                        if aux is not None:
                                            loss = loss + aux.detach()
                                        losses_mb.append(loss.detach().float().reshape(()))
                                    else:
                                        # middle stage (not used now, but safe)
                                        src = dist.get_global_rank(pp_group, stage_index - 1) if hasattr(dist,'get_global_rank') else stage_index - 1
                                        shape_t = torch.empty(3, device=torch.device(device), dtype=torch.long)
                                        dist.recv(shape_t, src=src, group=pp_group)
                                        h_shape = tuple(int(v) for v in shape_t.tolist())
                                        hidden_in = torch.empty(h_shape, device=torch.device(device), dtype=next(pipeline_runtime["stage_model"].parameters()).dtype)
                                        dist.recv(hidden_in, src=src, group=pp_group)
                                        hidden_out = pipeline_runtime["stage_model"](hidden_in)
                                        nxt = dist.get_global_rank(pp_group, stage_index + 1) if hasattr(dist,'get_global_rank') else stage_index + 1
                                        dist.send(torch.tensor(list(hidden_out.shape), device=hidden_out.device, dtype=torch.long), dst=nxt, group=pp_group)
                                        dist.send(hidden_out.contiguous(), dst=nxt, group=pp_group)
                            lt = torch.zeros((), device=torch.device(device), dtype=torch.float32)
                            if stage_index == stage_count - 1 and losses_mb:
                                lt = torch.stack(losses_mb).mean()
                            if dist.is_available() and dist.is_initialized():
                                src_rank = dist.get_global_rank(pp_group, stage_count - 1) if hasattr(dist,'get_global_rank') else (stage_count - 1)
                                dist.broadcast(lt, src=src_rank, group=pp_group)
                            vals.append(float(lt.detach().cpu().item()))
                        return float(sum(vals) / len(vals)) if vals else float("nan")
                    metrics = {
                        "train": _pp_eval_once(train_data, min(1, eval_batches), generator=data_generator),
                        "validation": _pp_eval_once(val_data, eval_batches, generator=data_generator),
                    }
                elif streaming:
                    metrics = {
                        "train": evaluate_stream_loss(
                            model, train_stream_spec, tokenizer, config.context_length,
                            batch_size, int(stream_plan["evaluation"]["train_batches"]), device,
                            reduce_distributed=getattr(distributed_state, "dp_world_size", distributed_state.world_size) > 1,
                            max_windows=int(stream_plan["evaluation"]["train_windows"]),
                        ),
                        "validation": evaluate_stream_loss(
                            model, validation_stream_spec, tokenizer, config.context_length,
                            batch_size, int(stream_plan["evaluation"]["validation_batches"]), device,
                            reduce_distributed=getattr(distributed_state, "dp_world_size", distributed_state.world_size) > 1,
                            max_windows=int(stream_plan["evaluation"]["validation_windows"]),
                        ),
                    }
                elif getattr(distributed_state, "dp_world_size", distributed_state.world_size) > 1:
                    metrics = evaluate_loss(model, train_data, val_data, config.context_length,
                                            batch_size, eval_batches, device, generator=data_generator,
                                            reduce_distributed=True)
                else:
                    metrics = evaluate_loss(model, train_data, val_data, config.context_length,
                                            batch_size, eval_batches, device)
                metrics.update(metrics_common)
                if health is not None:
                    metrics["health"] = health.summary()
                history.append(metrics)
                save_checkpoint(os.path.join(output_dir, "checkpoint-last.pt"), step, {
                    **metrics, "grad_checkpointing": grad_checkpointing,
                    "batch_size": batch_size, "sequence_length": config.context_length,
                    "learning_rate_config": learning_rate,
                })
            elif checkpoint_interval and step % checkpoint_interval == 0:
                save_checkpoint(os.path.join(output_dir, f"checkpoint-{step}.pt"), step, {
                    **metrics_common, "grad_checkpointing": grad_checkpointing,
                    "batch_size": batch_size, "sequence_length": config.context_length,
                    "learning_rate_config": learning_rate,
                })
    except KeyboardInterrupt:
        interrupted = True
        # In distributed mode this save performs state-dict collectives. A
        # rank-local interrupt cannot safely assume every peer reached them.
        if save_interrupt and not distributed_state.is_distributed and not step_update_in_progress:
            save_checkpoint(os.path.join(output_dir, "checkpoint-interrupt.pt"), max(start_step, last_step),
                            {"interrupted": True, "grad_checkpointing": grad_checkpointing,
                             "batch_size": batch_size, "sequence_length": config.context_length,
                             "learning_rate_config": learning_rate})
        elif step_update_in_progress:
            # Do not serialize a partially consumed batch/optimizer update. The
            # last committed checkpoint is the only safe resume point.
            interrupted = True
    if distributed_state.rank == 0:
        write_lineage(os.path.join(output_dir, "lineage.json"), config_hash=config.config_hash(),
            tokenizer_hash=tokenizer_hash, corpus_manifest_hash=corpus_manifest_hash or corpus_hash,
            corpus_verified=corpus_verified,
            corpus_api="verified_manifest" if corpus_verified else "caller_supplied_texts",
            notes=f"native PyTorch decoder; device={device}; precision={precision}; steps={start_step+steps}")
    initial_eval = history[0] if history else None
    final_eval = history[-1] if history else None
    final_loss = (final_eval.get("train_batch_loss") if isinstance(final_eval, dict) else None)
    # Prefer the most recent durable checkpoint actually present.
    ckpt_path = None
    if last_step >= 0:
        candidates = [
            os.path.join(output_dir, "checkpoint-last.pt"),
            os.path.join(output_dir, "checkpoint-interrupt.pt"),
            os.path.join(output_dir, f"checkpoint-{last_step}.pt"),
        ]
        for c in candidates:
            if os.path.exists(c) or os.path.exists(c + ".dcp.json"):
                ckpt_path = c
                break
        if ckpt_path is None:
            try:
                d = discover_latest_checkpoint(output_dir)
                if d:
                    ckpt_path = d
            except Exception:
                ckpt_path = None
    result = {"model": model, "history": history, "step": last_step if interrupted else requested_end_step,
            "initial_eval": initial_eval, "final_eval": final_eval, "final_loss": final_loss,
            "corpus_hash": corpus_hash, "corpus_manifest_hash": corpus_manifest_hash,
            "tokenizer_hash": tokenizer_hash, "config": config.to_dict(),
            "checkpoint": ckpt_path,
            "run_started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(run_started)),
            "run_finished_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "resumed_from_step": (start_step if resume else None),
            "device": device, "parameters": base_model.parameter_count(),
            "precision": precision, "grad_accum_steps": grad_accum_steps, "interrupted": interrupted,
            "preventive_stop": preventive_stop_recorded,
            "corpus_verified": corpus_verified,
            "corpus_api": "verified_manifest" if corpus_verified else "caller_supplied_texts",
            "training_config": training_config, "memory_check": memory_check,
            "attention_backend": backend_selection, "distributed": distributed_info,
            "health": health.summary() if health is not None else None,
            "recovery": recovery_info,
            "streaming": streaming,
            "stream_partition": ({
                "rank": int(distributed_state.rank),
                "world_size": int(distributed_state.world_size),
                "source_fingerprint": train_stream_spec.fingerprint(),
                "windows_consumed": int(committed_windows_consumed),
                "balanced_windows": int(stream_plan["training"]["balanced_windows"]) if stream_plan else None,
                "plan_sha256": stream_plan["plan_sha256"] if stream_plan else None,
                "plan_path": os.path.join(output_dir, "stream-plan.json") if stream_plan else None,
                "plan": stream_plan,
            } if streaming else None),
            "dataset_state": current_dataset_state(),
            "preventive_stop_override": preventive_override_info,
            "budget": (budget_controller.summary() if budget_controller is not None else None)}
    # Final budget accounting: rank 0 writes, idempotent commit to reduce double-counting on retries.
    if budget_controller is not None and distributed_state.rank == 0:
        try:
            final_est = budget_controller.estimate_cost_usd(time.time() - run_started)
            budget_controller.state.estimated_spent_usd = float(final_est)
            budget_controller.state.steps_completed = int(result["step"] - start_step)
            budget_controller.state.tokens_processed = int(tokens_per_step * max(0, result["step"] - start_step))
            budget_controller.state.last_step = int(result["step"])
            status = "stopped_preventive" if preventive_stop_recorded else (
                "interrupted" if interrupted else "completed"
            )
            # commit_session_final is idempotent per session_id
            budget_controller.commit_session_final(estimated_spent_usd=float(final_est), status=status, step=int(result["step"]))
            # also emit session_end for compatibility
            budget_controller.append_ledger({"event":"session_end","status":status,"estimated_spent_usd":final_est,"step":int(result["step"])})
            result["budget"] = budget_controller.summary()
        except Exception:
            pass
    if persistent_storage and persistent_storage.enabled and distributed_state.rank == 0:
        try:
            persistent_storage.sync_checkpoint_artifacts(output_dir, result.get("checkpoint"))
        except Exception:
            pass
    if dist.is_available() and dist.is_initialized():
        try:
            dist.barrier()
        except Exception:
            pass
    return result


def train_native(config, tokenizer, train_texts, validation_texts, *, output_dir,
                 steps=1000, batch_size=16, learning_rate=3e-4, eval_interval=100,
                 eval_batches=10, checkpoint_interval=500, resume=None, device=None,
                 corpus_manifest_hash=None, warmup_steps=0,
                 scheduler_type="cosine", grad_accum_steps=1, precision="fp32",
                 max_grad_norm=1.0, min_lr_ratio=0.1, enforce_memory_check=True,
                 allow_memory_override=False, save_interrupt=True, grad_checkpointing=False,
                 attention_backend="sdpa", strict_attention_backend=False,
                 distributed_config=None, health_monitor=None, enable_health_checks=True,
                 max_wall_clock_seconds=None, gpu_hourly_cost=None,
                 save_interrupt_on_oom=True, scheduler_total_steps=None, authorization_revalidator=None,
                 checkpoint_backend="legacy",
                 session_budget_usd=None, project_budget_usd=None, project_budget_ledger=None,
                 budget_margin_ratio=0.10, budget_margin_usd=0.05,
                 grad_checkpoint_every_n_layers=1, grad_checkpoint_last_n_layers=0,
                 auto_resume=False,
                 persistent_backend=None, persistent_local_dir=None, persistent_s3_uri=None,
                 persistent_s3_endpoint_url=None, persistent_s3_region=None,
                 allow_resume_after_preventive_stop=False,
                 preventive_stop_override_reference=None,
                 **kwargs):
    """Low-level public text API.

    Accepts caller-supplied train/validation texts and cannot prove manifest
    provenance. It always records ``corpus_verified=false``. Use
    ``train_from_manifest`` for the protected official flow.
    """
    if "corpus_verified" in kwargs or "_verified_corpus_token" in kwargs or "_corpus_verified" in kwargs:
        raise ValueError("train_native_cannot_be_marked_corpus_verified")
    if kwargs:
        raise TypeError(f"train_native_got_unexpected_arguments:{','.join(sorted(kwargs))}")
    return _train_native_impl(
        config, tokenizer, train_texts, validation_texts, output_dir=output_dir,
        steps=steps, batch_size=batch_size, learning_rate=learning_rate,
        eval_interval=eval_interval, eval_batches=eval_batches,
        checkpoint_interval=checkpoint_interval, resume=resume, device=device,
        corpus_manifest_hash=corpus_manifest_hash, warmup_steps=warmup_steps,
        scheduler_type=scheduler_type, grad_accum_steps=grad_accum_steps,
        precision=precision, max_grad_norm=max_grad_norm, min_lr_ratio=min_lr_ratio,
        enforce_memory_check=enforce_memory_check,
        allow_memory_override=allow_memory_override, save_interrupt=save_interrupt,
        grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend,
        strict_attention_backend=strict_attention_backend,
        distributed_config=distributed_config,
        health_monitor=health_monitor,
        enable_health_checks=enable_health_checks,
        max_wall_clock_seconds=max_wall_clock_seconds,
        gpu_hourly_cost=gpu_hourly_cost,
        save_interrupt_on_oom=save_interrupt_on_oom,
        scheduler_total_steps=scheduler_total_steps,
        authorization_revalidator=authorization_revalidator,
        checkpoint_backend=checkpoint_backend,
        session_budget_usd=session_budget_usd,
        project_budget_usd=project_budget_usd,
        project_budget_ledger=project_budget_ledger,
        budget_margin_ratio=budget_margin_ratio,
        budget_margin_usd=budget_margin_usd,
        grad_checkpoint_every_n_layers=grad_checkpoint_every_n_layers,
        grad_checkpoint_last_n_layers=grad_checkpoint_last_n_layers,
        auto_resume=auto_resume,
        persistent_backend=persistent_backend, persistent_local_dir=persistent_local_dir,
        persistent_s3_uri=persistent_s3_uri, persistent_s3_endpoint_url=persistent_s3_endpoint_url,
        persistent_s3_region=persistent_s3_region,
        allow_resume_after_preventive_stop=allow_resume_after_preventive_stop,
        preventive_stop_override_reference=preventive_stop_override_reference,
        _corpus_verified=False,
    )


def train_from_manifest(manifest_path, *, output_dir, config=None, config_kwargs=None,
                        tokenizer_out=None, vocab_size=2048, tokenizer_path=None,
                        tokenizer_max_tokens=None, streaming=True, **train_kwargs):
    """Protected official flow: verify a manifest, isolate splits, learn tokenizer on train only.

    The test split is never passed to training. The tokenizer is learned exclusively
    from the manifest's train split. The low-level ``train_native`` API remains available for controlled
    experiments but cannot be marked corpus-verified by the caller.

    ``tokenizer_path`` lets a large pre-trained tokenizer be supplied instead of
    learning a small one from the corpus. It must match the model vocabulary.
    """
    for key in ("corpus_manifest_hash", "corpus_verified"):
        if key in train_kwargs:
            raise ValueError(f"official_manifest_flow_controls_{key}")
    compact_verification = None
    compact = is_compact_manifest(manifest_path)
    if compact:
        if not streaming:
            raise ValueError("compact_manifest_requires_streaming")
        compact_verification = verify_compact_manifest(manifest_path)
        manifest = load_compact_manifest(manifest_path)
        manifest_hash = manifest["manifest_sha256"]
        if not manifest["counts"]["train"]:
            raise ValueError("manifest_train_split_empty")
        if not manifest["counts"]["validation"]:
            raise ValueError("manifest_validation_split_empty")
        if tokenizer_path is None:
            train_texts = (row["text"] for row in iter_compact_split(manifest_path, "train"))
        else:
            train_texts = []
        validation_texts = []
    else:
        manifest = load_manifest(manifest_path)
        manifest_hash = verify_manifest(manifest)
        assert_no_contamination(manifest)
        train_rows = manifest.get("train", [])
        validation_rows = manifest.get("validation", [])
        if not train_rows:
            raise ValueError("manifest_train_split_empty")
        if not validation_rows:
            raise ValueError("manifest_validation_split_empty")
        if tokenizer_path is not None and streaming:
            train_texts = []
        else:
            train_texts = [row["text"] for row in train_rows]
        validation_texts = [] if streaming else [row["text"] for row in validation_rows]
    if tokenizer_path is not None and tokenizer_out is not None:
        raise ValueError("tokenizer_path_and_tokenizer_out_are_mutually_exclusive")
    supplied_tokenizer = tokenizer_path is not None
    if supplied_tokenizer:
        tokenizer = ByteBPETokenizer.load(tokenizer_path)
        if config is None:
            raise ValueError("supplied_tokenizer_requires_explicit_config")
        if len(tokenizer) != config.vocab_size:
            raise ValueError("supplied_tokenizer_vocab_size_mismatch")
    elif tokenizer_max_tokens is None:
        tokenizer = ByteBPETokenizer.train(train_texts, vocab_size)
    else:
        tokenizer = ByteBPETokenizer.train(
            train_texts, vocab_size, max_tokens=tokenizer_max_tokens,
        )
    if not supplied_tokenizer:
        tokenizer_path = tokenizer_out or os.path.join(output_dir, "tokenizer.json")
        tokenizer.save(tokenizer_path)
    if config is not None and config_kwargs:
        raise ValueError("config_and_config_kwargs_are_mutually_exclusive")
    if config is None:
        kwargs = dict(config_kwargs or {})
        if "vocab_size" in kwargs:
            raise ValueError("config_kwargs_must_not_include_vocab_size")
        config = AtomicModelConfig(vocab_size=len(tokenizer), **kwargs)
    elif config.vocab_size != len(tokenizer):
        raise ValueError("manifest_tokenizer_vocab_size_mismatch")
    train_spec = validation_spec = None
    if streaming:
        distributed_config = train_kwargs.get("distributed_config") or DistributedConfig()
        distributed_state = init_process_group(
            distributed_config, device=train_kwargs.get("device"),
        )
        train_spec = resolve_stream_source(
            manifest_path, manifest, "train", tokenizer, config.context_length,
            seed=config.seed, rank=int(distributed_state.rank),
            world_size=int(distributed_state.world_size),
        )
        validation_spec = resolve_stream_source(
            manifest_path, manifest, "validation", tokenizer, config.context_length,
            seed=config.seed + 1, rank=int(distributed_state.rank),
            world_size=int(distributed_state.world_size),
        )
    result = _train_native_impl(
        config, tokenizer, train_texts, validation_texts, output_dir=output_dir,
        corpus_manifest_hash=manifest_hash, _corpus_verified=True,
        train_stream_spec=train_spec, validation_stream_spec=validation_spec,
        **train_kwargs,
    )
    result.update({
        "tokenizer": tokenizer,
        "tokenizer_path": tokenizer_path,
        "manifest_hash": manifest_hash,
        "manifest_format": COMPACT_MANIFEST_FORMAT if compact else "legacy-inline-v1",
        "end_to_end_streaming": bool(compact),
        "compact_verification": compact_verification,
        "corpus_verified": True,
        "test_split_used_for_training": False,
        "streaming": bool(streaming),
    })
    return result
