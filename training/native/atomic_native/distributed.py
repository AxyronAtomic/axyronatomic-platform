"""Distributed training preparation and CPU-testable distributed logic.

Provides environment inspection and pure helpers for sharding/consistency checks.
Actual multi-GPU DDP/FSDP execution is not validated in this environment.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Any, Iterable


@dataclass
class DistributedContext:
    world_size: int = 1
    rank: int = 0
    local_rank: int = 0
    backend: str | None = None
    initialized: bool = False


def detect_distributed_env() -> dict:
    env = {k: os.environ.get(k) for k in [
        "WORLD_SIZE", "RANK", "LOCAL_RANK", "MASTER_ADDR", "MASTER_PORT",
        "SLURM_PROCID", "SLURM_NTASKS", "SLURM_LOCALID",
    ] if os.environ.get(k) is not None}
    try:
        import torch
        available = bool(torch.distributed.is_available())
        initialized = bool(torch.distributed.is_initialized()) if available else False
        backends = {}
        for b in ("nccl", "gloo", "mpi"):
            try:
                backends[b] = bool(torch.distributed.is_backend_available(b))
            except Exception:
                backends[b] = False
        cuda_count = torch.cuda.device_count() if torch.cuda.is_available() else 0
    except Exception:
        available = False
        initialized = False
        backends = {}
        cuda_count = 0
    world_size = int(env.get("WORLD_SIZE", "1") or "1")
    status = "single_process" if world_size <= 1 else "distributed_env_detected"
    return {
        "status": status,
        "env": env,
        "torch_distributed_available": available,
        "torch_distributed_initialized": initialized,
        "backends": backends,
        "cuda_device_count": cuda_count,
        "recommended_launcher": "torchrun --nproc_per_node=<gpus> -m atomic_native.torch_cli ...",
        "ddp_readiness": "PARCIAL_LOGICA_CPU" if available else "PENDIENTE",
        "fsdp_readiness": "PENDIENTE_VALIDACION_MULTI_GPU",
        "zero_readiness": "PENDIENTE_VALIDACION_MULTI_GPU",
        "notes": [
            "Pure helper logic (sampler partitioning/consistency/allreduce math) is testable on CPU.",
            "Real DDP/FSDP/ZeRO execution, NCCL sync, multi-node recovery and checkpoint sharding require multi-GPU validation (BLOCKED here).",
            "Use NCCL for multi-GPU CUDA nodes when available; Gloo for CPU/debug only.",
        ],
    }


def init_distributed_if_requested(backend: str | None = None) -> DistributedContext:
    """Initialize torch.distributed when WORLD_SIZE>1 and torch available.

    Returns context; no-op in single-process mode. Real multi-GPU behavior is not validated here.
    """
    ws = int(os.environ.get("WORLD_SIZE", "1"))
    rank = int(os.environ.get("RANK", "0"))
    local_rank = int(os.environ.get("LOCAL_RANK", str(rank)))
    if ws <= 1:
        return DistributedContext(world_size=1, rank=0, local_rank=0, backend=None, initialized=False)
    try:
        import torch
        if not torch.distributed.is_available():
            raise RuntimeError("torch_distributed_unavailable")
        if torch.distributed.is_initialized():
            return DistributedContext(world_size=ws, rank=rank, local_rank=local_rank, backend=backend, initialized=True)
        chosen = backend or ("nccl" if torch.cuda.is_available() else "gloo")
        torch.distributed.init_process_group(backend=chosen, init_method="env://")
        if torch.cuda.is_available():
            try:
                torch.cuda.set_device(local_rank)
            except Exception:
                pass
        return DistributedContext(world_size=ws, rank=rank, local_rank=local_rank, backend=chosen, initialized=True)
    except Exception as e:
        raise RuntimeError(f"distributed_init_failed:{e}") from e


def cleanup_distributed():
    try:
        import torch
        if torch.distributed.is_available() and torch.distributed.is_initialized():
            torch.distributed.destroy_process_group()
    except Exception:
        pass


def distributed_sampler_indices(num_samples: int, rank: int, world_size: int, seed: int = 0, shuffle: bool = True, drop_last: bool = False) -> list[int]:
    if world_size < 1 or rank < 0 or rank >= world_size:
        raise ValueError("invalid_rank_or_world_size")
    if num_samples < 0:
        raise ValueError("invalid_num_samples")
    indices = list(range(num_samples))
    if shuffle:
        import random
        rng = random.Random(seed)
        rng.shuffle(indices)
    if drop_last:
        total = (num_samples // world_size) * world_size
        indices = indices[:total]
    else:
        # pad to make evenly divisible for simple partitioning
        if world_size > 1 and num_samples % world_size != 0:
            pad = world_size - (num_samples % world_size)
            indices = indices + indices[:pad]
    return indices[rank::world_size]


def allreduce_sum_values(values: Iterable[float], world_size: int) -> list[float]:
    """Pure-math helper to reason about synchronized sums; not a runtime collective."""
    if world_size < 1:
        raise ValueError("invalid_world_size")
    vals = [float(v) for v in values]
    return [v * float(world_size) for v in vals]


def validate_process_consistency(local_state: dict[str, Any], reference_state: dict[str, Any], keys: list[str]) -> bool:
    for k in keys:
        if local_state.get(k) != reference_state.get(k):
            raise ValueError(f"inconsistent_process_state:{k}")
    return True


def main(argv=None):
    print(json.dumps(detect_distributed_env(), ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
