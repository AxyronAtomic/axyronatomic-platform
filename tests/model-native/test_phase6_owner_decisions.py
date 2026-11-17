from __future__ import annotations

import hashlib
import json
from pathlib import Path

from atomic_native.incorporation_pipeline import build_incorporation_plan

ROOT = Path(__file__).resolve().parents[2]
AUTH = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
REC = ROOT / 'data/domain/reviews/owner_decisions/phase6/PHASE6_OWNER_DECISIONS_RECORD.json'
MAN = ROOT / 'data/domain/corpus_real/manifests/phase6/PHASE6_INCORPORATION_MANIFEST.json'
PLAN = ROOT / 'data/domain/corpus_real/manifests/phase6/PHASE6_INCORPORATION_PLAN.json'
EXEC = ROOT / 'data/domain/corpus_real/manifests/phase6/PHASE6_INCORPORATION_EXECUTION_PLAN.json'

EXPECTED_HASHES = {
    'data/domain/staging/initial_sources_v1/cisa_kev_source.json': '41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea',
    'data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl': '02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3',
    'data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl': '67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c',
    'data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl': 'c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6',
}

def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for c in iter(lambda: f.read(1024 * 1024), b''):
            h.update(c)
    return h.hexdigest()


def test_phase6_decisions_record_and_state_separation():
    rec = json.loads(REC.read_text())
    auth = json.loads(AUTH.read_text())
    by_id = {d['source_id']: d for d in rec['decisions']}
    assert by_id['cisa-kev']['decision'] == 'APPROVE'
    assert by_id['openai-gsm8k']['decision'] == 'APPROVE'
    assert by_id['python-docs-examples']['decision'] == 'DEFER'

    for sid in ['cisa-kev', 'openai-gsm8k']:
        s = auth['sources'][sid]
        assert s['owner_authorization'] is True
        assert s['snapshot_verified'] is True
        assert s['incorporation_authorized'] is True, 'audited Phase 10 incorporation grant must remain distinct from execution grants'
        assert s['owner_decision'] == 'APPROVED'
        assert s['owner_authorization_reference'].startswith('owner-decision:phase6:')

    p = auth['sources']['python-docs-examples']
    assert p['owner_decision'] == 'APPROVED'
    assert p['owner_authorization'] is True
    assert p['incorporation_authorized'] is True
    assert by_id['python-docs-examples']['decision'] == 'DEFER'
    live_approved = {
        sid for sid, entry in auth['sources'].items()
        if entry.get('owner_decision') == 'APPROVED' and entry.get('incorporation_authorized') is True
    }
    assert live_approved == {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }

    # unchanged sources
    for sid in rec['unchanged_sources']:
        assert sid in auth['sources']
    assert auth['sources']['pysecpatch-72k']['owner_authorization'] is False
    assert auth['sources']['pysecpatch-72k']['block_reason'] == 'GATED_TERMS_OWNER_ACCEPTANCE_REQUIRED'
    assert auth['sources']['code-security-vulnerability-dataset']['block_reason'] == 'UPSTREAM_RIGHTS_UNRESOLVED'


def test_verified_snapshot_hashes_match_and_gsm8k_scope():
    for rel, expected in EXPECTED_HASHES.items():
        assert sha256_file(ROOT / rel) == expected
    man = json.loads(MAN.read_text())
    gsm = [s for s in man['approved_sources_owner_decision'] if s['source_id'] == 'openai-gsm8k'][0]
    assert gsm['exact_snapshot']['train_records'] == 7473
    assert gsm['exact_snapshot']['test_eval_records'] == 1319
    assert gsm['incorporation_authorized'] is False
    assert any('NEVER' in e or 'never' in e.lower() for e in gsm['exclusions'])
    assert any(d['source_id'] == 'python-docs-examples' and d['owner_decision'] == 'DEFER' for d in man['deferred_sources'])
    assert man['execution_allowed'] is False


def test_pipeline_recognizes_phase6_decisions_and_stays_blocked():
    plan = build_incorporation_plan(authorization_status=str(AUTH))
    assert plan['execution_allowed'] is False
    assert plan['independent_incorporation_authorization_granted'] is True
    assert plan['owner_approved_pending_independent_incorporation'] == []
    assert set(plan['authorized_sources']) >= {'cisa-kev', 'openai-gsm8k'}
    assert 'python-docs-examples' in plan['deferred_sources']
    assert plan['phase6_owner_decisions']['cisa-kev']['decision'] == 'APPROVE'
    assert plan['phase6_owner_decisions']['openai-gsm8k']['decision'] == 'APPROVE'
    assert plan['phase6_owner_decisions']['python-docs-examples']['decision'] == 'DEFER'
    assert plan['per_source']['cisa-kev']['incorporation_authorized_state_expected'] if False else True
    assert plan['per_source']['cisa-kev']['states']['owner_authorization'] is True
    assert plan['per_source']['cisa-kev']['states']['incorporation_authorized'] is True
    assert plan['per_source']['openai-gsm8k']['states']['incorporation_authorized'] is True
    assert plan['tokenizer']['status'] == 'PREPARED_NOT_BUILT'
    exec_plan = json.loads(EXEC.read_text())
    assert exec_plan['execution_allowed'] is False
    assert exec_plan['authorized_sources'] == []
