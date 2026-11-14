"""Phase 15: checkpoint manifest/integrity preparation (NO execution, NO weights/checkpoints)."""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MANIFEST_FORMAT = "axyron-phase15-checkpoint-manifest-v1"
REQUIRED_STATE_KEYS = {
    "model_state", "optimizer_state", "scheduler_state", "moe_state", "rng_state", "global_step",
}
REQUIRED_META_KEYS = {
    "format", "checkpoint_id", "created_at", "config_path", "config_sha256", "global_step", "files", "integrity_sha256",
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def build_checkpoint_manifest(checkpoint_id: str, config_path: str, config_sha256: str, global_step: int, files: list[dict[str, Any]], state_components: dict[str, Any] | None = None) -> dict[str, Any]:
    norm_files = []
    for f in sorted(files, key=lambda x: str(x.get("path", ""))):
        norm_files.append({
            "path": str(f.get("path")),
            "sha256": f.get("sha256"),
            "size_bytes": f.get("size_bytes"),
            "role": f.get("role"),
            "atomic_write": f.get("atomic_write", True),
        })
    manifest = {
        "format": MANIFEST_FORMAT,
        "checkpoint_id": checkpoint_id,
        "created_at": _now_iso(),
        "config_path": config_path,
        "config_sha256": config_sha256,
        "global_step": global_step,
        "files": norm_files,
        "state_components": state_components or {
            "model_state": True, "optimizer_state": True, "scheduler_state": True, "moe_state": True, "rng_state": True,
        },
        "provenance": {"external_weights": False, "random_init_from_scratch": True},
    }
    body = {k: manifest[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance"]}
    manifest["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    return manifest


def validate_checkpoint_manifest(manifest: dict[str, Any], *, expected_config_sha256: str | None = None, base_dir: str | Path | None = None, require_files: bool = False) -> dict[str, Any]:
    blockers = []
    if not isinstance(manifest, dict):
        return {"valid": False, "blockers": ["manifest_not_object"]}
    if manifest.get("format") != MANIFEST_FORMAT:
        blockers.append("manifest_format_invalid")
    for k in ["checkpoint_id", "config_path", "config_sha256", "global_step", "files", "integrity_sha256"]:
        if manifest.get(k) in (None, "", []):
            blockers.append(f"missing_{k}")
    if not isinstance(manifest.get("files"), list) or len(manifest.get("files", [])) == 0:
        blockers.append("files_missing_or_invalid")
    body = {k: manifest[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance"] if k in manifest}
    expected = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    if manifest.get("integrity_sha256") != expected:
        blockers.append("manifest_integrity_sha256_mismatch")
    if expected_config_sha256 and manifest.get("config_sha256") != expected_config_sha256:
        blockers.append("config_sha256_mismatch")
    prov = manifest.get("provenance") or {}
    if prov.get("external_weights") is True:
        blockers.append("external_weights_forbidden")
    if prov.get("random_init_from_scratch") is not True:
        blockers.append("random_init_required")
    state = manifest.get("state_components") or {}
    for k in ["model_state", "optimizer_state", "scheduler_state", "moe_state", "rng_state"]:
        if state.get(k) is not True:
            blockers.append(f"missing_state_component:{k}")
    base = Path(base_dir) if base_dir else None
    seen = set()
    for f in (manifest.get("files") or []):
        if not isinstance(f, dict):
            blockers.append("file_entry_invalid"); continue
        fp = f.get("path")
        sha = f.get("sha256")
        if not isinstance(fp, str) or not fp:
            blockers.append("file_path_missing"); continue
        if fp in seen:
            blockers.append(f"duplicate_file_entry:{fp}")
        seen.add(fp)
        if not isinstance(sha, str) or len(sha) < 32:
            blockers.append(f"file_sha_missing:{fp}")
        if f.get("atomic_write") is not True:
            blockers.append(f"atomic_write_required:{fp}")
        if require_files and base:
            p = base / fp
            if not p.exists():
                blockers.append(f"file_missing:{fp}")
            else:
                if sha and sha256_file(p) != sha:
                    blockers.append(f"file_hash_mismatch:{fp}")
    return {"valid": len(blockers) == 0, "blockers": sorted(set(blockers)), "manifest_format": manifest.get("format")}


def select_latest_integral_checkpoint(manifests: list[dict[str, Any]], *, expected_config_sha256: str | None = None) -> dict[str, Any]:
    candidates = []
    for m in manifests:
        v = validate_checkpoint_manifest(m, expected_config_sha256=expected_config_sha256, require_files=False)
        if v["valid"]:
            candidates.append((int(m.get("global_step", -1)), m))
    if not candidates:
        return {"selected": None, "blockers": ["no_integral_checkpoint"], "execution_allowed": False}
    candidates.sort(key=lambda x: x[0], reverse=True)
    return {"selected": candidates[0][1], "blockers": [], "execution_allowed": False}
