"""Centralized owner/source authorization state for controlled corpus activation.

Fail-closed: incorporation is allowed only when every required independent state
is satisfied for a source and no hard block applies. This module never records
owner approval on behalf of the owner; it only validates/reads/writes explicit
state records provided by an authorized operator.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STATUS_FORMAT = "axyron-source-authorization-status-v1"
REQUIRED_STATES = (
    "investigation_completed",
    "legal_review_completed",
    "technical_review_completed",
    "owner_authorization",
    "snapshot_verified",
    "incorporation_authorized",
)

KNOWN_BLOCKED_SOURCES = {
    "pysecpatch-72k": "GATED_TERMS_OWNER_ACCEPTANCE_REQUIRED",
    "code-security-vulnerability-dataset": "UPSTREAM_RIGHTS_UNRESOLVED",
}


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def default_state(source_id: str, domain: str = "unspecified") -> dict[str, Any]:
    hard_block = source_id in KNOWN_BLOCKED_SOURCES
    return {
        "source_id": source_id,
        "domain": domain,
        "investigation_completed": False,
        "legal_review_completed": False,
        "technical_review_completed": False,
        "owner_authorization": False,
        "snapshot_verified": False,
        "incorporation_authorized": False,
        "hard_block": hard_block,
        "block_reason": KNOWN_BLOCKED_SOURCES.get(source_id),
        "owner_decision": "PENDING",
        "owner_authorization_reference": None,
        "legal_reviewer": None,
        "technical_reviewer": None,
        "approved_snapshot_or_commit": None,
        "approved_scope": None,
        "evidence_refs": [],
        "notes": "No autorizado por el propietario. No incorporar.",
        "updated_at": None,
    }


def load_status(path: str | Path) -> dict[str, Any]:
    p = Path(path)
    if not p.is_file():
        raise ValueError(f"authorization_status_missing:{p}")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"authorization_status_unreadable:{p}") from exc
    if not isinstance(data, dict) or data.get("format") != STATUS_FORMAT:
        raise ValueError("authorization_status_format_invalid")
    sources = data.get("sources")
    if not isinstance(sources, dict):
        raise ValueError("authorization_status_sources_invalid")
    return data


def save_status(path: str | Path, data: dict[str, Any]) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    data = dict(data)
    data["format"] = STATUS_FORMAT
    data["updated_at"] = _now()
    p.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def ensure_sources(data: dict[str, Any], source_specs: list[tuple[str, str]]) -> dict[str, Any]:
    sources = data.setdefault("sources", {})
    for sid, domain in source_specs:
        if sid not in sources or not isinstance(sources.get(sid), dict):
            sources[sid] = default_state(sid, domain)
        else:
            base = default_state(sid, domain)
            base.update({k: v for k, v in sources[sid].items() if k in base or k in {
                'owner_decision','owner_authorization_reference','legal_reviewer','technical_reviewer',
                'approved_snapshot_or_commit','approved_scope','evidence_refs','notes','updated_at','last_updated_by'}})
            sources[sid] = base
    return data


def source_blockers(entry: dict[str, Any]) -> list[str]:
    sid = str((entry or {}).get("source_id") or "unknown")
    blockers: list[str] = []
    if not isinstance(entry, dict):
        return [f"source_entry_invalid:{sid}"]
    reason = KNOWN_BLOCKED_SOURCES.get(sid)
    if reason or entry.get("hard_block") or entry.get("block_reason"):
        blockers.append(f"hard_blocked:{entry.get('block_reason') or reason or 'blocked'}")

    # Revocation is an immediate deny condition and is deliberately independent
    # of the historical approval/incorporation fields. Support both the flat
    # status fields and the structured event shape used by newer review records.
    revocation = entry.get("revocation")
    revocation_status = str(entry.get("revocation_status") or "").strip().upper()
    if entry.get("revoked") is True or revocation_status in {
        "REVOKED", "REVOKED_PENDING", "SUSPENDED", "WITHDRAWN"
    }:
        blockers.append("source_authorization_revoked")
    if isinstance(revocation, dict):
        nested_status = str(revocation.get("status") or "").strip().upper()
        if revocation.get("revoked") is True or nested_status in {
            "REVOKED", "REVOKED_PENDING", "SUSPENDED", "WITHDRAWN"
        }:
            blockers.append("source_authorization_revoked")

    for state in REQUIRED_STATES:
        if entry.get(state) is not True:
            blockers.append(f"missing_state:{state}")
    if entry.get("owner_authorization") is True:
        ref = entry.get("owner_authorization_reference")
        if not isinstance(ref, str) or len(ref.strip()) < 8:
            blockers.append("owner_authorization_reference_missing_or_invalid")
        if entry.get("owner_decision") not in ("APPROVED", "APPROVED_WITH_CONDITIONS"):
            blockers.append("owner_decision_not_approved")
    if entry.get("incorporation_authorized") is True and blockers:
        blockers.append("incorporation_authorized_inconsistent")
    out = []
    seen = set()
    for b in blockers:
        if b not in seen:
            seen.add(b); out.append(b)
    return out


def source_allows_incorporation(entry: dict[str, Any]) -> bool:
    return len(source_blockers(entry)) == 0


def report(path: str | Path) -> dict[str, Any]:
    data = load_status(path)
    sources = data.get("sources", {})
    per_source = {}
    allowed = []
    blocked = []
    for sid, entry in sorted(sources.items()):
        if not isinstance(entry, dict):
            entry = {"source_id": sid}
        b = source_blockers(entry)
        ok = len(b) == 0
        per_source[sid] = {
            "domain": entry.get("domain"),
            "states": {s: bool(entry.get(s) is True) for s in REQUIRED_STATES},
            "hard_block": bool(entry.get("hard_block")) or sid in KNOWN_BLOCKED_SOURCES,
            "block_reason": entry.get("block_reason") or KNOWN_BLOCKED_SOURCES.get(sid),
            "owner_decision": entry.get("owner_decision"),
            "owner_authorization_reference_present": bool(entry.get("owner_authorization_reference")),
            "allows_incorporation": ok,
            "blockers": b,
        }
        (allowed if ok else blocked).append(sid)
    return {
        "format": "axyron-source-authorization-report-v1",
        "status_path": str(path),
        "generated_at": _now(),
        "sources_total": len(per_source),
        "sources_allowed_for_incorporation": allowed,
        "sources_blocked_for_incorporation": blocked,
        "all_sources_blocked": len(allowed) == 0,
        "sources": per_source,
    }


def assert_incorporation_allowed(path: str | Path, source_ids: list[str] | None = None) -> dict[str, Any]:
    r = report(path)
    ids = source_ids or list(r["sources"].keys())
    failures = {}
    for sid in ids:
        info = r["sources"].get(sid)
        if not info:
            failures[sid] = ["source_not_found_in_authorization_status"]
        elif not info["allows_incorporation"]:
            failures[sid] = info["blockers"]
    result = {
        "allowed": len(failures) == 0 and len(ids) > 0,
        "requested_sources": ids,
        "failures": failures,
        "report_generated_at": r["generated_at"],
    }
    return result


def set_state(path: str | Path, source_id: str, updates: dict[str, Any], *, actor: str | None = None) -> dict[str, Any]:
    """Record explicit state updates for a source. Does not grant owner approval by itself."""
    data = load_status(path)
    sources = data.setdefault("sources", {})
    if source_id not in sources or not isinstance(sources.get(source_id), dict):
        raise ValueError(f"source_not_found:{source_id}")
    entry = sources[source_id]
    for k, v in updates.items():
        if k == 'source_id':
            continue
        entry[k] = v
    entry['updated_at'] = _now()
    if actor:
        entry['last_updated_by'] = actor
    if source_id in KNOWN_BLOCKED_SOURCES:
        entry['hard_block'] = True
        entry['block_reason'] = KNOWN_BLOCKED_SOURCES[source_id]
        entry['incorporation_authorized'] = False
    save_status(path, data)
    return {'source_id': source_id, 'allows_incorporation': source_allows_incorporation(entry), 'blockers': source_blockers(entry)}


EXECUTION_PERMISSION_FIELDS = {
    "ingestion": ("ingestion_execution_authorized", "ingestion_execution_authorization_reference"),
    "tokenizer": ("tokenizer_execution_authorized", "tokenizer_execution_authorization_reference"),
    "training": ("training_execution_authorized", "training_execution_authorization_reference"),
    "evaluation": ("evaluation_execution_authorized", "evaluation_execution_authorization_reference"),
    "publication": ("publication_authorized", "publication_authorization_reference"),
}


def _execution_scope_failures(data: dict[str, Any], operation: str,
                             source_ids: list[str]) -> dict[str, list[str]]:
    failures: dict[str, list[str]] = {}
    # Global execution must be explicitly enabled. Both an explicit shutdown
    # and a missing/malformed flag fail closed; per-source grants can never
    # implicitly enable execution.
    if data.get("execution_allowed") is not True:
        reason = "global_execution_disabled" if data.get("execution_allowed") is False else "global_execution_permission_missing_or_invalid"
        failures["__global__"] = [reason]
    enablement = data.get("execution_enablement")
    if enablement is not None:
        if not isinstance(enablement, dict):
            failures.setdefault("__global__", []).append("global_execution_enablement_invalid")
        else:
            restrictions = enablement.get("restrictions")
            if restrictions is not None:
                if not isinstance(restrictions, dict):
                    failures.setdefault("__global__", []).append("global_execution_restrictions_invalid")
                else:
                    allowed_operations = restrictions.get("allowed_operations")
                    if allowed_operations is not None:
                        if not isinstance(allowed_operations, list):
                            failures.setdefault("__global__", []).append("global_execution_allowed_operations_invalid")
                        elif operation not in allowed_operations:
                            failures.setdefault("__global__", []).append(
                                f"operation_not_in_global_execution_scope:{operation}"
                            )
                    allowed_sources = restrictions.get("allowed_sources")
                    if allowed_sources is not None:
                        if not isinstance(allowed_sources, list):
                            failures.setdefault("__global__", []).append("global_execution_allowed_sources_invalid")
                        else:
                            for source_id in sorted(set(source_ids)):
                                if source_id not in allowed_sources:
                                    failures.setdefault(source_id, []).append(
                                        "source_not_in_global_execution_scope"
                                    )
    return failures


def execution_scope_status(path: str | Path | None, operation: str,
                           source_ids: list[str]) -> dict[str, Any]:
    """Validate the global execution scope for an operation and its sources."""
    if not path:
        return {"status": "BLOCKED", "allowed": False, "operation": operation,
                "requested_sources": sorted(set(source_ids)),
                "failures": {"__status__": ["operation_authorization_status_required"]}}
    try:
        data = load_status(path)
    except Exception as exc:
        return {"status": "BLOCKED", "allowed": False, "operation": operation,
                "requested_sources": sorted(set(source_ids)),
                "failures": {"__status__": [f"operation_authorization_status_unavailable:{exc}"]}}
    failures = _execution_scope_failures(data, operation, source_ids)
    allowed = bool(source_ids) and not failures
    return {
        "status": "PASS" if allowed else "BLOCKED",
        "allowed": allowed,
        "operation": operation,
        "requested_sources": sorted(set(source_ids)),
        "failures": failures,
    }


def operation_gate_status(path: str | Path | None, operation: str,
                          source_ids: list[str]) -> dict[str, Any]:
    """Require a separate, explicit owner grant for each sensitive operation."""
    if operation not in EXECUTION_PERMISSION_FIELDS:
        return {"status": "BLOCKED", "allowed": False,
                "failures": {"__operation__": ["unknown_sensitive_operation"]}}
    if not path:
        return {"status": "BLOCKED", "allowed": False,
                "failures": {"__status__": ["operation_authorization_status_required"]}}
    try:
        data = load_status(path)
    except Exception as exc:
        return {"status": "BLOCKED", "allowed": False,
                "failures": {"__status__": [f"operation_authorization_status_unavailable:{exc}"]}}
    enabled_field, reference_field = EXECUTION_PERMISSION_FIELDS[operation]
    failures = _execution_scope_failures(data, operation, source_ids)
    sources = data.get("sources", {})
    for source_id in sorted(set(source_ids)):
        entry = sources.get(source_id)
        if not isinstance(entry, dict):
            failures.setdefault(source_id, []).append("source_not_found_in_authorization_status")
            continue
        blockers = source_blockers(entry)
        if blockers:
            failures.setdefault(source_id, []).extend(blockers)
        if entry.get(enabled_field) is not True:
            failures.setdefault(source_id, []).append(f"missing_explicit_permission:{enabled_field}")
        reference = entry.get(reference_field)
        if not isinstance(reference, str) or len(reference.strip()) < 8:
            failures.setdefault(source_id, []).append(f"missing_authorization_reference:{reference_field}")
    allowed = bool(source_ids) and not failures
    return {
        "status": "PASS" if allowed else "BLOCKED",
        "allowed": allowed,
        "operation": operation,
        "requested_sources": sorted(set(source_ids)),
        "failures": failures,
    }


def incorporation_gate_status(path: str | Path, source_ids: list[str] | None = None) -> dict[str, Any]:
    try:
        check = assert_incorporation_allowed(path, source_ids)
        return {"status": "PASS" if check["allowed"] else "BLOCKED", **check}
    except Exception as exc:
        return {"status": "BLOCKED", "allowed": False, "requested_sources": source_ids or [], "failures": {"__status__": [str(exc)]}}


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog='atomic-native-source-authorization')
    p.add_argument('--status', default='data/domain/reviews/owner_decisions/source_authorization_status.json')
    sub = p.add_subparsers(dest='cmd', required=True)
    sub.add_parser('report')
    chk = sub.add_parser('check')
    chk.add_argument('--source', action='append', default=[])
    st = sub.add_parser('set')
    st.add_argument('--source', required=True)
    st.add_argument('--field', action='append', default=[], help='key=value; bool/int/str/json')
    st.add_argument('--actor', default=None)
    args = p.parse_args(argv)
    if args.cmd == 'report':
        out = report(args.status)
    elif args.cmd == 'check':
        out = assert_incorporation_allowed(args.status, args.source or None)
        if not out['allowed']:
            print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
            raise SystemExit(2)
    else:
        updates = {}
        for item in args.field:
            if '=' not in item:
                raise SystemExit(f'invalid --field: {item}')
            k,v = item.split('=',1)
            lv = v.lower()
            if lv in ('true','false'):
                val = lv == 'true'
            else:
                try:
                    val = json.loads(v)
                except Exception:
                    val = v
            updates[k]=val
        out = set_state(args.status, args.source, updates, actor=args.actor)
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
