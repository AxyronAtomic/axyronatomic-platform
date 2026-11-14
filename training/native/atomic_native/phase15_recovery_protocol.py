"""Phase 15/16: recovery protocol preparation (NO execution)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from .phase15_checkpoint_integrity import select_latest_integral_checkpoint, validate_checkpoint_manifest

FAILURE_CLASSES = {
    "instance_interruption": "resume_from_last_integral_checkpoint",
    "connection_loss": "resume_from_last_integral_checkpoint",
    "unexpected_termination": "resume_from_last_integral_checkpoint",
    "storage_failure": "block_and_require_integrity_verification",
    "file_corruption": "reject_corrupt_checkpoint_and_fallback",
    "interrupted_write": "reject_partial_write_and_fallback",
}


def plan_recovery(
    failure_type: str,
    manifests: list[dict[str, Any]],
    *,
    expected_config_sha256: str | None = None,
    base_dir: str | Path | None = None,
    verify_files: bool = False,
    storage_integrity_verified: bool = False,
    compatibility_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    if failure_type not in FAILURE_CLASSES:
        return {"status": "BLOCKED", "blockers": ["unknown_failure_type"], "action": "block", "selected_checkpoint": None, "rejected": [], "accepted": [], "execution_allowed": False}
    blockers = []
    if failure_type == "storage_failure" and not storage_integrity_verified:
        blockers.append("storage_integrity_not_verified")
    # recovery must check real files to be eligible
    if not verify_files or base_dir is None:
        blockers.append("real_file_verification_required")
    sel = select_latest_integral_checkpoint(
        manifests,
        expected_config_sha256=expected_config_sha256,
        base_dir=base_dir,
        verify_files=verify_files and storage_integrity_verified if failure_type == "storage_failure" else verify_files,
        compatibility_context=compatibility_context or {},
    )
    rejected = sel.get("rejected", [])
    accepted = []
    selected = sel.get("selected") if (verify_files and base_dir is not None and (failure_type != "storage_failure" or storage_integrity_verified)) else None
    if selected is not None:
        accepted.append({"checkpoint_id": selected.get("checkpoint_id"), "global_step": selected.get("global_step"), "reason": "manifest_validated_files_integrity_verified_compatible"})
    if selected is None:
        blockers.append("no_integral_verified_compatible_checkpoint_available")
    action = FAILURE_CLASSES[failure_type]
    status = "READY_FOR_FUTURE_RECOVERY_IF_AUTHORIZED" if selected is not None and len([b for b in blockers if b != "no_integral_verified_compatible_checkpoint_available"]) == 0 else "BLOCKED"
    if failure_type == "storage_failure":
        status = "BLOCKED"
    return {
        "format": "axyron-phase15-recovery-plan-v1",
        "failure_type": failure_type,
        "status": status,
        "action": action,
        "selected_checkpoint": selected,
        "accepted": accepted,
        "rejected": rejected,
        "blockers": sorted(set(blockers)),
        "execution_allowed": False,
        "files_verified": bool(verify_files and base_dir is not None),
        "notes": "Planning/validation only; no resume or training executed. Selection requires real file verification.",
    }
