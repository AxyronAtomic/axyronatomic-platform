from __future__ import annotations

import sys
from pathlib import Path
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import hashlib
import json
import os
import platform
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from .config import load_json, write_json
except ImportError:  # pragma: no cover - direct script/test loading
    from config import load_json, write_json


def git_head(repo: Path) -> str | None:
    try:
        result = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], check=True, capture_output=True, text=True)
        return result.stdout.strip()
    except Exception:
        return None


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def is_persistent_out_dir(path: Path) -> tuple[bool, str]:
    resolved = path.resolve()
    text = str(resolved)
    if text.startswith("/content") and not text.startswith("/content/drive"):
        return False, "out_dir_under_ephemeral_/content"
    if text.startswith("/tmp") or text.startswith("/var/tmp"):
        return False, "out_dir_under_tmp"
    if "/content/drive" in text or "/MyDrive" in text:
        return True, "google_drive_path"
    return True, "non_ephemeral_path"


def collect_software_environment(repo_root: Path) -> dict:
    info = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "repo_root": str(repo_root),
        "git_head": git_head(repo_root),
    }
    try:
        import torch
        info.update({
            "torch_version": torch.__version__,
            "cuda_version": getattr(torch.version, "cuda", None),
            "cuda_available": bool(torch.cuda.is_available()),
            "gpu_count": int(torch.cuda.device_count()) if torch.cuda.is_available() else 0,
            "gpu_name": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
        })
        if torch.cuda.is_available():
            free, total = torch.cuda.mem_get_info(0)
            info["vram_total_gib"] = total / (1024 ** 3)
            info["vram_free_gib"] = free / (1024 ** 3)
            info["fp16_supported"] = torch.cuda.get_device_capability(0)[0] >= 5
            info["bf16_supported"] = bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    except Exception as exc:
        info["torch_import_error"] = str(exc)
        info["cuda_available"] = False
    return info


def write_jsonl(path: Path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")


def checkpoint_inventory(run_dir: Path) -> list[dict]:
    items = []
    for path in sorted(run_dir.glob("checkpoint-*.pt")):
        item = {"name": path.name, "path": str(path), "size_bytes": path.stat().st_size}
        manifest = path.with_suffix(path.suffix + ".manifest.json")
        if manifest.exists():
            try:
                item["manifest"] = load_json(manifest)
            except Exception as exc:
                item["manifest_error"] = str(exc)
        try:
            item["sha256"] = sha256_file(path)
        except Exception as exc:
            item["sha256_error"] = str(exc)
        items.append(item)
    return items


def append_event(path: Path, event: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    event = dict(event)
    event.setdefault("timestamp_utc", datetime.now(timezone.utc).isoformat())
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(event, ensure_ascii=False, sort_keys=True) + "\n")
