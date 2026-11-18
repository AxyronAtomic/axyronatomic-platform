"""Isolated training-worker grant verifier.

The worker accepts only an owner-signed Ed25519 grant. The signing private key
must remain outside this repository and outside the GPU worker. This verifier
is one layer of the boundary; host-side filesystem permissions and a dedicated
OS identity are still required to prevent bypassing the launcher.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import os
import stat
import subprocess
import sys
from datetime import date, datetime, timezone
from pathlib import Path

from .config import stable_json
from .launch import build_profile
from .tokenizer_cli import _iter_split_rows

GRANT_FORMAT = "axyron-training-worker-grant-v1"
REQUIRED_PAYLOAD_FIELDS = {
    "format", "grant_id", "issued_at", "not_before", "expires_at",
    "authorization_reference", "provider", "training_window", "manifest_sha256", "source_registry_sha256", "authorization_status_sha256",
    "model_config_sha256", "training_plan_sha256", "tokenizer_sha256", "tokenizer_sidecar_sha256", "source_ids", "budget_cap_usd",
    "gpu_hourly_cost_cap_usd", "max_wall_clock_seconds",
}


def _open_protected_file(path: str, *, label: str) -> int:
    """Open a root-owned immutable artifact without following any path symlink."""
    absolute = os.path.abspath(path)
    parts = absolute.split(os.sep)
    parts = [part for part in parts if part]
    if not parts or parts[-1] in (".", ".."):
        raise ValueError(f"worker_{label}_path_invalid")

    directory_flags = (
        os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
        | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    )
    directory_fd = os.open(os.sep, directory_flags)
    try:
        root_info = os.fstat(directory_fd)
        if not stat.S_ISDIR(root_info.st_mode) or root_info.st_uid != 0:
            raise ValueError(f"worker_{label}_root_directory_invalid")
        for component in parts[:-1]:
            next_fd = os.open(component, directory_flags, dir_fd=directory_fd)
            info = os.fstat(next_fd)
            writable = bool(info.st_mode & 0o022)
            sticky = bool(info.st_mode & stat.S_ISVTX)
            if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 0
                    or (writable and not sticky)):
                os.close(next_fd)
                raise ValueError(
                    f"worker_{label}_path_ancestor_must_be_root_owned_and_not_mutable"
                )
            os.close(directory_fd)
            directory_fd = next_fd

        file_flags = (
            os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            | getattr(os, "O_CLOEXEC", 0)
        )
        fd = os.open(parts[-1], file_flags, dir_fd=directory_fd)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o222:
            os.close(fd)
            raise ValueError(f"worker_{label}_must_be_root_owned_read_only_regular_file")
        return fd
    finally:
        os.close(directory_fd)


def _read_regular_file(path: str) -> bytes:
    fd = _open_protected_file(path, label="grant_artifact")
    try:
        with os.fdopen(fd, "rb", closefd=False) as handle:
            return handle.read()
    finally:
        os.close(fd)


def _utc(value: str, field: str) -> datetime:
    if not isinstance(value, str):
        raise ValueError(f"grant_{field}_invalid")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"grant_{field}_invalid") from exc
    if parsed.tzinfo is None:
        raise ValueError(f"grant_{field}_must_be_timezone_aware")
    return parsed.astimezone(timezone.utc)


def _sha256_file(path: str) -> str:
    """Hash an immutable artifact through a pinned directory/file descriptor."""
    fd = _open_protected_file(path, label="digest_input")
    try:
        digest = hashlib.sha256()
        with os.fdopen(fd, "rb", closefd=False) as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    finally:
        os.close(fd)


def _source_ids(manifest_path: str) -> list[str]:
    ids = set()
    for split in ("train", "validation", "test"):
        for row in _iter_split_rows(manifest_path, split):
            source_id = row.get("source_id") or row.get("source")
            if isinstance(source_id, str) and source_id.strip():
                ids.add(source_id.strip())
    if not ids:
        raise ValueError("worker_manifest_has_no_source_ids")
    return sorted(ids)


def _profile_config_digest(training_args) -> str:
    overrides = {}
    if training_args.precision:
        overrides["precision"] = training_args.precision
    if training_args.context_length:
        overrides["context_length"] = training_args.context_length
    if training_args.attention_backend:
        overrides["attention_backend"] = training_args.attention_backend
    if training_args.world_size > 1:
        overrides["world_size"] = training_args.world_size
    if training_args.grad_checkpointing and training_args.no_grad_checkpointing:
        raise ValueError("worker_training_config_flags_conflict")
    if training_args.grad_checkpointing:
        overrides["grad_checkpointing"] = True
    if training_args.no_grad_checkpointing:
        overrides["grad_checkpointing"] = False
    profile = build_profile(training_args.profile, **overrides)
    encoded = stable_json(profile.config.to_dict()).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _training_plan_digest(training_args) -> str:
    overrides = {}
    for field in (
        "steps", "batch_size", "grad_accum_steps", "learning_rate",
        "warmup_steps", "eval_interval", "eval_batches", "checkpoint_interval",
    ):
        value = getattr(training_args, field)
        if value is not None:
            overrides[field] = value
    if training_args.precision:
        overrides["precision"] = training_args.precision
    if training_args.context_length:
        overrides["context_length"] = training_args.context_length
    if training_args.attention_backend:
        overrides["attention_backend"] = training_args.attention_backend
    if training_args.world_size > 1:
        overrides["world_size"] = training_args.world_size
    if training_args.grad_checkpointing and training_args.no_grad_checkpointing:
        raise ValueError("worker_training_config_flags_conflict")
    if training_args.grad_checkpointing:
        overrides["grad_checkpointing"] = True
    if training_args.no_grad_checkpointing:
        overrides["grad_checkpointing"] = False
    profile = build_profile(training_args.profile, **overrides)
    plan = {
        "profile": profile.to_dict(),
        "scheduler_total_steps": training_args.scheduler_total_steps,
        "runtime": {
            "provider": training_args.provider,
            "device": training_args.device,
            "strategy": training_args.strategy,
            "backend": training_args.backend,
            "manifest": training_args.manifest,
            "tokenizer": training_args.tokenizer,
            "source_registry": training_args.source_registry,
            "authorization_status": training_args.authorization_status,
            "out_dir": training_args.out_dir,
            "authorization_reference": training_args.authorization_reference,
            "confirm_training_window": training_args.confirm_training_window,
            "budget_approved_usd": training_args.budget_approved_usd,
            "gpu_hourly_cost": training_args.gpu_hourly_cost,
            "max_wall_clock_seconds": training_args.max_wall_clock_seconds,
            "streaming": training_args.streaming,
            "resume": training_args.resume,
            "no_health_checks": training_args.no_health_checks,
            "checkpoint_backend": training_args.checkpoint_backend,
            "grad_checkpoint_every_n_layers": training_args.grad_checkpoint_every_n_layers,
            "grad_checkpoint_last_n_layers": training_args.grad_checkpoint_last_n_layers,
            "fsdp_mixed_precision": training_args.fsdp_mixed_precision,
            "fsdp_sharding_strategy": training_args.fsdp_sharding_strategy,
            "session_budget_usd": training_args.session_budget_usd,
            "project_budget_usd": training_args.project_budget_usd,
            "project_budget_ledger": training_args.project_budget_ledger,
            "budget_margin_ratio": training_args.budget_margin_ratio,
            "budget_margin_usd": training_args.budget_margin_usd,
            "persistent_backend": training_args.persistent_backend,
            "persistent_local_dir": training_args.persistent_local_dir,
            "persistent_s3_uri": training_args.persistent_s3_uri,
            "persistent_s3_endpoint_url": training_args.persistent_s3_endpoint_url,
            "persistent_s3_region": training_args.persistent_s3_region,
        },
    }
    return hashlib.sha256(stable_json(plan).encode("utf-8")).hexdigest()


def _assert_root_read_only(path: str, *, label: str) -> None:
    fd = _open_protected_file(path, label=label)
    os.close(fd)


def _validate_child_command(command: list[str], worker_args) -> object:
    if command[:3] != ["python3", "-m", "atomic_native.train_cli"]:
        raise ValueError("worker_only_allows_native_training_cli")
    from .train_cli import _parser
    training_args = _parser().parse_args(command[3:])
    expected = {
        "manifest": worker_args.manifest,
        "profile": worker_args.profile,
        "provider": worker_args.provider,
        "authorization_reference": worker_args.authorization_reference,
        "budget_approved_usd": worker_args.budget_approved_usd,
        "gpu_hourly_cost": worker_args.gpu_hourly_cost,
        "max_wall_clock_seconds": worker_args.max_wall_clock_seconds,
    }
    for field, value in expected.items():
        if getattr(training_args, field) != value:
            raise ValueError(f"worker_child_command_{field}_does_not_match_grant_request")
    if not training_args.tokenizer:
        raise ValueError("worker_child_command_tokenizer_required")
    if training_args.resume:
        raise ValueError("worker_first_run_does_not_allow_resume")
    if training_args.auto_resume:
        raise ValueError("worker_first_run_does_not_allow_auto_resume")
    if training_args.allow_resume_after_preventive_stop or training_args.preventive_stop_override_reference:
        raise ValueError("worker_first_run_does_not_allow_preventive_stop_override")
    if training_args.dry_run or training_args.preflight:
        raise ValueError("worker_requires_real_training_command")
    if training_args.tokenizer_max_tokens is not None:
        raise ValueError("worker_tokenizer_must_be_prebuilt")
    is_30b = training_args.profile == "30B"
    if is_30b:
        try:
            date.fromisoformat(training_args.confirm_training_window)
        except (TypeError, ValueError) as exc:
            raise ValueError("worker_training_window_invalid") from exc
    fixed_runtime = {
        "profile": worker_args.profile,
        "device": "cuda",
        "manifest": "/workspace/input/manifest.json",
        "tokenizer": "/workspace/tokenizer/tokenizer.json",
        "out_dir": "/workspace/persistent/first-real-run",
        "source_registry": "/run/atomic/sources.registry.json",
        "authorization_status": "/run/atomic/source_authorization_status.json",
        "world_size": training_args.world_size if is_30b else 1,
        "streaming": True,
        "no_health_checks": False,
        "strategy": "fsdp" if is_30b else None,
        "backend": "nccl" if is_30b else None,
        "checkpoint_backend": "dcp" if is_30b else "legacy",
        "fsdp_mixed_precision": None,
        "fsdp_sharding_strategy": None,
        "persistent_backend": None,
        "persistent_local_dir": None,
        "persistent_s3_uri": None,
        "persistent_s3_endpoint_url": None,
        "persistent_s3_region": None,
    }
    for field, value in fixed_runtime.items():
        if getattr(training_args, field) != value:
            raise ValueError(f"worker_runtime_{field}_outside_approved_container_profile")
    if is_30b and training_args.world_size < 2:
        raise ValueError("worker_30b_requires_multi_gpu_world_size")
    return training_args


def _verify_ed25519_signature(payload: dict, signature_b64: str, public_key_bytes: bytes) -> None:
    try:
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except ImportError as exc:
        raise RuntimeError("worker_requires_cryptography_ed25519") from exc
    public_key = serialization.load_pem_public_key(public_key_bytes)
    if not isinstance(public_key, Ed25519PublicKey):
        raise ValueError("worker_public_key_must_be_ed25519")
    try:
        signature = base64.b64decode(signature_b64, validate=True)
        public_key.verify(signature, stable_json(payload).encode("utf-8"))
    except Exception as exc:
        raise ValueError("worker_grant_signature_invalid") from exc


def _estimate_max_run_cost(gpu_hourly_cost: float, max_wall_clock_seconds: float,
                           world_size: int) -> float:
    if isinstance(world_size, bool) or not isinstance(world_size, int) or world_size < 1:
        raise ValueError("worker_world_size_invalid_for_cost_estimate")
    return float(gpu_hourly_cost) * float(max_wall_clock_seconds) * world_size / 3600.0


def verify_grant(*, grant_path: str, public_key_path: str,
                 manifest_path: str, training_args, provider: str,
                 source_ids: list[str], authorization_reference: str,
                 budget_approved_usd: float, gpu_hourly_cost: float,
                 max_wall_clock_seconds: float) -> dict:
    envelope = json.loads(_read_regular_file(grant_path).decode("utf-8"))
    if not isinstance(envelope, dict) or set(envelope) != {"payload", "signature"}:
        raise ValueError("worker_grant_envelope_invalid")
    payload = envelope["payload"]
    if not isinstance(payload, dict) or set(payload) != REQUIRED_PAYLOAD_FIELDS:
        raise ValueError("worker_grant_payload_schema_invalid")
    if payload["format"] != GRANT_FORMAT:
        raise ValueError("worker_grant_format_invalid")
    if not isinstance(payload["grant_id"], str) or len(payload["grant_id"].strip()) < 8:
        raise ValueError("worker_grant_id_invalid")
    if not isinstance(payload["authorization_reference"], str) or len(payload["authorization_reference"].strip()) < 8:
        raise ValueError("worker_grant_authorization_reference_invalid")
    for digest_field in (
        "manifest_sha256", "source_registry_sha256", "authorization_status_sha256",
        "model_config_sha256", "training_plan_sha256", "tokenizer_sha256", "tokenizer_sidecar_sha256",
    ):
        digest = payload[digest_field]
        if (not isinstance(digest, str) or len(digest) != 64
                or any(character not in "0123456789abcdef" for character in digest)):
            raise ValueError(f"worker_grant_{digest_field}_invalid")

    _verify_ed25519_signature(
        payload, envelope["signature"], _read_regular_file(public_key_path)
    )

    now = datetime.now(timezone.utc)
    if _utc(payload["not_before"], "not_before") > now:
        raise ValueError("worker_grant_not_yet_valid")
    if _utc(payload["expires_at"], "expires_at") <= now:
        raise ValueError("worker_grant_expired")
    if _utc(payload["issued_at"], "issued_at") > now:
        raise ValueError("worker_grant_issued_in_future")

    if payload["provider"] != provider or provider != "gpuai":
        raise ValueError("worker_grant_provider_mismatch")
    if payload["authorization_reference"] != authorization_reference:
        raise ValueError("worker_grant_authorization_reference_mismatch")
    try:
        date.fromisoformat(payload["training_window"])
    except (TypeError, ValueError) as exc:
        raise ValueError("worker_grant_training_window_invalid") from exc
    if payload["training_window"] != training_args.confirm_training_window:
        raise ValueError("worker_grant_training_window_mismatch")
    _assert_root_read_only(manifest_path, label="manifest")
    _assert_root_read_only(training_args.tokenizer, label="tokenizer")
    tokenizer_sidecar = training_args.tokenizer + ".manifest.json"
    _assert_root_read_only(tokenizer_sidecar, label="tokenizer_sidecar")
    _assert_root_read_only(training_args.source_registry, label="source_registry")
    _assert_root_read_only(training_args.authorization_status, label="authorization_status")
    if payload["manifest_sha256"] != _sha256_file(manifest_path):
        raise ValueError("worker_grant_manifest_digest_mismatch")
    if payload["source_registry_sha256"] != _sha256_file(training_args.source_registry):
        raise ValueError("worker_grant_source_registry_digest_mismatch")
    if payload["authorization_status_sha256"] != _sha256_file(training_args.authorization_status):
        raise ValueError("worker_grant_authorization_status_digest_mismatch")
    if payload["model_config_sha256"] != _profile_config_digest(training_args):
        raise ValueError("worker_grant_model_config_digest_mismatch")
    if payload["training_plan_sha256"] != _training_plan_digest(training_args):
        raise ValueError("worker_grant_training_plan_digest_mismatch")
    if payload["tokenizer_sha256"] != _sha256_file(training_args.tokenizer):
        raise ValueError("worker_grant_tokenizer_digest_mismatch")
    if payload["tokenizer_sidecar_sha256"] != _sha256_file(tokenizer_sidecar):
        raise ValueError("worker_grant_tokenizer_sidecar_digest_mismatch")
    granted_sources = payload["source_ids"]
    if (not isinstance(granted_sources, list)
            or any(not isinstance(source_id, str) or not source_id.strip() for source_id in granted_sources)
            or granted_sources != sorted(set(granted_sources))):
        raise ValueError("worker_grant_source_scope_invalid")
    if granted_sources != sorted(set(source_ids)):
        raise ValueError("worker_grant_source_scope_mismatch")

    numeric = ("budget_cap_usd", "gpu_hourly_cost_cap_usd", "max_wall_clock_seconds")
    for field in numeric:
        value = payload[field]
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or not math.isfinite(float(value)) or value <= 0):
            raise ValueError(f"worker_grant_{field}_invalid")
    request_values = (budget_approved_usd, gpu_hourly_cost, max_wall_clock_seconds)
    if any(not math.isfinite(float(value)) or value <= 0 for value in request_values):
        raise ValueError("worker_request_cost_or_runtime_invalid")
    if budget_approved_usd > payload["budget_cap_usd"]:
        raise ValueError("worker_grant_budget_cap_exceeded")
    if gpu_hourly_cost <= 0 or gpu_hourly_cost > payload["gpu_hourly_cost_cap_usd"]:
        raise ValueError("worker_grant_gpu_hourly_cost_cap_exceeded")
    if max_wall_clock_seconds <= 0 or max_wall_clock_seconds > payload["max_wall_clock_seconds"]:
        raise ValueError("worker_grant_wall_clock_cap_exceeded")
    billed_units = max(1, int(training_args.world_size))
    estimated_cost = _estimate_max_run_cost(
        gpu_hourly_cost, max_wall_clock_seconds, billed_units
    )
    if estimated_cost > budget_approved_usd:
        raise ValueError("worker_grant_estimated_cost_exceeds_approved_budget")

    return {
        "status": "PASS",
        "grant_id": payload["grant_id"],
        "provider": provider,
        "manifest_sha256": payload["manifest_sha256"],
        "model_config_sha256": payload["model_config_sha256"],
        "source_ids": granted_sources,
        "billed_unit_count": billed_units,
        "estimated_max_cost_usd": round(estimated_cost, 6),
        "expires_at": payload["expires_at"],
    }



def build_grant_revalidator(training_args):
    """Build a per-boundary verifier from the worker's inherited protected mounts."""
    required = (
        "ATOMIC_TRAINING_GRANT", "ATOMIC_TRAINING_PUBLIC_KEY",
        "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE", "ATOMIC_TRAINING_BUDGET_USD",
        "ATOMIC_TRAINING_GPU_HOURLY_COST", "ATOMIC_TRAINING_MAX_WALL_SECONDS",
    )
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        raise ValueError("worker_revalidation_environment_missing:" + ",".join(missing))
    expected_environment = {
        "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": str(training_args.authorization_reference),
    }
    mismatched = [
        name for name, expected in expected_environment.items()
        if os.environ.get(name) != expected
    ]
    for name, expected in {
        "ATOMIC_TRAINING_BUDGET_USD": training_args.budget_approved_usd,
        "ATOMIC_TRAINING_GPU_HOURLY_COST": training_args.gpu_hourly_cost,
        "ATOMIC_TRAINING_MAX_WALL_SECONDS": training_args.max_wall_clock_seconds,
    }.items():
        try:
            actual = float(os.environ[name])
            valid = math.isfinite(actual) and actual == float(expected)
        except (KeyError, TypeError, ValueError):
            valid = False
        if not valid:
            mismatched.append(name)
    if mismatched:
        raise ValueError("worker_revalidation_environment_scope_mismatch:" + ",".join(mismatched))
    ids = _source_ids(training_args.manifest)

    def revalidate():
        return verify_grant(
            grant_path=os.environ["ATOMIC_TRAINING_GRANT"],
            public_key_path=os.environ["ATOMIC_TRAINING_PUBLIC_KEY"],
            manifest_path=training_args.manifest,
            training_args=training_args,
            provider=training_args.provider,
            source_ids=ids,
            authorization_reference=training_args.authorization_reference,
            budget_approved_usd=training_args.budget_approved_usd,
            gpu_hourly_cost=training_args.gpu_hourly_cost,
            max_wall_clock_seconds=training_args.max_wall_clock_seconds,
        )
    revalidate()
    return revalidate


def _assert_revalidation_environment(args) -> None:
    expected = {
        "ATOMIC_TRAINING_GRANT": args.grant,
        "ATOMIC_TRAINING_PUBLIC_KEY": args.public_key,
        "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": args.authorization_reference,
        "ATOMIC_TRAINING_BUDGET_USD": str(args.budget_approved_usd),
        "ATOMIC_TRAINING_GPU_HOURLY_COST": str(args.gpu_hourly_cost),
        "ATOMIC_TRAINING_MAX_WALL_SECONDS": str(args.max_wall_clock_seconds),
    }
    missing = [name for name in expected if not os.environ.get(name)]
    if missing:
        raise ValueError("worker_revalidation_environment_missing:" + ",".join(missing))
    numeric = {
        "ATOMIC_TRAINING_BUDGET_USD": args.budget_approved_usd,
        "ATOMIC_TRAINING_GPU_HOURLY_COST": args.gpu_hourly_cost,
        "ATOMIC_TRAINING_MAX_WALL_SECONDS": args.max_wall_clock_seconds,
    }
    mismatched = [
        name for name, value in expected.items()
        if name not in numeric and os.environ.get(name) != value
    ]
    for name, expected_value in numeric.items():
        try:
            actual = float(os.environ[name])
            valid = math.isfinite(actual) and actual == float(expected_value)
        except (KeyError, TypeError, ValueError):
            valid = False
        if not valid:
            mismatched.append(name)
    if mismatched:
        raise ValueError("worker_revalidation_environment_scope_mismatch:" + ",".join(mismatched))


def _build_child_environment(args) -> dict[str, str]:
    """Build a minimal child environment; never forward unrelated host secrets."""
    inherited = os.environ
    # Preserve only provider/runtime settings needed to locate Python and CUDA.
    # Credentials, cloud tokens, SSH variables and arbitrary application
    # settings are intentionally not inherited by the training process.
    allowed_runtime = (
        "PATH", "HOME", "TMPDIR", "CUDA_VISIBLE_DEVICES", "CUDA_DEVICE_ORDER",
        "NVIDIA_VISIBLE_DEVICES", "LD_LIBRARY_PATH", "CUDA_HOME", "CUDA_PATH",
        "PYTORCH_CUDA_ALLOC_CONF", "OMP_NUM_THREADS", "MKL_NUM_THREADS",
        "OPENBLAS_NUM_THREADS", "AXYRON_GPU_PROVIDER",
        "AXYRON_PERSISTENT_VOLUME",
    )
    child_env = {
        name: inherited[name]
        for name in allowed_runtime
        if name in inherited
    }
    child_env.update({
        "ATOMIC_TRAINING_GRANT": args.grant,
        "ATOMIC_TRAINING_PUBLIC_KEY": args.public_key,
        "ATOMIC_TRAINING_AUTHORIZATION_REFERENCE": args.authorization_reference,
        "ATOMIC_TRAINING_BUDGET_USD": str(args.budget_approved_usd),
        "ATOMIC_TRAINING_GPU_HOURLY_COST": str(args.gpu_hourly_cost),
        "ATOMIC_TRAINING_MAX_WALL_SECONDS": str(args.max_wall_clock_seconds),
        "PYTHONNOUSERSITE": "1",
        "PYTHONUNBUFFERED": "1",
    })
    return child_env


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="atomic-training-worker")
    parser.add_argument("--grant", required=True)
    parser.add_argument("--public-key", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--profile", required=True)
    parser.add_argument("--provider", choices=("gpuai",), required=True)
    parser.add_argument("--authorization-reference", required=True)
    parser.add_argument("--budget-approved-usd", type=float, required=True)
    parser.add_argument("--gpu-hourly-cost", type=float, required=True)
    parser.add_argument("--max-wall-clock-seconds", type=float, required=True)
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        raise SystemExit("worker_training_command_required")
    if args.profile not in ("first_training_moe", "30B"):
        raise ValueError("worker_profile_not_allowed")
    training_args = _validate_child_command(command, args)
    _assert_revalidation_environment(args)
    ids = _source_ids(args.manifest)
    report = verify_grant(
        grant_path=args.grant, public_key_path=args.public_key,
        manifest_path=args.manifest, training_args=training_args,
        provider=args.provider, source_ids=ids,
        authorization_reference=args.authorization_reference,
        budget_approved_usd=args.budget_approved_usd,
        gpu_hourly_cost=args.gpu_hourly_cost,
        max_wall_clock_seconds=args.max_wall_clock_seconds,
    )
    print(json.dumps({"worker_grant": report}, sort_keys=True), flush=True)
    child_command = [sys.executable, *command[1:]]
    child_environment = _build_child_environment(args)
    if getattr(training_args, "profile", None) == "30B":
        # The signed grant is checked by this parent worker before torchrun;
        # every spawned rank rechecks the same immutable grant in train_cli.
        child_command = [
            sys.executable, "-m", "torch.distributed.run", "--standalone",
            f"--nproc_per_node={training_args.world_size}", *command[1:],
        ]
    completed = subprocess.run(
        child_command, check=False, env=child_environment, close_fds=True
    )
    return int(completed.returncode)


if __name__ == "__main__":
    raise SystemExit(main())
