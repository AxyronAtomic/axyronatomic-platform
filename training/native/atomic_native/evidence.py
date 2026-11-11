"""Reproducible execution evidence records (manifests separate from heavy binaries)."""
from __future__ import annotations

import hashlib
import json
import platform
import subprocess
import sys
import time
import uuid
from dataclasses import asdict, is_dataclass
from pathlib import Path
from typing import Any


def _safe_json(obj):
    if is_dataclass(obj):
        return asdict(obj)
    if isinstance(obj, Path):
        return str(obj)
    return str(obj)


def git_commit(cwd=None):
    try:
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=cwd, text=True, stderr=subprocess.DEVNULL).strip()
    except Exception:
        return None


def git_branch(cwd=None):
    try:
        return subprocess.check_output(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=cwd, text=True, stderr=subprocess.DEVNULL).strip()
    except Exception:
        return None


def runtime_versions():
    info = {"python": sys.version.split()[0], "platform": platform.platform()}
    try:
        import torch
        info["torch"] = getattr(torch, "__version__", None)
        info["torch_cuda"] = getattr(getattr(torch, "version", None), "cuda", None)
        info["cuda_available"] = torch.cuda.is_available()
    except Exception:
        info["torch"] = None
        info["torch_cuda"] = None
        info["cuda_available"] = False
    return info


def verify_checkpoint_artifact(checkpoint_path: str | Path) -> dict:
    """Return artifact verification state.

    VERIFIED: binary exists and hash matches manifest checkpoint_sha256.
    FAILED: binary exists but hash mismatches manifest.
    NOT_VERIFIABLE: binary missing (cannot verify bytes/hash) or unreadable.
    MANIFEST_ONLY: manifest exists but binary missing.
    """
    p = Path(checkpoint_path)
    mp = Path(str(p) + ".manifest.json")
    status = {
        "checkpoint_path": str(p),
        "manifest_path": str(mp),
        "binary_available": p.exists(),
        "manifest_available": mp.exists(),
        "verification_state": "NOT_VERIFIABLE",
        "verified": False,
    }
    if not mp.exists() and not p.exists():
        status["reason"] = "binary_and_manifest_missing"
        return status
    if mp.exists() and not p.exists():
        status["verification_state"] = "MANIFEST_ONLY"
        status["reason"] = "binary_missing_manifest_present"
        return status
    if p.exists() and not mp.exists():
        status["verification_state"] = "NOT_VERIFIABLE"
        status["reason"] = "manifest_missing_cannot_verify_hash"
        return status
    try:
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        manifest = json.loads(mp.read_text(encoding="utf-8"))
        expected = manifest.get("checkpoint_sha256")
        status["sha256"] = digest
        status["manifest_sha256"] = expected
        status["hash_matches_manifest"] = digest == expected
        if digest == expected:
            status["verification_state"] = "VERIFIED"
            status["verified"] = True
        else:
            status["verification_state"] = "FAILED"
            status["verified"] = False
            status["reason"] = "hash_mismatch"
    except Exception as e:
        status["verification_state"] = "NOT_VERIFIABLE"
        status["verified"] = False
        status["error"] = str(e)
    return status


# backward-compatible alias
def verify_checkpoint_artifact_available(checkpoint_path: str | Path) -> dict:
    return verify_checkpoint_artifact(checkpoint_path)


def create_evidence_record(*, config: dict, hardware: dict | None = None, hashes: dict | None = None,
                           corpus: dict | None = None, dataset: dict | None = None,
                           lineage: dict | None = None, checkpoint: dict | None = None,
                           metrics: dict | None = None, result: str = "unknown",
                           errors: list | None = None, recovery_state: dict | None = None,
                           artifacts: dict | None = None, duration_seconds: float | None = None,
                           execution_id: str | None = None, attention_backend: dict | None = None,
                           cwd=None, timestamp_utc: str | None = None) -> dict:
    if timestamp_utc is None:
        timestamp_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    return {
        "schema": "axyron-gpu-prep-evidence-v2",
        "execution_id": execution_id or str(uuid.uuid4()),
        "commit": git_commit(cwd=cwd),
        "branch": git_branch(cwd=cwd),
        "timestamp_utc": timestamp_utc,
        "config": config,
        "hardware": hardware or {},
        "versions": runtime_versions(),
        "cuda_available": bool((runtime_versions() or {}).get("cuda_available", False)),
        "attention_backend": attention_backend or {},
        "hashes": hashes or {},
        "corpus": corpus or {},
        "dataset": dataset or {},
        "lineage": lineage or {},
        "checkpoint": checkpoint or {},
        "metrics": metrics or {},
        "duration_seconds": duration_seconds,
        "result": result,
        "errors": errors or [],
        "recovery_state": recovery_state or {},
        "artifacts": artifacts or {},
        "notes": "Heavy binary artifacts are referenced by path/hash; verification_state must be VERIFIED only when binary exists and hash matches.",
    }


def write_evidence_record(path: str | Path, record: dict) -> str:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2, sort_keys=True, ensure_ascii=False, default=_safe_json), encoding="utf-8")
    return str(path)
