from __future__ import annotations

import json
import shutil
from pathlib import Path

import pytest

from atomic_native.data_contract import (
    CANONICAL_TOKENIZER_VOCAB_SIZE,
    HISTORICAL_APPROVED_MANIFEST,
    HISTORICAL_APPROVED_TOKENIZER_VOCAB_SIZE,
    PRODUCTION_VOCAB_ARTIFACT,
    PRODUCTION_VOCAB_REGISTRY,
)
from atomic_native.phase17_integration import validate_canonical_contract
from atomic_native.production_vocab import validate_production_artifact
from atomic_native.scaling import PRESETS, PRODUCTION_VOCAB_SIZE
from atomic_native.source_authorization import load_status, operation_gate_status

ROOT = Path(__file__).resolve().parents[2]
ARTIFACT = ROOT / PRODUCTION_VOCAB_ARTIFACT
REGISTRY = ROOT / PRODUCTION_VOCAB_REGISTRY
MANIFEST = ROOT / HISTORICAL_APPROVED_MANIFEST
AUTHORIZATION = ROOT / "data/domain/reviews/owner_decisions/source_authorization_status.json"

pytestmark = pytest.mark.skipif(
    not all(path.is_file() for path in (ARTIFACT, REGISTRY, MANIFEST, AUTHORIZATION)),
    reason="production vocabulary artifact or governance records are not present",
)


def _load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def test_production_artifact_and_registry_are_validated():
    result = validate_production_artifact(root=ROOT, require_registry=True)
    assert result["status"] == "PASS", result["blockers"]
    assert result["production_vocab_validated"] is True
    observed = result["observed"]
    assert observed["vocab_size"] == CANONICAL_TOKENIZER_VOCAB_SIZE == 32768
    assert observed["merge_count"] == 32512
    assert observed["tokenizer_hash"] == "262040b6c54b845a3d84ebe352ef8cc760cb8a7954397837e92f32fe24f27e4c"
    assert observed["artifact_sha256"] == "1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40"
    assert observed["manifest_sha256"] == "59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33"
    assert observed["manifest_file_sha256"] == "76b6c21e2955830298349e497661c21bdc074950ebd011341b7045a974a7a9c4"
    assert observed["historical_manifest_vocab_size"] == HISTORICAL_APPROVED_TOKENIZER_VOCAB_SIZE == 8192
    assert observed["train_split_sha256"] == "9fcfdade0f753654027129d0cdfc331af8104f40d0242d7cffc3c96b16f447cc"
    assert result["checks"]["artifact_roundtrip"] is True
    assert result["checks"]["save_load_hash"] is True
    assert result["checks"]["authorization_current"] is True
    assert result["checks"]["training_sources_approved"] is True


def test_historical_manifest_and_registry_traceability_are_preserved():
    manifest = _load(MANIFEST)
    assert manifest["tokenizer"]["vocab_size"] == 8192
    assert manifest["manifest_sha256"] == "59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33"
    registry = _load(REGISTRY)
    assert registry["historical_manifest"]["declared_vocab_size"] == 8192
    assert registry["historical_manifest"]["sha256"] == manifest["manifest_sha256"]
    assert registry["historical_manifest"]["file_sha256"] == "76b6c21e2955830298349e497661c21bdc074950ebd011341b7045a974a7a9c4"
    assert registry["historical_manifest"]["untouched"] is True
    assert registry["artifact"]["vocab_size"] == 32768
    assert registry["provenance"]["manifest_sha256"] == manifest["manifest_sha256"]
    assert registry["provenance"]["training_source_ids"] == ["cisa-kev", "openai-gsm8k"]


def test_canonical_config_points_to_validated_registry_and_presets_use_32768():
    contract = validate_canonical_contract(ROOT)
    assert "canonical_config_hash_mismatch_vs_expected" not in contract["blockers"]
    assert contract["states"]["production_vocab_validated"] is True
    assert contract["production_vocab"]["status"] == "PASS"
    assert contract["key_checks"]["production_vocab_target_32768"] is True
    assert contract["key_checks"]["production_vocab_validated_flag"] is True
    assert PRODUCTION_VOCAB_SIZE == CANONICAL_TOKENIZER_VOCAB_SIZE
    for name in ("small_model", "first_training_moe", "1B", "3B", "7B", "14B", "32B", "70B", "120B", "250B"):
        assert PRESETS[name].config.vocab_size == CANONICAL_TOKENIZER_VOCAB_SIZE


def test_authorization_scope_stays_limited_to_ingestion_and_tokenizer():
    status = load_status(AUTHORIZATION)
    restrictions = status["execution_enablement"]["restrictions"]
    assert restrictions["allowed_operations"] == ["ingestion", "tokenizer"]
    assert restrictions["allowed_sources"] == ["cisa-kev", "openai-gsm8k"]
    assert restrictions["training_execution_authorized"] is False
    assert restrictions["evaluation_execution_authorized"] is False
    assert restrictions["publication_authorized"] is False
    assert restrictions["gpu_acquisition_authorized"] is False
    assert operation_gate_status(AUTHORIZATION, "tokenizer", ["cisa-kev", "openai-gsm8k"])["status"] == "PASS"
    assert operation_gate_status(AUTHORIZATION, "training", ["cisa-kev", "openai-gsm8k"])["status"] == "BLOCKED"


def test_registry_tamper_is_detected(tmp_path):
    registry = _load(REGISTRY)
    registry["artifact"]["sha256"] = "0" * 64
    tampered = tmp_path / "registry.json"
    tampered.write_text(json.dumps(registry), encoding="utf-8")
    result = validate_production_artifact(root=ROOT, registry_path=tampered, require_registry=True)
    assert result["status"] == "FAIL"
    assert "production_registry_artifact_sha256_mismatch" in result["blockers"]
    assert "production_registry_record_hash_mismatch" in result["blockers"]


def test_artifact_tamper_is_detected(tmp_path):
    artifact = tmp_path / ARTIFACT.name
    sidecar = tmp_path / (ARTIFACT.name + ".manifest.json")
    shutil.copy2(ARTIFACT, artifact)
    shutil.copy2(Path(str(ARTIFACT) + ".manifest.json"), sidecar)
    with artifact.open("a", encoding="utf-8") as handle:
        handle.write("\n")
    result = validate_production_artifact(
        root=ROOT,
        artifact_path=artifact,
        sidecar_path=sidecar,
        require_registry=False,
    )
    assert result["status"] == "FAIL"
    assert result["checks"]["artifact_sha256_matches_sidecar"] is False
    assert any(item.startswith("tokenizer_verify:") for item in result["blockers"])


def test_missing_registry_blocks_phase17_validation(tmp_path):
    result = validate_production_artifact(
        root=ROOT,
        registry_path=tmp_path / "missing.json",
        require_registry=True,
    )
    assert result["status"] == "BLOCKED"
    assert "production_registry_missing" in result["blockers"]
