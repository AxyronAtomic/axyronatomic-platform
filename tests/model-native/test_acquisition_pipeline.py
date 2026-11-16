from __future__ import annotations

import json
from pathlib import Path

from atomic_native.acquisition_pipeline import plan_all, plan_source, verify_local_staged_artifacts


ROOT = Path(__file__).resolve().parents[2]
AUTH = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'


def test_staged_artifact_hashes_verified_for_cisa_gsm8k_python():
    for sid in ('cisa-kev', 'openai-gsm8k', 'python-docs-examples'):
        v = verify_local_staged_artifacts(sid, ROOT)
        assert v['has_verified_staged_artifacts'] is True, v
        assert v['verified_count'] >= 1
        assert all(f['hash_ok'] is True for f in v['staged_files'])


def test_plan_source_is_blocked_and_does_not_allow_execution():
    p = plan_source('cisa-kev', ROOT, str(AUTH))
    assert p['execution_allowed'] is False
    assert p['mode'] == 'BLOCKED_NO_DOWNLOAD_NO_INCORPORATION'
    assert any(b.startswith('authorization:') or b == 'execution_mode_blocked_no_download_no_incorporation' for b in p['blockers'])
    assert p['local_verification']['has_verified_staged_artifacts'] is True


def test_gated_pysecpatch_plan_marks_owner_terms_required():
    p = plan_source('pysecpatch-72k', ROOT, str(AUTH))
    assert p['requires_gated_terms'] is True or p['owner_terms_acceptance_required'] is True
    assert 'owner_must_personally_accept_gated_terms' in p['blockers'] or 'gated_or_owner_terms_acceptance_required' in p['blockers']
    assert p['execution_allowed'] is False


def test_plan_all_covers_candidate_sources_and_blocks_execution():
    allp = plan_all(ROOT, str(AUTH))
    assert allp['mode'] == 'BLOCKED_NO_DOWNLOAD_NO_INCORPORATION'
    assert allp['summary']['execution_allowed_count'] == 0
    assert allp['summary']['total'] == 6
    assert set(allp['sources']) == {
        'cyberset-code-filtered',
        'cisa-kev',
        'openai-gsm8k',
        'pysecpatch-72k',
        'code-security-vulnerability-dataset',
        'github-codeql-query-source',
    }
    assert 'github-codeql-query-source' in allp['sources']
    registry = json.loads((ROOT / 'data/domain/sources.registry.json').read_text(encoding='utf-8'))
    approved = {entry['id'] for entry in registry['sources'] if entry.get('status') == 'APPROVED'}
    assert approved == {
        'cisa-kev',
        'openai-gsm8k',
        'python-docs-examples',
        'rust-book-official',
        'go-official-docs-examples',
        'mitre-attack-stix-data',
    }
