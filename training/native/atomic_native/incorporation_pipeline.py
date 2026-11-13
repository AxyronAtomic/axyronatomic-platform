"""Definitive post-authorization corpus incorporation pipeline (PREPARED/BLOCKED).

This module documents and validates the required steps for incorporating
owner-authorized sources into the official corpus and building the definitive
train-only tokenizer. It MUST NOT acquire, download, or incorporate data when
authorization gates are not fully satisfied.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .source_authorization import report as authorization_report

PIPELINE_FORMAT = "axyron-phase5-definitive-incorporation-pipeline-v1"
TOKENIZER_VOCAB_SIZE = 8192

STEPS = [
    "acquire_authorized_snapshot",
    "verify_provenance",
    "verify_hashes",
    "validate_licenses_and_scope",
    "generate_inventory",
    "filter_content",
    "deduplicate",
    "split_train_validation_test",
    "generate_reproducible_manifest",
    "build_tokenizer_train_only",
]


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def build_incorporation_plan(source_ids: list[str] | None = None,
                             authorization_status: str = "data/domain/reviews/owner_decisions/source_authorization_status.json",
                             readiness_manifest: str | None = None) -> dict[str, Any]:
    auth = authorization_report(authorization_status)
    requested = source_ids or list(auth.get("sources", {}).keys())
    per_source = {}
    authorized = []
    blocked = []
    for sid in requested:
        info = auth.get("sources", {}).get(sid)
        if not info:
            per_source[sid] = {"eligible_for_post_authorization_execution": False, "blockers": ["source_not_found_in_authorization_status"]}
            blocked.append(sid)
            continue
        ok = info.get("allows_incorporation") is True
        per_source[sid] = {
            "eligible_for_post_authorization_execution": ok,
            "states": info.get("states"),
            "hard_block": info.get("hard_block"),
            "block_reason": info.get("block_reason"),
            "blockers": info.get("blockers", []),
        }
        (authorized if ok else blocked).append(sid)
    readiness = None
    if readiness_manifest and Path(readiness_manifest).exists():
        try:
            readiness = json.loads(Path(readiness_manifest).read_text(encoding="utf-8"))
        except Exception:
            readiness = {"error": "unreadable_readiness_manifest"}
    return {
        "format": PIPELINE_FORMAT,
        "generated_at": _now(),
        "mode": "PREPARED_BLOCKED_NO_ACQUISITION_NO_INCORPORATION",
        "execution_allowed": len(authorized) > 0 and all(per_source[s].get("eligible_for_post_authorization_execution") for s in authorized),
        "authorization_status_path": authorization_status,
        "requested_sources": requested,
        "authorized_sources": authorized,
        "blocked_sources": blocked,
        "per_source": per_source,
        "steps": STEPS,
        "tokenizer": {
            "status": "PREPARED_NOT_BUILT",
            "algorithm": "ByteBPE",
            "vocab_size": TOKENIZER_VOCAB_SIZE,
            "train_only": True,
            "block_reason_now": "no_approved_sources_no_owner_authorization_no_verified_corpus_manifest" if not authorized else None,
        },
        "readiness_manifest": readiness_manifest,
        "readiness_summary": readiness,
        "notes": [
            "Pipeline prepared only; acquisition/incorporation/tokenizer build must not run without full per-source authorization and verified manifests.",
            "GSM8K test/eval split must remain isolated from train/tokenizer.",
            "PySecPatch-72K requires owner-personal gated terms acceptance before any access/download.",
            "Cyberset and Code Security Vulnerability Dataset remain blocked by rights/clearance constraints.",
        ],
    }


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-incorporation-pipeline")
    p.add_argument("--authorization-status", default="data/domain/reviews/owner_decisions/source_authorization_status.json")
    p.add_argument("--readiness-manifest", default="data/domain/corpus_real/manifests/phase5/PHASE5_READINESS_MANIFEST.json")
    p.add_argument("--source", action="append", default=[])
    p.add_argument("--out", default=None)
    args = p.parse_args(argv)
    plan = build_incorporation_plan(args.source or None, args.authorization_status, args.readiness_manifest)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(plan, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(plan, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
