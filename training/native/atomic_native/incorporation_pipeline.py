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

from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE
from .source_authorization import execution_scope_status, report as authorization_report

PIPELINE_FORMAT = "axyron-phase6-definitive-incorporation-pipeline-v1"
TOKENIZER_VOCAB_SIZE = CANONICAL_TOKENIZER_VOCAB_SIZE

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

# Phase 6: explicit owner decisions recorded (traceable). These do NOT grant
# independent incorporation/execution authorization.
PHASE6_OWNER_DECISIONS = {
    "cisa-kev": {
        "decision": "APPROVE",
        "owner_authorization_state_expected": True,
        "incorporation_authorized_state_expected": False,
        "decision_record": "data/domain/reviews/owner_decisions/phase6/PHASE6_OWNER_DECISIONS_RECORD.json",
        "scope": "CISA KEV catalogVersion 2026.11.10 snapshot raw+derived candidate, defensive metadata only, exclusions per dossier/manifest.",
    },
    "openai-gsm8k": {
        "decision": "APPROVE",
        "owner_authorization_state_expected": True,
        "incorporation_authorized_state_expected": False,
        "decision_record": "data/domain/reviews/owner_decisions/phase6/PHASE6_OWNER_DECISIONS_RECORD.json",
        "scope": "GSM8K rev 740312ad main: train 7473 for approved internal train/validation only; test 1319 eval-only NEVER train/tokenizer.",
    },
    "python-docs-examples": {
        "decision": "DEFER",
        "owner_authorization_state_expected": False,
        "incorporation_authorized_state_expected": False,
        "decision_record": "data/domain/reviews/owner_decisions/phase6/PHASE6_OWNER_DECISIONS_RECORD.json",
        "scope": "Deferred by owner; not to be incorporated.",
    },
}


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
    owner_approved_pending_incorporation = []
    deferred = []
    for sid in requested:
        info = auth.get("sources", {}).get(sid)
        if not info:
            per_source[sid] = {"eligible_for_post_authorization_execution": False, "blockers": ["source_not_found_in_authorization_status"]}
            blocked.append(sid)
            continue
        ok = info.get("allows_incorporation") is True
        states = info.get("states") or {}
        owner_approved = states.get("owner_authorization") is True and states.get("incorporation_authorized") is not True
        phase6 = PHASE6_OWNER_DECISIONS.get(sid)
        if phase6 and phase6.get("decision") == "DEFER":
            deferred.append(sid)
        if owner_approved:
            owner_approved_pending_incorporation.append(sid)
        source_blockers = list(info.get("blockers", []))
        if owner_approved and "missing_state:incorporation_authorized" in source_blockers:
            source_blockers = [b for b in source_blockers if b != "missing_state:incorporation_authorized"]
            source_blockers.append("independent_incorporation_authorization_pending")
        per_source[sid] = {
            "eligible_for_post_authorization_execution": ok,
            "owner_approved_pending_independent_incorporation": owner_approved,
            "phase6_owner_decision": (phase6 or {}).get("decision"),
            "states": states,
            "hard_block": info.get("hard_block"),
            "block_reason": info.get("block_reason"),
            "blockers": source_blockers,
        }
        (authorized if ok else blocked).append(sid)
    # Per-source incorporation status is not an execution grant. The global
    # execution scope must explicitly include incorporation for the requested
    # sources before this prepared plan can execute.
    execution_scope = execution_scope_status(
        authorization_status, "incorporation", sorted(authorized)
    )
    global_execution_allowed = execution_scope.get("allowed") is True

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
        "execution_allowed": global_execution_allowed and len(authorized) > 0 and all(per_source[s].get("eligible_for_post_authorization_execution") for s in authorized),
        "execution_scope_gate": execution_scope,
        "independent_incorporation_authorization_granted": len(authorized) > 0,
        "authorization_status_path": authorization_status,
        "requested_sources": requested,
        "authorized_sources": authorized,
        "owner_approved_pending_independent_incorporation": owner_approved_pending_incorporation,
        "deferred_sources": deferred,
        "blocked_sources": blocked,
        "per_source": per_source,
        "phase6_owner_decisions": PHASE6_OWNER_DECISIONS,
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
            "Phase 6 owner decisions recorded: cisa-kev APPROVE, openai-gsm8k APPROVE, python-docs-examples DEFER (traceable).",
            "Owner approval does NOT grant independent incorporation/execution authorization; incorporation_authorized remains separate and required.",
            "Pipeline prepared only; acquisition/incorporation/tokenizer build must not run without full per-source authorization and verified manifests.",
            "GSM8K test/eval split (1319) must remain isolated from train/tokenizer; train pool is 7473 only.",
            "Python Docs is DEFER and must not be incorporated.",
            "PySecPatch-72K requires owner-personal gated terms acceptance before any access/download.",
            "Code Security Vulnerability Dataset and Cyberset remain blocked by rights/clearance constraints.",
            "First real training remains subject to 2026-12-01 or later and separate explicit authorization.",
        ],
    }


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-incorporation-pipeline")
    p.add_argument("--authorization-status", default="data/domain/reviews/owner_decisions/source_authorization_status.json")
    p.add_argument("--readiness-manifest", default="data/domain/corpus_real/manifests/phase6/PHASE6_READINESS_MANIFEST.json")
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
