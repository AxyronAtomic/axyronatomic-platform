"""Distributed training preparation and CPU-testable distributed logic.

States are explicitly separated: detection, preparation, initialization,
implementation, execution, and verification. The current native trainer does NOT
integrate DDP/FSDP/ZeRO execution; multi-GPU/NCCL behavior is not verified here.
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

    detection = {
        "status": "detected",
        "mode": status,
        "env": env,
        "torch_distributed_available": available,
        "torch_distributed_initialized": initialized,
        "backends": backends,
        "cuda_device_count": cuda_count,
        "world_size": world_size,
    }
    preparation = {
        "status": "PARCIAL_CPU_TESTABLE" if available else "PENDIENTE",
        "cpu_testable_helpers": True,
        "helpers": ["distributed_sampler_indices", "allreduce_sum_values", "validate_process_consistency"],
        "launcher_guidance": "torchrun --nproc_per_node=<gpus> -m atomic_native.torch_cli ...",
        "notes": "Pure helper logic testable on CPU; no distributed training loop/wrapping prepared in trainer.",
    }
    initialization = {
        "status": "AVAILABLE_BUT_NOT_EXECUTED",
        "helper": "init_distributed_if_requested",
        "process_group_initialized": initialized,
        "can_attempt_env_init": bool(available and world_size > 1),
        "notes": "Initialization helper exists; real multi-process init/sync not executed or verified in this environment.",
    }
    implementation = {
        "status": "IMPLEMENTED_PARTIAL_VALIDATION",
        "ddp_integrated_in_trainer": True,
        "fsdp_wrapping_integrated_in_trainer": True,
        "fsdp_sharded_dcp_checkpoint_path": "IMPLEMENTED_REQUIRES_DCP_BACKEND_NOT_VERIFIED_CUDA_NCCL",
        "fsdp_legacy_full_gather_checkpoint": "IMPLEMENTED_NOT_SCALABLE_FAILS_CLOSED_FOR_DISTRIBUTED_FSDP_SAVE",
        "zero_integrated_in_trainer": "OPTIONAL_RUNTIME_GATED",  # requires DeepSpeed; not executed in CPU-only env
        "tensor_parallel_integrated_in_trainer": True,
        "pipeline_parallel_integrated_in_trainer": True,
        "distributed_sampler_integrated_in_trainer": True,
        "checkpoint_sharding_integrated": "DCP_PATH_IMPLEMENTED_FOR_SUPPORTED_FLOWS",
        "notes": "Trainer integrates DDP/FSDP wrapping, TP model/runtime + DCP, and manual PP GPipe runtime (CPU/Gloo, DCP). FSDP distributed saves require --checkpoint-backend dcp; legacy full-state gather is not 30B-scalable. ZeRO is optional DeepSpeed runtime path and fail-closed when unavailable.",
    }
    execution = {
        "status": "TESTED_CPU_GLOO_PARTIAL",
        "ddp_trainer_integrated": True,
        "tensor_parallel_execution": "TESTED_CPU_GLOO",
        "pipeline_parallel_execution": "TESTED_CPU_GLOO",
        "dcp_distributed_checkpoint_resume": "TESTED_CPU_GLOO",
        "fsdp_execution_cuda_nccl": "NOT_VERIFIED",
        "zero_execution": "NOT_VERIFIED",
        "single_process_cpu_execution": True,
        "multi_gpu_execution": False,
        "multi_node_execution": False,
        "notes": "CPU/Gloo coverage exists for TP/PP/DCP paths; CUDA/NCCL multi-GPU/multi-node execution, FSDP sharded scaling, and recovery NOT_VERIFIED.",
    }
    verification = {
        "state": "PARTIAL_NOT_VERIFIED_MULTI_GPU",
        "ddp_multi_gpu_execution": "NOT_VERIFIED",
        "nccl_sync": "NOT_VERIFIED",
        "gradient_sync": "NOT_VERIFIED",
        "distributed_checkpoint_resume_cpu_gloo": "TESTED_CPU_GLOO",
        "distributed_checkpoint_resume_cuda_nccl": "NOT_VERIFIED",
        "tensor_parallel_cuda_nccl": "NOT_VERIFIED",
        "pipeline_parallel_cuda_nccl": "NOT_VERIFIED",
        "fsdp_sharded_checkpoint_cuda_nccl": "NOT_VERIFIED",
        "fsdp_zero_multi_gpu": "NOT_VERIFIED",
        "multi_node_shared_fs": "NOT_VERIFIED",
        "reason": "No multi-GPU/NCCL/multi-node/shared-FS environment available for runtime validation.",
    }
    return {
        # backward-compatible flat keys
        "status": status,
        "env": env,
        "torch_distributed_available": available,
        "torch_distributed_initialized": initialized,
        "backends": backends,
        "cuda_device_count": cuda_count,
        "recommended_launcher": preparation["launcher_guidance"],
        "ddp_readiness": "IMPLEMENTED_TESTED_CPU_GLOO_NOT_VERIFIED_CUDA_NCCL" if available else "NOT_VERIFIED",
        "fsdp_readiness": "WRAPPING_AND_DCP_PATH_IMPLEMENTED_NOT_VERIFIED_CUDA_NCCL_NOT_SCALABLE_VIA_LEGACY_GATHER",
        "zero_readiness": "OPTIONAL_RUNTIME_GATED_NOT_VERIFIED",
        "tensor_parallel_readiness": "IMPLEMENTED_TESTED_CPU_GLOO_NOT_VERIFIED_CUDA_NCCL",
        "pipeline_parallel_readiness": "IMPLEMENTED_TESTED_CPU_GLOO_NOT_VERIFIED_CUDA_NCCL",
        "notes": [
            "DDP/FSDP/TP/PP runtime paths are integrated in trainer/distributed modules.",
            "CPU/Gloo tests cover TP correctness, PP manual GPipe runtime, and DCP save/resume/topology guards where implemented.",
            "ZeRO is optional DeepSpeed-backed runtime (fail-closed when requested but unavailable); DeepSpeed/CUDA/NCCL/multi-node/shared-FS NOT_VERIFIED in this environment.",
            "Real CUDA/NCCL multi-GPU/multi-node recovery and performance require hardware validation.",
        ],
        # explicit state separation
        "detection": detection,
        "preparation": preparation,
        "initialization": initialization,
        "implementation": implementation,
        "execution": execution,
        "verification": verification,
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
