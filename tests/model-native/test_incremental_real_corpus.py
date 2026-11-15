import json
import os
import sys

import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))
sys.path.insert(0, os.path.join(ROOT, "tests", "fixtures"))

from atomic_native.compact_manifest import iter_compact_split, load_compact_manifest, verify_compact_manifest
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.tokenizer_cli import build_tokenizer, verify_tokenizer
from atomic_native.tokenizer_v43_incremental import learn_merges_incremental
from tokenizer_v2_reference import ByteBPETokenizer as V2ByteBPETokenizer

MANIFEST = os.path.join(ROOT, "data", "domain", "approved", "manifest", "manifest.json")
REGISTRY = os.path.join(ROOT, "data", "domain", "sources.registry.json")
AUTHORIZATION = os.path.join(
    ROOT, "data", "domain", "reviews", "owner_decisions", "source_authorization_status.json"
)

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
    assert manifest["counts"]["train"] == 7386
    assert manifest["counts"]["validation"] == 949
    assert manifest["counts"]["test"] == 917
    assert manifest["splits"]["train"]["sha256"] == (
        "9fcfdade0f753654027129d0cdfc331af8104f40d0242d7cffc3c96b16f447cc"
    )


def test_real_corpus_train_only_production_build(tmp_path):
    out = tmp_path / "tokenizer.json"
    sidecar = build_tokenizer(
        MANIFEST,
        str(out),
        vocab_size=300,
        source_registry=REGISTRY,
        authorization_status=AUTHORIZATION,
        max_train_bytes=100_000,
    )
    assert sidecar["vocab_size"] == 300
    assert sidecar["trained_on"] == ["train"]
    assert sidecar["train_only"] is True
    assert sidecar["validation_used"] is False
    assert sidecar["test_used"] is False
    assert sidecar["training_documents_used"] == 7386
    assert sidecar["train_document_count"] == 7386
    assert sidecar["validation_document_count"] == 949
    assert sidecar["test_document_count"] == 917
    assert sidecar["source_registry_gate_status"] == "PASS"
    assert sidecar["training_source_ids"] == ["cisa-kev", "openai-gsm8k"]
    assert sidecar["training_document_gate"]["status"] == "PASS"
    assert sidecar["roundtrip_ok"] is True
    verified = verify_tokenizer(str(out))
    assert verified["status"] == "PASS", verified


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
