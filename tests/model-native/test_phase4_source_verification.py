from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
INV = ROOT / 'data/domain/corpus_real/inventories/phase4'
MATRIX = ROOT / 'data/domain/reviews/owner_decisions/phase4/PHASE4_OWNER_DECISION_MATRIX.json'
READINESS = ROOT / 'data/domain/corpus_real/manifests/phase4/PHASE4_READINESS_MANIFEST.json'
AUTH = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'

PRIORITY = [
    'cisa-kev', 'python-docs-examples', 'openai-gsm8k',
    'go-official-docs-examples', 'rust-book-official', 'github-codeql-query-source',
]


def test_phase4_verification_artifacts_exist_and_consistent():
    assert MATRIX.exists() and READINESS.exists()
    matrix = json.loads(MATRIX.read_text())
    readiness = json.loads(READINESS.read_text())
    assert matrix.get('no_owner_state_changed') is True
    assert readiness.get('authorized_sources_count') == 0
    assert readiness.get('definitive_tokenizer_built') is False
    assert readiness.get('corpus_incorporation_allowed') is False
    for sid in PRIORITY:
        p = INV / f'{sid}.verification.json'
        assert p.exists(), sid
        v = json.loads(p.read_text())
        ds = v['decision_state']
        assert set(ds.keys()) == {'LEGAL_READY','TECHNICAL_READY','OWNER_APPROVAL_PENDING','AUTHORIZED_FOR_INCORPORATION'}
        assert ds['AUTHORIZED_FOR_INCORPORATION'] is False
        assert ds['OWNER_APPROVAL_PENDING'] is True
        assert 'immutable_version' in v and 'sha256' in v and 'license_exact_per_file' in v
        assert matrix['sources'][sid]['decision_state'] == ds
        assert v.get('percent_complete')


def test_priority_source_readiness_states_match_phase4_expectations():
    expected_technical = {
        'cisa-kev': True, 'python-docs-examples': True, 'openai-gsm8k': True,
        'go-official-docs-examples': False, 'rust-book-official': False, 'github-codeql-query-source': False,
    }
    for sid, tech in expected_technical.items():
        v = json.loads((INV / f'{sid}.verification.json').read_text())
        assert v['decision_state']['LEGAL_READY'] is False
        assert v['decision_state']['TECHNICAL_READY'] is tech, sid
        assert v['decision_state']['AUTHORIZED_FOR_INCORPORATION'] is False


def test_blocked_sources_remain_blocked_and_unauthorized():
    matrix = json.loads(MATRIX.read_text())
    auth = json.loads(AUTH.read_text())
    for sid in ['pysecpatch-72k', 'code-security-vulnerability-dataset', 'cyberset-code-filtered']:
        b = matrix['blocked_sources'][sid]['decision_state']
        assert b == {'LEGAL_READY': False, 'TECHNICAL_READY': False, 'OWNER_APPROVAL_PENDING': True, 'AUTHORIZED_FOR_INCORPORATION': False}
        a = auth['sources'][sid]
        assert a['incorporation_authorized'] is False
        assert a['owner_authorization'] is False
    assert auth['sources']['pysecpatch-72k']['block_reason'] == 'GATED_TERMS_OWNER_ACCEPTANCE_REQUIRED'
    assert auth['sources']['code-security-vulnerability-dataset']['block_reason'] == 'UPSTREAM_RIGHTS_UNRESOLVED'


def test_all_currently_incorporated_sources_are_authorized_for_incorporation():
    auth = json.loads(AUTH.read_text())
    required = ['investigation_completed','legal_review_completed','technical_review_completed','owner_authorization','snapshot_verified','incorporation_authorized']
    fully = {
        sid for sid, entry in auth['sources'].items()
        if all(entry.get(key) is True for key in required) and not entry.get('hard_block')
    }
    assert fully == {
        'cisa-kev',
        'openai-gsm8k',
        'python-docs-examples',
        'rust-book-official',
        'go-official-docs-examples',
        'mitre-attack-stix-data',
    }
    # Source incorporation is not permission to acquire, build, train, evaluate or publish.
    assert auth['execution_allowed'] is True
    restrictions = auth['execution_enablement']['restrictions']
    assert restrictions['allowed_operations'] == ['ingestion']
    assert restrictions['training_execution_authorized'] is False
    assert restrictions['evaluation_execution_authorized'] is False
    assert restrictions['publication_authorized'] is False
    for sid in fully:
        entry = auth['sources'][sid]
        assert entry['ingestion_execution_authorized'] is True
        assert entry['training_execution_authorized'] is False
        assert entry['evaluation_execution_authorized'] is False
        assert entry['publication_authorized'] is False
    tokenizer_sources = {sid for sid, entry in auth['sources'].items()
                         if entry.get('tokenizer_execution_authorized') is True}
    assert tokenizer_sources == {'cisa-kev', 'openai-gsm8k'}
