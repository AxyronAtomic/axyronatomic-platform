"""Reproducible execution evidence records (manifests separate from heavy binaries)."""
from __future__ import annotations

import json
import os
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


def runtime_versions():
    info = {"python": sys.version.split()[0], "platform": platform.platform()}
    try:
        import torch
        info["torch"] = getattr(torch, "__version__", None)
        info["torch_cuda"] = getattr(getattr(torch, "version", None), "cuda", None)
        info["cuda_available"] = torch.cuda.is_available()
    except Exception:
        info["torch"] = None
    return info


def create_evidence_record(*, config: dict, hardware: dict | None = None, hashes: dict | None = None,
                           lineage: dict | None = None, metrics: dict | None = None, result: str = "unknown",
                           errors: list | None = None, recovery_state: dict | None = None,
                           artifacts: dict | None = None, duration_seconds: float | None = None,
                           execution_id: str | None = None, cwd=None) -> dict:
    return {
        "schema": "axyron-gpu-prep-evidence-v1",
        "execution_id": execution_id or str(uuid.uuid4()),
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "commit": git_commit(cwd=cwd),
        "config": config,
        "hardware": hardware or {},
        "versions": runtime_versions(),
        "hashes": hashes or {},
        "lineage": lineage or {},
        "metrics": metrics or {},
        "result": result,
        "errors": errors or [],
        "duration_seconds": duration_seconds,
        "recovery_state": recovery_state or {},
        "artifacts": artifacts or {},
        "notes": "Heavy binary artifacts (e.g. .pt checkpoints) are referenced by path/hash; do not claim binary verification without the file present and hash-checked.",
    }


def write_evidence_record(path: str | Path, record: dict) -> str:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2, sort_keys=True, ensure_ascii=False, default=_safe_json), encoding="utf-8")
    return str(path)


def verify_checkpoint_artifact_available(checkpoint_path: str | Path) -> dict:
    p = Path(checkpoint_path)
    mp = Path(str(p) + ".manifest.json")
    status = {"checkpoint_path": str(p), "manifest_path": str(mp), "binary_available": p.exists(), "manifest_available": mp.exists()}
    if p.exists() and mp.exists():
        try:
            import hashlib
            digest = hashlib.sha256(p.read_bytes()).hexdigest()
            manifest = json.loads(mp.read_text(encoding="utf-8"))
            status["sha256"] = digest
            status["manifest_sha256"] = manifest.get("checkpoint_sha256")
            status["hash_matches_manifest"] = digest == manifest.get("checkpoint_sha256")
            status["verified"] = bool(status["hash_matches_manifest"])
        except Exception as e:
            status["verified"] = False
            status["error"] = str(e)
    else:
        status["verified"] = False
        status["reason"] = "binary_or_manifest_unavailable"
    return status
