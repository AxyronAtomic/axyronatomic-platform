"""Phase 15: recovery protocol preparation (NO execution)."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .phase15_checkpoint_integrity import validate_checkpoint_manifest

FAILURE_CLASSES = {
    "instance_interruption": "resume_from_last_integral_checkpoint",
    "connection_loss": "resume_from_last_integral_checkpoint",
    "unexpected_termination": "resume_from_last_integral_checkpoint",
    "storage_failure": "block_and_require_integrity_verification",
    "file_corruption": "reject_corrupt_checkpoint_and_fallback",
    "interrupted_write": "reject_partial_write_and_fallback",
}


def plan_recovery(failure_type: str, manifests: list[dict[str, Any]], *, expected_config_sha256: str | None = None) -> dict[str, Any]:
    if failure_type not in FAILURE_CLASSES:
        return {"status": "BLOCKED", "blockers": ["unknown_failure_type"], "action": "block", "selected_checkpoint": None, "execution_allowed": False}
    valid = []
    invalid = []
    for m in manifests:
        v = validate_checkpoint_manifest(m, expected_config_sha256=expected_config_sha256, require_files=False)
        (valid if v["valid"] else invalid).append({"manifest": m, "validation": v})
    valid.sort(key=lambda x: int(x["manifest"].get("global_step", -1)), reverse=True)
    selected = valid[0]["manifest"] if valid else None
    blockers = []
    if selected is None:
        blockers.append("no_integral_checkpoint_available")
    action = FAILURE_CLASSES[failure_type]
    status = "READY_FOR_FUTURE_RECOVERY_IF_AUTHORIZED" if selected is not None and failure_type not in ("storage_failure",) else ("BLOCKED" if selected is None else "BLOCKED_PENDING_STORAGE_VERIFICATION")
    if failure_type == "storage_failure" and selected is not None:
        blockers.append("storage_integrity_reverification_required")
        selected = None
    return {
        "format": "axyron-phase15-recovery-plan-v1",
        "failure_type": failure_type,
        "status": status,
        "action": action,
        "selected_checkpoint": selected,
        "rejected_checkpoints": [x["manifest"].get("checkpoint_id") for x in invalid],
        "blockers": blockers,
        "execution_allowed": False,
        "notes": "Planning/validation only; no resume or training executed.",
    }
