from __future__ import annotations

from atomic_native.phase15_checkpoint_integrity import build_checkpoint_manifest, sha256_file
from atomic_native.phase15_recovery_protocol import plan_recovery


def _mk(base, step, cid=None, ctx=None, name=None):
    name = name or f"m{step}.bin"
    p = base / name
    p.write_bytes(f"d{step}".encode())
    files = [{"path": name, "sha256": sha256_file(p), "size_bytes": p.stat().st_size, "role": "model", "atomic_write": True}]
    return build_checkpoint_manifest(cid or f"ckpt-{step}", "configs/training_axyron_first_real_training_v1.json", "c" * 64, step, files, execution_context=ctx or {"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})


def test_recovery_requires_real_files_and_storage_verification(tmp_path):
    m = _mk(tmp_path, 5)
    plan = plan_recovery("unexpected_termination", [m], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=False)
    assert plan["selected_checkpoint"] is None and "real_file_verification_required" in plan["blockers"]
    plan2 = plan_recovery("storage_failure", [m], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=False)
    assert plan2["selected_checkpoint"] is None and "storage_integrity_not_verified" in plan2["blockers"]


def test_rejects_partial_corrupt_external_and_incompatible_mixing(tmp_path):
    good = _mk(tmp_path, 10, cid="good")
    corrupt = _mk(tmp_path, 12, cid="corrupt", name="m12.bin")
    (tmp_path / "m12.bin").write_bytes(b"bad")
    missing = _mk(tmp_path, 13, cid="missing", name="m13.bin")
    (tmp_path / "m13.bin").unlink()
    plan = plan_recovery("file_corruption", [good, corrupt, missing], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=True, compatibility_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert plan["selected_checkpoint"]["checkpoint_id"] == "good"
    ids = {r["checkpoint_id"] for r in plan["rejected"]}
    assert {"corrupt", "missing"}.issubset(ids)

    other = _mk(tmp_path, 20, cid="other", ctx={"run_id": "r2", "corpus_hash": "ch2", "tokenizer_hash": "th", "config_path": "cfg"}, name="m20.bin")
    plan2 = plan_recovery("connection_loss", [good, other], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=True, compatibility_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert plan2["selected_checkpoint"]["checkpoint_id"] == "good"
    assert any(r["checkpoint_id"] == "other" and any("incompatible" in x or "files_not_integrity_verified" in x for x in r["reasons"]) for r in plan2["rejected"])


def test_wrong_selection_and_invalid_step_manifest_rejected(tmp_path):
    older = _mk(tmp_path, 1, cid="old", name="o.bin")
    newer = _mk(tmp_path, 5, cid="new", name="n.bin")
    plan = plan_recovery("instance_interruption", [older, newer], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=True, compatibility_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert plan["selected_checkpoint"]["checkpoint_id"] == "new"

    badstep = _mk(tmp_path, 7, cid="badstep", name="b.bin")
    badstep["global_step"] = "x"
    import hashlib, json
    body = {k: badstep[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance", "execution_context"]}
    badstep["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    plan2 = plan_recovery("unexpected_termination", [badstep], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, storage_integrity_verified=True)
    assert plan2["selected_checkpoint"] is None
