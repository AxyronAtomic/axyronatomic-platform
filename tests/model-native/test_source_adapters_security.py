from __future__ import annotations

import hashlib
import json

import pytest

from atomic_native.source_adapters import SourceSpec, adapt_source


def _spec(path, digest=None):
    return SourceSpec(
        source_id="fixture-source",
        domain="software_engineering",
        license="MIT",
        source_name="Fixture",
        authorization="owner-record-2026",
        version="v1",
        captured_at="2026-11-14",
        provenance_base="fixture://v1",
        input_path=str(path),
        adapter="prepared_jsonl",
        snapshot_sha256=digest,
    )


def test_adapter_rejects_input_bytes_that_differ_from_approved_snapshot(tmp_path):
    path = tmp_path / "source.jsonl"
    path.write_text(json.dumps({"id": "r1", "text": "A valid fixture record."}) + "\n", encoding="utf-8")
    approved_digest = hashlib.sha256(path.read_bytes()).hexdigest()
    path.write_text(json.dumps({"id": "r1", "text": "A tampered fixture record."}) + "\n", encoding="utf-8")

    with pytest.raises(ValueError, match="source_snapshot_hash_mismatch:fixture-source"):
        list(adapt_source(_spec(path, approved_digest)))


def test_adapter_rejects_invalid_snapshot_digest(tmp_path):
    path = tmp_path / "source.jsonl"
    path.write_text(json.dumps({"id": "r1", "text": "A valid fixture record."}) + "\n", encoding="utf-8")

    with pytest.raises(ValueError, match="source_snapshot_sha256_invalid:fixture-source"):
        list(adapt_source(_spec(path, "not-a-sha256")))


def test_adapter_preserves_approved_digest_in_emitted_provenance(tmp_path):
    path = tmp_path / "source.jsonl"
    path.write_text(json.dumps({"id": "r1", "text": "A valid fixture record."}) + "\n", encoding="utf-8")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()

    rows = list(adapt_source(_spec(path, digest)))
    assert len(rows) == 1
    assert rows[0]["snapshot_sha256"] == digest


def test_adapter_rejects_source_metadata_override(tmp_path):
    path = tmp_path / "source.jsonl"
    path.write_text(json.dumps({
        "id": "r1",
        "text": "A valid fixture record.",
        "authorization": "attacker-controlled",
    }) + "\n", encoding="utf-8")

    with pytest.raises(ValueError, match="source_adapter_metadata_override_forbidden:authorization"):
        list(adapt_source(_spec(path)))
