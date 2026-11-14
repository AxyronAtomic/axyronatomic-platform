"""Phase 15/16: checkpoint manifest and real-file integrity (NO execution, NO weights/checkpoints)."""
from __future__ import annotations

import hashlib
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

MANIFEST_FORMAT = "axyron-phase15-checkpoint-manifest-v1"
STATUS_MANIFEST_VALIDATED = "MANIFEST_VALIDATED"
STATUS_FILES_INTEGRITY_VERIFIED = "FILES_INTEGRITY_VERIFIED"
STATUS_RECOVERY_ELIGIBLE = "RECOVERY_ELIGIBLE"

REQUIRED_STATE_COMPONENTS = ("model_state", "optimizer_state", "scheduler_state", "moe_state", "rng_state")
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


def _now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _is_safe_rel_path(path_str: str) -> bool:
    if not isinstance(path_str, str) or not path_str.strip():
        return False
    if path_str.startswith("/") or path_str.startswith("\\"):
        return False
    if re.match(r"^[A-Za-z]:", path_str):
        return False
    p = PurePosixPath(path_str.replace("\\", "/"))
    parts = p.parts
    if not parts or parts[0] in ("/",):
        return False
    for part in parts:
        if part in ("..", ""):
            return False
    return True


def _resolve_safe(base: Path, rel: str) -> tuple[Path | None, str | None]:
    if not _is_safe_rel_path(rel):
        return None, "path_unsafe"
    base_resolved = base.resolve()
    candidate = (base / rel).resolve()
    try:
        candidate.relative_to(base_resolved)
    except Exception:
        return None, "path_escapes_base"
    # reject symlink components/target escaping
    cur = base
    for part in PurePosixPath(rel.replace("\\", "/")).parts:
        cur = cur / part
        if cur.is_symlink():
            return None, "symlink_not_allowed"
    return candidate, None


def build_checkpoint_manifest(
    checkpoint_id: str,
    config_path: str,
    config_sha256: str,
    global_step: int,
    files: list[dict[str, Any]],
    state_components: dict[str, Any] | None = None,
    *,
    execution_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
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
        "state_components": state_components or {k: True for k in REQUIRED_STATE_COMPONENTS},
        "provenance": {"external_weights": False, "random_init_from_scratch": True, "imported_checkpoint": False},
        "execution_context": execution_context or {},
    }
    body = {k: manifest[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance", "execution_context"]}
    manifest["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    return manifest


def _manifest_body(manifest: dict[str, Any]) -> dict[str, Any]:
    return {k: manifest[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance", "execution_context"] if k in manifest}


def validate_checkpoint_manifest(
    manifest: dict[str, Any],
    *,
    expected_config_sha256: str | None = None,
    base_dir: str | Path | None = None,
    verify_files: bool = False,
) -> dict[str, Any]:
    blockers: list[str] = []
    file_rejections: list[dict[str, str]] = []
    if not isinstance(manifest, dict):
        return {"valid": False, "status": "BLOCKED", "blockers": ["manifest_not_object"], "file_rejections": []}
    if manifest.get("format") != MANIFEST_FORMAT:
        blockers.append("manifest_format_invalid")

    cid = manifest.get("checkpoint_id")
    if not isinstance(cid, str) or not _SAFE_ID.match(cid):
        blockers.append("checkpoint_id_missing_or_invalid")

    for k in ["config_path", "config_sha256", "global_step", "files", "integrity_sha256", "created_at", "state_components", "provenance"]:
        if manifest.get(k) in (None, "", []):
            blockers.append(f"missing_{k}")

    gs = manifest.get("global_step")
    if not isinstance(gs, int) or isinstance(gs, bool) or gs < 0:
        blockers.append("global_step_invalid")

    cfg_hash = manifest.get("config_sha256")
    if not (isinstance(cfg_hash, str) and _HEX64.match(cfg_hash)):
        blockers.append("config_sha256_invalid")
    elif expected_config_sha256 and cfg_hash != expected_config_sha256:
        blockers.append("config_sha256_mismatch")

    integrity = manifest.get("integrity_sha256")
    if not (isinstance(integrity, str) and _HEX64.match(integrity)):
        blockers.append("manifest_integrity_sha256_invalid")
    else:
        expected = hashlib.sha256(json.dumps(_manifest_body(manifest), sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
        if integrity != expected:
            blockers.append("manifest_integrity_sha256_mismatch")

    prov = manifest.get("provenance") if isinstance(manifest.get("provenance"), dict) else {}
    if prov.get("external_weights") is True or prov.get("imported_checkpoint") is True:
        blockers.append("external_or_imported_checkpoint_forbidden")
    if prov.get("random_init_from_scratch") is not True:
        blockers.append("random_init_required")

    state = manifest.get("state_components") if isinstance(manifest.get("state_components"), dict) else {}
    for k in REQUIRED_STATE_COMPONENTS:
        if state.get(k) is not True:
            blockers.append(f"missing_state_component:{k}")

    files = manifest.get("files")
    if not isinstance(files, list) or len(files) == 0:
        blockers.append("files_missing_or_invalid")
        files = []

    base = Path(base_dir).resolve() if base_dir else None
    seen = set()
    for f in files:
        if not isinstance(f, dict):
            blockers.append("file_entry_invalid"); continue
        fp = f.get("path")
        sha = f.get("sha256")
        size = f.get("size_bytes")
        if not isinstance(fp, str) or not fp:
            blockers.append("file_path_missing"); continue
        if not _is_safe_rel_path(fp):
            blockers.append(f"file_path_unsafe:{fp}")
            file_rejections.append({"path": fp, "reason": "path_unsafe"})
        if fp in seen:
            blockers.append(f"duplicate_file_entry:{fp}")
        seen.add(fp)
        if not (isinstance(sha, str) and _HEX64.match(sha)):
            blockers.append(f"file_sha_invalid:{fp}")
        if not isinstance(size, int) or isinstance(size, bool) or size < 0:
            blockers.append(f"file_size_invalid:{fp}")
        if f.get("atomic_write") is not True:
            blockers.append(f"atomic_write_required:{fp}")

    files_verified = False
    if verify_files:
        if base is None:
            blockers.append("base_dir_required_for_file_verification")
        else:
            all_ok = True
            for f in files:
                if not isinstance(f, dict):
                    all_ok = False; continue
                fp = str(f.get("path"))
                sha = f.get("sha256")
                size = f.get("size_bytes")
                resolved, err = _resolve_safe(base, fp)
                if err:
                    blockers.append(f"file_{err}:{fp}")
                    file_rejections.append({"path": fp, "reason": err})
                    all_ok = False
                    continue
                assert resolved is not None
                if resolved.is_symlink():
                    blockers.append(f"file_symlink_not_allowed:{fp}")
                    file_rejections.append({"path": fp, "reason": "symlink"})
                    all_ok = False
                    continue
                if not resolved.exists() or not resolved.is_file():
                    blockers.append(f"file_missing:{fp}")
                    file_rejections.append({"path": fp, "reason": "missing"})
                    all_ok = False
                    continue
                actual_size = resolved.stat().st_size
                if isinstance(size, int) and actual_size != size:
                    blockers.append(f"file_size_mismatch:{fp}")
                    file_rejections.append({"path": fp, "reason": "size_mismatch"})
                    all_ok = False
                actual_sha = sha256_file(resolved)
                if isinstance(sha, str) and actual_sha != sha:
                    blockers.append(f"file_hash_mismatch:{fp}")
                    file_rejections.append({"path": fp, "reason": "hash_mismatch"})
                    all_ok = False
            files_verified = all_ok and len(blockers) == 0

    # manifest validity does NOT imply file integrity unless verify_files succeeded
    manifest_valid = len([b for b in blockers if b not in ("base_dir_required_for_file_verification",)]) == 0 and not (verify_files and base is None)
    if verify_files and base is None:
        manifest_valid = False
    if verify_files and not files_verified:
        manifest_valid = False
    # separate manifest-only validity (structure+hash+metadata) vs files
    structural_blockers = [b for b in blockers if not b.startswith("file_missing") and not b.startswith("file_hash_mismatch") and not b.startswith("file_size_mismatch") and b != "base_dir_required_for_file_verification" and not b.startswith("file_symlink")]
    manifest_structure_valid = all(not b.startswith("file_") or b.startswith("file_path_unsafe") or b.startswith("file_path_missing") or b.startswith("file_sha_invalid") or b.startswith("file_size_invalid") or b.startswith("file_entry_invalid") or b.startswith("duplicate_file_entry") or b.startswith("atomic_write_required") for b in blockers if b != "base_dir_required_for_file_verification") and len([b for b in blockers if b in ("manifest_not_object","manifest_format_invalid","checkpoint_id_missing_or_invalid","global_step_invalid","config_sha256_invalid","config_sha256_mismatch","manifest_integrity_sha256_invalid","manifest_integrity_sha256_mismatch","external_or_imported_checkpoint_forbidden","random_init_required","files_missing_or_invalid") or b.startswith("missing_") or b.startswith("missing_state_component") or b.startswith("file_path_unsafe") or b.startswith("file_sha_invalid") or b.startswith("file_size_invalid") or b.startswith("duplicate_file_entry") or b.startswith("atomic_write_required")]) == 0

    status = "BLOCKED"
    if verify_files and files_verified and len(blockers) == 0:
        status = STATUS_RECOVERY_ELIGIBLE  # implies files integrity verified
    elif manifest_structure_valid and not verify_files:
        status = STATUS_MANIFEST_VALIDATED
    elif manifest_structure_valid and verify_files and not files_verified:
        status = "MANIFEST_VALIDATED_BUT_FILES_NOT_VERIFIED"

    return {
        "valid": status in (STATUS_MANIFEST_VALIDATED, STATUS_RECOVERY_ELIGIBLE),
        "status": status,
        "blockers": sorted(set(blockers)),
        "file_rejections": file_rejections,
        "manifest_validated": manifest_structure_valid,
        "files_integrity_verified": bool(verify_files and files_verified and len(blockers) == 0),
        "recovery_eligible": status == STATUS_RECOVERY_ELIGIBLE,
        "manifest_format": manifest.get("format"),
        "checkpoint_id": manifest.get("checkpoint_id"),
    }


def select_latest_integral_checkpoint(
    manifests: list[dict[str, Any]],
    *,
    expected_config_sha256: str | None = None,
    base_dir: str | Path | None = None,
    verify_files: bool = False,
    compatibility_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Select latest RECOVERY_ELIGIBLE checkpoint. Never eligible on manifest-only when files not verified."""
    candidates = []
    rejected = []
    compatibility_context = compatibility_context or {}
    for m in manifests:
        v = validate_checkpoint_manifest(m, expected_config_sha256=expected_config_sha256, base_dir=base_dir, verify_files=verify_files)
        # compatibility checks (no mixing configs/corpus/tokenizer/executions)
        compat_blockers = []
        if v.get("recovery_eligible"):
            ctx = m.get("execution_context") if isinstance(m.get("execution_context"), dict) else {}
            for k in ("corpus_hash", "tokenizer_hash", "run_id", "config_path"):
                exp = compatibility_context.get(k)
                if exp is not None and ctx.get(k) not in (None, exp):
                    compat_blockers.append(f"incompatible_{k}")
        if v.get("recovery_eligible") and not compat_blockers and v.get("files_integrity_verified"):
            candidates.append((int(m.get("global_step", -1)), m, v))
        else:
            reasons = list(v.get("blockers") or [])
            reasons.extend(compat_blockers)
            if v.get("manifest_validated") and not v.get("files_integrity_verified"):
                reasons.append("files_not_integrity_verified")
            rejected.append({"checkpoint_id": m.get("checkpoint_id") if isinstance(m, dict) else None, "global_step": m.get("global_step") if isinstance(m, dict) else None, "reasons": sorted(set(reasons))})
    if not candidates:
        return {"selected": None, "selected_validation": None, "blockers": ["no_integral_verified_compatible_checkpoint"], "rejected": rejected, "execution_allowed": False}
    candidates.sort(key=lambda x: x[0], reverse=True)
    return {"selected": candidates[0][1], "selected_validation": candidates[0][2], "blockers": [], "rejected": rejected, "execution_allowed": False}
