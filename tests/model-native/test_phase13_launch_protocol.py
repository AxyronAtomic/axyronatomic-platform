from __future__ import annotations

import hashlib
import json
from datetime import date
from pathlib import Path

from atomic_native.phase13_launch_protocol import (
    GSM8K_TEST_PATH,
    GSM8K_TEST_RECORDS,
    GSM8K_TEST_SHA256,
    MIN_TRAINING_DATE,
    authorization_matrix,
    check_gsm8k_test_isolation,
    evaluate_launch_gates,
    validate_operation_authorization,
)

ROOT = Path(__file__).resolve().parents[2]
CFG = ROOT / "configs/training_axyron_first_real_training_v1.json"


def test_default_gates_blocked_and_execution_disallowed():
    report = evaluate_launch_gates(ROOT)
    assert report["execution_allowed"] is False
    assert report["all_gates_pass"] is False
    assert len(report["ordered_gates"]) == 13
    # fail-closed defaults
    for g in report["ordered_gates"]:
        if g["id"] == "start_first_real_training":
            assert g["status"] == "BLOCKED"
        else:
            assert g["status"] in ("BLOCKED", "PASS")
    assert report["gates"]["start_first_real_training"]["status"] == "BLOCKED"
    assert report["prohibitions"]["training_executed"] is False and report["prohibitions"]["weights_generated"] is False
    assert report["prohibitions"]["gpu_rented"] is False and report["prohibitions"]["credits_spent"] is False


def test_date_budget_hardware_hash_rejections():
    # before 2026-12-01
    r = evaluate_launch_gates(ROOT, context={"today": date(2026, 11, 30), "target_launch_date": "2026-11-30"})
    assert r["gates"]["date_verification"]["status"] == "BLOCKED"
    assert "date_before_2026_12_01_or_unverified" in r["gates"]["date_verification"]["blockers"]
    # budget missing
    r = evaluate_launch_gates(ROOT, context={"budget": {"approved": False}})
    assert r["gates"]["budget_approved"]["status"] == "BLOCKED"
    # hardware simulated/not verified
    r = evaluate_launch_gates(ROOT, context={"hardware_verification": {"provider": "onlinegpu", "verified": True, "is_simulated": True}})
    assert r["gates"]["hardware_onlinegpu_verified"]["status"] == "BLOCKED"
    # real preflight missing
    r = evaluate_launch_gates(ROOT, context={"preflight": {"real_measurement": False, "is_simulated": True}})
    assert r["gates"]["real_preflight"]["status"] == "BLOCKED"
    # snapshots/hashes gate should pass with current repo evidence
    r = evaluate_launch_gates(ROOT)
    assert r["gates"]["source_snapshots_hashes"]["status"] == "PASS"
    assert hashlib.sha256((ROOT / "data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl").read_bytes()).hexdigest() == GSM8K_TEST_SHA256


def test_authorization_required_no_inheritance_revocation_and_partial_rejected():
    # missing/partial
    assert validate_operation_authorization(None, "training")["valid"] is False
    partial = {"operation": "training", "granted": True, "reference": "ref-12345678", "date": "2026-12-01", "scope": "train", "revocable_before_start": True}
    assert validate_operation_authorization(partial, "training")["valid"] is False  # revoked flag missing defaults not to auto-pass? treated as not revoked but must be explicit dict; still valid except maybe ok - ensure explicit fields
    # no inheritance
    inherited = {"operation": "corpus", "granted": True, "reference": "ref-corpus-1", "date": "2026-12-01", "scope": "corpus", "revoked": False, "revocable_before_start": True, "inherited_from": "incorporation"}
    v = validate_operation_authorization(inherited, "corpus")
    assert v["valid"] is False and "authorization_inheritance_forbidden" in v["blockers"]
    # revocation
    revoked = {"operation": "tokenizer", "granted": True, "reference": "ref-tokenizer-1", "date": "2026-12-01", "scope": "tokenizer", "revoked": True, "revocable_before_start": True}
    v = validate_operation_authorization(revoked, "tokenizer")
    assert v["valid"] is False and "authorization_revoked" in v["blockers"]
    r = evaluate_launch_gates(ROOT, authorizations={"acquisition": revoked})
    assert "revocation_detected" in [e["action"] for e in r["audit"]]
    # partial authorizations do not pass execution gates
    r = evaluate_launch_gates(ROOT, authorizations={"acquisition": {"operation": "acquisition", "granted": True, "reference": "ref-acq-0001", "date": "2026-12-01", "scope": "acq", "revoked": False, "revocable_before_start": True}})
    assert r["gates"]["independent_acquisition_incorporation_authorization"]["status"] == "BLOCKED"
    assert r["execution_allowed"] is False


def test_gsm8k_test_isolation_rejects_any_forbidden_use():
    ok = check_gsm8k_test_isolation({})
    assert ok["isolated"] is True and ok["test_records"] == GSM8K_TEST_RECORDS and GSM8K_TEST_PATH in ok["test_path"]
    bad = check_gsm8k_test_isolation({"training_paths": [GSM8K_TEST_PATH]})
    assert bad["isolated"] is False
    bad2 = check_gsm8k_test_isolation({"tokenizer": [GSM8K_TEST_SHA256]})
    assert bad2["isolated"] is False
    bad3 = check_gsm8k_test_isolation({"gsm8k_test_permissions": {"tokenizer_allowed": True, "vocab_selection_allowed": False}})
    assert bad3["isolated"] is False
    bad4 = check_gsm8k_test_isolation({"checkpoint_selection_paths": ["data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl"]})
    assert bad4["isolated"] is False
    r = evaluate_launch_gates(ROOT, context={"isolation_inputs": {"hyperparameters_paths": [GSM8K_TEST_PATH]}})
    assert r["gates"]["splits_provenance_validation"]["status"] == "BLOCKED"
    assert "gsm8k_test_isolation_violation" in r["gates"]["splits_provenance_validation"]["blockers"]


def test_canonical_config_intact_matrix_and_no_execution():
    before = hashlib.sha256(CFG.read_bytes()).hexdigest()
    r = evaluate_launch_gates(ROOT)
    assert hashlib.sha256(CFG.read_bytes()).hexdigest() == before
    assert r["gates"]["canonical_config_validation"]["status"] == "PASS"
    m = authorization_matrix()
    assert m["execution_allowed_default"] is False
    assert m["operations"]["training"]["status_default"] == "BLOCKED"
    assert m["operations"]["publication"]["destination"] == "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE"
    assert m["principles"]["no_inheritance_between_operations"] is True
    assert r["gates"]["start_first_real_training"]["status"] == "BLOCKED"
    assert "training_start_not_authorized_and_not_executed" in r["gates"]["start_first_real_training"]["blockers"]
