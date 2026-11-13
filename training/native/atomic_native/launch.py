"""Launch profiles and pre-flight gates for every scale.

A profile binds an exact architecture preset to training hyperparameters and
emits reproducible commands. Pre-flight checks run before any real launch and
refuse to start when a required condition is unverified. No command here starts
a paid job; execution is always an explicit operator action.

Nothing is claimed trained or tuned: hyperparameters are planning defaults marked
``NOT_TUNED``. The 250B profile is locked and can only be printed in dry-run or
pre-flight mode until acceptance evidence exists.
"""
from __future__ import annotations

import dataclasses
import json
import os
import shutil
from pathlib import Path
from dataclasses import dataclass, asdict
from typing import Any

from .config import AtomicModelConfig
from .scaling import SCALE_ORDER, get_preset, estimate_preset_resources, static_memory_gib
from .providers import hardware_requirement
from .corpus import load_manifest, verify_manifest
from .dataset import assert_no_contamination
from .compact_manifest import is_compact_manifest, load_compact_manifest, verify_compact_manifest
from .source_registry import verify_source_registry

PROFILE_SCHEMA = "atomic-launch-profile-v1"

_TRAINING_DEFAULTS: dict[str, dict[str, Any]] = {
    "smoke_test": dict(steps=20, batch_size=2, grad_accum_steps=1, learning_rate=3e-4,
                       warmup_steps=2, eval_interval=5, eval_batches=2, checkpoint_interval=10),
    "small_model": dict(steps=5_000, batch_size=8, grad_accum_steps=1, learning_rate=3e-4,
                        warmup_steps=100, eval_interval=100, eval_batches=10, checkpoint_interval=500),
    "first_training_moe": dict(steps=1_000, batch_size=1, grad_accum_steps=4, learning_rate=2e-4,
                               warmup_steps=50, eval_interval=100, eval_batches=4, checkpoint_interval=100),
    "1B": dict(steps=100_000, batch_size=8, grad_accum_steps=4, learning_rate=2e-4,
               warmup_steps=1_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "3B": dict(steps=100_000, batch_size=4, grad_accum_steps=8, learning_rate=1.5e-4,
               warmup_steps=1_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "7B": dict(steps=100_000, batch_size=2, grad_accum_steps=16, learning_rate=1e-4,
               warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "14B": dict(steps=100_000, batch_size=1, grad_accum_steps=32, learning_rate=8e-5,
                warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "32B": dict(steps=100_000, batch_size=1, grad_accum_steps=64, learning_rate=6e-5,
                warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "70B": dict(steps=100_000, batch_size=1, grad_accum_steps=128, learning_rate=4e-5,
                warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "120B": dict(steps=100_000, batch_size=1, grad_accum_steps=256, learning_rate=3e-5,
                 warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
    "250B": dict(steps=100_000, batch_size=1, grad_accum_steps=512, learning_rate=2e-5,
                 warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000),
}

_SAFETY = 0.1


@dataclass(frozen=True)
class TrainProfile:
    name: str
    preset_name: str
    config: AtomicModelConfig
    steps: int
    batch_size: int
    grad_accum_steps: int
    learning_rate: float
    warmup_steps: int
    eval_interval: int
    eval_batches: int
    checkpoint_interval: int
    context_length: int
    precision: str
    grad_checkpointing: bool
    attention_backend: str
    distributed_strategy: str
    world_size: int
    locked: bool
    lock_reason: str
    hyperparameters_status: str = "NOT_TUNED_PLANNING_DEFAULTS"

    @property
    def tokens_per_step(self) -> int:
        return (self.batch_size * self.grad_accum_steps * self.context_length * self.world_size)

    def to_dict(self) -> dict:
        payload = asdict(self)
        payload["config"] = self.config.to_dict()
        payload["realized_parameters"] = self.config.parameter_count()
        payload["tokens_per_step"] = self.tokens_per_step
        payload["format"] = PROFILE_SCHEMA
        return payload


def list_profiles() -> list[str]:
    return list(SCALE_ORDER)


def build_profile(name: str, **overrides) -> TrainProfile:
    if name not in _TRAINING_DEFAULTS:
        raise ValueError(f"unknown_training_profile:{name}")
    preset = get_preset(name)
    allowed = set(_TRAINING_DEFAULTS[name]) | {
        "world_size", "grad_checkpointing", "attention_backend", "precision",
        "context_length", "hyperparameters_status",
    }
    unknown = set(overrides) - allowed
    if unknown:
        raise ValueError(f"unknown_profile_overrides:{','.join(sorted(unknown))}")
    defaults = dict(_TRAINING_DEFAULTS[name])
    defaults.update(overrides)
    config = preset.config
    if "context_length" in overrides and overrides["context_length"] != config.context_length:
        config = dataclasses.replace(config, context_length=int(overrides["context_length"]))
    config.validate()
    if config.vocab_size != preset.config.vocab_size:
        raise ValueError("profile_must_not_change_vocab_size")
    world_size = int(defaults.pop("world_size", 1))
    if world_size < 1:
        raise ValueError("world_size_must_be_positive")
    if world_size > 1 and name == "smoke_test":
        raise ValueError("smoke_test_must_be_single_process")
    grad_checkpointing = bool(defaults.pop("grad_checkpointing", True))
    if name == "smoke_test":
        grad_checkpointing = False
    attention_backend = str(defaults.pop("attention_backend", "sdpa"))
    precision = str(defaults.pop("precision", preset.precision))
    if precision not in ("fp32", "bf16", "fp16"):
        raise ValueError("invalid_precision")
    return TrainProfile(
        name=name, preset_name=name, config=config,
        steps=int(defaults.pop("steps")),
        batch_size=int(defaults.pop("batch_size")),
        grad_accum_steps=int(defaults.pop("grad_accum_steps")),
        learning_rate=float(defaults.pop("learning_rate")),
        warmup_steps=int(defaults.pop("warmup_steps")),
        eval_interval=int(defaults.pop("eval_interval")),
        eval_batches=int(defaults.pop("eval_batches")),
        checkpoint_interval=int(defaults.pop("checkpoint_interval")),
        context_length=int(config.context_length),
        precision=precision,
        grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend,
        distributed_strategy=preset.distribution_strategy,
        world_size=world_size,
        locked=preset.locked,
        lock_reason=preset.lock_reason,
        **{key: value for key, value in defaults.items() if key == "hyperparameters_status"},
    )


# ---------------------------------------------------------------------------
# Pre-flight
# ---------------------------------------------------------------------------
@dataclass
class PreflightCheck:
    id: str
    status: str  # PASS | FAIL | BLOCKED | NOT_VERIFIABLE
    detail: str

    def to_dict(self) -> dict:
        return asdict(self)


def _tokenizer_vocab_size(tokenizer_path: str | None) -> int | None:
    if not tokenizer_path:
        return None
    from .tokenizer import ByteBPETokenizer
    return len(ByteBPETokenizer.load(tokenizer_path))


def run_preflight(profile: TrainProfile, *, manifest_path: str | None = None,
                  tokenizer_path: str | None = None,
                  checkpoint_dir: str | None = None,
                  free_disk_gib: float | None = None,
                  gpu_memory_gib: float | None = None,
                  cuda_available: bool | None = None,
                  torch_available: bool | None = None,
                  deepspeed_available: bool | None = None,
                  gpu_count: int | None = None,
                  source_registry_path: str | None = None,
                  provider: str | None = None,
                  output_dir: str | None = None) -> dict:
    """Evaluate every launch precondition without starting training."""
    checks: list[PreflightCheck] = []

    def add(identifier: str, status: str, detail: str) -> None:
        checks.append(PreflightCheck(identifier, status, detail))

    if torch_available is None:
        try:
            import torch  # noqa: F401
            torch_available = True
        except ImportError:
            torch_available = False
    if cuda_available is None:
        try:
            import torch
            cuda_available = bool(torch.cuda.is_available())
        except ImportError:
            cuda_available = False
    if gpu_memory_gib is None and cuda_available:
        import torch
        if torch.cuda.device_count() > 0:
            gpu_memory_gib = torch.cuda.get_device_properties(0).total_memory / (1024 ** 3)
    if deepspeed_available is None:
        try:
            import deepspeed  # noqa: F401
            deepspeed_available = True
        except ImportError:
            deepspeed_available = False

    if profile.locked:
        add("preset_lock", "BLOCKED", profile.lock_reason or "preset_locked")
    else:
        add("preset_lock", "PASS", "preset unlocked for gated launch")

    try:
        profile.config.validate()
        add("architecture_config", "PASS", f"valid configuration, {profile.config.parameter_count()} parameters")
    except ValueError as exc:
        add("architecture_config", "FAIL", str(exc))

    if not torch_available:
        add("dependencies_torch", "FAIL", "PyTorch is not installed")
    else:
        add("dependencies_torch", "PASS", "PyTorch importable")

    if profile.precision in ("bf16", "fp16") and not cuda_available:
        add("precision_backend", "FAIL", f"{profile.precision} requires CUDA on this engine; no CUDA device detected")
    elif profile.precision == "bf16":
        try:
            import torch
            bf16_supported = bool(torch.cuda.is_bf16_supported())
        except (ImportError, AttributeError, RuntimeError):
            bf16_supported = False
        add("precision_backend", "PASS" if bf16_supported else "FAIL",
            "CUDA BF16 support verified" if bf16_supported else "CUDA device does not verify BF16 support")
    elif profile.precision == "fp16":
        add("precision_backend", "PASS", "FP16 selected with CUDA available")
    else:
        add("precision_backend", "PASS", "fp32 runs on CPU or GPU")

    if profile.distributed_strategy == "zero" or profile.distributed_strategy.startswith("deepspeed"):
        add("deepspeed", "FAIL",
            "DeepSpeed config generation exists, but trainer integration is NOT_IMPLEMENTED; use ddp/fsdp")
    elif deepspeed_available:
        add("deepspeed", "NOT_VERIFIABLE", "DeepSpeed present but not used by the native trainer")
    if profile.world_size > 1:
        hardware_count = gpu_count if gpu_count is not None else (1 if cuda_available else 0)
        if not cuda_available:
            add("distributed_hardware", "FAIL", "multi-process GPU strategy requires CUDA")
        elif hardware_count < profile.world_size:
            add("distributed_hardware", "FAIL",
                f"world_size={profile.world_size} exceeds visible GPU count={hardware_count}")
        else:
            add("distributed_hardware", "PASS", f"world_size={profile.world_size} fits visible GPUs")
        add("distributed_verification", "NOT_VERIFIABLE",
            "NCCL/multi-GPU execution and distributed recovery require physical hardware")
    else:
        add("distributed_hardware", "PASS", "single process")

    manifest = None
    if not manifest_path:
        add("dataset_manifest", "BLOCKED", "no verified corpus manifest supplied")
    elif not os.path.exists(manifest_path):
        add("dataset_manifest", "FAIL", f"manifest not found: {manifest_path}")
    else:
        try:
            if is_compact_manifest(manifest_path):
                verification = verify_compact_manifest(manifest_path)
                counts = verification["counts"]
                manifest = {"counts": counts}
                add("dataset_manifest", "PASS",
                    "compact manifest verified progressively, "
                    f"train={counts['train']} validation={counts['validation']}")
            else:
                manifest = load_manifest(manifest_path)
                verify_manifest(manifest)
                assert_no_contamination(manifest)
                add("dataset_manifest", "PASS",
                    f"verified legacy manifest, train={manifest['counts']['train']} validation={manifest['counts']['validation']}")
        except ValueError as exc:
            add("dataset_manifest", "FAIL", f"manifest verification failed: {exc}")

    if source_registry_path:
        if manifest_path and os.path.isfile(manifest_path):
            source_report = verify_source_registry(manifest_path, source_registry_path)
            add("source_registry_authorization", source_report["status"],
                f"approved_sources={source_report['approved_sources']} "
                f"records_checked={source_report['records_checked']} "
                f"blockers={','.join(source_report['blockers']) or 'none'}")
        else:
            add("source_registry_authorization", "BLOCKED",
                "requires an existing corpus manifest and source registry")

    if provider is not None and provider != "onlinegpu":
        add("provider_policy", "FAIL",
            f"provider {provider!r} is not authorized; the first real training workload is OnlineGPU-only")

    if provider == "onlinegpu":
        provider_marker = os.environ.get("AXYRON_GPU_PROVIDER", "").strip().lower()
        volume_root = Path(os.environ.get("AXYRON_PERSISTENT_VOLUME", "/mnt/vol")).resolve()
        if not cuda_available:
            add("onlinegpu_cuda", "BLOCKED", "OnlineGPU preflight requires a visible CUDA GPU")
        else:
            add("onlinegpu_cuda", "PASS", "CUDA device visible")
        if provider_marker != "onlinegpu":
            add("onlinegpu_provider_marker", "BLOCKED",
                "set AXYRON_GPU_PROVIDER=onlinegpu on the OnlineGPU host")
        else:
            add("onlinegpu_provider_marker", "PASS", "OnlineGPU provider marker confirmed")
        if not volume_root.is_dir():
            add("onlinegpu_persistent_volume", "BLOCKED",
                f"persistent volume directory missing: {volume_root}")
        elif output_dir:
            try:
                output_real = str(Path(output_dir).resolve())
                volume_real = str(volume_root.resolve())
                if os.path.commonpath((volume_real, output_real)) != volume_real:
                    add("onlinegpu_persistent_volume", "FAIL",
                        f"output directory must remain inside {volume_real}")
                else:
                    add("onlinegpu_persistent_volume", "PASS",
                        f"output directory is inside persistent volume {volume_real}")
            except ValueError:
                add("onlinegpu_persistent_volume", "FAIL",
                    "output directory and persistent volume are on different filesystem roots")
        else:
            add("onlinegpu_persistent_volume", "BLOCKED",
                "output directory required to verify persistent checkpoint destination")

    supplied_vocab = _tokenizer_vocab_size(tokenizer_path)
    if tokenizer_path and supplied_vocab is None:
        add("tokenizer", "FAIL", f"tokenizer not found: {tokenizer_path}")
    elif supplied_vocab is not None:
        if supplied_vocab == profile.config.vocab_size:
            add("tokenizer", "PASS", f"tokenizer vocabulary matches model ({supplied_vocab})")
        else:
            add("tokenizer", "FAIL",
                f"tokenizer vocab {supplied_vocab} != model vocab {profile.config.vocab_size}")
    else:
        tokenizer_status = "BLOCKED" if provider == "onlinegpu" else "PASS"
        tokenizer_detail = (
            "OnlineGPU requires a CPU-prepared tokenizer artifact with train-split-only provenance; transfer it to persistent storage"
            if provider == "onlinegpu" else
            f"no external tokenizer supplied; native manifest flow may learn vocab_size={profile.config.vocab_size} from train split only"
        )
        add("tokenizer", tokenizer_status, tokenizer_detail)

    estimate = estimate_preset_resources(
        profile.preset_name, gpu_count=max(1, profile.world_size),
        gpu_memory_gib=gpu_memory_gib, micro_batch_size=profile.batch_size,
        grad_accum_steps=profile.grad_accum_steps,
        grad_checkpointing=profile.grad_checkpointing, precision=profile.precision,
        attention_backend=profile.attention_backend,
        device="cuda" if cuda_available else "cpu",
        safety_margin=_SAFETY,
    )
    if gpu_memory_gib is None:
        add("memory", "NOT_VERIFIABLE",
            f"no device memory available; static floor {estimate['static']['static_total_gib']:.1f} GiB, "
            "activation estimates are conservative and unmeasured")
    elif estimate["fits_gpu_memory"]:
        add("memory", "PASS",
            f"estimated {estimate['required_per_gpu_with_margin_gib']:.1f} GiB per GPU <= {gpu_memory_gib:.1f} GiB "
            "(ESTIMATE, not measured)")
    else:
        add("memory", "FAIL",
            f"estimated {estimate['required_per_gpu_with_margin_gib']:.1f} GiB per GPU > {gpu_memory_gib:.1f} GiB")

    static = static_memory_gib(profile.config.parameter_count(), profile.precision)
    checkpoint_gib = static["fp32_weights_grads_adamw_gib"]
    if free_disk_gib is None:
        # Prefer the mounted persistent volume for OnlineGPU. The final run directory
        # may not exist yet, so probing only its parent can incorrectly mark storage unknown.
        probe_paths = []
        if provider == "onlinegpu":
            probe_paths.append(os.environ.get("AXYRON_PERSISTENT_VOLUME", "/mnt/vol"))
        probe_paths.extend([checkpoint_dir, output_dir])
        for candidate in probe_paths:
            if not candidate:
                continue
            probe = Path(candidate).resolve()
            while not probe.exists() and probe != probe.parent:
                probe = probe.parent
            if probe.is_dir():
                try:
                    free_disk_gib = shutil.disk_usage(probe).free / (1024 ** 3)
                    break
                except OSError:
                    continue
    if free_disk_gib is None:
        storage_status = "BLOCKED" if provider == "onlinegpu" else "NOT_VERIFIABLE"
        add("storage", storage_status,
            "cannot measure free space on the OnlineGPU persistent volume" if provider == "onlinegpu"
            else "no checkpoint directory or free space information")
    else:
        required = checkpoint_gib * 2.0
        add("storage", "PASS" if free_disk_gib >= required else "FAIL",
            f"free {free_disk_gib:.1f} GiB, need ~{required:.1f} GiB for periodic + interrupt checkpoints")

    add("evaluation", "PASS" if manifest and manifest["counts"]["validation"] > 0 else "BLOCKED",
        "validation split present" if manifest else "requires verified manifest with validation split")

    add("long_context_125k", "NOT_VERIFIABLE",
        "architecture supports RoPE scaling and KV cache; 125K capability needs a trained model on GPU")
    add("real_gpu_execution", "NOT_VERIFIABLE" if not cuda_available else "PENDING",
        "no CUDA device on this host" if not cuda_available else "requires operator execution on rented GPU")

    failures = [c for c in checks if c.status == "FAIL"]
    blocked = [c for c in checks if c.status == "BLOCKED"]
    status = "FAIL" if failures else ("BLOCKED" if blocked else "PASS")
    return {
        "format": "atomic-preflight-report-v1",
        "profile": profile.name,
        "status": status,
        "checks": [c.to_dict() for c in checks],
        "blockers": [c.id for c in failures + blocked],
        "not_verifiable": [c.id for c in checks if c.status == "NOT_VERIFIABLE"],
        "estimate": estimate,
        "disclaimer": "PASS never means a claim of trained quality; it means the preconditions checked here passed.",
    }


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------
def build_train_command(profile: TrainProfile, *, manifest_path: str, tokenizer_path: str | None,
                        output_dir: str, resume: str | None = None,
                        strategy: str | None = None, gpu_hourly_cost: float | None = None,
                        max_wall_clock_seconds: float | None = None,
                        authorization_reference: str | None = None,
                        confirm_training_window: str | None = None,
                        budget_approved_usd: float | None = None) -> list[str]:
    strategy = strategy or ("ddp" if "ddp" in profile.distributed_strategy else (
        "fsdp" if "fsdp" in profile.distributed_strategy else "none"))
    module_args = [
        "python3", "-m", "atomic_native.train_cli",
        "--profile", profile.preset_name,
        "--manifest", manifest_path,
        "--out-dir", output_dir,
        "--steps", str(profile.steps),
        "--batch-size", str(profile.batch_size),
        "--grad-accum-steps", str(profile.grad_accum_steps),
        "--learning-rate", str(profile.learning_rate),
        "--warmup-steps", str(profile.warmup_steps),
        "--eval-interval", str(profile.eval_interval),
        "--eval-batches", str(profile.eval_batches),
        "--checkpoint-interval", str(profile.checkpoint_interval),
        "--precision", profile.precision,
        "--context-length", str(profile.context_length),
        "--attention-backend", profile.attention_backend,
        "--strategy", strategy,
        "--device", "cuda",
    ]
    if tokenizer_path:
        module_args += ["--tokenizer", tokenizer_path]
    if profile.grad_checkpointing:
        module_args.append("--grad-checkpointing")
    if resume:
        module_args += ["--resume", resume]
    if gpu_hourly_cost is not None:
        module_args += ["--gpu-hourly-cost", str(gpu_hourly_cost)]
    if max_wall_clock_seconds is not None:
        module_args += ["--max-wall-clock-seconds", str(max_wall_clock_seconds)]
    if authorization_reference:
        module_args += ["--authorization-reference", authorization_reference]
    if confirm_training_window:
        module_args += ["--confirm-training-window", confirm_training_window]
    if budget_approved_usd is not None:
        module_args += ["--budget-approved-usd", str(budget_approved_usd)]
    if profile.world_size > 1:
        return [
            "torchrun", f"--nproc_per_node={profile.world_size}",
            "--standalone", *module_args,
        ]
    return module_args


def build_docker_command(image: str, command: list[str], *, gpus: str = "all",
                         volume: str | None = None) -> list[str]:
    result = ["docker", "run", "--rm", "--gpus", gpus,
              "--ipc=host", "--shm-size=16g"]
    if volume:
        result += ["-v", f"{volume}:/workspace/persistent"]
    result += [image, *command]
    return result


def launch_plan(profile: TrainProfile, *, manifest_path: str, tokenizer_path: str | None,
                output_dir: str, image: str | None = None,
                gpu_hourly_cost: float | None = None,
                max_wall_clock_seconds: float | None = None,
                authorization_reference: str | None = None,
                confirm_training_window: str | None = None,
                budget_approved_usd: float | None = None) -> dict:
    command = build_train_command(
        profile, manifest_path=manifest_path, tokenizer_path=tokenizer_path,
        output_dir=output_dir, gpu_hourly_cost=gpu_hourly_cost,
        max_wall_clock_seconds=max_wall_clock_seconds,
        authorization_reference=authorization_reference,
        confirm_training_window=confirm_training_window,
        budget_approved_usd=budget_approved_usd,
    )
    requirement = hardware_requirement(profile.preset_name)
    plan = {
        "format": "atomic-launch-plan-v1",
        "profile": profile.to_dict(),
        "hardware_requirement": requirement.to_dict(),
        "train_command": command,
        "docker_command": build_docker_command(image, command) if image else None,
        "locked": profile.locked,
        "execution": "DRY_PLAN_ONLY" if profile.locked else "READY_FOR_OPERATOR",
        "notes": [
            "Commands are generated, not executed by this tool.",
            "Provide credentials through environment variables or a secret store; never commit them.",
            "Mount persistent storage for checkpoints; verify SHA-256 after transfer.",
            "Stop/terminate rented infrastructure explicitly after checkpoints are verified.",
        ],
    }
    return plan


def write_launch_plan(path: str, plan: dict) -> str:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(plan, handle, indent=2, sort_keys=True)
    return path
