from __future__ import annotations

import json
from pathlib import Path

from atomic_native.incorporation_authorization import PHASE7_ALLOWED_SCOPE, validate_confirmation_file, validate_scope_request
from atomic_native.phase7_parallel_readiness import summarize_parallel_readiness

ROOT = Path(__file__).resolve().parents[2]
AUTH = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
P7 = ROOT / 'data/domain/reviews/owner_decisions/phase7'
M7 = ROOT / 'data/domain/corpus_real/manifests/phase7'


def test_phase7_dossiers_and_request_artifacts_exist():
    assert (P7 / 'cisa-kev.incorporation_authorization_dossier.json').exists()
    assert (P7 / 'openai-gsm8k.incorporation_authorization_dossier.json').exists()
    assert (P7 / 'PHASE7_INDEPENDENT_INCORPORATION_AUTHORIZATION_REQUEST.md').exists()
    req = json.loads((P7 / 'PHASE7_INDEPENDENT_INCORPORATION_AUTHORIZATION_REQUEST.json').read_text())
    assert req['independent_incorporation_authorization_granted'] is False
    assert req['execution_allowed'] is False
    assert req['requested_scope']['allowed_source_ids'] == ['cisa-kev', 'openai-gsm8k']
    plan = json.loads((M7 / 'PHASE7_INCORPORATION_PREPARED_PLAN.json').read_text())
    assert plan['status'] == 'PREPARED_BLOCKED'
    assert plan['execution_allowed'] is False
    assert plan['incorporation_authorized_sources_count'] == 0
    assert all(p['status'] == 'PREPARED_BLOCKED' for p in plan['preflights_prepared_blocked'])


def test_authorization_states_unchanged_and_separated():
    auth = json.loads(AUTH.read_text())
    for sid in ['cisa-kev', 'openai-gsm8k']:
        s = auth['sources'][sid]
        assert s['owner_authorization'] is True
        assert s['snapshot_verified'] is True
        # Phase 10 applies audited incorporation_authorized transitions for these two validated GRANTs only.
        assert s['incorporation_authorized'] is True
    currently_authorized = {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }
    assert {sid for sid, s in auth['sources'].items() if s['incorporation_authorized']} == currently_authorized
    assert auth['sources']['python-docs-examples']['owner_decision'] == 'APPROVED'
    for sid in ('github-codeql-query-source', 'cyberset-code-filtered',
                'code-security-vulnerability-dataset', 'pysecpatch-72k'):
        assert auth['sources'][sid]['incorporation_authorized'] is False


def test_independent_confirmation_requires_explicit_scope_and_never_executes(tmp_path):
    # pending/silence rejected
    pending = validate_scope_request({'source_id': 'cisa-kev', 'decision': 'PENDING'}, root=ROOT)
    assert pending['grant_eligible'] is False and pending['execution_allowed'] is False and pending['state_change_applied'] is False
    assert any('pending' in b or 'silence' in b for b in pending['blockers'])

    # mismatch rejected
    bad = validate_scope_request({
        'source_id': 'cisa-kev', 'decision': 'GRANT', 'reference': 'owner-ref-123456', 'datetime': '2026-11-13T00:00:00Z',
        'scope_confirmation': {'snapshot': {'catalogVersion': 'WRONG'}, 'files': []}
    }, root=ROOT)
    assert bad['grant_eligible'] is False and bad['execution_allowed'] is False

    # valid explicit grant request is eligible for controlled recording ONLY (no execution/state change here)
    cisa_files = [{'path': p, 'sha256': m['sha256']} for p, m in PHASE7_ALLOWED_SCOPE['cisa-kev']['files'].items()]
    good = validate_scope_request({
        'source_id': 'cisa-kev', 'decision': 'GRANT', 'reference': 'owner-ref-123456', 'datetime': '2026-11-13T00:00:00Z',
        'scope_confirmation': {'snapshot': PHASE7_ALLOWED_SCOPE['cisa-kev']['snapshot'], 'files': cisa_files}
    }, root=ROOT)
    assert good['grant_eligible'] is True
    assert good['execution_allowed'] is False
    assert good['state_change_applied'] is False
    assert good['blockers'] == []

    # file-based validation
    req = {'source_id': 'openai-gsm8k', 'decision': 'DENY', 'reference': 'owner-deny', 'datetime': '2026-11-13T00:00:00Z',
           'scope_confirmation': {'snapshot': PHASE7_ALLOWED_SCOPE['openai-gsm8k']['snapshot'], 'files': [{'path': p, 'sha256': m['sha256']} for p, m in PHASE7_ALLOWED_SCOPE['openai-gsm8k']['files'].items()]}}
    p = tmp_path / 'req.json'; p.write_text(json.dumps(req))
    res = validate_confirmation_file(p, root=ROOT)
    assert res['decision'] == 'DENY' and res['grant_eligible'] is False and res['execution_allowed'] is False


def test_parallel_readiness_dossiers_without_recollection_and_no_aee_src_change():
    for sid in ['rust-book-official', 'go-official-docs-examples', 'github-codeql-query-source']:
        d = json.loads((P7 / f'{sid}.readiness_dossier.json').read_text())
        assert d['decision_state'] == 'UNCHANGED_PENDING_OWNER_DECISION'
        assert d['owner_authorization'] is False and d['incorporation_authorized'] is False
        assert d.get('basis') and 'no re-collection' in d['basis']
    summary = summarize_parallel_readiness(ROOT)
    assert summary['aee_src_modified'] is False
    assert summary['sources']['rust-book-official']['dossier_exists'] is True
    # packages/aee/src untouched (no staged/working changes expected from this phase logic); ensure path exists and we did not create phase7 artifacts there
    assert (ROOT / 'packages/aee/src').exists()
    assert not any((ROOT / 'packages/aee/src').rglob('*phase7*'))
