from __future__ import annotations

from atomic_native.phase15_checkpoint_integrity import build_checkpoint_manifest, sha256_file
from atomic_native.phase15_recovery_protocol import plan_recovery


def _mk(tmp_path, step):
    f = tmp_path / f"m{step}.bin"
    f.write_bytes(f"data{step}".encode())
    files = [{"path": f.name, "sha256": sha256_file(f), "size_bytes": f.stat().st_size, "role": "model", "atomic_write": True}]
    return build_checkpoint_manifest(f"ckpt-{step}", "configs/training_axyron_first_real_training_v1.json", "c" * 64, step, files)


def test_recovers_from_last_integral_verified_and_rejects_corrupt(tmp_path):
    good = _mk(tmp_path, 100)
    bad = _mk(tmp_path, 120)
    (tmp_path / "m120.bin").write_bytes(b"corrupt")  # real file mismatch
    plan = plan_recovery("unexpected_termination", [good, bad], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=True)
    assert plan["selected_checkpoint"]["checkpoint_id"] == "ckpt-100"
    assert any(r["checkpoint_id"] == "ckpt-120" for r in plan["rejected"])
    assert plan["execution_allowed"] is False


def test_storage_failure_and_missing_real_verification_block(tmp_path):
    good = _mk(tmp_path, 50)
    plan = plan_recovery("storage_failure", [good], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=False)
    assert plan["status"] == "BLOCKED" and plan["selected_checkpoint"] is None
    plan2 = plan_recovery("connection_loss", [good], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=False)
    assert plan2["status"] == "BLOCKED" and "real_file_verification_required" in plan2["blockers"]


def test_incompatible_recovery_rejected(tmp_path):
    good = _mk(tmp_path, 10)
    plan = plan_recovery("file_corruption", [good], expected_config_sha256="d" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=True)
    assert plan["selected_checkpoint"] is None
