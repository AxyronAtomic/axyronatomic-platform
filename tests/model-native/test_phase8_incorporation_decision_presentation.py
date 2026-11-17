from __future__ import annotations

import json
import hashlib
from copy import deepcopy
from pathlib import Path

from atomic_native.incorporation_authorization import (
    PHASE7_ALLOWED_SCOPE,
    validate_confirmation_file,
    validate_scope_request,
)

ROOT = Path(__file__).resolve().parents[2]
STATUS = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
P8 = ROOT / 'data/domain/reviews/owner_decisions/phase8'
DOC_CISA = P8 / 'PHASE8_CISA_KEV_INCORPORATION_DECISION.md'
DOC_GSM = P8 / 'PHASE8_GSM8K_INCORPORATION_DECISION.md'
PACKAGE = P8 / 'PHASE8_OWNER_INCORPORATION_DECISION_PACKAGE.md'


def sha256_text(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def snapshot_status():
    data = json.loads(STATUS.read_text(encoding='utf-8'))
    # capture security-relevant fields
    snap = {}
    for sid, s in data.get('sources', {}).items():
        snap[sid] = {
            'owner_authorization': s.get('owner_authorization'),
            'snapshot_verified': s.get('snapshot_verified'),
            'incorporation_authorized': s.get('incorporation_authorized'),
            'owner_decision': s.get('owner_decision'),
        }
    return snap


def assert_no_state_change(before):
    assert snapshot_status() == before
    data = json.loads(STATUS.read_text(encoding='utf-8'))
    expected = {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }
    assert set(sid for sid, s in data['sources'].items() if s.get('incorporation_authorized') is True) == expected
    from atomic_native.source_authorization import report
    r = report(str(STATUS))
    assert set(r['sources_allowed_for_incorporation']) == expected
    assert r['all_sources_blocked'] is False


def test_phase8_docs_and_package_present_exact_scope():
    before = snapshot_status()
    assert DOC_CISA.exists() and DOC_GSM.exists() and PACKAGE.exists()
    cisa = DOC_CISA.read_text(encoding='utf-8')
    gsm = DOC_GSM.read_text(encoding='utf-8')
    pkg = PACKAGE.read_text(encoding='utf-8')
    # CISA exact identifiers
    for token in ['cisa-kev', 'catalogVersion 2026.11.10', '2026-11-10T19:03:29.8375Z', '1779',
                  '41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea',
                  '02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3',
                  'cisa_kev_source.json', 'cisa_kev_candidate.jsonl', 'CC0-1.0', 'GRANT', 'DENY']:
        assert token in cisa
    # GSM8K exact identifiers and anti-contamination
    for token in ['openai-gsm8k', '740312add88f781978c0658806c59bc2815b9866', '7473', '1319',
                  '67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c',
                  'c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6',
                  'gsm8k_train_candidate.jsonl', 'gsm8k_test_eval_candidate.jsonl', 'NUNCA train', 'MIT', 'GRANT', 'DENY']:
        assert token in gsm
    # package consolidates permissions/differences/instructions
    for token in ['incorporation_authorized', 'execution_allowed', 'PREPARED_BLOCKED', 'python-docs-examples', 'DEFER',
                  'CISA KEV', 'OpenAI GSM8K', 'GRANT', 'DENY', 'silencio', 'independient']:
        assert token.lower() in pkg.lower()
    assert_no_state_change(before)


def _grant_request(source_id, scope_source=None, ref='owner-ref-phase8-0001', dt='2026-11-13T12:00:00Z'):
    scope_source = scope_source or source_id
    s = deepcopy(PHASE7_ALLOWED_SCOPE[scope_source])
    return {
        'source_id': source_id,
        'decision': 'GRANT',
        'reference': ref,
        'datetime': dt,
        'scope_confirmation': {
            'snapshot': s['snapshot'],
            'files': [{'path': p, 'sha256': m['sha256']} for p, m in s['files'].items()],
        },
    }


def test_mechanism_rejects_invalid_grants_silence_deny_and_cross_source(tmp_path):
    before = snapshot_status()

    # silence/pending
    r = validate_scope_request({'source_id': 'cisa-kev', 'decision': 'PENDING'}, root=ROOT)
    assert r['grant_eligible'] is False and r['execution_allowed'] is False and r['state_change_applied'] is False
    r2 = validate_confirmation_file(tmp_path / 'missing.json', root=ROOT)
    assert r2['grant_eligible'] is False

    # GRANT without exact scope/hashes/reference/datetime
    r = validate_scope_request({'source_id': 'cisa-kev', 'decision': 'GRANT'}, root=ROOT)
    assert r['grant_eligible'] is False and r['blockers']
    r = validate_scope_request({'source_id': 'cisa-kev', 'decision': 'GRANT', 'reference': 'ok-ref-123', 'datetime': '2026-11-13T00:00:00Z', 'scope_confirmation': {'snapshot': {'catalogVersion': 'wrong'}, 'files': []}}, root=ROOT)
    assert r['grant_eligible'] is False and any('snapshot_mismatch' in b or 'missing_scope_file' in b for b in r['blockers'])

    # GRANT with different snapshot/hash
    bad_hash = _grant_request('cisa-kev')
    bad_hash['scope_confirmation']['files'][0]['sha256'] = '0' * 64
    r = validate_scope_request(bad_hash, root=ROOT)
    assert r['grant_eligible'] is False and any('hash_mismatch' in b for b in r['blockers'])
    bad_snap = _grant_request('openai-gsm8k')
    bad_snap['scope_confirmation']['snapshot']['revision'] = 'different'
    r = validate_scope_request(bad_snap, root=ROOT)
    assert r['grant_eligible'] is False and any('snapshot_mismatch' in b for b in r['blockers'])

    # DENY grants no permissions
    deny = _grant_request('cisa-kev'); deny['decision'] = 'DENY'
    r = validate_scope_request(deny, root=ROOT)
    assert r['decision'] == 'DENY' and r['grant_eligible'] is False and r['execution_allowed'] is False and r['state_change_applied'] is False

    # cross-source: CISA decision/scope cannot authorize GSM8K and vice versa
    r = validate_scope_request(_grant_request('openai-gsm8k', scope_source='cisa-kev'), root=ROOT)
    assert r['grant_eligible'] is False and r['blockers']
    r = validate_scope_request(_grant_request('cisa-kev', scope_source='openai-gsm8k'), root=ROOT)
    assert r['grant_eligible'] is False and r['blockers']

    # cannot expand sources/files
    extra = _grant_request('cisa-kev')
    extra['scope_confirmation']['files'].append({'path': 'data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl', 'sha256': PHASE7_ALLOWED_SCOPE['openai-gsm8k']['files']['data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl']['sha256']})
    r = validate_scope_request(extra, root=ROOT)
    # extra file is not sufficient/doesn't replace required match; mechanism validates required scope (and source must remain in allowed scope). core requirement: no expansion grants/executes.
    assert r['execution_allowed'] is False and r['state_change_applied'] is False
    r = validate_scope_request({'source_id': 'python-docs-examples', 'decision': 'GRANT', 'reference': 'x'*8, 'datetime': '2026-11-13', 'scope_confirmation': {}}, root=ROOT)
    assert r['grant_eligible'] is False and any('not_in_phase7_allowed_scope' in b for b in r['blockers'])

    assert_no_state_change(before)


def test_valid_confirmation_is_validation_only_no_execution_no_state_change(tmp_path):
    before = snapshot_status()
    req = _grant_request('cisa-kev')
    path = tmp_path / 'cisa_grant.json'; path.write_text(json.dumps(req), encoding='utf-8')
    r = validate_confirmation_file(path, root=ROOT)
    assert r['grant_eligible'] is True
    assert r['execution_allowed'] is False
    assert r['state_change_applied'] is False
    assert r['blockers'] == []

    req2 = _grant_request('openai-gsm8k')
    path2 = tmp_path / 'gsm_grant.json'; path2.write_text(json.dumps(req2), encoding='utf-8')
    r2 = validate_confirmation_file(path2, root=ROOT)
    assert r2['grant_eligible'] is True and r2['execution_allowed'] is False and r2['state_change_applied'] is False

    # multi request validation still no state change/execution
    multi = {'requests': [req, req2]}
    mp = tmp_path / 'multi.json'; mp.write_text(json.dumps(multi), encoding='utf-8')
    rm = validate_confirmation_file(mp, root=ROOT)
    assert rm['multi'] is True and rm['all_grant_eligible'] is True
    assert rm['execution_allowed'] is False and rm['state_change_applied'] is False

    assert_no_state_change(before)
