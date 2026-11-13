"""Independent incorporation authorization confirmation mechanism (PREPARED/BLOCKED).

This module validates an explicit, independent owner decision request for
incorporation scope without changing authorization state by itself. It is
fail-closed: any mismatch (scope, hashes, source, silent/implicit decision)
blocks execution.

It MUST NOT execute acquisition, incorporation, corpus build, or tokenizer build.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

FORMAT = "axyron-independent-incorporation-confirmation-v1"
ALLOWED_DECISIONS = {"GRANT", "DENY", "PENDING"}

# Phase 7 exact allowed scope (only CISA KEV and GSM8K) with verified snapshots/hashes.
PHASE7_ALLOWED_SCOPE = {
    "cisa-kev": {
        "snapshot": {
            "catalogVersion": "2026.11.10",
            "dateReleased": "2026-11-10T19:03:29.8375Z",
            "count": 1779,
        },
        "files": {
            "data/domain/staging/initial_sources_v1/cisa_kev_source.json": {
                "sha256": "41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea",
                "role": "raw_official_snapshot_json",
            },
            "data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl": {
                "sha256": "02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3",
                "records": 1779,
                "role": "derived_candidate_records_jsonl",
            },
        },
    },
    "openai-gsm8k": {
        "snapshot": {
            "dataset": "openai/gsm8k",
            "revision": "740312add88f781978c0658806c59bc2815b9866",
            "config": "main",
        },
        "files": {
            "data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl": {
                "sha256": "67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c",
                "records": 7473,
                "use": "train_pool_only_if_independently_authorized",
            },
            "data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl": {
                "sha256": "c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6",
                "records": 1319,
                "use": "eval_only_never_train_never_tokenizer",
            },
        },
    },
}


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_scope_request(request: dict[str, Any], root: str | Path = ".") -> dict[str, Any]:
    """Validate an explicit independent incorporation decision request.

    request example:
      {"decision":"GRANT","source_id":"cisa-kev","reference":"...","datetime":"...",
       "scope_confirmation":{"snapshot":{...},"files":[{"path":...,"sha256":...}]}}
    """
    root = Path(root)
    blockers: list[str] = []
    sid = request.get("source_id")
    decision = str(request.get("decision", "")).upper().strip()
    ref = request.get("reference")
    dt = request.get("datetime") or request.get("date")
    scope = request.get("scope_confirmation") or {}

    if sid not in PHASE7_ALLOWED_SCOPE:
        blockers.append(f"source_not_in_phase7_allowed_scope:{sid}")
    if decision not in ALLOWED_DECISIONS:
        blockers.append(f"invalid_decision:{decision}")
    if decision == "PENDING":
        blockers.append("decision_pending_silence_not_authorization")
    if decision == "GRANT":
        if not isinstance(ref, str) or len(ref.strip()) < 8:
            blockers.append("missing_or_invalid_reference")
        if not isinstance(dt, str) or len(dt.strip()) < 8:
            blockers.append("missing_or_invalid_datetime")
    elif decision == "DENY":
        if not isinstance(ref, str) or len(ref.strip()) < 4:
            blockers.append("missing_or_invalid_reference_for_deny")

    expected = PHASE7_ALLOWED_SCOPE.get(sid, {})
    # snapshot match (subset check)
    exp_snap = expected.get("snapshot", {})
    req_snap = scope.get("snapshot", {}) if isinstance(scope, dict) else {}
    for k, v in exp_snap.items():
        if str(req_snap.get(k)) != str(v):
            blockers.append(f"snapshot_mismatch:{k}")
    # files/hashes match
    exp_files = expected.get("files", {})
    req_files = scope.get("files") if isinstance(scope, dict) else None
    req_map = {}
    if isinstance(req_files, list):
        for f in req_files:
            if isinstance(f, dict) and f.get("path"):
                req_map[str(f["path"])] = f
    elif isinstance(req_files, dict):
        req_map = req_files
    for path, meta in exp_files.items():
        rf = req_map.get(path)
        if not rf:
            blockers.append(f"missing_scope_file:{path}")
            continue
        if str(rf.get("sha256", "")).lower() != str(meta.get("sha256", "")).lower():
            blockers.append(f"hash_mismatch:{path}")
        # verify local hash if present
        p = root / path
        if not p.exists():
            blockers.append(f"local_file_missing:{path}")
        else:
            actual = sha256_file(p)
            if actual.lower() != str(meta.get("sha256", "")).lower():
                blockers.append(f"local_hash_mismatch:{path}")

    granted = decision == "GRANT" and len(blockers) == 0
    return {
        "format": FORMAT,
        "checked_at": _now(),
        "source_id": sid,
        "decision": decision or "MISSING",
        "reference_present": bool(ref),
        "datetime_present": bool(dt),
        "scope_validated": len([b for b in blockers if b.startswith("snapshot_mismatch") or b.startswith("hash_mismatch") or b.startswith("missing_scope_file") or b.startswith("local_hash_mismatch") or b.startswith("local_file_missing")]) == 0 and sid in PHASE7_ALLOWED_SCOPE,
        "grant_eligible": granted,
        "execution_allowed": False,  # never granted by this mechanism alone
        "state_change_applied": False,
        "blockers": blockers,
        "note": "Validation only. Independent grant must be recorded in a controlled, audited state update; this tool does not set incorporation_authorized or execute incorporation.",
    }


def validate_confirmation_file(path: str | Path, root: str | Path = ".") -> dict[str, Any]:
    p = Path(path)
    if not p.exists():
        return {"format": FORMAT, "checked_at": _now(), "grant_eligible": False, "execution_allowed": False, "state_change_applied": False, "blockers": [f"confirmation_file_missing:{p}"]}
    try:
        req = json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return {"format": FORMAT, "checked_at": _now(), "grant_eligible": False, "execution_allowed": False, "state_change_applied": False, "blockers": [f"confirmation_file_invalid:{e}"]}
    # support single or multi-source request
    if isinstance(req, dict) and "requests" in req and isinstance(req["requests"], list):
        results = [validate_scope_request(r, root) for r in req["requests"]]
        return {
            "format": FORMAT,
            "checked_at": _now(),
            "multi": True,
            "results": results,
            "all_grant_eligible": all(r.get("grant_eligible") for r in results) and len(results) > 0,
            "execution_allowed": False,
            "state_change_applied": False,
            "blockers": [b for r in results for b in r.get("blockers", [])],
        }
    return validate_scope_request(req if isinstance(req, dict) else {}, root)


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-incorporation-authorization")
    sub = p.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("validate", help="Validate explicit independent incorporation confirmation (no state changes, no execution)")
    v.add_argument("--request", required=True, help="Path to JSON confirmation request")
    v.add_argument("--root", default=".")
    v.add_argument("--out", default=None)
    s = sub.add_parser("show-scope", help="Show exact allowed Phase 7 scope/hashes")
    args = p.parse_args(argv)
    if args.cmd == "show-scope":
        out = {"format": "axyron-phase7-allowed-scope-v1", "generated_at": _now(), "scope": PHASE7_ALLOWED_SCOPE, "execution_allowed": False}
    else:
        out = validate_confirmation_file(args.request, args.root)
    if getattr(args, "out", None):
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if out.get("grant_eligible") or out.get("all_grant_eligible") or args.cmd == "show-scope" else 2


if __name__ == "__main__":
    raise SystemExit(main())
