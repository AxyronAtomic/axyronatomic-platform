"""Distributed training preparation utilities (no multi-GPU execution performed here).

This module provides environment inspection and launch guidance for future DDP/FSDP runs.
It does not claim a fully validated distributed training implementation.
"""
from __future__ import annotations

import json
import os


def detect_distributed_env() -> dict:
    env = {k: os.environ.get(k) for k in [
        "WORLD_SIZE", "RANK", "LOCAL_RANK", "MASTER_ADDR", "MASTER_PORT",
        "SLURM_PROCID", "SLURM_NTASKS", "SLURM_LOCALID",
    ] if os.environ.get(k) is not None}
    try:
        import torch
        available = bool(torch.distributed.is_available())
        backends = {}
        for b in ("nccl", "gloo", "mpi"):
            try:
                backends[b] = bool(torch.distributed.is_backend_available(b))
            except Exception:
                backends[b] = False
        cuda_count = torch.cuda.device_count() if torch.cuda.is_available() else 0
    except Exception:
        available = False
        backends = {}
        cuda_count = 0
    status = "single_process" if not env.get("WORLD_SIZE") or env.get("WORLD_SIZE") == "1" else "distributed_env_detected"
    return {
        "status": status,
        "env": env,
        "torch_distributed_available": available,
        "backends": backends,
        "cuda_device_count": cuda_count,
        "recommended_launcher": "torchrun --nproc_per_node=<gpus> -m atomic_native.torch_cli ...",
        "fsdp_readiness": "PENDIENTE_VALIDACION_MULTI_GPU",
        "notes": [
            "Current trainer is single-process; DDP/FSDP wrapping and checkpoint sharding require implementation+multi-GPU validation.",
            "Use NCCL for multi-GPU CUDA nodes when available; Gloo for CPU/debug only.",
        ],
    }


def main(argv=None):
    print(json.dumps(detect_distributed_env(), ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
