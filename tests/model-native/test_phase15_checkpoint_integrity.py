from __future__ import annotations

import hashlib
import json

from atomic_native.phase15_checkpoint_integrity import (
    STATUS_MANIFEST_VALIDATED,
    build_checkpoint_manifest,
    select_latest_integral_checkpoint,
    sha256_file,
    validate_checkpoint_manifest,
)


def _files(tmp_path):
    f = tmp_path / "model.bin"
    f.write_bytes(b"abc")
    return [{"path": "model.bin", "sha256": sha256_file(f), "size_bytes": f.stat().st_size, "role": "model", "atomic_write": True}]


def test_manifest_validated_but_not_recovery_eligible_without_file_verification(tmp_path):
    m = build_checkpoint_manifest("ckpt-1", "configs/training_axyron_first_real_training_v1.json", "c" * 64, 100, _files(tmp_path))
    v = validate_checkpoint_manifest(m, expected_config_sha256="c" * 64)
    assert v["valid"] is True and v["status"] == STATUS_MANIFEST_VALIDATED
    assert v["manifest_validated"] is True and v["files_integrity_verified"] is False and v["recovery_eligible"] is False
    sel = select_latest_integral_checkpoint([m], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=False)
    assert sel["selected"] is None  # manifest-only not enough

    v2 = validate_checkpoint_manifest(m, expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)
    assert v2["recovery_eligible"] is True and v2["files_integrity_verified"] is True
    sel2 = select_latest_integral_checkpoint([m], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)
    assert sel2["selected"]["checkpoint_id"] == "ckpt-1"


def test_hash_mismatch_and_external_rejected(tmp_path):
    m = build_checkpoint_manifest("ckpt-2", "cfg.json", "c" * 64, 1, _files(tmp_path))
    bad = dict(m)
    bad["global_step"] = 2
    v = validate_checkpoint_manifest(bad, expected_config_sha256="c" * 64)
    assert v["valid"] is False and "manifest_integrity_sha256_mismatch" in v["blockers"]

    m2 = build_checkpoint_manifest("ckpt-ext", "cfg.json", "c" * 64, 1, _files(tmp_path))
    m2["provenance"]["external_weights"] = True
    body = {k: m2[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance", "execution_context"]}
    m2["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    v2 = validate_checkpoint_manifest(m2, expected_config_sha256="c" * 64)
    assert "external_or_imported_checkpoint_forbidden" in v2["blockers"]
