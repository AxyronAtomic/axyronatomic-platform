"""Phase 19: end-to-end verification of portable preparation controls (NO EXECUTION).

All fixtures are isolated temporary directories. No models, corpus, tokenizers,
checkpoints or weights are created; no external service is contacted.
"""
from __future__ import annotations

import copy
import json
from datetime import date
from pathlib import Path

import pytest

from atomic_native.config import sha256_text, stable_json
from atomic_native.corpus import CorpusDocument, build_manifest
from atomic_native.phase13_launch_protocol import (
    GSM8K_TEST_PATH,
    GSM8K_TEST_SHA256,
    evaluate_launch_gates,
)
from atomic_native.phase14_evidence_registry import EvidenceRegistry, make_evidence_record
from atomic_native.phase15_checkpoint_integrity import build_checkpoint_manifest, sha256_file
from atomic_native.phase15_metrics import build_metric_template, validate_metric_record
from atomic_native.phase15_recovery_protocol import plan_recovery
from atomic_native.phase17_integration import EXPECTED_CANONICAL_CONFIG_SHA256, integrated_readiness_assessment
from atomic_native.phase18_execution_contract import (
    EXPECTED_MODEL_IDENTITY,
    build_contract_template,
    contract_fingerprint,
    validate_execution_contract,
)
from atomic_native.phase18_portability import (
    assert_persistent_volume_ready,
    build_portability_report,
    check_persistent_volume,
    classify_storage_kind,
    find_non_portable_absolute_paths,
    resolve_portable_paths,
)
from atomic_native.phase18_preparation import (
    build_phase18_readiness,
    compute_cost_state,
    validate_execution_security_preconditions,
    validate_gsm8k_test_isolation_strict,
    validate_source_hash_and_invalidate,
    validate_split_separation,
    verify_corpus_determinism,
    verify_storage_preconditions,
)

ROOT = Path(__file__).resolve().parents[2]
TODAY = date(2026, 12, 2)


def _env(tmp_path: Path, repo_root: Path = ROOT) -> dict[str, str]:
    return {
        "AXYRON_REPO_ROOT": str(repo_root),
        "AXYRON_PERSISTENT_VOLUME": str(tmp_path / "vol"),
        "AXYRON_ARTIFACT_DIR": str(tmp_path / "art"),
        "AXYRON_TEMP_DIR": str(tmp_path / "tmp"),
    }


def _register(reg: EvidenceRegistry, evidence_type: str, operation: str, payload: dict, scope: str, issued_at: str = "2026-12-02") -> str:
    rec = make_evidence_record(
        evidence_type,
        operation,
        payload,
        scope=scope,
        provenance={"source": "owner", "method": "recorded_decision"},
        issued_at=issued_at,
    )
    reg.register(rec, today=TODAY)
    return rec["evidence_id"]


def _valid_registry_and_contract(tmp_path: Path):
    reg = EvidenceRegistry(ROOT)
    owner = _register(reg, "owner_authorization", "training_execution", {
        "owner_decision_explicit": True,
        "authorization_id": "AUTH-T19",
        "authorized_operation": "training_execution",
        "scope_exact": "scope-training_execution",
        "issued_at": "2026-12-02",
        "revocation_or_validity": "valid",
        "revoked": False,
        "revocable": True,
    }, "scope-training_execution")
    hardware = _register(reg, "hardware_evidence", "gpu_acquisition_use", {
        "measurement_class": "MEASURED",
        "provider": "OnlineGPU",
        "gpu_model_exact": "L40S",
        "vram_available": 48,
        "cuda_version": "12.4",
        "bf16_compatible": True,
        "pytorch_versions": "2.6.0",
        "ram_available": 128,
        "storage_mnt_vol_available": True,
        "preflight_result": "PASS",
        "measurement_date": "2026-12-02",
        "measurement_provenance": "provider_portal",
        "connectivity_status": "OK",
        "instance_reference": "inst-19",
    }, "scope-gpu_acquisition_use")
    budget = _register(reg, "budget_approval", "training_execution", {
        "owner_approved": True,
        "max_budget_authorized": 100.0,
        "currency": "USD",
        "spend_limit": 50.0,
        "real_price_confirmed_by_onlinegpu": True,
        "documented_estimated_cost": 20.0,
        "recurring_charges_unauthorized_absent": True,
    }, "scope-budget")
    contract = build_contract_template(ROOT, env=_env(tmp_path))
    contract.update({
        "corpus_identity": "corpus-x",
        "corpus_hash": "a" * 64,
        "tokenizer_identity": "tok-x",
        "tokenizer_hash": "b" * 64,
        "torch_version": "2.6.0",
        "cuda_version": "12.4",
        "dependency_versions": {"numpy": "1.26.4"},
        "instance": "inst-19",
        "hardware_evidence_id": hardware,
        "budget_evidence_id": budget,
        "owner_authorization_id": "AUTH-T19",
        "owner_authorization_evidence_id": owner,
        "execution_context": {"run_id": "run-19", "corpus_hash": "a" * 64, "tokenizer_hash": "b" * 64},
        "authorized_budget": 100.0,
        "spend_limit": 50.0,
        "onlinegpu_real_price_confirmed": True,
        "onlinegpu_price_per_hour": 10.0,
        "estimated_total_cost": 20.0,
        "execution_date": "2026-12-02",
        "authorized_window": {"not_before": "2026-12-01", "not_after": "2026-12-31"},
        "linked_evidence_ids": [owner, hardware, budget],
    })
    return reg, contract, owner, hardware, budget


def _docs(n: int = 6) -> list[dict[str, str]]:
    return [{
        "id": f"d{i}", "text": f"texto {i} suficiente para manifest", "source": f"src-{i}",
        "license": "CC0-1.0", "provenance": f"prov-{i}", "authorization": f"record:auth-{i}",
    } for i in range(n)]


def _manifest(rows: list[dict[str, str]], seed: int = 7, split=(0.5, 0.25, 0.25)) -> dict:
    docs = [CorpusDocument(id=r["id"], text=r["text"], source=r["source"], license=r["license"], provenance=r["provenance"], authorization=r["authorization"]) for r in rows]
    return build_manifest(docs, seed=seed, split=split)


def _rehash(manifest: dict) -> dict:
    manifest["manifest_sha256"] = sha256_text(stable_json({k: v for k, v in manifest.items() if k != "manifest_sha256"}))
    return manifest


# ---------------------------------------------------------------------------
# Portability: distinct roots, environment precedence, explicit config errors
# ---------------------------------------------------------------------------

def test_portability_from_distinct_roots_and_env_precedence(tmp_path):
    root_a = tmp_path / "root-a"
    root_b = tmp_path / "root-b"
    for r in (root_a, root_b):
        (r / ".git").mkdir(parents=True)
        (r / "configs").mkdir()
        (r / "configs" / "training_axyron_first_real_training_v1.json").write_text("{}", encoding="utf-8")

    p_a = resolve_portable_paths(root_a)
    p_b = resolve_portable_paths(root_b)
    assert p_a.repo_root == str(root_a.resolve())
    assert p_b.repo_root == str(root_b.resolve())
    assert p_a.repo_root != p_b.repo_root

    p_env = resolve_portable_paths(repo_root=root_b, env={"AXYRON_REPO_ROOT": str(root_b)})
    assert p_env.repo_root == str(root_b.resolve())
    p_detect = resolve_portable_paths(env={"AXYRON_REPO_ROOT": str(root_a)})
    assert p_detect.repo_root == str(root_a.resolve())

    report = build_portability_report(root_a, env={**_env(tmp_path, root_a)})
    assert report["execution_allowed"] is False
    assert report["vps_home_dependency_eliminated"] is True
    assert not any(i["path"].startswith("/home/korzadi") for i in report["path_issues"])


def test_invalid_environment_configuration_fails_loudly(tmp_path):
    with pytest.raises(ValueError, match="AXYRON_REPO_ROOT_not_a_directory"):
        resolve_portable_paths(env={"AXYRON_REPO_ROOT": str(tmp_path / "does-not-exist")})
    with pytest.raises(ValueError, match="invalid_empty_env_path:AXYRON_REPO_ROOT"):
        resolve_portable_paths(env={"AXYRON_REPO_ROOT": "   "})
    with pytest.raises(ValueError, match="invalid_empty_env_path:AXYRON_TEMP_DIR"):
        resolve_portable_paths(repo_root=ROOT, env={"AXYRON_TEMP_DIR": ""})
    with pytest.raises(ValueError, match="repo_root_configuration_conflict"):
        resolve_portable_paths(repo_root=ROOT, env={"AXYRON_REPO_ROOT": str(tmp_path)})
    # No silent fallback when run outside a recognisable repository.
    isolated = tmp_path / "not-a-repo"
    isolated.mkdir()
    cwd = Path.cwd()
    try:
        import os
        os.chdir(isolated)
        with pytest.raises(RuntimeError, match="repository_root_not_detected"):
            resolve_portable_paths()
    finally:
        os.chdir(cwd)


# ---------------------------------------------------------------------------
# Storage: unsafe paths, symlinks, non-mounted / full / unverified volumes
# ---------------------------------------------------------------------------

def test_storage_rejects_symlinks_escape_and_unmounted_volume(tmp_path):
    vol = tmp_path / "vol"
    vol.mkdir()
    (tmp_path / "outside").mkdir()

    link = tmp_path / "vol-link"
    link.symlink_to(vol, target_is_directory=True)
    assert check_persistent_volume(link, require_verified=True)["status"] == "BLOCKED"
    assert "persistent_volume_symlink_not_allowed" in check_persistent_volume(link, require_verified=True)["blockers"]

    target_link = tmp_path / "target-link"
    target_link.symlink_to(tmp_path / "outside", target_is_directory=True)
    st = verify_storage_preconditions(target_link, require_persistent=False)
    assert st["ok"] is False and "target_symlink_not_allowed" in st["blockers"]

    outside_target = tmp_path / "outside" / "runs"
    st2 = verify_storage_preconditions(outside_target, require_persistent=True, persistent_volume=vol, require_mount=False)
    assert st2["ok"] is False and "target_not_within_persistent_volume" in st2["blockers"]

    # A normal temp directory is not a mount point: strict guards must fail closed.
    chk = check_persistent_volume(vol, require_verified=True, require_mount=True)
    assert chk["status"] == "BLOCKED" and "persistent_volume_not_mounted" in chk["blockers"]
    with pytest.raises(PermissionError):
        assert_persistent_volume_ready(vol, operation="future_checkpoint_write", require_mount=True)
    # Explicitly non-strict contexts can still report it as accessible.
    ok = check_persistent_volume(vol, require_verified=True, require_mount=False)
    assert ok["status"] == "PASS" and ok["is_mount"] is False

    st3 = verify_storage_preconditions(vol / "runs", require_persistent=True, persistent_volume=vol, require_mount=False)
    assert st3["ok"] is True
    st4 = verify_storage_preconditions(vol / "runs", require_persistent=True, persistent_volume=vol, require_mount=True)
    assert st4["ok"] is False and any("persistent_volume_not_mounted" in b for b in st4["blockers"])

    huge = 10 ** 18
    full = check_persistent_volume(vol, min_free_bytes=huge, require_verified=True, require_mount=False)
    assert full["status"] == "BLOCKED" and "persistent_volume_insufficient_space" in full["blockers"]


def test_storage_classification_uses_component_boundaries(tmp_path):
    env = _env(tmp_path)
    paths = resolve_portable_paths(env=env)
    vol = Path(paths.persistent_volume)
    assert classify_storage_kind(vol / "runs", paths) == "persistent"
    # sibling with a common string prefix must not be treated as the volume
    assert classify_storage_kind(str(vol) + "2" + "/runs", paths) != "persistent"
    assert classify_storage_kind(Path(paths.temp_dir) / "x", paths) == "temporary"
    assert classify_storage_kind(Path(paths.artifact_dir) / "logs" / "x", paths) == "artifact"


def test_non_portable_path_detection_allows_configurable_repo_and_volume(tmp_path):
    env = _env(tmp_path)
    paths = resolve_portable_paths(env=env)
    issues = find_non_portable_absolute_paths(paths.to_dict(), allow_persistent_volume=paths.persistent_volume, repo_root=paths.repo_root)
    assert not any(i["reason"] == "vps_or_user_home_absolute_path" for i in issues)


# ---------------------------------------------------------------------------
# Execution contract: exact identity, full linkage, fingerprints, no auth
# ---------------------------------------------------------------------------

def test_full_valid_contract_is_still_not_execution_authorization(tmp_path):
    reg, contract, owner, hardware, budget = _valid_registry_and_contract(tmp_path)
    result = validate_execution_contract(contract, root=ROOT, registry=reg, today=TODAY)
    assert result["valid"] is True, result["blockers"]
    assert result["status"] == "VALID_FOR_PREPARATION"
    assert result["execution_allowed"] is False
    assert result["authorization_inferred"] is False
    # A valid contract never turns launch gates or readiness into executable state.
    assert evaluate_launch_gates(ROOT)["execution_allowed"] is False
    assert integrated_readiness_assessment(ROOT, EvidenceRegistry(ROOT), today=TODAY)["execution_allowed"] is False


def test_contract_identity_and_canonical_parameter_integration(tmp_path):
    reg, contract, *_ = _valid_registry_and_contract(tmp_path)
    assert contract["model_identity"] == EXPECTED_MODEL_IDENTITY
    assert contract["model_organization"] == "AxyronAtomic"
    assert contract["model_version"] == "AxyronAtomic-v1.0-APEX-AEE"
    assert contract["architecture_parameters"]["vocab_size"] == 8192
    assert contract["parameter_accounting"] == {
        "total_parameters": 108040704,
        "active_parameters_per_token": 70291968,
        "uses_moe": True,
        "moe_layers": 12,
        "n_routed_experts": 4,
        "n_shared_experts": 1,
        "n_activated_experts": 2,
        "total_experts_per_moe_layer": 5,
        "active_experts_per_token": 3,
    }
    assert contract["training_parameters"]["from_scratch_random_init"] is True
    assert contract["context_length"] == 512

    bad = copy.deepcopy(contract)
    bad["model_identity"] = "Some other model"
    r = validate_execution_contract(bad, root=ROOT, registry=reg, today=TODAY)
    assert r["valid"] is False and "model_identity_mismatch" in r["blockers"]

    bad2 = copy.deepcopy(contract)
    bad2["architecture_parameters"]["n_layers"] = 99
    r2 = validate_execution_contract(bad2, root=ROOT, registry=reg, today=TODAY)
    assert r2["valid"] is False and "architecture_parameters_mismatch_vs_canonical" in r2["blockers"]

    bad3 = copy.deepcopy(contract)
    bad3["execution_allowed"] = True
    r3 = validate_execution_contract(bad3, root=ROOT, registry=reg, today=TODAY)
    assert r3["valid"] is False and "contract_must_not_enable_execution" in r3["blockers"]
    assert r3["execution_allowed"] is False


def test_contract_fingerprint_stable_and_sensitive_to_relevant_changes(tmp_path):
    _reg, contract, owner, hardware, budget = _valid_registry_and_contract(tmp_path)
    base = contract_fingerprint(contract)
    reordered = {k: contract[k] for k in reversed(list(contract.keys()))}
    assert contract_fingerprint(reordered) == base
    # non-semantic fields excluded
    with_status = copy.deepcopy(contract)
    with_status["status"] = "SOMETHING_ELSE"
    with_status["fingerprint"] = "ignored"
    assert contract_fingerprint(with_status) == base
    # relevant changes invalidate the fingerprint
    for key, value in (
        ("corpus_hash", "c" * 64),
        ("hardware_evidence_id", "different-hardware"),
        ("budget_evidence_id", "different-budget"),
        ("owner_authorization_evidence_id", "different-owner"),
        ("estimated_total_cost", 21.0),
        ("storage_directories", {**contract["storage_directories"], "temporary": str(tmp_path / "other-tmp")}),
    ):
        changed = copy.deepcopy(contract)
        changed[key] = value
        assert contract_fingerprint(changed) != base, key


def test_contract_rejects_missing_revoked_expired_and_manipulated_evidence(tmp_path):
    reg, contract, owner, hardware, budget = _valid_registry_and_contract(tmp_path)

    missing = copy.deepcopy(contract)
    missing["owner_authorization_evidence_id"] = None
    missing["linked_evidence_ids"] = [hardware, budget]
    r = validate_execution_contract(missing, root=ROOT, registry=reg, today=TODAY)
    assert r["valid"] is False and "missing_owner_authorization_evidence_id" in r["blockers"]

    reg_rev = copy.deepcopy(reg)
    reg_rev.revoke(owner, "owner revoked this authorization", "2026-12-02")
    r2 = validate_execution_contract(contract, root=ROOT, registry=reg_rev, today=TODAY)
    assert r2["valid"] is False
    assert any("evidence_revoked" in b for b in r2["blockers"])

    reg_exp = EvidenceRegistry(ROOT)
    expired_owner = _register(reg_exp, "owner_authorization", "training_execution", {
        "owner_decision_explicit": True,
        "authorization_id": "AUTH-T19",
        "authorized_operation": "training_execution",
        "scope_exact": "scope-training_execution",
        "issued_at": "2026-11-01",
        "revocation_or_validity": "valid",
        "revoked": False,
        "revocable": True,
    }, "scope-training_execution", issued_at="2026-11-01")
    # force explicit expiry without relying on make_evidence_record defaults
    reg_exp.records[expired_owner]["expires_at"] = "2026-11-30"
    reg_exp.blocked_records[expired_owner] = reg_exp.records.pop(expired_owner)
    exp_contract = copy.deepcopy(contract)
    exp_contract["owner_authorization_evidence_id"] = expired_owner
    exp_contract["linked_evidence_ids"] = [expired_owner, hardware, budget]
    r3 = validate_execution_contract(exp_contract, root=ROOT, registry=reg_exp, today=TODAY)
    assert r3["valid"] is False
    assert any("evidence_expired" in b for b in r3["blockers"])

    data = reg.to_dict()
    for rec in data["records"]:
        if rec["evidence_id"] == owner:
            rec["payload"]["scope_exact"] = "tampered"
    tampered = EvidenceRegistry.from_dict(data, root=ROOT)
    r4 = validate_execution_contract(contract, root=ROOT, registry=tampered, today=TODAY)
    assert r4["valid"] is False

    # expired authorized window and past execution date
    stale = copy.deepcopy(contract)
    stale["authorized_window"] = {"not_before": "2026-12-01", "not_after": "2026-12-02"}
    stale["execution_date"] = "2026-12-01"
    r5 = validate_execution_contract(stale, root=ROOT, registry=reg, today=TODAY)
    assert r5["valid"] is False
    assert "execution_date_in_past" in r5["blockers"]


def test_contract_blocks_unknown_budget_price_and_hardware(tmp_path):
    reg, contract, owner, hardware, budget = _valid_registry_and_contract(tmp_path)
    unknown = copy.deepcopy(contract)
    unknown["onlinegpu_real_price_confirmed"] = False
    unknown["onlinegpu_price_per_hour"] = None
    unknown["estimated_total_cost"] = None
    r = validate_execution_contract(unknown, root=ROOT, registry=reg, today=TODAY)
    assert r["valid"] is False
    assert "onlinegpu_real_price_not_confirmed_cost_unknown" in r["blockers"]
    assert "acquisition_blocked_cost_unknown" in r["blockers"]

    no_hw = copy.deepcopy(contract)
    no_hw["hardware_evidence_id"] = None
    no_hw["linked_evidence_ids"] = [owner, budget]
    r2 = validate_execution_contract(no_hw, root=ROOT, registry=reg, today=TODAY)
    assert r2["valid"] is False and "missing_hardware_evidence_id" in r2["blockers"]

    over = copy.deepcopy(contract)
    over["spend_limit"] = 150.0
    over["authorized_budget"] = 150.0
    r3 = validate_execution_contract(over, root=ROOT, registry=reg, today=TODAY)
    assert r3["valid"] is False
    assert "authorized_budget_exceeds_approved_max_budget" in r3["blockers"]


# ---------------------------------------------------------------------------
# Data pipeline: determinism, duplicates, invalidation, GSM8K isolation
# ---------------------------------------------------------------------------

def test_data_pipeline_determinism_duplicates_and_gsm8k_contamination():
    rows = _docs()
    det = verify_corpus_determinism(rows, seed=7, split=(0.5, 0.25, 0.25))
    assert det["ok"] is True and det["execution_allowed"] is False
    manifest = _manifest(rows)
    clean = validate_split_separation(manifest)
    assert clean["ok"] is True, clean["blockers"]
    assert clean["gsm8k_test_excluded"] is True

    duplicated = copy.deepcopy(manifest)
    duplicated["train"].append(copy.deepcopy(duplicated["train"][0]))
    _rehash(duplicated)
    dup = validate_split_separation(duplicated)
    assert dup["ok"] is False and "duplicate_id_within_train" in dup["blockers"]
    assert "duplicate_hash_within_train" in dup["blockers"]

    contaminated = copy.deepcopy(manifest)
    contaminated["train"][0]["path"] = GSM8K_TEST_PATH
    contaminated["train"][0]["sha256"] = GSM8K_TEST_SHA256
    _rehash(contaminated)
    cont = validate_split_separation(contaminated)
    assert cont["ok"] is False
    assert "gsm8k_test_contamination_train" in cont["blockers"]
    assert cont["gsm8k_test_excluded"] is False


def test_gsm8k_test_isolation_verifies_real_snapshot():
    iso = validate_gsm8k_test_isolation_strict()
    assert iso["ok"] is True, iso["blockers"]
    assert iso["test_file_present"] is True
    assert iso["actual_sha256"] == GSM8K_TEST_SHA256
    assert iso["records"] == 1319
    assert "training" in iso["forbidden_uses"] and "tokenizer" in iso["forbidden_uses"]
    assert iso["execution_allowed"] is False
    # A wrong root must fail closed, never fall back to a different path.
    missing = validate_gsm8k_test_isolation_strict(Path("/tmp/does-not-exist-phase19"))
    assert missing["ok"] is False and "gsm8k_test_file_missing" in missing["blockers"]


def test_source_hash_and_revision_change_invalidates_evidence():
    same = validate_source_hash_and_invalidate({"id": "e"}, current_hash="a" * 64, expected_hash="a" * 64, current_revision="rev-1", expected_revision="rev-1")
    assert same["ok"] is True and same["derived_evidence_invalidated"] is False
    changed_hash = validate_source_hash_and_invalidate({"id": "e"}, current_hash="b" * 64, expected_hash="a" * 64)
    assert changed_hash["ok"] is False and changed_hash["derived_evidence_invalidated"] is True
    changed_rev = validate_source_hash_and_invalidate({"id": "e"}, current_hash="a" * 64, expected_hash="a" * 64, current_revision="rev-2", expected_revision="rev-1")
    assert changed_rev["ok"] is False
    assert "source_revision_changed_evidence_invalidated" in changed_rev["blockers"]
    missing_rev = validate_source_hash_and_invalidate({"id": "e"}, current_hash="a" * 64, expected_hash="a" * 64, current_revision="rev-1")
    assert "source_revision_missing" in missing_rev["blockers"]


# ---------------------------------------------------------------------------
# Recovery, storage and observability compatibility (F15/F16/F18)
# ---------------------------------------------------------------------------

def test_recovery_requires_real_files_and_never_restores(tmp_path):
    base = tmp_path / "runs"
    base.mkdir()
    good = base / "model.bin"
    good.write_bytes(b"real checkpoint payload")
    manifest = build_checkpoint_manifest(
        "c19", "configs/training_axyron_first_real_training_v1.json", EXPECTED_CANONICAL_CONFIG_SHA256, 10,
        [{"path": "model.bin", "sha256": sha256_file(good), "size_bytes": good.stat().st_size, "role": "model", "atomic_write": True}],
        execution_context={"run_id": "r19", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"},
    )
    manifest_only = plan_recovery("unexpected_termination", [manifest], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=False)
    assert manifest_only["selected_checkpoint"] is None
    assert "real_file_verification_required" in manifest_only["blockers"]
    assert manifest_only["execution_allowed"] is False

    ok = plan_recovery("unexpected_termination", [manifest], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=True, compatibility_context={"run_id": "r19", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert ok["selected_checkpoint"]["checkpoint_id"] == "c19"
    assert ok["status"] == "READY_FOR_FUTURE_RECOVERY_IF_AUTHORIZED"
    assert ok["execution_allowed"] is False  # planning only, no restoration

    good.write_bytes(b"x")
    corrupt = plan_recovery("file_corruption", [manifest], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=True)
    assert corrupt["selected_checkpoint"] is None

    unsafe = build_checkpoint_manifest(
        "c19-unsafe", "configs/training_axyron_first_real_training_v1.json", EXPECTED_CANONICAL_CONFIG_SHA256, 11,
        [{"path": "../../etc/passwd", "sha256": "a" * 64, "size_bytes": 1, "role": "model", "atomic_write": True}],
        execution_context={"run_id": "r19"},
    )
    unsafe_plan = plan_recovery("unexpected_termination", [unsafe], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=True)
    assert unsafe_plan["selected_checkpoint"] is None


def test_observability_never_presents_simulation_or_estimate_as_measured():
    template = build_metric_template()
    assert validate_metric_record(template)["valid"] is True
    assert set(template["measurement_classes"].values()) == {"UNKNOWN"}

    simulated = build_metric_template()
    simulated["values"]["train_loss"] = 2.5
    simulated["measurement_classes"]["train_loss"] = "SIMULATED"
    assert validate_metric_record(simulated)["valid"] is True
    assert simulated["measurement_classes"]["train_loss"] != "MEASURED"

    fake_measured = build_metric_template()
    fake_measured["values"]["train_loss"] = 2.5
    fake_measured["measurement_classes"]["train_loss"] = "MEASURED"
    fake_measured["provenance"] = {"fabricated": False, "source": "not_collected", "verified": False}
    v = validate_metric_record(fake_measured)
    assert v["valid"] is False
    assert any("measured_without_verifiable_provenance" in b for b in v["blockers"])

    unknown_cost = compute_cost_state(onlinegpu_real_price_confirmed=False, authorized_budget=100.0)
    assert unknown_cost["measurement_class"] == "UNKNOWN"
    assert unknown_cost["acquisition_allowed"] is False
    assert unknown_cost["execution_allowed"] is False
    assert "onlinegpu_real_price_not_confirmed" in unknown_cost["blockers"]


# ---------------------------------------------------------------------------
# No path can execute training without every gate
# ---------------------------------------------------------------------------

def test_no_path_enables_training_execution(tmp_path):
    reg, contract, *_ = _valid_registry_and_contract(tmp_path)
    assert validate_execution_contract(contract, root=ROOT, registry=reg, today=TODAY)["execution_allowed"] is False
    assert evaluate_launch_gates(ROOT)["execution_allowed"] is False
    assert integrated_readiness_assessment(ROOT, EvidenceRegistry(ROOT), today=TODAY)["execution_allowed"] is False
    readiness = build_phase18_readiness(ROOT)
    assert readiness["execution_allowed"] is False
    assert readiness["training_completed_percent"] == 0
    sec = validate_execution_security_preconditions(
        contract_valid=True, authorizations_valid=True, not_revoked=True,
        hashes_compatible=True, contexts_compatible=True, active_run_lock=False,
    )
    assert sec["allow_transition_to_execution_boundary"] is False
    assert sec["execution_allowed"] is False
    assert sec["default_deny"] is True
