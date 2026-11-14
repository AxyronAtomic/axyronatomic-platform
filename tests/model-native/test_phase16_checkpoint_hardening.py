from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

from atomic_native.phase15_checkpoint_integrity import (
    STATUS_MANIFEST_VALIDATED,
    STATUS_RECOVERY_ELIGIBLE,
    build_checkpoint_manifest,
    select_latest_integral_checkpoint,
    sha256_file,
    validate_checkpoint_manifest,
)


def _write(base: Path, name: str, content: bytes = b"data"):
    p = base / name
    p.write_bytes(content)
    return {"path": name, "sha256": sha256_file(p), "size_bytes": p.stat().st_size, "role": "model", "atomic_write": True}


def _manifest(base: Path, step=10, cid="ckpt-a", cfg="c" * 64, files=None, ctx=None):
    files = files or [_write(base, "m.bin")]
    return build_checkpoint_manifest(cid, "configs/training_axyron_first_real_training_v1.json", cfg, step, files, execution_context=ctx or {"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})


def test_valid_manifest_with_integral_real_files(tmp_path):
    m = _manifest(tmp_path)
    v = validate_checkpoint_manifest(m, expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)
    assert v["recovery_eligible"] is True and v["files_integrity_verified"] is True and v["status"] == STATUS_RECOVERY_ELIGIBLE


def test_manifest_altered_and_file_modified_after_manifest(tmp_path):
    m = _manifest(tmp_path)
    tampered = dict(m)
    tampered["global_step"] = 99
    v = validate_checkpoint_manifest(tampered, expected_config_sha256="c" * 64)
    assert v["valid"] is False and "manifest_integrity_sha256_mismatch" in v["blockers"]

    (tmp_path / "m.bin").write_bytes(b"changed")
    v2 = validate_checkpoint_manifest(m, expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)
    assert v2["recovery_eligible"] is False and "file_hash_mismatch:m.bin" in v2["blockers"]


def test_missing_file_traversal_duplicate_size_step_invalid(tmp_path):
    m = _manifest(tmp_path)
    (tmp_path / "m.bin").unlink()
    v = validate_checkpoint_manifest(m, expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)
    assert "file_missing:m.bin" in v["blockers"]

    trav = _manifest(tmp_path, cid="ckpt-t")
    trav["files"][0]["path"] = "../escape.bin"
    body = {k: trav[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance", "execution_context"]}
    trav["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    assert any("file_path_unsafe" in b or "path_unsafe" in b for b in validate_checkpoint_manifest(trav, expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)["blockers"])

    dup = _manifest(tmp_path, cid="ckpt-d", files=[_write(base:=tmp_path, "a.bin"), {"path": "a.bin", "sha256": "b" * 64, "size_bytes": 1, "role": "model", "atomic_write": True}])
    assert "duplicate_file_entry:a.bin" in validate_checkpoint_manifest(dup)["blockers"]

    sizebad = _manifest(tmp_path, cid="ckpt-s", files=[{**_write(tmp_path, "s.bin"), "size_bytes": 999}])
    assert "file_size_mismatch:s.bin" in validate_checkpoint_manifest(sizebad, expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True)["blockers"]

    stepbad = _manifest(tmp_path, cid="ckpt-step", step=-1)
    assert "global_step_invalid" in validate_checkpoint_manifest(stepbad)["blockers"]


def test_config_mismatch_external_partial_and_selection_requires_real_verification(tmp_path):
    m = _manifest(tmp_path, cfg="d" * 64)
    assert "config_sha256_mismatch" in validate_checkpoint_manifest(m, expected_config_sha256="c" * 64)["blockers"]

    ext = _manifest(tmp_path, cid="ckpt-ext")
    ext["provenance"]["imported_checkpoint"] = True
    body = {k: ext[k] for k in ["format", "checkpoint_id", "config_path", "config_sha256", "global_step", "files", "state_components", "provenance", "execution_context"]}
    ext["integrity_sha256"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    assert "external_or_imported_checkpoint_forbidden" in validate_checkpoint_manifest(ext)["blockers"]

    # manifest-only must not be recovery eligible
    good = _manifest(tmp_path, cid="ckpt-good")
    sel = select_latest_integral_checkpoint([good], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=False)
    assert sel["selected"] is None and any("files_not_integrity_verified" in r["reasons"] for r in sel["rejected"])

    newer = _manifest(tmp_path, cid="ckpt-new", step=20, files=[_write(tmp_path, "n.bin")])
    sel2 = select_latest_integral_checkpoint([good, newer], expected_config_sha256="c" * 64, base_dir=tmp_path, verify_files=True, compatibility_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert sel2["selected"]["checkpoint_id"] == "ckpt-new"
