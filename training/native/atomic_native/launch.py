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
import hashlib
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
    "30B": dict(steps=10_000, batch_size=1, grad_accum_steps=64, learning_rate=6e-5,
                warmup_steps=2_000, eval_interval=500, eval_batches=20, checkpoint_interval=1_000,
                attention_backend="flash"),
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


def _tokenizer_sidecar_status(tokenizer_path: str, vocab_size: int) -> tuple[str, str, dict | None]:
    sidecar_path = Path(str(tokenizer_path) + ".manifest.json")
    if not sidecar_path.is_file():
        return ("NOT_VERIFIABLE", f"tokenizer sidecar missing: {sidecar_path}", None)
    try:
        payload = json.loads(sidecar_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        return ("FAIL", f"tokenizer sidecar unreadable: {type(exc).__name__}", None)
    if not isinstance(payload, dict) or payload.get("format") != "axyron-tokenizer-build-v1":
        return ("FAIL", "tokenizer sidecar format invalid", None)
    blockers = []
    try:
        digest = hashlib.sha256(Path(tokenizer_path).read_bytes()).hexdigest()
    except OSError as exc:
        return ("FAIL", f"tokenizer unreadable: {type(exc).__name__}", payload)
    if payload.get("tokenizer_sha256") != digest:
        blockers.append("tokenizer_sidecar_sha256_mismatch")
    if payload.get("vocab_size") != vocab_size:
        blockers.append("tokenizer_sidecar_vocab_mismatch")
    if payload.get("train_only") is not True:
        blockers.append("tokenizer_sidecar_not_train_only")
    if payload.get("validation_used") is not False or payload.get("test_used") is not False:
        blockers.append("tokenizer_sidecar_used_non_train_split")
    if blockers:
        return ("FAIL", ",".join(blockers), payload)
    return ("PASS", "tokenizer sidecar hash, vocab and train-only provenance verified", payload)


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

    ds = str(getattr(profile, "distributed_strategy", "") or "")
    if ds == "zero" or ds.startswith("deepspeed"):
        add("deepspeed", "FAIL",
            "DeepSpeed config generation exists, but trainer integration is NOT_IMPLEMENTED; use ddp/fsdp")
    elif "zero3" in ds or "multi_node" in ds or "tensor_parallel" in ds or "pipeline_parallel" in ds:
        add("distributed_runtime_validation", "NOT_VERIFIABLE",
            f"planning strategy {ds!r} is not validated end-to-end on CUDA/NCCL multi-GPU/multi-node hardware; "
            "FSDP full-state gather checkpoint paths are not 30B-scalable and ZeRO/TP/PP combinations require explicit hardware evidence")
        if deepspeed_available:
            add("deepspeed", "NOT_VERIFIABLE", "DeepSpeed present but runtime path not validated for this profile")
    elif deepspeed_available:
        add("deepspeed", "NOT_VERIFIABLE", "DeepSpeed present but not used by the native trainer")
    if profile.world_size > 1:
        if gpu_count is not None:
            hardware_count = gpu_count
        elif cuda_available:
            try:
                import torch
                hardware_count = int(torch.cuda.device_count())
            except (ImportError, RuntimeError):
                hardware_count = 0
        else:
            hardware_count = 0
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
    train_split_bytes_upper_bound = None
    if not manifest_path:
        add("dataset_manifest", "BLOCKED", "no verified corpus manifest supplied")
    elif not os.path.exists(manifest_path):
        add("dataset_manifest", "FAIL", f"manifest not found: {manifest_path}")
    else:
        try:
            if is_compact_manifest(manifest_path):
                verification = verify_compact_manifest(manifest_path)
                compact_data = load_compact_manifest(manifest_path)
                counts = verification["counts"]
                train_split_bytes_upper_bound = int(compact_data["splits"]["train"]["bytes"])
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

    if profile.name == "30B":
        if train_split_bytes_upper_bound is None:
            add("training_corpus_capacity", "BLOCKED",
                "30B requires a verified compact manifest with train-split byte inventory")
        else:
            required_tokens = (
                profile.steps * profile.batch_size * profile.grad_accum_steps
                * profile.context_length * profile.world_size
            )
            if train_split_bytes_upper_bound < required_tokens:
                add("training_corpus_capacity", "FAIL",
                    f"train split upper bound={train_split_bytes_upper_bound} byte/token units; "
                    f"required global token positions={required_tokens} for "
                    f"{profile.steps} steps x {profile.grad_accum_steps} accumulation "
                    f"x {profile.context_length} context x {profile.world_size} ranks; "
                    "the approved corpus cannot supply this run without repeated epochs or more authorized data")
            else:
                add("training_corpus_capacity", "NOT_VERIFIABLE",
                    f"train split byte upper bound={train_split_bytes_upper_bound} clears the minimum token budget; "
                    "exact tokenizer window capacity is still checked by the streaming planner")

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

    if provider is not None and provider != "gpuai":
        add("provider_policy", "FAIL",
            f"provider {provider!r} is not authorized; the first real training workload is GPU.ai-only")

    if provider == "gpuai":
        provider_marker = os.environ.get("AXYRON_GPU_PROVIDER", "").strip().lower()
        volume_root = Path(os.environ.get("AXYRON_PERSISTENT_VOLUME", "/mnt/vol")).resolve()
        if not cuda_available:
            add("gpuai_cuda", "BLOCKED", "GPU.ai preflight requires a visible CUDA GPU")
        else:
            add("gpuai_cuda", "PASS", "CUDA device visible")
        if provider_marker != "gpuai":
            add("gpuai_provider_marker", "BLOCKED",
                "set AXYRON_GPU_PROVIDER=gpuai only after verifying the GPU.ai host environment")
        else:
            add("gpuai_provider_marker", "PASS", "GPU.ai provider marker confirmed")
        if not volume_root.is_dir():
            add("gpuai_persistent_volume", "BLOCKED",
                f"persistent volume directory missing: {volume_root}")
        elif not os.access(volume_root, os.W_OK | os.X_OK):
            add("gpuai_persistent_volume", "FAIL",
                f"container user cannot write to persistent volume directory: {volume_root}")
        elif output_dir:
            try:
                output_real = str(Path(output_dir).resolve())
                volume_real = str(volume_root.resolve())
                if os.path.commonpath((volume_real, output_real)) != volume_real:
                    add("gpuai_persistent_volume", "FAIL",
                        f"output directory must remain inside {volume_real}")
                else:
                    add("gpuai_persistent_volume", "PASS",
                        f"output directory is inside persistent volume {volume_real}")
            except ValueError:
                add("gpuai_persistent_volume", "FAIL",
                    "output directory and persistent volume are on different filesystem roots")
        else:
            add("gpuai_persistent_volume", "BLOCKED",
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
        tokenizer_status = "BLOCKED" if provider == "gpuai" else "PASS"
        tokenizer_detail = (
            "GPU.ai requires a CPU-prepared tokenizer artifact with train-split-only provenance; transfer it to persistent storage"
            if provider == "gpuai" else
            f"no external tokenizer supplied; native manifest flow may learn vocab_size={profile.config.vocab_size} from train split only"
        )
        add("tokenizer", tokenizer_status, tokenizer_detail)

    if tokenizer_path and supplied_vocab is not None:
        provenance_status, provenance_detail, sidecar = _tokenizer_sidecar_status(
            str(tokenizer_path), supplied_vocab
        )
        if provenance_status == "NOT_VERIFIABLE" and provider == "gpuai":
            provenance_status = "BLOCKED"
            provenance_detail += "; GPU.ai requires the sidecar artifact"
        add("tokenizer_provenance", provenance_status, provenance_detail)
        if provenance_status == "PASS" and sidecar and manifest_path:
            try:
                if is_compact_manifest(manifest_path):
                    current_manifest = load_compact_manifest(manifest_path)
                    current_hash = current_manifest.get("manifest_sha256")
                    current_train = current_manifest.get("splits", {}).get("train", {}).get("sha256")
                else:
                    current_manifest = load_manifest(manifest_path)
                    current_hash = verify_manifest(current_manifest)
                    current_train = None
            except (OSError, ValueError) as exc:
                add("tokenizer_manifest_lineage", "NOT_VERIFIABLE",
                    f"cannot compare tokenizer provenance: {type(exc).__name__}")
            else:
                historical_hash = sidecar.get("manifest_sha256")
                historical_train = sidecar.get("train_split_sha256")
                train_mismatch = current_train is not None and historical_train != current_train
                if historical_hash != current_hash or train_mismatch:
                    add("tokenizer_manifest_lineage", "NOT_VERIFIABLE",
                        "tokenizer was built against historical manifest/train split "
                        f"({historical_hash}/{historical_train}); current manifest/train split "
                        f"({current_hash}/{current_train}); do not rebuild without authorization")
                else:
                    add("tokenizer_manifest_lineage", "PASS",
                        "tokenizer sidecar matches current manifest and train split")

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
        # Prefer the mounted persistent volume for GPU.ai. The final run directory
        # may not exist yet, so probing only its parent can incorrectly mark storage unknown.
        probe_paths = []
        if provider == "gpuai":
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
        storage_status = "BLOCKED" if provider == "gpuai" else "NOT_VERIFIABLE"
        add("storage", storage_status,
            "cannot measure free space on the GPU.ai persistent volume" if provider == "gpuai"
            else "no checkpoint directory or free space information")
    else:
        required = checkpoint_gib * 2.0
        add("storage", "PASS" if free_disk_gib >= required else "FAIL",
            f"free {free_disk_gib:.1f} GiB, need ~{required:.1f} GiB for periodic + interrupt checkpoints")

    add("evaluation", "PASS" if manifest and manifest["counts"]["validation"] > 0 else "BLOCKED",
        "validation split present" if manifest else "requires verified manifest with validation split")

    if profile.context_length >= 32_768 and profile.attention_backend != "flash":
        add("long_context_attention_kernel", "BLOCKED",
            "long-context training requires the explicitly forced Flash SDPA kernel; math fallback is not acceptable")
    elif profile.context_length >= 32_768 and not cuda_available:
        add("long_context_attention_kernel", "BLOCKED",
            "Flash attention for long-context training requires a CUDA runtime")
    else:
        add("long_context_attention_kernel", "PASS",
            f"attention backend policy={profile.attention_backend}; actual CUDA kernel dispatch remains a runtime check")
    add("long_context_128k", "NOT_VERIFIABLE",
        "architecture is configured for 128K RoPE context; execution and quality at 128K require GPU evidence")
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
                        strategy: str | None = None, backend: str | None = None,
                        gpu_hourly_cost: float | None = None,
                        max_wall_clock_seconds: float | None = None,
                        authorization_reference: str | None = None,
                        confirm_training_window: str | None = None,
                        budget_approved_usd: float | None = None,
                        allow_unvalidated_planning: bool | None = None,
                        checkpoint_backend: str | None = None,
                        session_budget_usd: float | None = None,
                        project_budget_usd: float | None = None,
                        project_budget_ledger: str | None = None,
                        auto_resume: bool = False,
                        allow_resume_after_preventive_stop: bool = False,
                        preventive_stop_override_reference: str | None = None,
                        persistent_backend: str | None = None,
                        persistent_local_dir: str | None = None,
                        persistent_s3_uri: str | None = None) -> list[str]:
    if resume and auto_resume:
        raise ValueError("resume_and_auto_resume_are_mutually_exclusive")
    declared = str(getattr(profile, "distributed_strategy", "") or "")
    complex_planning = any(token in declared for token in ("multi_node", "tensor_parallel", "pipeline_parallel"))
    planning_only = bool(getattr(profile, "locked", False)) if allow_unvalidated_planning is None else bool(allow_unvalidated_planning)
    if checkpoint_backend is None:
        checkpoint_backend = "dcp" if profile.name == "30B" else "legacy"
    if strategy is None:
        if complex_planning and not planning_only:
            raise ValueError(
                "distributed_strategy_not_runtime_validated:"
                f"{declared}: pass explicit strategy only after hardware/runtime validation; "
                "composed multi-node/tensor/pipeline execution is not end-to-end validated"
            )
        if "deepspeed" in declared and not planning_only:
            raise ValueError(
                "distributed_strategy_not_runtime_validated:"
                f"{declared}: pass explicit strategy zero only after DeepSpeed runtime validation"
            )
        if "ddp" in declared and "fsdp" not in declared:
            strategy = "ddp"
        elif "fsdp" in declared:
            strategy = "fsdp"
        else:
            strategy = "none"
    if complex_planning and "zero3" in declared and strategy == "fsdp" and not planning_only:
        raise ValueError(
            "distributed_strategy_runtime_mismatch:profile_declares_zero3_but_strategy_fsdp_not_validated_as_zero3_sharded_runtime"
        )
    if profile.world_size > 1:
        backend = backend or "nccl"
    if profile.name == "30B":
        if not isinstance(confirm_training_window, str) or not confirm_training_window.strip():
            raise ValueError("30b_training_window_confirmation_required")
        if profile.world_size < 2:
            raise ValueError("30b_requires_multi_gpu_world_size")
        if strategy != "fsdp" or backend != "nccl" or checkpoint_backend != "dcp":
            raise ValueError("30b_requires_fsdp_nccl_and_sharded_dcp")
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
        "--checkpoint-backend", checkpoint_backend,
    ]
    if profile.name == "30B":
        module_args += [
            "--source-registry", "/run/atomic/sources.registry.json",
            "--authorization-status", "/run/atomic/source_authorization_status.json",
        ]
    if profile.world_size > 1:
        module_args += ["--world-size", str(profile.world_size), "--backend", str(backend)]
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
    if session_budget_usd is not None:
        module_args += ["--session-budget-usd", str(session_budget_usd)]
    if project_budget_usd is not None:
        module_args += ["--project-budget-usd", str(project_budget_usd)]
    if project_budget_ledger:
        module_args += ["--project-budget-ledger", project_budget_ledger]
    if auto_resume:
        module_args.append("--auto-resume")
    if allow_resume_after_preventive_stop and not preventive_stop_override_reference:
        raise ValueError("preventive_stop_override_reference_required")
    if preventive_stop_override_reference and not allow_resume_after_preventive_stop:
        raise ValueError("preventive_stop_override_reference_without_allow_flag")
    if allow_resume_after_preventive_stop:
        module_args += [
            "--allow-resume-after-preventive-stop",
            "--preventive-stop-override-reference",
            str(preventive_stop_override_reference),
        ]
    if persistent_backend:
        module_args += ["--persistent-backend", persistent_backend]
    if persistent_local_dir:
        module_args += ["--persistent-local-dir", persistent_local_dir]
    if persistent_s3_uri:
        module_args += ["--persistent-s3-uri", persistent_s3_uri]
    if profile.world_size > 1 and profile.name != "30B":
        return [
            "torchrun", f"--nproc_per_node={profile.world_size}",
            "--standalone", *module_args,
        ]
    # 30B is wrapped by the signed training worker, which verifies the grant
    # before spawning torchrun itself.
    return module_args


def build_docker_command(
    image: str,
    command: list[str],
    *,
    gpus: str = "all",
    volume: str | None = None,
    input_volume: str | None = None,
    tokenizer_volume: str | None = None,
    authorization_volume: str | None = None,
    worker_environment: dict[str, str] | None = None,
) -> list[str]:
    result = ["docker", "run", "--rm", "--gpus", gpus,
              "--ipc=host", "--shm-size=16g"]
    if volume:
        result += [
            "-v", f"{volume}:/workspace/persistent:rw",
            "-e", "AXYRON_PERSISTENT_VOLUME=/workspace/persistent",
        ]
    is_30b = (
        len(command) >= 5
        and command[:3] == ["python3", "-m", "atomic_native.train_cli"]
        and command[3] == "--profile" and command[4] == "30B"
    )
    if is_30b:
        if not all((volume, input_volume, tokenizer_volume, authorization_volume)):
            raise ValueError("30b_docker_requires_persistent_input_tokenizer_and_authorization_mounts")
        def _command_value(flag: str) -> str | None:
            try:
                return command[command.index(flag) + 1]
            except (ValueError, IndexError):
                return None
        required_container_paths = {
            "--manifest": "/workspace/input/manifest.json",
            "--tokenizer": "/workspace/tokenizer/tokenizer.json",
            "--out-dir": "/workspace/persistent/first-real-run",
            "--source-registry": "/run/atomic/sources.registry.json",
            "--authorization-status": "/run/atomic/source_authorization_status.json",
        }
        path_mismatches = [
            f"{flag}={_command_value(flag)!r}:required={expected!r}"
            for flag, expected in required_container_paths.items()
            if _command_value(flag) != expected
        ]
        if path_mismatches:
            raise ValueError("30b_docker_container_paths_mismatch:" + ",".join(path_mismatches))
        required_environment = {
            "ATOMIC_TRAINING_GRANT", "ATOMIC_TRAINING_PUBLIC_KEY",
            "ATOMIC_TRAINING_MANIFEST", "ATOMIC_TRAINING_PROFILE",
            "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE", "ATOMIC_TRAINING_WINDOW", "ATOMIC_TRAINING_BUDGET_USD",
            "ATOMIC_TRAINING_GPU_HOURLY_COST", "ATOMIC_TRAINING_MAX_WALL_SECONDS",
            "ATOMIC_TRAINING_PROVIDER", "AXYRON_GPU_PROVIDER",
        }
        supplied = worker_environment or {}
        missing = sorted(required_environment - set(supplied))
        unexpected = sorted(set(supplied) - required_environment)
        if missing:
            raise ValueError("30b_worker_environment_missing:" + ",".join(missing))
        if unexpected:
            raise ValueError("30b_worker_environment_unexpected:" + ",".join(unexpected))
        if any(not isinstance(value, str) or not value.strip() for value in supplied.values()):
            raise ValueError("30b_worker_environment_values_must_be_nonempty_strings")
        if supplied["ATOMIC_TRAINING_MANIFEST"] != "/workspace/input/manifest.json":
            raise ValueError("30b_worker_manifest_mount_path_mismatch")
        if supplied["ATOMIC_TRAINING_GRANT"] != "/run/atomic/training-grant.json":
            raise ValueError("30b_worker_grant_mount_path_mismatch")
        if supplied["ATOMIC_TRAINING_PUBLIC_KEY"] != "/run/atomic/owner-ed25519-public.pem":
            raise ValueError("30b_worker_public_key_mount_path_mismatch")
        if supplied["ATOMIC_TRAINING_PROFILE"] != "30B":
            raise ValueError("30b_worker_profile_mismatch")
        if supplied["ATOMIC_TRAINING_PROVIDER"] != "gpuai" or supplied["AXYRON_GPU_PROVIDER"] != "gpuai":
            raise ValueError("30b_gpuai_provider_marker_required")
        for flag, env_name in (
            ("--authorization-reference", "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE"),
            ("--confirm-training-window", "ATOMIC_TRAINING_WINDOW"),
            ("--budget-approved-usd", "ATOMIC_TRAINING_BUDGET_USD"),
            ("--gpu-hourly-cost", "ATOMIC_TRAINING_GPU_HOURLY_COST"),
            ("--max-wall-clock-seconds", "ATOMIC_TRAINING_MAX_WALL_SECONDS"),
        ):
            value = _command_value(flag)
            if value is None:
                raise ValueError(f"30b_worker_environment_command_mismatch:{env_name}")
            if env_name in (
                "ATOMIC_TRAINING_BUDGET_USD",
                "ATOMIC_TRAINING_GPU_HOURLY_COST",
                "ATOMIC_TRAINING_MAX_WALL_SECONDS",
            ):
                try:
                    matches = float(value) == float(supplied[env_name])
                except (TypeError, ValueError):
                    matches = False
            else:
                matches = value == supplied[env_name]
            if not matches:
                raise ValueError(f"30b_worker_environment_command_mismatch:{env_name}")
        result += [
            "-v", f"{input_volume}:/workspace/input:ro",
            "-v", f"{tokenizer_volume}:/workspace/tokenizer:ro",
            "-v", f"{authorization_volume}:/run/atomic:ro",
        ]
        for name in sorted(required_environment):
            result += ["-e", f"{name}={supplied[name]}"]
    result += [image, *command]
    return result


def launch_plan(profile: TrainProfile, *, manifest_path: str, tokenizer_path: str | None,
                output_dir: str, image: str | None = None,
                gpu_hourly_cost: float | None = None,
                max_wall_clock_seconds: float | None = None,
                authorization_reference: str | None = None,
                confirm_training_window: str | None = None,
                budget_approved_usd: float | None = None,
                checkpoint_backend: str | None = None,
                allow_resume_after_preventive_stop: bool = False,
                preventive_stop_override_reference: str | None = None,
                volume: str | None = None,
                input_volume: str | None = None,
                tokenizer_volume: str | None = None,
                authorization_volume: str | None = None,
                worker_environment: dict[str, str] | None = None) -> dict:
    planning_only = bool(getattr(profile, "locked", False))
    command = build_train_command(
        profile, manifest_path=manifest_path, tokenizer_path=tokenizer_path,
        output_dir=output_dir, gpu_hourly_cost=gpu_hourly_cost,
        max_wall_clock_seconds=max_wall_clock_seconds,
        authorization_reference=authorization_reference,
        confirm_training_window=confirm_training_window,
        budget_approved_usd=budget_approved_usd,
        allow_unvalidated_planning=planning_only,
        checkpoint_backend=checkpoint_backend,
        allow_resume_after_preventive_stop=allow_resume_after_preventive_stop,
        preventive_stop_override_reference=preventive_stop_override_reference,
    )
    requirement = hardware_requirement(profile.preset_name)
    plan = {
        "format": "atomic-launch-plan-v1",
        "profile": profile.to_dict(),
        "hardware_requirement": requirement.to_dict(),
        "train_command": command,
        "docker_command": build_docker_command(
            image, command, volume=volume, input_volume=input_volume,
            tokenizer_volume=tokenizer_volume, authorization_volume=authorization_volume,
            worker_environment=worker_environment,
        ) if image else None,
        "locked": profile.locked,
        "execution": (
            "DRY_PLAN_ONLY" if profile.locked
            else ("PREFLIGHT_REQUIRED" if profile.name == "30B" else "READY_FOR_OPERATOR")
        ),
        "notes": [
            "Commands are generated, not executed by this tool.",
            "Provide credentials through environment variables or a secret store; never commit them.",
            "Mount persistent storage for checkpoints; verify SHA-256 after transfer.",
            "Stop/terminate rented infrastructure explicitly after checkpoints are verified.",
            "30B FSDP/NCCL/DCP and 128K Flash attention remain NOT_VERIFIED until executed on the exact GPU.ai hardware; preflight and corpus-capacity gates are mandatory.",
        ],
    }
    return plan


def write_launch_plan(path: str, plan: dict) -> str:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(plan, handle, indent=2, sort_keys=True)
    return path
