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
        # ZeRO can be used as DeepSpeed engine strategy (optimizer/grad/param
        # partitioning). It is mutually exclusive with torch FSDP wrapping and
        # with unimplemented tensor/pipeline execution paths in this trainer.
        if self.enabled and self.strategy == "zero":
            if self.tensor_parallel_size != 1:
                raise ValueError("tensor_parallel_with_zero_not_implemented")
            if self.pipeline_parallel_size != 1:
                raise ValueError("pipeline_parallel_with_zero_not_implemented")
        # Tensor/pipeline parallel runtime integration into AtomicTorchDecoder
        # remains limited; execution-size claims are gated elsewhere.
        if self.enabled and self.tensor_parallel_size != 1:
            raise ValueError("tensor_parallel_execution_not_implemented")
        if self.enabled and self.pipeline_parallel_size != 1:
            raise ValueError("pipeline_parallel_execution_not_implemented")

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

    @property
    def is_distributed(self) -> bool:
        return self.world_size > 1

    def to_dict(self) -> dict:
        return asdict(self)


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
            "tensor_parallel_primitives": "IMPLEMENTED_MODEL_RUNTIME_NOT_INTEGRATED",
            "pipeline_parallel": "NOT_IMPLEMENTED",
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
    if config.enabled and config.data_parallel_size != world_size:
        raise DistributedSetupError("distributed_data_parallel_size_mismatch")

    if not dist.is_available():
        if config.enabled and world_size > 1:
            raise DistributedSetupError("torch_distributed_unavailable")
        return DistributedState(device=device or ("cuda" if torch.cuda.is_available() else "cpu"))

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
        return DistributedState(world_size=actual_world_size, rank=actual_rank, local_rank=local_rank,
                                backend=backend, initialized=True, strategy=config.strategy,
                                device=runtime_device)

    if not config.enabled or world_size <= 1:
        return DistributedState(device=device or ("cuda" if torch.cuda.is_available() else "cpu"))
    backend = config.backend or default_backend()
    if backend not in BACKENDS:
        raise DistributedSetupError(f"invalid_backend:{backend}")
    runtime_device = runtime_device_for(backend)
    if "MASTER_ADDR" not in os.environ or "MASTER_PORT" not in os.environ:
        raise DistributedSetupError("master_addr_and_port_required_for_env_init")
    timeout = _timedelta(config.timeout_seconds)
    dist.init_process_group(backend=backend, init_method="env://", timeout=timeout)
    return DistributedState(world_size=world_size, rank=rank, local_rank=local_rank,
                            backend=backend, initialized=True, strategy=config.strategy,
                            device=runtime_device)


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
               device: str | None = None, precision: str = "fp32"):
    """Wrap a model with real DDP/FSDP. Returns the wrapped model."""
    config.validate()
    if not config.enabled or not state.is_distributed or config.strategy == "none":
        return model
    if config.strategy == "ddp":
        kwargs = {"find_unused_parameters": bool(config.find_unused_parameters)}
        if torch.cuda.is_available() and (device or state.device).startswith("cuda"):
            kwargs["device_ids"] = [state.local_rank]
            kwargs["output_device"] = state.local_rank
        return torch.nn.parallel.DistributedDataParallel(model, **kwargs)
    if config.strategy == "fsdp":
        return _wrap_fsdp(model, state, config, precision=precision)
    if config.strategy == "zero":
        raise DistributedSetupError("deepspeed_zero_requires_initialize_deepspeed_not_wrap_model")
    raise DistributedSetupError(f"unsupported_wrap_strategy:{config.strategy}")


def _wrap_fsdp(model, state: DistributedState, config: DistributedConfig, *, precision: str = "fp32"):
    try:
        from torch.distributed.fsdp import FullyShardedDataParallel as FSDP
        from torch.distributed.fsdp import MixedPrecision, CPUOffload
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
    mixed_dtype = precision_dtypes[precision]
    mixed_precision = None
    if torch.cuda.is_available() and mixed_dtype is not None:
        mixed_precision = MixedPrecision(
            param_dtype=mixed_dtype,
            reduce_dtype=mixed_dtype,
            buffer_dtype=mixed_dtype,
        )
    return FSDP(
        model,
        auto_wrap_policy=policy,
        mixed_precision=mixed_precision,
        cpu_offload=CPUOffload(offload_params=bool(config.fsdp_cpu_offload)),
        use_orig_params=bool(config.fsdp_use_orig_params),
        device_id=state.local_rank if torch.cuda.is_available() else None,
    )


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
def gather_full_state_dict(model) -> dict:
    """Return a full (unsharded) CPU state_dict for DDP/FSDP/none.

    WARNING (30B scalability): for FSDP this uses FULL_STATE_DICT with
    offload_to_cpu=True and rank0_only=True (see torch_train save path). This
    concentrates model/optimizer full state on rank0 CPU during save and is not
    the sharded DCP path described in docs/model-native/AXYRON_FSDP_SHARDED_CHECKPOINT_DESIGN.md.
    A scalable sharded writer (S1–S6) is not implemented; do not treat this as
    production-safe for 30B without that work.
    """
    if hasattr(model, "module") and not _is_fsdp(model):
        return {key: value.detach().cpu() for key, value in model.module.state_dict().items()}
    if _is_fsdp(model):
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


def gather_full_optimizer_state_dict(model, optimizer) -> dict:
    """Gather a full optimizer state dict (FSDP-aware) for rank-0 persistence.

    FSDP optimizer state is sharded; the generic ``optimizer.state_dict()`` only
    contains the local shard. This helper uses the FSDP API to produce a full
    CPU state dict. DDP/none fall back to the ordinary state dict.

    WARNING (30B scalability): this full gather concentrates optimizer state on
    rank0 CPU in the current save flow; not a sharded DCP checkpoint. See
    docs/model-native/AXYRON_FSDP_SHARDED_CHECKPOINT_DESIGN.md.
    """
    if _is_fsdp(model):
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
class ColumnParallelLinear(torch.nn.Module):
    """Partition the output dimension across ranks (no gather in forward)."""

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
            dist.all_reduce(local, op=dist.ReduceOp.SUM, group=self.group)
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
            "model_attention_mlp_tp_integration": "NOT_IMPLEMENTED",
            "pipeline_parallel_execution": "NOT_IMPLEMENTED",
        },
        "note": "The current model is not yet composed from TP primitives; this plan is not execution-ready.",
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
    if config.pipeline_parallel_size != 1:
        raise NotImplementedError(
            "pipeline_parallel_not_implemented: only data/FSDP/TP primitives are available"
        )
