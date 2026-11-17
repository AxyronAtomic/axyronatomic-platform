from __future__ import annotations

import hashlib
import json
from pathlib import Path

from atomic_native.source_authorization import report

ROOT = Path(__file__).resolve().parents[2]
STATUS = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
P9 = ROOT / 'data/domain/reviews/owner_decisions/phase9'
M9 = ROOT / 'data/domain/corpus_real/manifests/phase9'

EXPECTED = {
    'data/domain/staging/initial_sources_v1/cisa_kev_source.json': '41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea',
    'data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl': '02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3',
    'data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl': '67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c',
    'data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl': 'c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6',
}


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def test_phase9_grants_validated_and_audited_artifacts_present():
    cisa = json.loads((P9 / 'cisa-kev.grant_validation.json').read_text())
    gsm = json.loads((P9 / 'openai-gsm8k.grant_validation.json').read_text())
    for v, sid in [(cisa, 'cisa-kev'), (gsm, 'openai-gsm8k')]:
        assert v['decision'] == 'GRANT' and v['source_id'] == sid
        assert v['grant_eligible'] is True and v['blockers'] == []
        assert v['scope_validated'] is True
        assert v['execution_allowed'] is False and v['state_change_applied'] is False
    audit = json.loads((P9 / 'PHASE9_AUTHORIZATION_AUDIT.json').read_text())
    assert len(audit['decisions']) == 2
    assert all(d['decision'] == 'GRANT' and d['independent'] is True for d in audit['decisions'])
    # Phase 9 recorded validation and pending audited transition at that time; Phase 10 applies it.
    assert all(d['state_transition']['status'] == 'PENDING_AUDITED_TRANSITION' for d in audit['decisions'])
    assert audit['execution'] == {'execution_allowed': False, 'acquisition': 'NOT_EXECUTED', 'incorporation': 'NOT_EXECUTED', 'corpus_build': 'NOT_EXECUTED', 'tokenizer_build': 'NOT_EXECUTED'}
    reg = json.loads((P9 / 'PHASE9_OWNER_GRANT_REGISTRATION.json').read_text())
    assert '13 de noviembre de 2026' in reg['reference']
    assert reg['decisions'][0]['request']
    assert (P9 / 'PHASE9_OWNER_GRANT_REGISTRATION.md').exists()
    readiness = json.loads((M9 / 'PHASE9_READINESS_MANIFEST.json').read_text())
    assert readiness['execution']['execution_allowed'] is False and readiness['execution']['corpus_built'] is False and readiness['execution']['tokenizer_built'] is False


def test_no_state_changes_applied_and_scope_hashes_intact():
    status = json.loads(STATUS.read_text())
    cisa = status['sources']['cisa-kev']
    gsm = status['sources']['openai-gsm8k']
    assert cisa['owner_authorization'] is True and cisa['snapshot_verified'] is True
    assert gsm['owner_authorization'] is True and gsm['snapshot_verified'] is True
    # Phase 10 performs audited incorporation_authorized transitions for the two validated GRANTs only.
    assert cisa['incorporation_authorized'] is True
    assert gsm['incorporation_authorized'] is True
    expected = {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }
    assert {sid for sid, s in status['sources'].items() if s.get('incorporation_authorized') is True} == expected
    assert status['sources']['python-docs-examples']['owner_decision'] == 'APPROVED'
    for sid in ('github-codeql-query-source', 'cyberset-code-filtered',
                'code-security-vulnerability-dataset', 'pysecpatch-72k'):
        assert status['sources'][sid].get('incorporation_authorized') is False, sid
    r = report(str(STATUS))
    assert set(r['sources_allowed_for_incorporation']) == expected
    assert r['all_sources_blocked'] is False
    for path, expected_hash in EXPECTED.items():
        assert sha256_file(ROOT / path) == expected_hash
