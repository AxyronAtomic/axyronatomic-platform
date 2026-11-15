from __future__ import annotations

import json
from pathlib import Path

import pytest

from atomic_native.source_authorization import (
    STATUS_FORMAT,
    assert_incorporation_allowed,
    incorporation_gate_status,
    operation_gate_status,
    report,
    set_state,
    source_blockers,
)


def _base_status(path: Path, source_id: str = 'cisa-kev', **overrides):
    entry = {
        'source_id': source_id,
        'domain': 'cybersecurity_defensive',
        'investigation_completed': True,
        'legal_review_completed': False,
        'technical_review_completed': False,
        'owner_authorization': False,
        'snapshot_verified': False,
        'incorporation_authorized': False,
        'hard_block': False,
        'block_reason': None,
        'owner_decision': 'PENDING',
        'owner_authorization_reference': None,
        'notes': 'pending',
    }
    entry.update(overrides)
    data = {'format': STATUS_FORMAT, 'execution_allowed': True, 'sources': {source_id: entry}}
    path.write_text(json.dumps(data), encoding='utf-8')
    return path


def test_missing_states_block_incorporation(tmp_path):
    p = _base_status(tmp_path / 'auth.json')
    r = report(p)
    info = r['sources']['cisa-kev']
    assert info['allows_incorporation'] is False
    assert 'missing_state:legal_review_completed' in info['blockers']
    assert 'missing_state:owner_authorization' in info['blockers']
    assert r['all_sources_blocked'] is True


def test_hard_blocked_gated_source_cannot_be_authorized(tmp_path):
    p = _base_status(tmp_path / 'auth.json', source_id='pysecpatch-72k', domain='cybersecurity_defensive',
                     investigation_completed=True, legal_review_completed=True, technical_review_completed=True,
                     owner_authorization=True, snapshot_verified=True, incorporation_authorized=True,
                     hard_block=True, block_reason='GATED_TERMS_OWNER_ACCEPTANCE_REQUIRED',
                     owner_decision='APPROVED', owner_authorization_reference='record:owner-approval-12345678')
    info = report(p)['sources']['pysecpatch-72k']
    assert info['allows_incorporation'] is False
    assert any(b.startswith('hard_blocked:') for b in info['blockers'])


def test_upstream_rights_unresolved_source_blocked(tmp_path):
    p = _base_status(tmp_path / 'auth.json', source_id='code-security-vulnerability-dataset',
                     investigation_completed=True, legal_review_completed=True, technical_review_completed=True,
                     owner_authorization=True, snapshot_verified=True, incorporation_authorized=True,
                     hard_block=True, block_reason='UPSTREAM_RIGHTS_UNRESOLVED',
                     owner_decision='APPROVED', owner_authorization_reference='record:owner-approval-12345678')
    info = report(p)['sources']['code-security-vulnerability-dataset']
    assert info['allows_incorporation'] is False
    assert 'hard_blocked:UPSTREAM_RIGHTS_UNRESOLVED' in info['blockers']


def test_owner_authorization_requires_reference_and_approved_decision(tmp_path):
    p = _base_status(tmp_path / 'auth.json', legal_review_completed=True, technical_review_completed=True,
                     owner_authorization=True, snapshot_verified=True, incorporation_authorized=True,
                     owner_decision='PENDING', owner_authorization_reference='short')
    blockers = source_blockers(json.loads(p.read_text())['sources']['cisa-kev'])
    assert 'owner_authorization_reference_missing_or_invalid' in blockers
    assert 'owner_decision_not_approved' in blockers


def test_fully_authorized_non_blocked_source_passes(tmp_path):
    p = _base_status(tmp_path / 'auth.json', legal_review_completed=True, technical_review_completed=True,
                     owner_authorization=True, snapshot_verified=True, incorporation_authorized=True,
                     owner_decision='APPROVED', owner_authorization_reference='record:owner-approval-cisa-2026')
    check = assert_incorporation_allowed(p, ['cisa-kev'])
    assert check['allowed'] is True
    assert check['failures'] == {}
    gate = incorporation_gate_status(p, ['cisa-kev'])
    assert gate['status'] == 'PASS'


def test_set_state_enforces_known_hard_block(tmp_path):
    p = _base_status(tmp_path / 'auth.json', source_id='pysecpatch-72k')
    # try to mark as authorized; module must keep blocked
    out = set_state(p, 'pysecpatch-72k', {
        'investigation_completed': True, 'legal_review_completed': True, 'technical_review_completed': True,
        'owner_authorization': True, 'snapshot_verified': True, 'incorporation_authorized': True,
        'owner_decision': 'APPROVED', 'owner_authorization_reference': 'record:owner-approval-12345678'
    }, actor='test')
    assert out['allows_incorporation'] is False
    saved = json.loads(p.read_text())['sources']['pysecpatch-72k']
    assert saved['hard_block'] is True
    assert saved['incorporation_authorized'] is False



def test_ingestion_gate_requires_separate_explicit_permission(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
    )
    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert gate["allowed"] is False
    assert "missing_explicit_permission:ingestion_execution_authorized" in gate["failures"]["cisa-kev"]


def test_ingestion_gate_requires_independent_reference(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        ingestion_execution_authorized=True,
        ingestion_execution_authorization_reference=None,
    )
    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert "missing_authorization_reference:ingestion_execution_authorization_reference" in gate["failures"]["cisa-kev"]


def test_ingestion_gate_accepts_only_explicit_separate_grant(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        ingestion_execution_authorized=True,
        ingestion_execution_authorization_reference="record:ingestion-grant-cisa-2026",
    )
    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "PASS"
    assert gate["allowed"] is True


def test_revoked_source_blocks_incorporation_even_when_all_approval_states_are_true(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        revoked=True,
        revocation_reference="record:revocation-cisa-2026",
    )
    entry = json.loads(p.read_text())["sources"]["cisa-kev"]
    assert "source_authorization_revoked" in source_blockers(entry)


def test_nested_revocation_status_blocks_operation_gate(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        ingestion_execution_authorized=True,
        ingestion_execution_authorization_reference="record:ingestion-grant-cisa-2026",
        revocation={"status": "SUSPENDED", "reference": "record:suspension-cisa-2026"},
    )
    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert "source_authorization_revoked" in gate["failures"]["cisa-kev"]


def test_unknown_or_non_revoked_source_remains_subject_to_existing_gates(tmp_path):
    p = _base_status(tmp_path / "auth.json", revocation_status="ACTIVE")
    entry = json.loads(p.read_text())["sources"]["cisa-kev"]
    assert "source_authorization_revoked" not in source_blockers(entry)


def test_revocation_status_is_case_insensitive_and_fail_closed(tmp_path):
    p = _base_status(tmp_path / "auth.json", revocation_status="withdrawn")
    entry = json.loads(p.read_text())["sources"]["cisa-kev"]
    assert "source_authorization_revoked" in source_blockers(entry)


def test_global_execution_shutdown_overrides_per_source_grant(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        tokenizer_execution_authorized=True,
        tokenizer_execution_authorization_reference="record:tokenizer-grant-cisa-2026",
    )
    payload = json.loads(p.read_text(encoding="utf-8"))
    payload["execution_allowed"] = False
    p.write_text(json.dumps(payload), encoding="utf-8")

    gate = operation_gate_status(p, "tokenizer", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert gate["allowed"] is False
    assert "global_execution_disabled" in gate["failures"]["__global__"]


def test_missing_global_execution_permission_fails_closed(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        ingestion_execution_authorized=True,
        ingestion_execution_authorization_reference="record:ingestion-grant-cisa-2026",
    )
    payload = json.loads(p.read_text(encoding="utf-8"))
    payload.pop("execution_allowed")
    p.write_text(json.dumps(payload), encoding="utf-8")

    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert gate["allowed"] is False
    assert gate["failures"]["__global__"] == [
        "global_execution_permission_missing_or_invalid"
    ]


def test_global_execution_scope_rejects_operation_outside_allowlist(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        tokenizer_execution_authorized=True,
        tokenizer_execution_authorization_reference="record:tokenizer-grant-cisa-2026",
    )
    payload = json.loads(p.read_text(encoding="utf-8"))
    payload["execution_enablement"] = {
        "restrictions": {"allowed_operations": ["ingestion"], "allowed_sources": ["cisa-kev"]}
    }
    p.write_text(json.dumps(payload), encoding="utf-8")

    gate = operation_gate_status(p, "tokenizer", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert "operation_not_in_global_execution_scope:tokenizer" in gate["failures"]["__global__"]


def test_global_execution_scope_rejects_source_outside_allowlist(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        ingestion_execution_authorized=True,
        ingestion_execution_authorization_reference="record:ingestion-grant-cisa-2026",
    )
    payload = json.loads(p.read_text(encoding="utf-8"))
    payload["execution_enablement"] = {
        "restrictions": {"allowed_operations": ["ingestion"], "allowed_sources": ["openai-gsm8k"]}
    }
    p.write_text(json.dumps(payload), encoding="utf-8")

    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "BLOCKED"
    assert "source_not_in_global_execution_scope" in gate["failures"]["cisa-kev"]


def test_global_execution_scope_accepts_declared_operation_and_source(tmp_path):
    p = _base_status(
        tmp_path / "auth.json",
        legal_review_completed=True,
        technical_review_completed=True,
        owner_authorization=True,
        snapshot_verified=True,
        incorporation_authorized=True,
        owner_decision="APPROVED",
        owner_authorization_reference="record:owner-approval-cisa-2026",
        ingestion_execution_authorized=True,
        ingestion_execution_authorization_reference="record:ingestion-grant-cisa-2026",
    )
    payload = json.loads(p.read_text(encoding="utf-8"))
    payload["execution_enablement"] = {
        "restrictions": {"allowed_operations": ["ingestion"], "allowed_sources": ["cisa-kev"]}
    }
    p.write_text(json.dumps(payload), encoding="utf-8")

    gate = operation_gate_status(p, "ingestion", ["cisa-kev"])
    assert gate["status"] == "PASS"
    assert gate["allowed"] is True
