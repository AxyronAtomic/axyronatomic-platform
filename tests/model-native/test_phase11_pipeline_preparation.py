from __future__ import annotations

import hashlib
import json
from pathlib import Path

from atomic_native.phase11_pipeline_preparation import (
    AUTHORIZED_SOURCES,
    build_corpus_preparation_manifest,
    build_execution_gates,
    build_preparation_report,
)

ROOT = Path(__file__).resolve().parents[2]
STATUS = ROOT / 'data/domain/reviews/owner_decisions/source_authorization_status.json'
CFG = ROOT / 'configs/training_axyron_first_real_training_v1.json'


def sha256_file(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def test_phase11_hashes_and_authorization_verified():
    report = build_preparation_report(ROOT)
    assert report['mode'] == 'PREPARATION_ONLY_NO_EXECUTION'
    assert report['execution_allowed'] is False
    assert set(report['authorized_sources']) == {'cisa-kev', 'openai-gsm8k'}
    for sid, info in AUTHORIZED_SOURCES.items():
        fv = report['file_verification'][sid]
        assert fv['all_present'] is True and fv['all_hashes_match'] is True
        for f in info['files']:
            assert sha256_file(ROOT / f['path']) == f['sha256']
    auth = report['authorization_verification']
    for sid in ('cisa-kev', 'openai-gsm8k'):
        a = auth['authorized_sources'][sid]
        assert a['ready_for_incorporation_state'] is True
        assert a['incorporation_authorized'] is True
    assert auth['no_unauthorized_incorporation'] is False
    for sid in ('python-docs-examples', 'rust-book-official',
                'go-official-docs-examples', 'mitre-attack-stix-data'):
        assert auth['other_sources'][sid]['incorporation_authorized'] is True
    for sid in ('github-codeql-query-source', 'cyberset-code-filtered',
                'code-security-vulnerability-dataset', 'pysecpatch-72k'):
        assert auth['other_sources'][sid]['incorporation_authorized'] is False
    status = json.loads(STATUS.read_text())
    assert {sid for sid, s in status['sources'].items() if s.get('incorporation_authorized') is True} == {
        'cisa-kev', 'openai-gsm8k', 'python-docs-examples',
        'rust-book-official', 'go-official-docs-examples', 'mitre-attack-stix-data',
    }
    assert report['preparation_checks_pass'] is False


def test_phase11_gsm8k_test_isolated_tokenizer_prepared_not_built_and_no_execution():
    report = build_preparation_report(ROOT)
    tok = report['tokenizer']
    assert tok['status'] == 'PREPARED_NOT_BUILT'
    assert tok['algorithm'] == 'ByteBPE' and tok['vocab_size'] == 32768 and tok['train_only'] is True
    assert tok['gsm8k_test_1319_excluded_from_tokenizer'] is True
    assert tok['test_excluded'] is True and tok['validation_excluded_from_build'] is True

    manifest = build_corpus_preparation_manifest(ROOT)
    gsm = manifest['planned_splits']['openai-gsm8k']
    assert gsm['train_pool_records'] == 7473
    assert gsm['test_isolated_records'] == 1319
    assert gsm['test_use'] == 'evaluation_only_never_train_never_tokenizer'
    assert manifest['tokenizer_preparation']['status'] == 'PREPARED_NOT_BUILT'
    assert manifest['built'] is False and manifest['execution_allowed'] is False

    gates = build_execution_gates(ROOT)
    g = gates['gates']
    assert g['gsm8k_test_excluded_from_train_tokenizer_vocab'] is True
    assert g['corpus_built'] is False and g['tokenizer_built'] is False
    assert g['training_executed'] is False and g['acquisition_executed'] is False
    assert g['incorporation_executed'] is False and g['weights_checkpoints_generated'] is False
    assert g['gpu_rented_or_credits_spent'] is False and g['published_to_huggingface'] is False
    assert gates['execution_allowed'] is False
    assert gates['future_execution_preconditions']['budget_and_spend_authorized'] is True
    assert gates['future_execution_preconditions']['budget_max_usd'] is None
    assert gates['future_execution_preconditions']['available_funds_verified'] is False
    assert gates['future_execution_preconditions']['budget_policy'] == 'up_to_available_funds_no_fixed_cumulative_cap'
    assert gates['gates']['gpu_budget_authorized'] is True
    assert gates['preparation_ready'] is False
    assert gates['gates']['authorization_states_verified'] is True
    assert gates['gates']['unauthorized_sources_excluded'] is False
    assert all(c['execution_state'] == 'BLOCKED_DO_NOT_RUN' for c in report['prepared_commands'] if c['id'].startswith('future_'))


def test_phase11_canonical_config_and_exclusions_unchanged():
    cfg = json.loads(CFG.read_text())
    arch = cfg['architecture']['config']
    assert cfg['architecture']['preset_reference'] == 'first_training_moe'
    assert (arch['n_layers'], arch['d_model'], arch['n_heads'], arch['n_kv_heads'], arch['d_ff']) == (12, 512, 8, 4, 1024)
    assert (arch['vocab_size'], arch['context_length'], arch['max_context_length']) == (32768, 512, 8192)
    assert (arch['n_routed_experts'], arch['n_shared_experts'], arch['n_activated_experts']) == (4, 1, 2)
    assert arch['mlp_type'] == 'swiglu' and arch['norm_type'] == 'rmsnorm' and arch['position_encoding'] == 'rope'
    assert cfg['training']['precision'] == 'bf16'
    report = build_preparation_report(ROOT)
    assert report['canonical_model']['modified'] is False
    assert report['canonical_model']['key_params']['vocab_size'] == 32768
    # The phase11 exclusion map is historical; live authorization now approves four
    # additional sources while the phase11 two-source preparation scope stays stale.
    status = json.loads(STATUS.read_text())
    for sid in ('python-docs-examples', 'rust-book-official',
                'go-official-docs-examples', 'mitre-attack-stix-data'):
        assert status['sources'][sid]['incorporation_authorized'] is True
        assert status['sources'][sid]['owner_decision'] == 'APPROVED'
    for sid in ('github-codeql-query-source', 'cyberset-code-filtered',
                'code-security-vulnerability-dataset', 'pysecpatch-72k'):
        assert status['sources'][sid]['incorporation_authorized'] is False
        assert sid in report['excluded_sources']
    assert report['excluded_sources']['python-docs-examples'] == 'DEFER'
    assert report['prohibitions'] == {
        'acquisition_executed': False, 'incorporation_executed': False, 'corpus_built': False,
        'tokenizer_built': False, 'training_executed': False, 'weights_or_checkpoints_generated': False,
        'gpu_rented_or_credits_consumed': False, 'published_to_huggingface': False,
    }
