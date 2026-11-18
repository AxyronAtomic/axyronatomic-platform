"""Real distributed-training integration for the native engine.

This module implements:

* process-group initialization (NCCL for CUDA, Gloo for CPU) with explicit
  single-process no-op semantics;
* real DDP and FSDP wrapping (not just detection);
* full-state checkpoint gathering for FSDP and unwrapping for DDP;
* deterministic rank partitioning of sample indices;
* tensor-parallel column/row linear primitives with real collectives;
* DeepSpeed ZeRO configuration generation and optional initialization.

Pipeline parallelism and model-parallel attention are *not* implemented here.
The module reports that explicitly instead of pretending otherwise. FSDP/TP
correctness on multiple GPUs and multi-node recovery remain NOT_VERIFIED until
run on physical hardware.
"""
from __future__ import annotations

import json
import math
import os
import pickle
from dataclasses import dataclass, asdict, field
from typing import Any, Iterable

try:
    import torch
    import torch.distributed as dist
except ImportError as exc:  # pragma: no cover
    raise ImportError("PyTorch is required for distributed training") from exc

STRATEGIES = ("none", "ddp", "fsdp", "zero")
BACKENDS = ("nccl", "gloo", "mpi")


class DistributedSetupError(RuntimeError):
    pass


@dataclass
class DistributedConfig:
    enabled: bool = False
    strategy: str = "none"
    backend: str | None = None
    timeout_seconds: int = 1800
    find_unused_parameters: bool = False
    fsdp_min_num_params: int = 1_000_000
    fsdp_use_orig_params: bool = True
    fsdp_cpu_offload: bool = False
    fsdp_mixed_precision: str = "auto"
    fsdp_sharding_strategy: str = "full_shard"
    fsdp_limit_all_gathers: bool = True
    fsdp_forward_prefetch: bool = False
    fsdp_backward_prefetch: str = "none"
    fsdp_sync_module_states: bool = True
    zero_config_path: str | None = None
    zero_stage: int = 3
    zero_offload_optimizer: bool = False
    zero_offload_params: bool = False
    tensor_parallel_size: int = 1
    pipeline_parallel_size: int = 1
    data_parallel_size: int = 1

    def validate(self) -> None:
        if not isinstance(self.enabled, bool):
            raise ValueError("invalid_distributed_enabled")
        if self.strategy not in STRATEGIES:
            raise ValueError("invalid_distributed_strategy")
        if self.enabled and self.strategy == "none":
            raise ValueError("enabled_distributed_requires_strategy")
        if self.backend is not None and self.backend not in BACKENDS:
            raise ValueError("invalid_distributed_backend")
        if self.timeout_seconds < 1:
            raise ValueError("invalid_distributed_timeout")
        if self.fsdp_min_num_params < 0:
            raise ValueError("invalid_fsdp_min_num_params")
        for name in ("tensor_parallel_size", "pipeline_parallel_size", "data_parallel_size"):
            value = getattr(self, name)
            if not isinstance(value, int) or isinstance(value, bool) or value < 1:
                raise ValueError(f"invalid_{name}")
        if self.zero_stage not in (1, 2, 3):
            raise ValueError("invalid_zero_stage")
        if self.fsdp_mixed_precision not in ("auto", "none", "bf16", "fp16", "fp32"):
            raise ValueError("invalid_fsdp_mixed_precision")
        if self.fsdp_sharding_strategy not in ("full_shard", "shard_grad_op", "no_shard"):
            raise ValueError("invalid_fsdp_sharding_strategy")
        if self.fsdp_backward_prefetch not in ("none", "backward_pre", "backward_post"):
            raise ValueError("invalid_fsdp_backward_prefetch")
        if self.fsdp_sharding_strategy != "full_shard" and self.enabled and self.strategy == "fsdp":
            # 30B preparation targets full parameter/grad/optimizer sharding; other modes
            # are explicit opt-in and must be treated as not equivalent to ZeRO-3/full-shard.
            pass
        # ZeRO is an optional DeepSpeed runtime path (optimizer/grad/param
        # partitioning) and is not combined with TP/PP in this trainer.
        if self.enabled and self.strategy == "zero":
            if self.tensor_parallel_size != 1 or self.pipeline_parallel_size != 1:
                raise ValueError("zero_composed_parallelism_not_implemented")
        # Tensor parallelism is integrated into AtomicTorchDecoder. FSDP+TP is
        # not yet validated, so fail closed instead of silently sharding on the
        # wrong process group.
        if self.enabled and self.tensor_parallel_size != 1:
            if self.strategy == "fsdp":
                raise ValueError("tensor_parallel_with_fsdp_not_implemented")
        # Pipeline parallelism runtime is implemented as a manual stage/GPipe
        # path for the native decoder (CPU/Gloo verifiable). Keep unsupported
        # combinations fail-closed.
        if self.enabled and self.pipeline_parallel_size != 1:
            if self.strategy in ("fsdp", "zero"):
                raise ValueError("pipeline_parallel_strategy_not_supported")
            if self.tensor_parallel_size != 1 or self.data_parallel_size != 1:
                raise ValueError("pipeline_parallel_composed_parallelism_not_implemented")
        # ZeRO is an optional DeepSpeed runtime path. It is not verifiable in
        # CPU-only environments and requires the DeepSpeed package.

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class DistributedState:
    world_size: int = 1
    rank: int = 0
    local_rank: int = 0
    backend: str | None = None
    initialized: bool = False
    strategy: str = "none"
    device: str = "cpu"
    data_parallel_size: int = 1
    tensor_parallel_size: int = 1
    pipeline_parallel_size: int = 1
    dp_rank: int = 0
    tp_rank: int = 0
    pp_rank: int = 0
    dp_world_size: int = 1
    tp_world_size: int = 1
    pp_world_size: int = 1
    dp_group: Any = field(default=None, repr=False, compare=False)
    tp_group: Any = field(default=None, repr=False, compare=False)
    pp_group: Any = field(default=None, repr=False, compare=False)

    @property
    def is_distributed(self) -> bool:
        return self.world_size > 1

    @property
    def is_data_parallel(self) -> bool:
        return self.dp_world_size > 1

    @property
    def is_tensor_parallel(self) -> bool:
        return self.tp_world_size > 1

    @property
    def is_pipeline_parallel(self) -> bool:
        return self.pp_world_size > 1

    def to_dict(self) -> dict:
        return {
            "world_size": int(self.world_size),
            "rank": int(self.rank),
            "local_rank": int(self.local_rank),
            "backend": self.backend,
            "initialized": bool(self.initialized),
            "strategy": self.strategy,
            "device": self.device,
            "data_parallel_size": int(self.data_parallel_size),
            "tensor_parallel_size": int(self.tensor_parallel_size),
            "pipeline_parallel_size": int(self.pipeline_parallel_size),
            "dp_rank": int(self.dp_rank),
            "tp_rank": int(self.tp_rank),
            "pp_rank": int(self.pp_rank),
            "dp_world_size": int(self.dp_world_size),
            "tp_world_size": int(self.tp_world_size),
            "pp_world_size": int(self.pp_world_size),
        }


def environment_summary() -> dict:
    env_keys = ("WORLD_SIZE", "RANK", "LOCAL_RANK", "MASTER_ADDR", "MASTER_PORT",
                "SLURM_PROCID", "SLURM_NTASKS", "SLURM_LOCALID")
    env = {key: os.environ[key] for key in env_keys if key in os.environ}
    available = bool(dist.is_available())
    backends = {}
    for backend in BACKENDS:
        try:
            backends[backend] = bool(dist.is_backend_available(backend))
        except Exception:
            backends[backend] = False
    cuda_devices = torch.cuda.device_count() if torch.cuda.is_available() else 0
    deepspeed = _deepspeed_available()
    return {
        "torch_version": torch.__version__,
        "cuda_available": bool(torch.cuda.is_available()),
        "cuda_device_count": cuda_devices,
        "torch_distributed_available": available,
        "torch_distributed_initialized": bool(dist.is_available() and dist.is_initialized()),
        "backends": backends,
        "env": env,
        "deepspeed_available": deepspeed,
        "nccl_launch_possible": bool(cuda_devices > 1 and backends.get("nccl")),
        "implementation_state": {
            "ddp": "IMPLEMENTED",
            "fsdp": "IMPLEMENTED",
            "zero": "EXPERIMENTAL_TRAINER_INTEGRATION_REQUIRES_DEEPSPEED_RUNTIME",
            "tensor_parallel_primitives": "IMPLEMENTED",
            "tensor_parallel_model_runtime": "IMPLEMENTED_CPU_GLOO_VERIFIABLE_DCP_REQUIRED_FOR_TP_CHECKPOINTS",
            "pipeline_parallel": "IMPLEMENTED_CPU_GLOO_MANUAL_GPIPE_DCP_REQUIRED_NOT_VERIFIED_MULTI_GPU",
            "multi_gpu_execution": "NOT_VERIFIED",
            "multi_node_execution": "NOT_VERIFIED",
            "distributed_recovery": "NOT_VERIFIED",
        },
    }


def _deepspeed_available() -> bool:
    try:
        import deepspeed  # noqa: F401
        return True
    except Exception:
        return False



def _compute_parallel_ranks(rank: int, world_size: int, dp_size: int, tp_size: int, pp_size: int) -> tuple[int,int,int]:
    expected = dp_size * tp_size * pp_size
    if expected != world_size:
        raise DistributedSetupError("distributed_parallel_world_size_mismatch")
    # Rank layout: contiguous PP stages per replica, then DP replicas.
    replica_size = tp_size * pp_size
    dp_rank = rank // replica_size
    replica_local = rank % replica_size
    tp_rank = replica_local % tp_size
    pp_rank = replica_local // tp_size
    if not (0 <= dp_rank < dp_size and 0 <= tp_rank < tp_size and 0 <= pp_rank < pp_size):
        raise DistributedSetupError("invalid_parallel_rank_layout")
    return dp_rank, tp_rank, pp_rank


def _build_parallel_state(*, world_size: int, rank: int, local_rank: int, backend: str | None,
                           initialized: bool, strategy: str, device: str, config: DistributedConfig) -> DistributedState:
    dp_size = int(config.data_parallel_size)
    tp_size = int(config.tensor_parallel_size)
    pp_size = int(config.pipeline_parallel_size)
    if not config.enabled or world_size <= 1:
        dp_rank = tp_rank = pp_rank = 0
        return DistributedState(world_size=world_size, rank=rank, local_rank=local_rank,
                                backend=backend, initialized=initialized, strategy=strategy,
                                device=device, data_parallel_size=max(1, dp_size), tensor_parallel_size=max(1, tp_size),
                                pipeline_parallel_size=max(1, pp_size), dp_rank=dp_rank, tp_rank=tp_rank, pp_rank=pp_rank,
                                dp_world_size=max(1, dp_size), tp_world_size=max(1, tp_size), pp_world_size=max(1, pp_size))
    dp_rank, tp_rank, pp_rank = _compute_parallel_ranks(rank, world_size, dp_size, tp_size, pp_size)
    tp_group = None
    dp_group = None
    pp_group = None
    if initialized and dist.is_available() and dist.is_initialized():
        replica_size = tp_size * pp_size
        # TP groups: contiguous tp ranks within each (dp, pp)
        if tp_size > 1:
            for dp in range(dp_size):
                for pp in range(pp_size):
                    ranks = [dp * replica_size + pp * tp_size + tp for tp in range(tp_size)]
                    grp = dist.new_group(ranks=ranks)
                    if rank in ranks:
                        tp_group = grp
        # DP groups: same (tp, pp) across replicas
        if dp_size > 1:
            for pp in range(pp_size):
                for tp in range(tp_size):
                    ranks = [dp * replica_size + pp * tp_size + tp for dp in range(dp_size)]
                    grp = dist.new_group(ranks=ranks)
                    if rank in ranks:
                        dp_group = grp
        # PP groups: pipeline stages for each (dp, tp)
        if pp_size > 1:
            for dp in range(dp_size):
                for tp in range(tp_size):
                    ranks = [dp * replica_size + pp * tp_size + tp for pp in range(pp_size)]
                    grp = dist.new_group(ranks=ranks)
                    if rank in ranks:
                        pp_group = grp
    return DistributedState(world_size=world_size, rank=rank, local_rank=local_rank,
                            backend=backend, initialized=initialized, strategy=strategy,
                            device=device, data_parallel_size=dp_size, tensor_parallel_size=tp_size,
                            pipeline_parallel_size=pp_size, dp_rank=dp_rank, tp_rank=tp_rank, pp_rank=pp_rank,
                            dp_world_size=dp_size, tp_world_size=tp_size, pp_world_size=pp_size,
                            dp_group=dp_group, tp_group=tp_group, pp_group=pp_group)

def default_backend() -> str:
    return "nccl" if torch.cuda.is_available() else "gloo"


def init_process_group(config: DistributedConfig, *, device: str | None = None) -> DistributedState:
    config.validate()
    try:
        world_size = int(os.environ.get("WORLD_SIZE", "1"))
        rank = int(os.environ.get("RANK", "0"))
        local_rank = int(os.environ.get("LOCAL_RANK", str(rank)))
    except ValueError as exc:
        raise DistributedSetupError("invalid_distributed_environment") from exc
    if world_size < 1 or rank < 0 or rank >= world_size or local_rank < 0:
        raise DistributedSetupError("invalid_distributed_environment")
    expected_world = int(config.data_parallel_size) * int(config.tensor_parallel_size) * int(config.pipeline_parallel_size)
    if config.enabled and expected_world != world_size:
        raise DistributedSetupError("distributed_data_parallel_size_mismatch")

    if not dist.is_available():
        if config.enabled and world_size > 1:
            raise DistributedSetupError("torch_distributed_unavailable")
        return _build_parallel_state(world_size=1, rank=0, local_rank=0, backend=None,
                                     initialized=False, strategy=config.strategy,
                                     device=device or ("cuda" if torch.cuda.is_available() else "cpu"),
                                     config=DistributedConfig(enabled=False))

    def runtime_device_for(backend_name: str) -> str:
        requested = torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))
        if backend_name.lower() == "nccl" and requested.type != "cuda":
            raise DistributedSetupError("nccl_requires_cuda")
        if requested.type == "cuda":
            if not torch.cuda.is_available():
                raise DistributedSetupError("cuda_device_requested_but_unavailable")
            if local_rank >= torch.cuda.device_count():
                raise DistributedSetupError("local_rank_exceeds_visible_cuda_devices")
            if requested.index not in (None, local_rank):
                raise DistributedSetupError("distributed_device_must_match_local_rank")
            # Bind every CUDA worker to its own local device before collectives.
            torch.cuda.set_device(local_rank)
            return f"cuda:{local_rank}"
        return str(requested)

    if dist.is_initialized():
        actual_world_size = int(dist.get_world_size())
        actual_rank = int(dist.get_rank())
        if actual_world_size > 1 and not config.enabled:
            raise DistributedSetupError("process_group_already_initialized_but_distribution_disabled")
        if config.enabled and world_size != actual_world_size:
            raise DistributedSetupError("distributed_environment_world_size_mismatch")
        backend = str(dist.get_backend())
        runtime_device = runtime_device_for(backend)
        eff_config = config
        return _build_parallel_state(world_size=actual_world_size, rank=actual_rank, local_rank=local_rank,
                                     backend=backend, initialized=True, strategy=config.strategy,
                                     device=runtime_device, config=eff_config)

    if not config.enabled or world_size <= 1:
        return _build_parallel_state(world_size=1, rank=0, local_rank=0, backend=None,
                                     initialized=False, strategy=config.strategy,
                                     device=device or ("cuda" if torch.cuda.is_available() else "cpu"),
                                     config=DistributedConfig(enabled=False))
    backend = config.backend or default_backend()
    if backend not in BACKENDS:
        raise DistributedSetupError(f"invalid_backend:{backend}")
    runtime_device = runtime_device_for(backend)
    if "MASTER_ADDR" not in os.environ or "MASTER_PORT" not in os.environ:
        raise DistributedSetupError("master_addr_and_port_required_for_env_init")
    timeout = _timedelta(config.timeout_seconds)
    dist.init_process_group(backend=backend, init_method="env://", timeout=timeout)
    return _build_parallel_state(world_size=world_size, rank=rank, local_rank=local_rank,
                                 backend=backend, initialized=True, strategy=config.strategy,
                                 device=runtime_device, config=config)


def _timedelta(seconds: int):
    import datetime
    return datetime.timedelta(seconds=int(seconds))


def cleanup_process_group() -> None:
    try:
        if dist.is_available() and dist.is_initialized():
            # Do not barrier during teardown: a failed rank must not hang forever
            # waiting for peers that may already have exited.
            dist.destroy_process_group()
    except Exception:
        pass


def unwrap_model(model):
    # FSDP exposes a `.module` attribute but must remain wrapped: unwrapping
    # bypasses sharding-aware parameter/state handling. DDP can be safely
    # unwrapped for ordinary module-level operations.
    if _is_fsdp(model):
        return model
    return model.module if hasattr(model, "module") else model


def wrap_model(model, state: DistributedState, config: DistributedConfig, *,
               device: str | None = None, precision: str = "fp32",
                param_init_fn=None):
    """Wrap a model with real DDP/FSDP. Returns the wrapped model."""
    config.validate()
    if not config.enabled or not state.is_distributed or config.strategy == "none":
        return model
    if config.strategy == "ddp":
        # Pipeline stages are executed by a dedicated PP runtime; DDP/FSDP
        # wrapping is applied only to data-parallel replicas.
        if not state.is_data_parallel or getattr(state, "is_pipeline_parallel", False):
            return model
        kwargs = {"find_unused_parameters": bool(config.find_unused_parameters)}
        if getattr(state, "dp_group", None) is not None:
            kwargs["process_group"] = state.dp_group
        if torch.cuda.is_available() and (device or state.device).startswith("cuda"):
            kwargs["device_ids"] = [state.local_rank]
            kwargs["output_device"] = state.local_rank
        return torch.nn.parallel.DistributedDataParallel(model, **kwargs)
    if config.strategy == "fsdp":
        if state.is_tensor_parallel:
            raise DistributedSetupError("tensor_parallel_with_fsdp_not_implemented")
        if getattr(state, "is_pipeline_parallel", False):
            raise DistributedSetupError("pipeline_parallel_with_fsdp_not_implemented")
        if state.is_data_parallel or not state.is_tensor_parallel:
            return _wrap_fsdp(model, state, config, precision=precision, param_init_fn=param_init_fn)
        return model
    if config.strategy == "zero":
        raise DistributedSetupError("deepspeed_zero_requires_initialize_deepspeed_not_wrap_model")
    raise DistributedSetupError(f"unsupported_wrap_strategy:{config.strategy}")


def _wrap_fsdp(model, state: DistributedState, config: DistributedConfig, *,
               precision: str = "fp32", param_init_fn=None):
    try:
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        from torch.distributed.fsdp import MixedPrecision, CPUOffload, ShardingStrategy, BackwardPrefetch
        from torch.distributed.fsdp.wrap import transformer_auto_wrap_policy
        import functools
    except Exception as exc:  # pragma: no cover
        raise DistributedSetupError(f"fsdp_unavailable:{exc}") from exc

    block_type = type(model.blocks[0]) if getattr(model, "blocks", None) else None
    if block_type is None:
        raise DistributedSetupError("fsdp_requires_transformer_blocks")
    policy = functools.partial(transformer_auto_wrap_policy, transformer_layer_cls={block_type})
    precision_dtypes = {"fp32": None, "bf16": torch.bfloat16, "fp16": torch.float16}
    if precision not in precision_dtypes:
        raise DistributedSetupError(f"invalid_fsdp_precision:{precision}")

    requested_mp = getattr(config, "fsdp_mixed_precision", "auto") or "auto"
    if requested_mp == "auto":
        mp_dtype = precision_dtypes[precision]
    elif requested_mp == "none":
        mp_dtype = None
    else:
        mp_dtype = {"bf16": torch.bfloat16, "fp16": torch.float16, "fp32": torch.float32}[requested_mp]
    mixed_precision = None
    # Apply explicit mixed precision policy when requested; on CPU FSDP this is
    # configuration-only and may be limited by backend support.
    if mp_dtype is not None and requested_mp != "none":
        mixed_precision = MixedPrecision(
            param_dtype=mp_dtype,
            reduce_dtype=mp_dtype,
            buffer_dtype=mp_dtype,
        )

    sharding_map = {
        "full_shard": ShardingStrategy.FULL_SHARD,
        "shard_grad_op": ShardingStrategy.SHARD_GRAD_OP,
        "no_shard": ShardingStrategy.NO_SHARD,
    }
    sharding_strategy = sharding_map[getattr(config, "fsdp_sharding_strategy", "full_shard")]
    if getattr(state, "dp_group", None) is not None and sharding_strategy == ShardingStrategy.FULL_SHARD:
        # Standard data-parallel full sharding group.
        process_group = state.dp_group
    else:
        process_group = getattr(state, "dp_group", None)

    prefetch_map = {
        "none": None,
        "backward_pre": BackwardPrefetch.BACKWARD_PRE,
        "backward_post": BackwardPrefetch.BACKWARD_POST,
    }
    backward_prefetch = prefetch_map.get(getattr(config, "fsdp_backward_prefetch", "none"))

    kwargs = dict(
        auto_wrap_policy=policy,
        sharding_strategy=sharding_strategy,
        mixed_precision=mixed_precision,
        cpu_offload=CPUOffload(offload_params=bool(config.fsdp_cpu_offload)),
        use_orig_params=bool(config.fsdp_use_orig_params),
        device_id=state.local_rank if torch.cuda.is_available() else None,
        sync_module_states=bool(getattr(config, "fsdp_sync_module_states", True)),
        limit_all_gathers=bool(getattr(config, "fsdp_limit_all_gathers", True)),
        forward_prefetch=bool(getattr(config, "fsdp_forward_prefetch", False)),
    )
    if param_init_fn is not None:
        kwargs["param_init_fn"] = param_init_fn
    if backward_prefetch is not None:
        kwargs["backward_prefetch"] = backward_prefetch
    if process_group is not None:
        kwargs["process_group"] = process_group
    try:
        return FSDP(model, **kwargs)
    except TypeError:
        # Older/newer torch APIs: retry without optional prefetch flags.
        kwargs.pop("backward_prefetch", None)
        kwargs.pop("forward_prefetch", None)
        kwargs.pop("limit_all_gathers", None)
        return FSDP(model, **kwargs)


# ---------------------------------------------------------------------------
# Collective helpers
# ---------------------------------------------------------------------------
def _require_initialized():
    if not (dist.is_available() and dist.is_initialized()):
        raise DistributedSetupError("process_group_not_initialized")


def all_reduce_mean_(tensor):
    _require_initialized()
    dist.all_reduce(tensor, op=dist.ReduceOp.SUM)
    tensor.div_(dist.get_world_size())
    return tensor


def all_reduce_sum_(tensor):
    _require_initialized()
    dist.all_reduce(tensor, op=dist.ReduceOp.SUM)
    return tensor


def any_rank_true(value: bool) -> bool:
    """Synchronize a boolean stop condition across all distributed ranks."""
    if not (dist.is_available() and dist.is_initialized()):
        return bool(value)
    backend = str(dist.get_backend()).lower()
    device = torch.device("cuda", torch.cuda.current_device()) if backend == "nccl" else torch.device("cpu")
    flag = torch.tensor([1 if value else 0], dtype=torch.int32, device=device)
    dist.all_reduce(flag, op=dist.ReduceOp.MAX)
    return bool(flag.item())


def all_reduce_mean_value(value: float) -> float:
    if not (dist.is_available() and dist.is_initialized()):
        return float(value)
    backend = str(dist.get_backend()).lower()
    device = torch.device("cuda", torch.cuda.current_device()) if backend == "nccl" else torch.device("cpu")
    tensor = torch.tensor([float(value)], dtype=torch.float64, device=device)
    all_reduce_mean_(tensor)
    return float(tensor.item())


def all_gather_objects(value: Any) -> list:
    """Gather one picklable object per rank, ordered by global rank.

    Uses byte tensors instead of ``all_gather_object`` so the CPU/Gloo path
    does not require NumPy to be installed.
    """
    if not (dist.is_available() and dist.is_initialized()):
        return [value]
    payload = pickle.dumps(value, protocol=pickle.HIGHEST_PROTOCOL)
    local_length = torch.tensor([len(payload)], dtype=torch.long)
    lengths = [torch.zeros_like(local_length) for _ in range(dist.get_world_size())]
    dist.all_gather(lengths, local_length)
    sizes = [int(item.item()) for item in lengths]
    maximum = max(sizes)
    padded = bytearray(payload)
    padded.extend(b"\0" * (maximum - len(payload)))
    source = torch.frombuffer(padded, dtype=torch.uint8).clone()
    buffers = [torch.empty(maximum, dtype=torch.uint8) for _ in range(dist.get_world_size())]
    dist.all_gather(buffers, source)
    return [pickle.loads(bytes(buffer[:size].tolist())) for buffer, size in zip(buffers, sizes)]


def partition_indices(num_samples: int, world_size: int, rank: int, *, drop_last: bool = True) -> list[int]:
    if num_samples < 0:
        raise ValueError("num_samples_must_not_be_negative")
    if world_size < 1 or rank < 0 or rank >= world_size:
        raise ValueError("invalid_rank_or_world_size")
    if drop_last:
        usable = (num_samples // world_size) * world_size
        indices = list(range(usable))
    else:
        indices = list(range(num_samples))
    return indices[rank::world_size]


def distributed_available_for(strategy: str) -> dict:
    summary = environment_summary()
    if strategy == "ddp":
        return {"available": summary["torch_distributed_available"], "reason": "torch.distributed required"}
    if strategy == "fsdp":
        try:
            from torch.distributed.fsdp import FullyShardedDataParallel  # noqa: F401
            return {"available": summary["torch_distributed_available"], "reason": "fsdp import ok"}
        except Exception as exc:
            return {"available": False, "reason": f"fsdp_unavailable:{exc}"}
    if strategy == "zero":
        if not _deepspeed_available():
            return {"available": False, "reason": "deepspeed_not_installed"}
        return {
            "available": bool(summary["torch_distributed_available"]),
            "reason": "deepspeed_available_trainer_integration_experimental",
        }
    return {"available": True, "reason": "no distributed strategy"}


# ---------------------------------------------------------------------------
# Checkpoint gathering
# ---------------------------------------------------------------------------
def gather_full_state_dict(model, *, allow_rank0_fsdp_gather: bool = False) -> dict:
    """Return a full (unsharded) CPU state_dict for DDP/none.

    For FSDP, full-state gather concentrates the complete model on rank0 CPU
    (not 30B-scalable) and is **forbidden** for distributed save/resume paths.
    Use DCP/sharded checkpoints instead. ``allow_rank0_fsdp_gather`` exists only
    for explicit, non-distributed diagnostic use and is ignored in multi-rank
    FSDP contexts.
    """
    if hasattr(model, "module") and not _is_fsdp(model):
        return {key: value.detach().cpu() for key, value in model.module.state_dict().items()}
    if _is_fsdp(model):
        if dist.is_available() and dist.is_initialized() and dist.get_world_size() > 1:
            raise RuntimeError(
                "fsdp_full_state_gather_forbidden_in_distributed_mode_use_dcp_sharded_checkpoint"
            )
        if not allow_rank0_fsdp_gather:
            raise RuntimeError(
                "fsdp_full_state_gather_requires_explicit_allow_rank0_fsdp_gather_and_is_not_30b_scalable"
            )
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        from torch.distributed.fsdp import StateDictType, FullStateDictConfig
        with FSDP.state_dict_type(
            model, StateDictType.FULL_STATE_DICT,
            FullStateDictConfig(offload_to_cpu=True, rank0_only=True),
        ):
            return model.state_dict()
    return {key: value.detach().cpu() for key, value in model.state_dict().items()}


def _is_fsdp(model) -> bool:
    try:
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        return isinstance(model, FSDP)
    except Exception:
        return False


def load_full_state_dict(model, state_dict: dict) -> None:
    """Load a full model state dict through the wrapper's supported API."""
    if _is_fsdp(model):
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        from torch.distributed.fsdp import StateDictType, FullStateDictConfig
        with FSDP.state_dict_type(
            model, StateDictType.FULL_STATE_DICT,
            FullStateDictConfig(offload_to_cpu=True, rank0_only=False),
        ):
            model.load_state_dict(state_dict)
        return
    target = model.module if hasattr(model, "module") else model
    target.load_state_dict(state_dict)


def gather_full_optimizer_state_dict(model, optimizer, *, allow_rank0_fsdp_gather: bool = False) -> dict:
    """Gather a full optimizer state dict for DDP/none.

    For distributed FSDP this is **forbidden** (would concentrate full optimizer
    state on rank0; not 30B-scalable). Use DCP/sharded checkpoints.
    """
    if _is_fsdp(model):
        if dist.is_available() and dist.is_initialized() and dist.get_world_size() > 1:
            raise RuntimeError(
                "fsdp_full_optimizer_state_gather_forbidden_in_distributed_mode_use_dcp_sharded_checkpoint"
            )
        if not allow_rank0_fsdp_gather:
            raise RuntimeError(
                "fsdp_full_optimizer_state_gather_requires_explicit_allow_rank0_fsdp_gather_and_is_not_30b_scalable"
            )
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        from torch.distributed.fsdp import StateDictType, FullStateDictConfig, FullOptimStateDictConfig
        with FSDP.state_dict_type(
            model, StateDictType.FULL_STATE_DICT,
            FullStateDictConfig(offload_to_cpu=True, rank0_only=True),
            FullOptimStateDictConfig(offload_to_cpu=True, rank0_only=True),
        ):
            return FSDP.optim_state_dict(model, optimizer)
    if hasattr(model, "module"):
        return optimizer.state_dict()
    return optimizer.state_dict()


def load_full_optimizer_state_dict(model, optimizer, state_dict: dict) -> None:
    if _is_fsdp(model):
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        from torch.distributed.fsdp import StateDictType, FullOptimStateDictConfig
        with FSDP.state_dict_type(
            model, StateDictType.FULL_STATE_DICT,
            optim_state_dict_config=FullOptimStateDictConfig(offload_to_cpu=True, rank0_only=False),
        ):
            loaded = FSDP.optim_state_dict_to_load(model=model, optim=optimizer, optim_state_dict=state_dict)
            optimizer.load_state_dict(loaded)
        return
    target = model.module if hasattr(model, "module") else model
    optimizer.load_state_dict(state_dict)


# ---------------------------------------------------------------------------
# Tensor parallelism primitives
# ---------------------------------------------------------------------------
class _CopyToModelParallelRegion(torch.autograd.Function):
    """Identity in forward, all-reduce sum in backward (column-parallel input)."""

    @staticmethod
    def forward(ctx, input_, group, world_size):
        ctx.group = group
        ctx.world_size = world_size
        return input_

    @staticmethod
    def backward(ctx, grad_output):
        if ctx.world_size > 1 and dist.is_available() and dist.is_initialized():
            grad = grad_output.contiguous()
            dist.all_reduce(grad, op=dist.ReduceOp.SUM, group=ctx.group)
            return grad, None, None
        return grad_output, None, None


class _ReduceFromModelParallelRegion(torch.autograd.Function):
    """All-reduce sum in forward, identity in backward (row-parallel output)."""

    @staticmethod
    def forward(ctx, input_, group, world_size):
        ctx.group = group
        ctx.world_size = world_size
        if world_size > 1 and dist.is_available() and dist.is_initialized():
            out = input_.contiguous()
            dist.all_reduce(out, op=dist.ReduceOp.SUM, group=ctx.group)
            return out
        return input_

    @staticmethod
    def backward(ctx, grad_output):
        return grad_output, None, None


def copy_to_tensor_parallel_region(input_, group=None, world_size=None):
    if world_size is None:
        world_size = dist.get_world_size(group) if (dist.is_available() and dist.is_initialized()) else 1
    if world_size <= 1:
        return input_
    return _CopyToModelParallelRegion.apply(input_, group, world_size)


def reduce_from_tensor_parallel_region(input_, group=None, world_size=None):
    if world_size is None:
        world_size = dist.get_world_size(group) if (dist.is_available() and dist.is_initialized()) else 1
    if world_size <= 1:
        return input_
    return _ReduceFromModelParallelRegion.apply(input_, group, world_size)


class ColumnParallelLinear(torch.nn.Module):
    """Partition the output dimension across ranks (no gather in forward).

    Input is assumed replicated across TP ranks; backward all-reduces input
    gradients so replicated upstream parameters receive the full gradient.
    """

    def __init__(self, in_features: int, out_features: int, *, world_size: int, rank: int,
                 bias: bool = False, group=None):
        super().__init__()
        if out_features % world_size != 0:
            raise ValueError("out_features_must_be_divisible_by_world_size")
        self.in_features = in_features
        self.out_features = out_features
        self.world_size = world_size
        self.rank = rank
        self.group = group
        self.local_out_features = out_features // world_size
        self.weight = torch.nn.Parameter(torch.empty(self.local_out_features, in_features))
        self.bias = torch.nn.Parameter(torch.zeros(self.local_out_features)) if bias else None
        torch.nn.init.normal_(self.weight, std=0.02)

    def forward(self, x):
        if self.world_size > 1 and dist.is_available() and dist.is_initialized():
            if dist.get_world_size(self.group) == self.world_size:
                x = _CopyToModelParallelRegion.apply(x, self.group, self.world_size)
        return torch.nn.functional.linear(x, self.weight, self.bias)


class RowParallelLinear(torch.nn.Module):
    """Partition the input dimension across ranks and all-reduce the partial output."""

    def __init__(self, in_features: int, out_features: int, *, world_size: int, rank: int,
                 bias: bool = False, group=None):
        super().__init__()
        if in_features % world_size != 0:
            raise ValueError("in_features_must_be_divisible_by_world_size")
        self.in_features = in_features
        self.out_features = out_features
        self.world_size = world_size
        self.rank = rank
        self.group = group
        self.local_in_features = in_features // world_size
        self.weight = torch.nn.Parameter(torch.empty(out_features, self.local_in_features))
        self.bias = torch.nn.Parameter(torch.zeros(out_features)) if bias else None
        torch.nn.init.normal_(self.weight, std=0.02)

    def forward(self, x):
        local = torch.nn.functional.linear(x, self.weight)
        if self.world_size > 1:
            if not (dist.is_available() and dist.is_initialized()):
                raise DistributedSetupError("row_parallel_requires_initialized_process_group")
            if dist.get_world_size(self.group) != self.world_size:
                raise DistributedSetupError("row_parallel_world_size_mismatch")
            local = _ReduceFromModelParallelRegion.apply(local, self.group, self.world_size)
        return local if self.bias is None else local + self.bias


def tensor_parallel_plan(d_model: int, n_heads: int, n_layers: int, tp_size: int,
                         pp_size: int, dp_size: int) -> dict:
    if d_model % tp_size != 0:
        raise ValueError("d_model_must_be_divisible_by_tensor_parallel_size")
    if n_heads % tp_size != 0:
        raise ValueError("n_heads_must_be_divisible_by_tensor_parallel_size")
    if n_layers % pp_size != 0:
        raise ValueError("n_layers_must_be_divisible_by_pipeline_parallel_size")
    return {
        "format": "axyron-tensor-pipeline-plan-v1",
        "tensor_parallel_size": tp_size,
        "pipeline_parallel_size": pp_size,
        "data_parallel_size": dp_size,
        "local_attention_heads": n_heads // tp_size,
        "local_d_model": d_model // tp_size,
        "layers_per_pipeline_stage": n_layers // pp_size,
        "implementation_state": {
            "column_row_parallel_primitives": "IMPLEMENTED",
            "model_attention_mlp_tp_integration": "IMPLEMENTED" if tp_size == 1 or (d_model % tp_size == 0 and n_heads % tp_size == 0) else "NOT_IMPLEMENTED",
            "pipeline_parallel_execution": "AVAILABLE_NOT_ENABLED" if pp_size == 1 else "IMPLEMENTED_CPU_GLOO_MANUAL_GPIPE_DCP_REQUIRED_NOT_VERIFIED_MULTI_GPU",
        },
        "note": "Tensor parallel model integration is implemented for attention/MLP with TP-only/DP+TP group semantics; checkpoints require DCP. Pipeline parallel execution is implemented as manual GPipe stage runtime on CPU/Gloo for PP-only (DCP required); CUDA/NCCL/multi-node NOT_VERIFIED.",
    }


# ---------------------------------------------------------------------------
# DeepSpeed ZeRO
# ---------------------------------------------------------------------------
def build_deepspeed_config(*, train_micro_batch_size_per_gpu: int, gradient_accumulation_steps: int,
                           world_size: int, optimizer_lr: float = 3e-4,
                           offload_optimizer: bool = False, offload_params: bool = False,
                           zero_stage: int = 3) -> dict:
    if zero_stage not in (1, 2, 3):
        raise ValueError("zero_stage_must_be_1_2_or_3")
    if train_micro_batch_size_per_gpu < 1 or gradient_accumulation_steps < 1:
        raise ValueError("invalid_batch_or_accumulation")
    if world_size < 1:
        raise ValueError("invalid_world_size")
    return {
        "train_batch_size": train_micro_batch_size_per_gpu * gradient_accumulation_steps * world_size,
        "train_micro_batch_size_per_gpu": train_micro_batch_size_per_gpu,
        "gradient_accumulation_steps": gradient_accumulation_steps,
        "bf16": {"enabled": True},
        "fp16": {"enabled": False},
        "zero_optimization": {
            "stage": zero_stage,
            "offload_optimizer": {"device": "cpu" if offload_optimizer else "none"},
            "offload_param": {"device": "cpu" if offload_params else "none"},
            "stage3_gather_16bit_weights_on_model_save": True,
        },
        "optimizer": {
            "type": "AdamW",
            "params": {"lr": float(optimizer_lr), "betas": [0.9, 0.95], "weight_decay": 0.1},
        },
    }


def write_deepspeed_config(path: str, config: dict) -> str:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(config, handle, indent=2, sort_keys=True)
    return path


def initialize_deepspeed(model, optimizer=None, scheduler=None, *, config: dict | None = None,
                         config_path: str | None = None):
    if not _deepspeed_available():
        raise DistributedSetupError("deepspeed_not_installed")
    import deepspeed
    if dist.is_available() and not dist.is_initialized():
        raise DistributedSetupError("process_group_must_be_initialized_before_deepspeed")
    engine, optimizer, _, scheduler = deepspeed.initialize(
        model=model, optimizer=optimizer, model_parameters=None,
        config=config, config_params=None,
    )
    return engine, optimizer, scheduler


def assert_no_pipeline_parallel_claim(config: DistributedConfig) -> None:
    if config.pipeline_parallel_size != 1 and (config.tensor_parallel_size != 1 or config.data_parallel_size != 1):
        raise NotImplementedError(
            "pipeline_parallel_composed_parallelism_not_implemented"
        )


def pipeline_parallel_plan(d_model: int, n_heads: int, n_layers: int, tp_size: int,
                           pp_size: int, dp_size: int) -> dict:
    """Return PP planning metadata for the manual GPipe runtime."""
    return tensor_parallel_plan(d_model, n_heads, n_layers, tp_size, pp_size, dp_size)


def pipeline_last_loss(loss: torch.Tensor | None, state: DistributedState) -> torch.Tensor | None:
    """Broadcast the last pipeline stage loss to all ranks in the PP group."""
    if not state.is_pipeline_parallel:
        return loss
    if not (dist.is_available() and dist.is_initialized()):
        return loss
    group = state.pp_group
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if loss is not None:
        payload = loss.detach().float().reshape(1).to(device)
    else:
        payload = torch.zeros(1, device=device, dtype=torch.float32)
    src = dist.get_global_rank(group, state.pp_world_size - 1) if hasattr(dist, 'get_global_rank') else None
    if src is not None:
        dist.broadcast(payload, src=src, group=group)
    else:
        # fallback: all_gather then pick last
        gathered = [torch.zeros_like(payload) for _ in range(state.pp_world_size)]
        dist.all_gather(gathered, payload, group=group)
        payload = gathered[state.pp_world_size - 1]
    return payload.squeeze(0)


def reduce_pipeline_aux_metrics(aux_loss: torch.Tensor | None, state: DistributedState) -> torch.Tensor | None:
    """Sum aux losses across pipeline stages/ranks as needed."""
    if aux_loss is None:
        return None
    if not state.is_pipeline_parallel or not (dist.is_available() and dist.is_initialized()):
        return aux_loss.detach() if isinstance(aux_loss, torch.Tensor) else torch.tensor(float(aux_loss))
    t = aux_loss.detach().float().reshape(1)
    dist.all_reduce(t, op=dist.ReduceOp.SUM, group=state.pp_group)
    return t.squeeze(0)



def clip_grad_norm_tensor_parallel(parameters, max_norm: float, tp_group=None):
    """Clip gradients using a norm that is globally consistent for TP shards.

    Autograd collectives in row/column-parallel layers make sharded parameter
    gradients local to each TP rank (one unique shard) and replicated parameter
    gradients identical/full on every TP rank. The global norm therefore sums
    squared sharded gradients across ``tp_group`` and counts replicated gradients
    once.
    """
    params = [p for p in parameters if p is not None and p.grad is not None]
    if not params:
        return 0.0
    device = params[0].grad.device
    sharded_sq32 = torch.zeros((), device=device, dtype=torch.float32)
    replicated_sq32 = torch.zeros((), device=device, dtype=torch.float32)
    for p in params:
        g = p.grad.detach()
        s = g.float().pow(2).sum()
        if not torch.isfinite(s):
            s = g.double().pow(2).sum().to(torch.float32)
        if bool(getattr(p, "_tensor_parallel_sharded", False)):
            sharded_sq32 = sharded_sq32 + s
        else:
            replicated_sq32 = replicated_sq32 + s
    if dist.is_available() and dist.is_initialized() and tp_group is not None:
        dist.all_reduce(sharded_sq32, op=dist.ReduceOp.SUM, group=tp_group)
    total_sq = (sharded_sq32 + replicated_sq32).to(torch.float64)
    total_norm = torch.sqrt(total_sq.clamp_min(0.0))
    clip_coef = torch.clamp(max_norm / (total_norm + 1e-6), max=1.0)
    coef = clip_coef.to(torch.float32).item()
    if coef < 1.0:
        for p in params:
            p.grad.detach().mul_(coef)
    return float(total_norm.item())
