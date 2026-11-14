"""Phase 18: portable, reproducible preparation layer (NO EXECUTION).

Centralizes configurable paths/env, separates temporary/persistent/artifact storage,
and blocks operations requiring a verified persistent volume (e.g. /mnt/vol) when absent.
No provisioning, no transfers, no downloads/builds/training.
"""
from __future__ import annotations

import os
import platform
import re
import shutil
import sys
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Mapping

PHASE18_PORTABILITY_FORMAT = "axyron-phase18-portability-v1"
DEFAULT_PERSISTENT_VOLUME = "/mnt/vol"
ENV_PREFIX = "AXYRON_"


def _truthy(v: Any) -> bool:
    return str(v).strip().lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class PortablePaths:
    repo_root: str
    config_dir: str
    data_dir: str
    temp_dir: str
    artifact_dir: str
    persistent_volume: str
    persistent_data_dir: str
    persistent_artifacts_dir: str
    persistent_runs_dir: str
    logs_dir: str
    metrics_dir: str

    def to_dict(self) -> dict[str, str]:
        return asdict(self)


def detect_repo_root(start: str | Path | None = None, env: Mapping[str, str] | None = None) -> Path:
    env = os.environ if env is None else env
    explicit = env.get("AXYRON_REPO_ROOT")
    if explicit:
        return Path(explicit).expanduser().resolve()
    p = Path(start or Path.cwd()).resolve()
    for cur in [p] + list(p.parents):
        if (cur / ".git").exists() or (cur / "configs" / "training_axyron_first_real_training_v1.json").exists():
            return cur
    return p


def resolve_portable_paths(repo_root: str | Path | None = None, env: Mapping[str, str] | None = None) -> PortablePaths:
    env = os.environ if env is None else env
    root = detect_repo_root(repo_root, env)
    config_dir = Path(env.get("AXYRON_CONFIG_DIR") or (root / "configs")).expanduser()
    data_dir = Path(env.get("AXYRON_DATA_DIR") or (root / "data")).expanduser()
    temp_dir = Path(env.get("AXYRON_TEMP_DIR") or env.get("TMPDIR") or "/tmp/axyron-atomic").expanduser()
    artifact_dir = Path(env.get("AXYRON_ARTIFACT_DIR") or (root / "artifacts")).expanduser()
    persistent_volume = Path(env.get("AXYRON_PERSISTENT_VOLUME") or DEFAULT_PERSISTENT_VOLUME).expanduser()
    p_data = Path(env.get("AXYRON_PERSISTENT_DATA_DIR") or (persistent_volume / "data")).expanduser()
    p_art = Path(env.get("AXYRON_PERSISTENT_ARTIFACT_DIR") or (persistent_volume / "artifacts")).expanduser()
    p_runs = Path(env.get("AXYRON_PERSISTENT_RUNS_DIR") or (persistent_volume / "runs")).expanduser()
    logs_dir = Path(env.get("AXYRON_LOGS_DIR") or (artifact_dir / "logs")).expanduser()
    metrics_dir = Path(env.get("AXYRON_METRICS_DIR") or (artifact_dir / "metrics")).expanduser()
    # normalize without requiring existence
    def norm(p: Path) -> str:
        try:
            return str(p.resolve())
        except Exception:
            return str(p.absolute())
    return PortablePaths(
        repo_root=norm(root),
        config_dir=norm(config_dir),
        data_dir=norm(data_dir),
        temp_dir=norm(temp_dir),
        artifact_dir=norm(artifact_dir),
        persistent_volume=norm(persistent_volume),
        persistent_data_dir=norm(p_data),
        persistent_artifacts_dir=norm(p_art),
        persistent_runs_dir=norm(p_runs),
        logs_dir=norm(logs_dir),
        metrics_dir=norm(metrics_dir),
    )


ABSOLUTE_PATH_PATTERNS = [
    re.compile(r"^/home/korzadi\b"),
    re.compile(r"^[A-Za-z]:\\"),
]


def find_non_portable_absolute_paths(paths: Mapping[str, str], *, allow_persistent_volume: str = DEFAULT_PERSISTENT_VOLUME, repo_root: str | None = None) -> list[dict[str, str]]:
    issues = []
    pv = str(Path(allow_persistent_volume).expanduser())
    rr = str(Path(repo_root).resolve()) if repo_root else None
    for k, v in paths.items():
        if not isinstance(v, str):
            continue
        is_under_repo = bool(rr and (v == rr or v.startswith(rr + os.sep)))
        # flag user-home pinned paths not explained by configurable repo root/persistent mount
        for pat in ABSOLUTE_PATH_PATTERNS:
            if pat.search(v):
                if is_under_repo and k in ("repo_root", "config_dir", "data_dir", "artifact_dir", "logs_dir", "metrics_dir", "temp_dir"):
                    # workspace-relative to configurable repo root (portable by parameterization)
                    issues.append({"key": k, "path": v, "reason": "workspace_path_under_configurable_repo_root"})
                else:
                    issues.append({"key": k, "path": v, "reason": "vps_or_user_home_absolute_path"})
                break
    return issues


def _is_mount_or_accessible_dir(path: Path) -> tuple[bool, list[str]]:
    blockers = []
    if not path.exists():
        return False, ["persistent_volume_missing"]
    if not path.is_dir():
        return False, ["persistent_volume_not_directory"]
    if path.is_symlink():
        blockers.append("persistent_volume_symlink_not_allowed")
    try:
        # writable/executable check without creating persistent data
        if not os.access(path, os.R_OK | os.W_OK | os.X_OK):
            blockers.append("persistent_volume_not_accessible")
    except Exception:
        blockers.append("persistent_volume_access_check_failed")
    return len(blockers) == 0, blockers


def check_persistent_volume(path: str | Path, *, min_free_bytes: int = 0, require_verified: bool = True) -> dict[str, Any]:
    p = Path(path)
    ok, blockers = _is_mount_or_accessible_dir(p)
    info: dict[str, Any] = {
        "path": str(p),
        "exists": p.exists(),
        "is_dir": p.is_dir() if p.exists() else False,
        "verified": False,
        "min_free_bytes_required": int(min_free_bytes),
        "free_bytes": None,
        "total_bytes": None,
        "blockers": blockers,
        "status": "BLOCKED",
    }
    if ok:
        try:
            usage = shutil.disk_usage(str(p))
            info["total_bytes"] = usage.total
            info["free_bytes"] = usage.free
            if min_free_bytes and usage.free < min_free_bytes:
                blockers.append("persistent_volume_insufficient_space")
        except Exception:
            blockers.append("persistent_volume_usage_unverifiable")
    if not require_verified and p.exists() and p.is_dir() and "persistent_volume_not_accessible" not in blockers and "persistent_volume_symlink_not_allowed" not in blockers:
        # only allow unverified in non-requiring contexts (still report)
        pass
    if not blockers and (require_verified or p.exists()):
        info["verified"] = True
        info["status"] = "PASS"
    else:
        info["verified"] = False
        info["status"] = "BLOCKED"
        info["blockers"] = sorted(set(blockers))
    return info


def assert_persistent_volume_ready(path: str | Path, *, min_free_bytes: int = 0, operation: str = "persistent_storage_operation") -> dict[str, Any]:
    """Fail-closed guard: operations requiring persistent storage must block when absent/unverified/full."""
    res = check_persistent_volume(path, min_free_bytes=min_free_bytes, require_verified=True)
    if res["status"] != "PASS":
        raise PermissionError(f"operation_blocked_missing_or_unverified_persistent_volume:{operation}:{','.join(res.get('blockers') or [])}")
    return res


def classify_storage_kind(target: str | Path, paths: PortablePaths) -> str:
    t = str(Path(target))
    if t.startswith(paths.persistent_volume):
        return "persistent"
    if t.startswith(paths.temp_dir):
        return "temporary"
    if t.startswith(paths.artifact_dir) or t.startswith(paths.logs_dir) or t.startswith(paths.metrics_dir):
        return "artifact"
    return "workspace"


def environment_versions() -> dict[str, Any]:
    info = {
        "python_version": sys.version.split()[0],
        "python_implementation": platform.python_implementation(),
        "platform": platform.platform(),
        "machine": platform.machine(),
    }
    try:
        import torch  # type: ignore
        info["torch_version"] = getattr(torch, "__version__", None)
        info["torch_cuda_version"] = getattr(getattr(torch, "version", None), "cuda", None)
    except Exception:
        info["torch_version"] = None
        info["torch_cuda_version"] = None
    try:
        import numpy  # type: ignore
        info["numpy_version"] = getattr(numpy, "__version__", None)
    except Exception:
        info["numpy_version"] = None
    return info


def build_portability_report(repo_root: str | Path | None = None, env: Mapping[str, str] | None = None) -> dict[str, Any]:
    paths = resolve_portable_paths(repo_root, env)
    pdict = paths.to_dict()
    issues = find_non_portable_absolute_paths(pdict, allow_persistent_volume=paths.persistent_volume, repo_root=paths.repo_root)
    pv = check_persistent_volume(paths.persistent_volume, require_verified=True)
    # hard dependency eliminated if only configurable repo-root/workspace or allowed mount paths remain (no hardcoded VPS literals in layer)
    vps_dep = any(i["reason"] == "vps_or_user_home_absolute_path" for i in issues)
    return {
        "format": PHASE18_PORTABILITY_FORMAT,
        "execution_allowed": False,
        "paths": pdict,
        "storage_separation": {
            "temporary": paths.temp_dir,
            "persistent": paths.persistent_volume,
            "artifacts": paths.artifact_dir,
        },
        "persistent_volume_check": pv,
        "path_issues": issues,
        "non_portable_absolute_paths": [i for i in issues if i.get("reason") == "vps_or_user_home_absolute_path"],
        "vps_home_dependency_eliminated": not vps_dep,
        "environment": environment_versions(),
        "blockers": (["non_portable_absolute_paths_detected"] if vps_dep else []) + ([] if pv["status"] == "PASS" else [f"persistent_volume:{b}" for b in pv["blockers"]]),
    }
