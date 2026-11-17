from __future__ import annotations

import json
from copy import deepcopy
from pathlib import Path

import pytest

from atomic_native.incorporation_transition import apply_batch, precheck_transition

ROOT = Path(__file__).resolve().parents[2]
STATUS = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
AUDIT = ROOT / 'data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json'
RESULT = ROOT / 'data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_RESULT.json'
CISA_REQ = ROOT / 'data/domain/reviews/owner_decisions/phase9/cisa-kev.grant_request.json'
CISA_VAL = ROOT / 'data/domain/reviews/owner_decisions/phase9/cisa-kev.grant_validation.json'
GSM_REQ = ROOT / 'data/domain/reviews/owner_decisions/phase9/openai-gsm8k.grant_request.json'
GSM_VAL = ROOT / 'data/domain/reviews/owner_decisions/phase9/openai-gsm8k.grant_validation.json'


def _write_json(p: Path, obj):
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def _base_status():
    return {
        "format": "axyron-source-authorization-status-v1",
        "generated_at": "2026-11-13",
        "sources": {
            "cisa-kev": {
                "source_id": "cisa-kev", "domain": "cybersecurity_defensive",
                "investigation_completed": True, "legal_review_completed": True, "technical_review_completed": True,
                "owner_authorization": True, "snapshot_verified": True, "incorporation_authorized": False,
                "hard_block": False, "owner_decision": "APPROVED",
                "owner_authorization_reference": "owner-decision:phase6:2026-11-13:cisa-kev:APPROVE",
                "notes": "validated grant pending audited transition"
            },
            "openai-gsm8k": {
                "source_id": "openai-gsm8k", "domain": "reasoning",
                "investigation_completed": True, "legal_review_completed": True, "technical_review_completed": True,
                "owner_authorization": True, "snapshot_verified": True, "incorporation_authorized": False,
                "hard_block": False, "owner_decision": "APPROVED",
                "owner_authorization_reference": "owner-decision:phase6:2026-11-13:openai-gsm8k:APPROVE",
                "notes": "validated grant pending audited transition"
            },
            "python-docs-examples": {
                "source_id": "python-docs-examples", "domain": "software_engineering",
                "investigation_completed": True, "legal_review_completed": False, "technical_review_completed": False,
                "owner_authorization": False, "snapshot_verified": False, "incorporation_authorized": False,
                "hard_block": False, "owner_decision": "DEFERRED", "notes": "defer"
            },
            "rust-book-official": {
                "source_id": "rust-book-official", "domain": "software_engineering",
                "investigation_completed": True, "legal_review_completed": False, "technical_review_completed": False,
                "owner_authorization": False, "snapshot_verified": False, "incorporation_authorized": False,
                "hard_block": False, "notes": "no auth"
            },
        }
    }


def test_phase10_applied_transitions_and_audit_real_state():
    status = json.loads(STATUS.read_text())
    assert status['sources']['cisa-kev']['incorporation_authorized'] is True
    assert status['sources']['openai-gsm8k']['incorporation_authorized'] is True
    assert status['sources']['cisa-kev']['incorporation_transition']['status'] == 'APPLIED'
    assert status['sources']['openai-gsm8k']['incorporation_transition']['status'] == 'APPLIED'
    for sid in ['python-docs-examples', 'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data']:
        assert status['sources'][sid]['incorporation_authorized'] is True
        assert status['sources'][sid]['owner_decision'] == 'APPROVED'
    assert status['sources']['python-docs-examples'].get('incorporation_transition') is None
    for sid in ['github-codeql-query-source', 'cyberset-code-filtered', 'code-security-vulnerability-dataset', 'pysecpatch-72k']:
        assert status['sources'][sid]['incorporation_authorized'] is False
    assert status['sources']['python-docs-examples']['owner_decision'] == 'APPROVED'

    audit = json.loads(AUDIT.read_text())
    assert len(audit['events']) == 2
    ev = {e['source_id']: e for e in audit['events']}
    for sid, ref in [('cisa-kev', 'owner-conversation-2026-11-13-fase9-cisa-kev-grant'), ('openai-gsm8k', 'owner-conversation-2026-11-13-fase9-openai-gsm8k-grant')]:
        e = ev[sid]
        assert e['status'] == 'APPLIED' and e['decision'] == 'GRANT' and e['reference'] == ref
        assert e['before_state']['incorporation_authorized'] is False and e['after_state']['incorporation_authorized'] is True
        assert e['execution_allowed'] is False and e['state_changed'] is True
        assert e['validation_evidence']['grant_eligible'] is True and e['validation_evidence']['blockers'] == []
    result = json.loads(RESULT.read_text())
    assert result['applied'] is True and result['partial_changes'] is False
    assert set(result['report']['sources_allowed_for_incorporation']) == {'cisa-kev', 'openai-gsm8k'}


def test_precheck_rejects_invalid_modified_and_unauthorized(tmp_path):
    status_path = tmp_path / 'status.json'; _write_json(status_path, _base_status())
    audit_path = tmp_path / 'audit.json'

    # modified hash
    req = json.loads(CISA_REQ.read_text()); req['scope_confirmation']['files'][0]['sha256'] = '0'*64
    rp = tmp_path / 'bad_req.json'; _write_json(rp, req)
    pre = precheck_transition(request_path=rp, validation_path=CISA_VAL, status_path=status_path, audit_log_path=audit_path, root=ROOT)
    assert pre['eligible'] is False and any('hash_mismatch' in b or 'request_validation' in b for b in pre['blockers'])

    # validation not eligible
    val = json.loads(CISA_VAL.read_text()); val['grant_eligible'] = False
    vp = tmp_path / 'bad_val.json'; _write_json(vp, val)
    pre = precheck_transition(request_path=CISA_REQ, validation_path=vp, status_path=status_path, audit_log_path=audit_path, root=ROOT)
    assert pre['eligible'] is False and 'validation_not_grant_eligible' in pre['blockers']

    # unauthorized source association
    req = json.loads(CISA_REQ.read_text()); req['source_id'] = 'python-docs-examples'
    rp = tmp_path / 'other.json'; _write_json(rp, req)
    pre = precheck_transition(request_path=rp, validation_path=CISA_VAL, status_path=status_path, audit_log_path=audit_path, root=ROOT)
    assert pre['eligible'] is False


def test_apply_batch_no_partial_changes_and_duplicates_safe(tmp_path):
    status_path = tmp_path / 'status.json'; _write_json(status_path, _base_status())
    audit_path = tmp_path / 'audit.json'
    bad_req = json.loads(GSM_REQ.read_text()); bad_req['scope_confirmation']['snapshot']['revision'] = 'tampered'
    bad_rp = tmp_path / 'bad_gsm.json'; _write_json(bad_rp, bad_req)
    transitions = [
        {'request_path': str(CISA_REQ), 'validation_path': str(CISA_VAL)},
        {'request_path': str(bad_rp), 'validation_path': str(GSM_VAL)},
    ]
    out = apply_batch(transitions=transitions, status_path=status_path, audit_log_path=audit_path, root=ROOT)
    assert out['applied'] is False and out['partial_changes'] is False
    st = json.loads(status_path.read_text())
    assert st['sources']['cisa-kev']['incorporation_authorized'] is False
    assert st['sources']['openai-gsm8k']['incorporation_authorized'] is False
    assert st['sources']['python-docs-examples']['incorporation_authorized'] is False

    # valid batch applies both atomically
    status_path2 = tmp_path / 'status2.json'; _write_json(status_path2, _base_status())
    audit_path2 = tmp_path / 'audit2.json'
    good = [
        {'request_path': str(CISA_REQ), 'validation_path': str(CISA_VAL)},
        {'request_path': str(GSM_REQ), 'validation_path': str(GSM_VAL)},
    ]
    out = apply_batch(transitions=good, status_path=status_path2, audit_log_path=audit_path2, root=ROOT)
    assert out['applied'] is True and out['partial_changes'] is False
    st = json.loads(status_path2.read_text())
    assert st['sources']['cisa-kev']['incorporation_authorized'] is True
    assert st['sources']['openai-gsm8k']['incorporation_authorized'] is True
    assert st['sources']['python-docs-examples']['incorporation_authorized'] is False

    # duplicate same evidence noop
    out2 = apply_batch(transitions=good, status_path=status_path2, audit_log_path=audit_path2, root=ROOT)
    assert out2['noop_duplicate'] is True
    st = json.loads(status_path2.read_text())
    assert st['sources']['cisa-kev']['incorporation_authorized'] is True
