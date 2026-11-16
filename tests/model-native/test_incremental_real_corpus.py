import json
import os
import sys

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))
sys.path.insert(0, os.path.join(ROOT, "tests", "fixtures"))

from atomic_native.compact_manifest import (
    ingest_jsonl_compact,
    iter_compact_split,
    load_compact_manifest,
    verify_compact_manifest,
)
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.tokenizer_cli import build_tokenizer, verify_tokenizer
from atomic_native.tokenizer_v43_incremental import learn_merges_incremental
from tokenizer_v2_reference import ByteBPETokenizer as V2ByteBPETokenizer

MANIFEST = os.path.join(ROOT, "data", "domain", "approved", "manifest", "manifest.json")
REGISTRY = os.path.join(ROOT, "data", "domain", "sources.registry.json")
AUTHORIZATION = os.path.join(
    ROOT, "data", "domain", "reviews", "owner_decisions", "source_authorization_status.json"
)

# Current canonical approved-corpus contract (2026-11-15 expansion).
CANONICAL_COUNTS = {"train": 19276, "validation": 1829, "test": 1146}
CANONICAL_SPLIT_SHA256 = {
    "train": "eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc",
    "validation": "006df1356346c5832bbbb5eec9c9ecd6451bf62bcc2fc609365c63d51abef386",
    "test": "af4c816eb5e578058199a9f6225c6ba5f860e66337370d62662fecb5b7fe7e14",
}

pytestmark = pytest.mark.skipif(
    not all(os.path.isfile(path) for path in (MANIFEST, REGISTRY, AUTHORIZATION)),
    reason="approved real corpus snapshot and governance records are not present",
)


def _documents_until(limit):
    documents = []
    total = 0
    for row in iter_compact_split(MANIFEST, "train"):
        text = row["text"]
        documents.append(text)
        total += len(text.encode("utf-8"))
        if total >= limit:
            break
    return documents


def test_real_manifest_integrity_and_approved_counts():
    verification = verify_compact_manifest(MANIFEST)
    assert verification["ok"] is True
    manifest = load_compact_manifest(MANIFEST)
    for split, count in CANONICAL_COUNTS.items():
        assert manifest["counts"][split] == count
        assert manifest["splits"][split]["sha256"] == CANONICAL_SPLIT_SHA256[split]
    assert manifest["tokenizer"] == {"train_split_only": True, "vocab_size": 32768}


def test_real_corpus_production_tokenizer_build_fails_closed_without_execution_authorization(tmp_path):
    out = tmp_path / "tokenizer.json"
    with pytest.raises(ValueError) as error:
        build_tokenizer(
            MANIFEST,
            str(out),
            vocab_size=32768,
            source_registry=REGISTRY,
            authorization_status=AUTHORIZATION,
            max_train_bytes=100_000,
        )
    message = str(error.value)
    assert message.startswith("tokenizer_execution_authorization_blocked:")
    assert "operation_not_in_global_execution_scope:tokenizer" in message
    for blocked_source in (
        "go-official-docs-examples",
        "mitre-attack-stix-data",
        "python-docs-examples",
        "rust-book-official",
    ):
        assert f"{blocked_source}:missing_explicit_permission:tokenizer_execution_authorized" in message
    assert not out.exists()


def test_isolated_fixture_corpus_builds_train_only_tokenizer(tmp_path):
    source = tmp_path / "fixture.jsonl"
    with source.open("w", encoding="utf-8") as handle:
        for index in range(60):
            handle.write(json.dumps({
                "id": f"fixture-doc-{index}",
                "text": (
                    f"Fixture document {index}: syntax security reasoning verification "
                    f"sample number {index} with repeated isolated content."
                ),
                "source": "cisa-kev",
                "license": "apache-2.0",
                "provenance": "isolated-fixture-provenance",
                "authorization": "owner-decision:fixture-approval-2026",
            }) + "\n")
    corpus_dir = tmp_path / "fixture-corpus"
    ingested = ingest_jsonl_compact(str(source), str(corpus_dir), dataset_name="tokenizer-fixture")
    assert ingested["counts"]["train"] >= 1
    assert ingested["counts"]["validation"] >= 1
    out = tmp_path / "tokenizer.json"
    sidecar = build_tokenizer(
        ingested["manifest_path"], str(out), vocab_size=256,
        allow_unapproved_test_fixture=True,
    )
    assert sidecar["vocab_size"] == 256
    assert sidecar["trained_on"] == ["train"]
    assert sidecar["train_only"] is True
    assert sidecar["validation_used"] is False
    assert sidecar["test_used"] is False
    assert sidecar["training_documents_used"] == ingested["counts"]["train"]
    assert sidecar["test_fixture_allowance"] is True
    assert sidecar["roundtrip_ok"] is True
    assert verify_tokenizer(str(out))["status"] == "PASS"


def test_real_corpus_incremental_learner_matches_reference():
    limit = 150_000
    documents = _documents_until(limit)
    expected = V2ByteBPETokenizer.train(iter(documents), vocab_size=512, max_tokens=limit)
    merges = learn_merges_incremental(iter(documents), vocab_size=512, max_tokens=limit)
    actual = ByteBPETokenizer(merges)
    assert actual.merges == expected.merges
    assert actual.hash() == expected.hash()
    for sample in ("AxyronAtomic CVE-2026-0001 reasoning 42", "ñ ✓", "日本語 😀", ""):
        assert actual.encode(sample) == expected.encode(sample)
        assert actual.decode(actual.encode(sample)) == sample
