"""Controlled acquisition pipeline for AXYRON corpus sources.

Default mode is BLOCKED/DRY-RUN: prepares plans, verifies existing local staged
artifacts, and refuses any download/incorporation unless explicit authorization
gates pass. This module must not accept gated terms or incorporate unauthorized
training content.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .source_authorization import incorporation_gate_status, load_status

PIPELINE_FORMAT = "axyron-corpus-acquisition-pipeline-v1"


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def load_json(path: str | Path) -> dict:
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def default_acquisition_plan(source_id: str, root: str | Path = '.') -> dict[str, Any]:
    root = Path(root)
    proc_path = root / f'data/domain/corpus_real/procedures/{source_id}.procedure.json'
    pkg_path = root / f'data/domain/reviews/packages/{source_id}.json'
    proc = load_json(proc_path) if proc_path.exists() else {}
    pkg = load_json(pkg_path) if pkg_path.exists() else {}
    return {
        'format': PIPELINE_FORMAT,
        'source_id': source_id,
        'generated_at': _now(),
        'mode': 'BLOCKED_NO_DOWNLOAD_NO_INCORPORATION',
        'procedure_path': str(proc_path) if proc_path.exists() else None,
        'package_path': str(pkg_path) if pkg_path.exists() else None,
        'official_source': proc.get('official_source') or pkg.get('source_url'),
        'proposed_snapshot': proc.get('proposed_immutable_snapshot') or pkg.get('proposed_snapshot_or_commit'),
        'license_evidence': proc.get('license_evidence') or pkg.get('license_evidence_url'),
        'requires_gated_terms': bool(proc.get('requires_gated_terms') or pkg.get('acquisition_public_no_gated_terms') is False),
        'owner_terms_acceptance_required': bool(proc.get('owner_terms_acceptance_required')),
        'steps': proc.get('steps', []),
        'quality_filters': proc.get('quality_filters', []),
        'duplicate_detection': proc.get('duplicate_detection', []),
        'outputs': proc.get('outputs', []),
        'prohibitions': proc.get('prohibitions', []),
        'local_verification': None,
        'authorization_gate': None,
        'execution_allowed': False,
        'blockers': [],
    }


def verify_local_staged_artifacts(source_id: str, root: str | Path = '.') -> dict[str, Any]:
    root = Path(root)
    staged = load_json(root/'data/domain/corpus_real/snapshots/staged_public_snapshots.json')
    inv = load_json(root/'data/domain/corpus_real/inventories/prepared_inventories_index.json')
    files = []
    for snap in staged.get('snapshots', []):
        if snap.get('source_id') == source_id:
            for f in snap.get('files', []):
                p = root / f['path']
                rec = {
                    'path': f['path'],
                    'exists': p.exists(),
                    'expected_sha256': f.get('sha256'),
                    'actual_sha256': _sha256_file(p) if p.exists() else None,
                    'type': f.get('type'),
                    'records': f.get('records'),
                }
                rec['hash_ok'] = (rec['actual_sha256'] == rec['expected_sha256']) if rec['expected_sha256'] else None
                files.append(rec)
    src_inv = (inv.get('source_inventories') or {}).get(source_id, {})
    ok = bool(files) and all(f.get('exists') and f.get('hash_ok') is True for f in files)
    return {
        'source_id': source_id,
        'staged_files': files,
        'inventory_status': src_inv,
        'has_verified_staged_artifacts': ok,
        'verified_count': sum(1 for f in files if f.get('hash_ok') is True),
    }


def plan_source(source_id: str, root: str | Path = '.', authorization_status: str | None = None) -> dict[str, Any]:
    root = Path(root)
    plan = default_acquisition_plan(source_id, root)
    plan['local_verification'] = verify_local_staged_artifacts(source_id, root)
    blockers = []
    if plan['requires_gated_terms'] or plan['owner_terms_acceptance_required']:
        blockers.append('gated_or_owner_terms_acceptance_required')
        if source_id == 'pysecpatch-72k':
            blockers.append('owner_must_personally_accept_gated_terms')
    if authorization_status:
        try:
            gate = incorporation_gate_status(authorization_status, [source_id])
            plan['authorization_gate'] = gate
            if not gate.get('allowed'):
                blockers.extend([f"authorization:{b}" for b in (gate.get('failures', {}).get(source_id) or ['blocked'])])
        except Exception as exc:
            blockers.append(f'authorization_status_error:{exc}')
            plan['authorization_gate'] = {'status': 'BLOCKED', 'error': str(exc)}
    else:
        blockers.append('authorization_status_not_provided')
    # acquisition/download/incorporation always blocked in this environment/phase unless all gates pass and explicit execute mode implemented by owner-approved run
    blockers.append('execution_mode_blocked_no_download_no_incorporation')
    plan['blockers'] = list(dict.fromkeys(blockers))
    plan['execution_allowed'] = False
    return plan


def plan_all(root: str | Path = '.', authorization_status: str | None = None) -> dict[str, Any]:
    root = Path(root)
    reg = load_json(root/'data/domain/sources.registry.json')
    ids = [s['id'] for s in reg.get('candidate_sources', []) if isinstance(s, dict) and s.get('id')]
    plans = {sid: plan_source(sid, root, authorization_status) for sid in ids}
    return {
        'format': 'axyron-corpus-acquisition-plan-all-v1',
        'generated_at': _now(),
        'mode': 'BLOCKED_NO_DOWNLOAD_NO_INCORPORATION',
        'sources': plans,
        'summary': {
            'total': len(plans),
            'with_verified_staged_artifacts': sum(1 for p in plans.values() if p['local_verification'].get('has_verified_staged_artifacts')),
            'gated_or_owner_terms_blocked': sum(1 for p in plans.values() if p.get('requires_gated_terms') or p.get('owner_terms_acceptance_required')),
            'execution_allowed_count': 0,
        }
    }


def write_json(path: str | Path, obj: Any) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True) + '\n', encoding='utf-8')


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog='atomic-native-acquisition')
    p.add_argument('--root', default='.')
    p.add_argument('--authorization-status', default='data/domain/reviews/owner_decisions/source_authorization_status.json')
    sub = p.add_subparsers(dest='cmd', required=True)
    plan = sub.add_parser('plan', help='Generate blocked acquisition plan/report (no download/incorporation)')
    plan.add_argument('--source', default=None)
    plan.add_argument('--out', default=None)
    ver = sub.add_parser('verify-local', help='Verify hashes of existing local staged artifacts only')
    ver.add_argument('--source', required=True)
    args = p.parse_args(argv)
    if args.cmd == 'plan':
        obj = plan_source(args.source, args.root, args.authorization_status) if args.source else plan_all(args.root, args.authorization_status)
        if args.out:
            write_json(args.out, obj)
        print(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    obj = verify_local_staged_artifacts(args.source, args.root)
    print(json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True))
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
