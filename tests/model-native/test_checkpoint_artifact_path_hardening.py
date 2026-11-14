from __future__ import annotations

import os

import pytest

from training.native.atomic_native.torch_train import _checkpoint_artifact_paths


def test_legacy_checkpoint_requires_regular_payload_and_manifest(tmp_path):
    checkpoint = tmp_path / "checkpoint.pt"
    manifest = tmp_path / "checkpoint.pt.manifest.json"
    checkpoint.write_bytes(b"checkpoint-placeholder")
    manifest.write_text("{}", encoding="utf-8")

    payload_path, manifest_path, generation = _checkpoint_artifact_paths(str(checkpoint))

    assert payload_path == str(checkpoint)
    assert manifest_path == str(manifest)
    assert generation is None


def test_legacy_checkpoint_rejects_symlinked_payload(tmp_path):
    outside = tmp_path / "outside.pt"
    outside.write_bytes(b"outside")
    checkpoint = tmp_path / "checkpoint.pt"
    checkpoint.symlink_to(outside)
    (tmp_path / "checkpoint.pt.manifest.json").write_text("{}", encoding="utf-8")

    with pytest.raises(ValueError, match="checkpoint_legacy_artifact_not_regular"):
        _checkpoint_artifact_paths(str(checkpoint))


def test_legacy_checkpoint_rejects_symlinked_manifest(tmp_path):
    checkpoint = tmp_path / "checkpoint.pt"
    checkpoint.write_bytes(b"checkpoint")
    outside = tmp_path / "outside.manifest.json"
    outside.write_text("{}", encoding="utf-8")
    (tmp_path / "checkpoint.pt.manifest.json").symlink_to(outside)

    with pytest.raises(ValueError, match="checkpoint_legacy_artifact_not_regular"):
        _checkpoint_artifact_paths(str(checkpoint))


def test_legacy_checkpoint_rejects_directory_artifact(tmp_path):
    checkpoint = tmp_path / "checkpoint.pt"
    checkpoint.mkdir()
    (tmp_path / "checkpoint.pt.manifest.json").write_text("{}", encoding="utf-8")

    with pytest.raises(ValueError, match="checkpoint_legacy_artifact_not_regular"):
        _checkpoint_artifact_paths(str(checkpoint))


def test_legacy_checkpoint_rejects_missing_manifest(tmp_path):
    checkpoint = tmp_path / "checkpoint.pt"
    checkpoint.write_bytes(b"checkpoint")

    with pytest.raises(ValueError, match="checkpoint_legacy_artifact_missing_or_unreadable"):
        _checkpoint_artifact_paths(str(checkpoint))
