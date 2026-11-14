from __future__ import annotations

from atomic_native.phase15_checkpoint_integrity import build_checkpoint_manifest
from atomic_native.phase15_recovery_protocol import plan_recovery


def _good(step):
    files = [{"path": f"m{step}.bin", "sha256": "a" * 64, "role": "model", "atomic_write": True}]
    return build_checkpoint_manifest(f"ckpt-{step}", "configs/training_axyron_first_real_training_v1.json", "c" * 64, step, files)


def test_recovers_from_last_integral_and_rejects_corrupt():
    good = _good(100)
    bad = _good(120)
    bad["integrity_sha256"] = "0" * 64
    plan = plan_recovery("unexpected_termination", [good, bad], expected_config_sha256="c" * 64)
    assert plan["selected_checkpoint"]["checkpoint_id"] == "ckpt-100"
    assert "ckpt-120" in plan["rejected_checkpoints"]
    assert plan["execution_allowed"] is False


def test_storage_failure_blocks_and_unknown_rejected():
    good = _good(50)
    plan = plan_recovery("storage_failure", [good], expected_config_sha256="c" * 64)
    assert plan["status"].startswith("BLOCKED") and plan["selected_checkpoint"] is None
    plan2 = plan_recovery("alien_failure", [good], expected_config_sha256="c" * 64)
    assert plan2["blockers"] == ["unknown_failure_type"]


def test_incompatible_recovery_rejected():
    good = _good(10)
    plan = plan_recovery("file_corruption", [good], expected_config_sha256="different" * 8)
    assert plan["selected_checkpoint"] is None and "no_integral_checkpoint_available" in plan["blockers"]
