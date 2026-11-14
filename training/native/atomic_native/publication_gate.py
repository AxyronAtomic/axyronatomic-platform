"""Offline, fail-closed gate for a future Hugging Face publication.

This module validates intent and artifact integrity only. It never imports
huggingface_hub, reads credentials, contacts a network, or uploads files.
"""
from __future__ import annotations

import hashlib
import json
import os
import stat
from pathlib import Path
from typing import Any

from .source_authorization import operation_gate_status

PUBLICATION_MANIFEST_FORMAT = "axyron-publication-artifact-manifest-v1"
CANONICAL_HF_REPOSITORY = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE"


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    descriptor = os.open(path, flags)
    try:
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            while chunk := handle.read(1024 * 1024):
                digest.update(chunk)
    finally:
        os.close(descriptor)
    return digest.hexdigest()


def evaluate_publication_gate(
    authorization_status: str | Path | None,
    artifact_manifest_path: str | Path,
    artifact_root: str | Path,
    repository_id: str,
) -> dict[str, Any]:
    """Validate exact destination, explicit owner grants, and immutable file hashes.

    Expected manifest:
      {"format": "...", "repository_id": "...", "source_ids": [...],
       "artifacts": [{"path": "relative/file", "sha256": "<64 hex>"}]}

    All paths are confined to artifact_root. This function is inspection-only.
    """
    blockers: list[str] = []
    if repository_id != CANONICAL_HF_REPOSITORY:
        blockers.append("publication_repository_not_canonical")

    try:
        manifest_path = Path(artifact_manifest_path)
        if manifest_path.is_symlink() or not manifest_path.is_file():
            raise ValueError("publication_manifest_not_regular_file")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(manifest, dict) or manifest.get("format") != PUBLICATION_MANIFEST_FORMAT:
            raise ValueError("publication_manifest_format_invalid")
        if manifest.get("repository_id") != CANONICAL_HF_REPOSITORY:
            blockers.append("publication_manifest_repository_not_canonical")
        source_ids = manifest.get("source_ids")
        artifacts = manifest.get("artifacts")
        if not isinstance(source_ids, list) or not source_ids or any(
            not isinstance(item, str) or not item.strip() for item in source_ids
        ):
            raise ValueError("publication_source_ids_missing_or_invalid")
        if not isinstance(artifacts, list) or not artifacts:
            raise ValueError("publication_artifacts_missing_or_invalid")

        root = Path(artifact_root).resolve(strict=True)
        if not root.is_dir() or Path(artifact_root).is_symlink():
            raise ValueError("publication_artifact_root_invalid")
        verified = []
        seen = set()
        for item in artifacts:
            if not isinstance(item, dict):
                raise ValueError("publication_artifact_entry_invalid")
            relative = item.get("path")
            expected = item.get("sha256")
            if not isinstance(relative, str) or not relative or not isinstance(expected, str) or len(expected) != 64:
                raise ValueError("publication_artifact_metadata_invalid")
            if relative in seen:
                raise ValueError("publication_artifact_duplicate_path")
            seen.add(relative)
            rel = Path(relative)
            if rel.is_absolute() or ".." in rel.parts:
                raise ValueError("publication_artifact_path_outside_root")
            candidate = root / rel
            current = root
            for part in rel.parts:
                current = current / part
                if current.is_symlink():
                    raise ValueError("publication_artifact_symlink_forbidden")
            try:
                mode = candidate.lstat().st_mode
            except OSError as exc:
                raise ValueError("publication_artifact_missing_or_unreadable") from exc
            if not stat.S_ISREG(mode):
                raise ValueError("publication_artifact_not_regular")
            actual = _sha256_file(candidate)
            if actual != expected.lower():
                raise ValueError("publication_artifact_sha256_mismatch")
            verified.append({"path": relative, "sha256": actual})
    except Exception as exc:
        blockers.append(str(exc))
        source_ids = []
        verified = []

    authorization = operation_gate_status(
        authorization_status, "publication", source_ids
    )
    if authorization.get("status") != "PASS" or authorization.get("allowed") is not True:
        blockers.append("publication_owner_authorization_blocked")

    return {
        "format": "axyron-publication-gate-report-v1",
        "status": "PASS" if not blockers else "BLOCKED",
        "allowed": not blockers,
        "repository_id": repository_id,
        "artifacts_verified": verified,
        "authorization": authorization,
        "blockers": list(dict.fromkeys(blockers)),
        "network_accessed": False,
        "upload_performed": False,
    }
