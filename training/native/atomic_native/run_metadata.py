"""Durable run metadata and a single-run output lock for real training."""
from __future__ import annotations

import hashlib
import json
import os
import socket
import subprocess
from datetime import datetime, timezone

from .config import sha256_text, stable_json

METADATA_FORMAT = "axyron-training-run-metadata-v1"
LOCK_NAME = ".training-run.lock"


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sha256_file(path: str) -> str | None:
    if not path or not os.path.isfile(path):
        return None
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _git_output(cwd: str, *args: str) -> str | None:
    try:
        return subprocess.check_output(
            ["git", "-C", cwd, *args], text=True, stderr=subprocess.DEVNULL
        ).strip()
    except (OSError, subprocess.CalledProcessError):
        return None


def repository_git_commit(cwd: str) -> str | None:
    return _git_output(cwd, "rev-parse", "HEAD")


def repository_worktree_dirty(cwd: str) -> bool | None:
    output = _git_output(cwd, "status", "--porcelain")
    return None if output is None else bool(output)


def acquire_run_lock(output_dir: str, *, rank: int = 0) -> str | None:
    """Create an exclusive run lock; only rank zero owns the file."""
    if int(rank) != 0:
        return None
    os.makedirs(output_dir, exist_ok=True)
    path = os.path.join(output_dir, LOCK_NAME)
    descriptor = None
    try:
        descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError as exc:
        raise RuntimeError("training_run_lock_exists") from exc
    try:
        payload = {
            "pid": os.getpid(),
            "host": socket.gethostname(),
            "started_at": _utc_now(),
        }
        os.write(descriptor, (json.dumps(payload, sort_keys=True) + "\n").encode("utf-8"))
        os.fsync(descriptor)
    finally:
        if descriptor is not None:
            os.close(descriptor)
    return path


def release_run_lock(path: str | None) -> None:
    if not path:
        return
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def write_run_metadata(path: str, metadata: dict) -> str:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    temporary = f"{path}.tmp-{os.getpid()}"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(metadata, handle, indent=2, sort_keys=True)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)
    return path


def build_run_metadata(*, status: str, profile, provider: str, gate: dict,
                       manifest_path: str, tokenizer_path: str | None,
                       output_dir: str, checkpoint: str | None,
                       checkpoint_manifest: str | None, result: dict | None,
                       started_at: str, completed_at: str | None,
                       repository_root: str, git_commit: str | None,
                       worktree_dirty: bool | None, error: str | None = None,
                       model_id: str | None = None) -> dict:
    result = result or {}
    history = result.get("history") or []
    last = history[-1] if history else {}
    config = profile.config
    metadata = {
        "format": METADATA_FORMAT,
        "status": status,
        "model_id": model_id,
        "model_name": config.model_name,
        "profile": profile.name,
        "provider": provider,
        "repository_root": repository_root,
        "git_commit": git_commit,
        "worktree_dirty": worktree_dirty,
        "started_at": started_at,
        "completed_at": completed_at,
        "config": config.to_dict(),
        "config_sha256": sha256_text(stable_json(config.to_dict())),
        "profile_record": profile.to_dict(),
        "manifest_path": manifest_path,
        "manifest_sha256": _sha256_file(manifest_path),
        "dataset_manifest_hash": result.get("corpus_manifest_hash"),
        "tokenizer_path": tokenizer_path,
        "tokenizer_sha256": result.get("tokenizer_hash"),
        "output_dir": output_dir,
        "checkpoint": checkpoint,
        "checkpoint_manifest": checkpoint_manifest,
        "checkpoint_manifest_sha256": _sha256_file(checkpoint_manifest) if checkpoint_manifest else None,
        "authorization_reference": gate.get("authorization_reference"),
        "training_gate": gate,
        "world_size": int(getattr(profile, "world_size", 1)),
        "precision": getattr(profile, "precision", None),
        "seed": config.seed,
        "steps_requested": int(getattr(profile, "steps", 0)),
        "steps_completed": result.get("step"),
        "interrupted": bool(result.get("interrupted")),
        "preventive_stop": bool(result.get("preventive_stop")),
        "preventive_stop_override": result.get("preventive_stop_override"),
        "tokens_processed": last.get("tokens_processed"),
        "final_loss": result.get("final_loss"),
        "initial_eval": result.get("initial_eval"),
        "final_eval": result.get("final_eval"),
        "error": error,
    }
    return metadata
