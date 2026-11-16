from __future__ import annotations

import json
from pathlib import Path

from atomic_native.incorporation_pipeline import build_incorporation_plan, TOKENIZER_VOCAB_SIZE

ROOT = Path(__file__).resolve().parents[2]
P5 = ROOT / 'data/domain/reviews/owner_decisions/phase5'
INV5 = ROOT / 'data/domain/corpus_real/inventories/phase5'
MAN5 = ROOT / 'data/domain/corpus_real/manifests/phase5'
AUTH = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
SOURCES = ['cisa-kev','python-docs-examples','openai-gsm8k','go-official-docs-examples','rust-book-official','github-codeql-query-source']


def test_phase5_owner_package_and_dossiers_exist_without_owner_state_changes():
    pkg = json.loads((P5/'PHASE5_OWNER_AUTHORIZATION_PACKAGE.json').read_text())
    assert pkg['no_automatic_owner_state_change'] is True
    assert len(pkg['sources']) == 6
    for s in pkg['sources']:
        assert s['owner_authorization'] == 'PENDING'
        assert s['authorized_for_incorporation'] is False
        assert 'owner_decision' in s
    for sid in SOURCES:
        d = json.loads((P5/f'{sid}.final_dossier.json').read_text())
        assert d['authorized_for_incorporation'] is False
        assert d['owner_authorization'].startswith('PENDING')
        assert d.get('legal_status') and d.get('technical_status')
    auth = json.loads(AUTH.read_text())
    assert auth['execution_allowed'] is True
    restrictions = auth['execution_enablement']['restrictions']
    assert restrictions['allowed_operations'] == ['ingestion']
    assert restrictions['training_execution_authorized'] is False
    assert restrictions['evaluation_execution_authorized'] is False
    assert restrictions['gpu_acquisition_authorized'] is False
    assert restrictions['publication_authorized'] is False
    incorporated = {sid for sid, entry in auth['sources'].items() if entry.get('incorporation_authorized') is True}
    assert incorporated == {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }
    assert all(auth['sources'][sid]['ingestion_execution_authorized'] is True for sid in incorporated)
    assert {sid for sid, entry in auth['sources'].items()
            if entry.get('tokenizer_execution_authorized') is True} == {'cisa-kev', 'openai-gsm8k'}


def test_phase5_inventories_reflect_rust_complete_codeql_go_blockers():
    rust = json.loads((INV5/'rust-book-official.phase5.inventory.json').read_text())
    assert rust['immutable_snapshot']['api_tree_truncated'] is False
    assert rust['summary']['total_files'] > 0
    assert rust['completeness'].startswith('COMPLETE_NON_TRUNCATED_FILE_LEVEL_INVENTORY')
    cq = json.loads((INV5/'github-codeql-query-source.phase5.inventory.json').read_text())
    assert cq['immutable_snapshot']['recursive_tree_api']['truncated'] is True
    assert 'INCOMPLETE' in cq['completeness']
    go = json.loads((INV5/'go-official-docs-examples.phase5.inventory.json').read_text())
    assert go['summary']['staged_content_files'] == 0
    assert 'INCOMPLETE_NO_STAGED_CONTENT_SNAPSHOT' in go['completeness']


def test_incorporation_pipeline_prepared_blocked_and_tokenizer_not_built():
    plan = build_incorporation_plan(authorization_status=str(AUTH), readiness_manifest=str(MAN5/'PHASE5_READINESS_MANIFEST.json'))
    assert plan['execution_allowed'] is False
    assert set(plan['authorized_sources']) == {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }
    assert plan['execution_allowed'] is False
    assert plan['independent_incorporation_authorization_granted'] is True
    assert plan['tokenizer']['status'] == 'PREPARED_NOT_BUILT'
    assert plan['tokenizer']['vocab_size'] == TOKENIZER_VOCAB_SIZE
    assert plan['tokenizer']['train_only'] is True
    assert len(plan['steps']) == 10
    pipe = json.loads((MAN5/'PHASE5_DEFINITIVE_INCORPORATION_PIPELINE.json').read_text())
    assert pipe['execution_allowed'] is False
    assert pipe['tokenizer_definitive_procedure']['vocab_size'] == 32768
    assert pipe['tokenizer_definitive_procedure']['train_only'] is True
    readiness = json.loads((MAN5/'PHASE5_READINESS_MANIFEST.json').read_text())
    assert readiness['definitive_tokenizer_built'] is False
    assert readiness['corpus_incorporation_allowed'] is False
    assert readiness['authorized_sources_count'] == 0
