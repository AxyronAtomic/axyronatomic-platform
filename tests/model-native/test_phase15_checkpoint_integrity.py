from __future__ import annotations

from atomic_native.phase15_checkpoint_integrity import (
    build_checkpoint_manifest,
    select_latest_integral_checkpoint,
    validate_checkpoint_manifest,
)


def _files():
    return [
        {"path": "model.bin", "sha256": "a" * 64, "size_bytes": 10, "role": "model", "atomic_write": True},
        {"path": "optim.bin", "sha256": "b" * 64, "size_bytes": 10, "role": "optimizer", "atomic_write": True},
        {"path": "rng.json", "sha256": "c" * 64, "size_bytes": 10, "role": "rng", "atomic_write": True},
    ]


def test_manifest_valid_and_hash_mismatch_rejected():
    m = build_checkpoint_manifest("ckpt-1", "configs/training_axyron_first_real_training_v1.json", "cfg" * 16, 100, _files())
    v = validate_checkpoint_manifest(m, expected_config_sha256="cfg" * 16)
    assert v["valid"] is True
    bad = dict(m)
    bad["global_step"] = 101
    v2 = validate_checkpoint_manifest(bad, expected_config_sha256="cfg" * 16)
    assert v2["valid"] is False and "manifest_integrity_sha256_mismatch" in v2["blockers"]
    badcfg = build_checkpoint_manifest("ckpt-2", "configs/training_axyron_first_real_training_v1.json", "x" * 64, 100, _files())
    assert "config_sha256_mismatch" in validate_checkpoint_manifest(badcfg, expected_config_sha256="cfg" * 16)["blockers"]


def test_external_or_corrupt_checkpoint_rejected():
    m = build_checkpoint_manifest("ckpt-ext", "cfg.json", "c" * 64, 1, _files())
    m["provenance"]["external_weights"] = True
    # recompute integrity to test semantic rejection not hash only
    import hashlib, json
    body = {k: m[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance"]}
    m["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    v = validate_checkpoint_manifest(m)
    assert v["valid"] is False and "external_weights_forbidden" in v["blockers"]

    m2 = build_checkpoint_manifest("ckpt-nonatomic", "cfg.json", "c" * 64, 1, [{"path": "a", "sha256": "d" * 64, "role": "model", "atomic_write": False}])
    assert "atomic_write_required:a" in validate_checkpoint_manifest(m2)["blockers"]

    sel = select_latest_integral_checkpoint([m, m2])
    assert sel["selected"] is None and sel["execution_allowed"] is False
