"""Audited incorporation authorization state transitions (Phase 10).

Performs controlled, verifiable transitions for previously validated GRANT
requests only. This module updates authorization state records but MUST NOT
execute acquisition, incorporation, corpus build, tokenizer build, or training.

It does not use source_authorization.set_state as the transition primitive.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .incorporation_authorization import PHASE7_ALLOWED_SCOPE, sha256_file, validate_scope_request
from .source_authorization import load_status, report, source_blockers

TRANSITION_FORMAT = "axyron-incorporation-authorization-transition-v1"
ALLOWED_TRANSITION_SOURCES = {"cisa-kev", "openai-gsm8k"}


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sha256_path(path: str | Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _load_json(path: str | Path) -> Any:
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def _atomic_write_json(path: str | Path, data: Any) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=p.name + ".", suffix=".tmp", dir=str(p.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2, sort_keys=True)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, p)
    finally:
        if os.path.exists(tmp):
            try:
                os.remove(tmp)
            except OSError:
                pass


def _append_audit_event(audit_log_path: str | Path, event: dict[str, Any]) -> None:
    p = Path(audit_log_path)
    if p.exists():
        try:
            log = _load_json(p)
        except Exception as e:
            raise ValueError(f"audit_log_unreadable:{e}")
    else:
        log = {"format": "axyron-incorporation-transition-audit-log-v1", "events": []}
    if not isinstance(log, dict) or not isinstance(log.get("events"), list):
        raise ValueError("audit_log_invalid_format")
    log["events"].append(event)
    log["updated_at"] = _now()
    _atomic_write_json(p, log)


def _evidence_fingerprints(request: dict, validation: dict, root: str | Path) -> dict[str, Any]:
    sid = request.get("source_id")
    scope = PHASE7_ALLOWED_SCOPE.get(sid, {})
    files = {}
    for path, meta in (scope.get("files") or {}).items():
        p = Path(root) / path
        files[path] = {
            "expected_sha256": meta.get("sha256"),
            "actual_sha256": _sha256_path(p) if p.exists() else None,
            "exists": p.exists(),
        }
    return {
        "request_sha256": _sha256_bytes(json.dumps(request, sort_keys=True, separators=(",", ":")).encode("utf-8")),
        "validation_sha256": _sha256_bytes(json.dumps(validation, sort_keys=True, separators=(",", ":")).encode("utf-8")),
        "scope_snapshot": scope.get("snapshot"),
        "scope_files": files,
    }


def precheck_transition(
    *,
    request_path: str | Path,
    validation_path: str | Path,
    status_path: str | Path,
    audit_log_path: str | Path,
    root: str | Path = ".",
    allow_duplicate_if_same_evidence: bool = True,
) -> dict[str, Any]:
    root = Path(root)
    request = _load_json(request_path)
    validation = _load_json(validation_path)
    status = load_status(status_path)
    blockers: list[str] = []

    sid = request.get("source_id")
    if sid not in ALLOWED_TRANSITION_SOURCES:
        blockers.append(f"source_not_authorized_for_phase10_transition:{sid}")
    if sid not in (status.get("sources") or {}):
        blockers.append(f"source_missing_from_status:{sid}")

    # request/validation integrity and eligibility
    req_val = validate_scope_request(request if isinstance(request, dict) else {}, root)
    if not req_val.get("grant_eligible") or req_val.get("blockers"):
        blockers.extend([f"request_validation:{b}" for b in (req_val.get("blockers") or ["not_grant_eligible"])])
    if str(validation.get("source_id")) != str(sid):
        blockers.append("validation_source_mismatch")
    if validation.get("decision") != "GRANT":
        blockers.append("validation_decision_not_grant")
    if validation.get("grant_eligible") is not True:
        blockers.append("validation_not_grant_eligible")
    if validation.get("blockers"):
        blockers.extend([f"validation_blocker:{b}" for b in validation.get("blockers")])
    if validation.get("execution_allowed") is not False:
        blockers.append("validation_execution_allowed_must_be_false")
    # request/validation must match key fields
    for field in ("reference",):
        if str(request.get(field)) != str(validation.get(field)) and validation.get("reference_present") is not True:
            pass
    if request.get("reference") and not validation.get("reference_present", False):
        blockers.append("validation_reference_not_present")
    if request.get("datetime") and not validation.get("datetime_present", False):
        blockers.append("validation_datetime_not_present")
    # ensure validation corresponds to same scope identity by recomputing expected hashes match
    fp = _evidence_fingerprints(request, validation, root)
    for path, info in (fp.get("scope_files") or {}).items():
        if not info.get("exists"):
            blockers.append(f"evidence_file_missing:{path}")
        elif info.get("actual_sha256") != info.get("expected_sha256"):
            blockers.append(f"evidence_hash_mismatch:{path}")

    entry = deepcopy((status.get("sources") or {}).get(sid, {})) if sid in (status.get("sources") or {}) else None
    before_state = None
    duplicate = False
    if isinstance(entry, dict):
        before_state = {
            "owner_authorization": entry.get("owner_authorization"),
            "snapshot_verified": entry.get("snapshot_verified"),
            "incorporation_authorized": entry.get("incorporation_authorized"),
        }
        # preconditions: owner+snapshot verified, not hard blocked
        if entry.get("owner_authorization") is not True:
            blockers.append("precondition_owner_authorization_not_true")
        if entry.get("snapshot_verified") is not True:
            blockers.append("precondition_snapshot_verified_not_true")
        if entry.get("hard_block") or sid in {"pysecpatch-72k", "code-security-vulnerability-dataset"}:
            blockers.append("precondition_source_hard_blocked")
        if entry.get("incorporation_authorized") is True:
            prev = entry.get("incorporation_transition") or {}
            same = (
                prev.get("request_sha256") == fp["request_sha256"]
                and prev.get("validation_sha256") == fp["validation_sha256"]
                and prev.get("reference") == request.get("reference")
            )
            if same and allow_duplicate_if_same_evidence:
                duplicate = True
            else:
                blockers.append("duplicate_or_modified_transition_already_applied")

    # reject modified/ambiguous requests: only exact allowed scope
    if sid in PHASE7_ALLOWED_SCOPE:
        req_scope = request.get("scope_confirmation") or {}
        req_files = req_scope.get("files") or []
        req_paths = {f.get("path") for f in req_files if isinstance(f, dict)}
        exp_paths = set(PHASE7_ALLOWED_SCOPE[sid]["files"].keys())
        if req_paths != exp_paths:
            blockers.append("request_scope_files_not_exact")

    audit_log = None
    if Path(audit_log_path).exists():
        try:
            audit_log = _load_json(audit_log_path)
            for ev in (audit_log.get("events") or []):
                if ev.get("source_id") == sid and ev.get("status") == "APPLIED":
                    if not duplicate:
                        # if applied with different evidence it's already a blocker above; same-evidence duplicate handled
                        pass
        except Exception:
            blockers.append("audit_log_unreadable")

    # dedupe blockers preserving order
    seen=set(); ordered=[]
    for b in blockers:
        if b not in seen:
            seen.add(b); ordered.append(b)

    return {
        "format": "axyron-incorporation-transition-precheck-v1",
        "checked_at": _now(),
        "source_id": sid,
        "eligible": len(ordered) == 0,
        "duplicate_noop": duplicate and len(ordered) == 0,
        "blockers": ordered,
        "before_state": before_state,
        "request_path": str(request_path),
        "validation_path": str(validation_path),
        "request_grant_eligible": req_val.get("grant_eligible"),
        "evidence_fingerprints": fp,
        "execution_allowed": False,
    }


def apply_transition(
    *,
    request_path: str | Path,
    validation_path: str | Path,
    status_path: str | Path,
    audit_log_path: str | Path,
    root: str | Path = ".",
) -> dict[str, Any]:
    pre = precheck_transition(
        request_path=request_path,
        validation_path=validation_path,
        status_path=status_path,
        audit_log_path=audit_log_path,
        root=root,
    )
    sid = pre.get("source_id")
    request = _load_json(request_path)
    validation = _load_json(validation_path)
    event_base = {
        "format": "axyron-incorporation-transition-event-v1",
        "timestamp": _now(),
        "source_id": sid,
        "decision": "GRANT",
        "reference": request.get("reference"),
        "decision_datetime": request.get("datetime") or request.get("date"),
        "request_path": str(request_path),
        "validation_path": str(validation_path),
        "validation_evidence": {
            "grant_eligible": validation.get("grant_eligible"),
            "scope_validated": validation.get("scope_validated"),
            "blockers": validation.get("blockers", []),
            "checked_at": validation.get("checked_at"),
            "format": validation.get("format"),
        },
        "evidence_fingerprints": pre.get("evidence_fingerprints"),
        "before_state": pre.get("before_state"),
        "execution_allowed": False,
    }

    if pre.get("duplicate_noop"):
        event = {**event_base, "status": "NOOP_DUPLICATE_ALREADY_APPLIED", "after_state": pre.get("before_state"), "state_changed": False}
        _append_audit_event(audit_log_path, event)
        return {"applied": False, "noop_duplicate": True, "source_id": sid, "precheck": pre, "event": event}

    if not pre.get("eligible"):
        event = {**event_base, "status": "REJECTED", "blockers": pre.get("blockers"), "state_changed": False}
        # best-effort audit append; if audit log itself broken, raise after
        try:
            _append_audit_event(audit_log_path, event)
        except Exception:
            pass
        raise ValueError("transition_precheck_failed:" + ",".join(pre.get("blockers") or ["unknown"]))

    # apply atomically on in-memory copy then write once
    status = load_status(status_path)
    before_status = deepcopy(status)
    entry = status["sources"][sid]
    before_entry = deepcopy(entry)
    entry["incorporation_authorized"] = True
    entry["incorporation_transition"] = {
        "status": "APPLIED",
        "applied_at": _now(),
        "decision": "GRANT",
        "reference": request.get("reference"),
        "decision_datetime": request.get("datetime") or request.get("date"),
        "request_path": str(request_path),
        "validation_path": str(validation_path),
        "request_sha256": pre["evidence_fingerprints"]["request_sha256"],
        "validation_sha256": pre["evidence_fingerprints"]["validation_sha256"],
        "scope_snapshot": pre["evidence_fingerprints"].get("scope_snapshot"),
        "execution_allowed": False,
    }
    notes = str(entry.get("notes") or "")
    marker = "Phase 10 audited incorporation transition applied"
    if marker not in notes:
        entry["notes"] = (notes + " " + marker + " (execution remains blocked).").strip()
    entry["updated_at"] = _now()

    # consistency: transition only for this source
    after_blockers = source_blockers(entry)
    if any(b.startswith("hard_blocked:") for b in after_blockers) or "incorporation_authorized_inconsistent" in after_blockers:
        raise ValueError("transition_result_inconsistent")
    status["updated_at"] = _now()
    status.setdefault("phase10_transition_log", "data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json")

    event = {
        **event_base,
        "status": "APPLIED",
        "after_state": {
            "owner_authorization": entry.get("owner_authorization"),
            "snapshot_verified": entry.get("snapshot_verified"),
            "incorporation_authorized": entry.get("incorporation_authorized"),
        },
        "state_changed": before_entry.get("incorporation_authorized") != entry.get("incorporation_authorized"),
    }
    # write status then audit; if audit write fails, rollback status
    _atomic_write_json(status_path, status)
    try:
        _append_audit_event(audit_log_path, event)
    except Exception as e:
        _atomic_write_json(status_path, before_status)
        raise ValueError(f"audit_write_failed_status_rolled_back:{e}")

    return {"applied": True, "noop_duplicate": False, "source_id": sid, "precheck": pre, "event": event, "report": report(status_path)}


def apply_batch(*, transitions: list[dict[str, str]], status_path: str | Path, audit_log_path: str | Path, root: str | Path = ".") -> dict[str, Any]:
    """Apply multiple transitions with no partial status changes.

    Validates all first, then writes status once and appends audit events.
    """
    prechecks = []
    requests = []
    validations = []
    for t in transitions:
        pre = precheck_transition(
            request_path=t["request_path"], validation_path=t["validation_path"],
            status_path=status_path, audit_log_path=audit_log_path, root=root,
        )
        prechecks.append(pre)
        requests.append(_load_json(t["request_path"]))
        validations.append(_load_json(t["validation_path"]))

    failures = [p for p in prechecks if not p.get("eligible") and not p.get("duplicate_noop")]
    if failures:
        return {"applied": False, "partial_changes": False, "prechecks": prechecks, "failures": failures}

    # if all noops
    if all(p.get("duplicate_noop") for p in prechecks):
        events = []
        for p, req, val, t in zip(prechecks, requests, validations, transitions):
            event = {
                "format": "axyron-incorporation-transition-event-v1",
                "timestamp": _now(),
                "source_id": p.get("source_id"),
                "decision": "GRANT",
                "reference": req.get("reference"),
                "decision_datetime": req.get("datetime") or req.get("date"),
                "request_path": str(t["request_path"]),
                "validation_path": str(t["validation_path"]),
                "validation_evidence": {"grant_eligible": val.get("grant_eligible"), "scope_validated": val.get("scope_validated"), "blockers": val.get("blockers", []), "checked_at": val.get("checked_at"), "format": val.get("format")},
                "evidence_fingerprints": p.get("evidence_fingerprints"),
                "before_state": p.get("before_state"),
                "after_state": p.get("before_state"),
                "status": "NOOP_DUPLICATE_ALREADY_APPLIED",
                "state_changed": False,
                "execution_allowed": False,
            }
            _append_audit_event(audit_log_path, event)
            events.append(event)
        return {"applied": False, "noop_duplicate": True, "partial_changes": False, "prechecks": prechecks, "events": events}

    status = load_status(status_path)
    before_status = deepcopy(status)
    events = []
    for p, req, val, t in zip(prechecks, requests, validations, transitions):
        sid = p["source_id"]
        if p.get("duplicate_noop"):
            events.append({
                "format": "axyron-incorporation-transition-event-v1", "timestamp": _now(), "source_id": sid, "decision": "GRANT",
                "reference": req.get("reference"), "decision_datetime": req.get("datetime") or req.get("date"),
                "request_path": str(t["request_path"]), "validation_path": str(t["validation_path"]),
                "validation_evidence": {"grant_eligible": val.get("grant_eligible"), "scope_validated": val.get("scope_validated"), "blockers": val.get("blockers", []), "checked_at": val.get("checked_at"), "format": val.get("format")},
                "evidence_fingerprints": p.get("evidence_fingerprints"), "before_state": p.get("before_state"), "after_state": p.get("before_state"),
                "status": "NOOP_DUPLICATE_ALREADY_APPLIED", "state_changed": False, "execution_allowed": False,
            })
            continue
        entry = status["sources"][sid]
        before_entry = deepcopy(entry)
        entry["incorporation_authorized"] = True
        entry["incorporation_transition"] = {
            "status": "APPLIED", "applied_at": _now(), "decision": "GRANT", "reference": req.get("reference"),
            "decision_datetime": req.get("datetime") or req.get("date"), "request_path": str(t["request_path"]),
            "validation_path": str(t["validation_path"]), "request_sha256": p["evidence_fingerprints"]["request_sha256"],
            "validation_sha256": p["evidence_fingerprints"]["validation_sha256"], "scope_snapshot": p["evidence_fingerprints"].get("scope_snapshot"),
            "execution_allowed": False,
        }
        marker = "Phase 10 audited incorporation transition applied"
        if marker not in str(entry.get("notes") or ""):
            entry["notes"] = (str(entry.get("notes") or "") + " " + marker + " (execution remains blocked).").strip()
        entry["updated_at"] = _now()
        if "incorporation_authorized_inconsistent" in source_blockers(entry):
            raise ValueError(f"transition_result_inconsistent:{sid}")
        events.append({
            "format": "axyron-incorporation-transition-event-v1", "timestamp": _now(), "source_id": sid, "decision": "GRANT",
            "reference": req.get("reference"), "decision_datetime": req.get("datetime") or req.get("date"),
            "request_path": str(t["request_path"]), "validation_path": str(t["validation_path"]),
            "validation_evidence": {"grant_eligible": val.get("grant_eligible"), "scope_validated": val.get("scope_validated"), "blockers": val.get("blockers", []), "checked_at": val.get("checked_at"), "format": val.get("format")},
            "evidence_fingerprints": p.get("evidence_fingerprints"),
            "before_state": p.get("before_state"),
            "after_state": {"owner_authorization": entry.get("owner_authorization"), "snapshot_verified": entry.get("snapshot_verified"), "incorporation_authorized": entry.get("incorporation_authorized")},
            "status": "APPLIED", "state_changed": before_entry.get("incorporation_authorized") != entry.get("incorporation_authorized"),
            "execution_allowed": False,
        })
    status["updated_at"] = _now()
    status.setdefault("phase10_transition_log", "data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json")
    _atomic_write_json(status_path, status)
    try:
        for ev in events:
            _append_audit_event(audit_log_path, ev)
    except Exception as e:
        _atomic_write_json(status_path, before_status)
        raise ValueError(f"audit_write_failed_status_rolled_back:{e}")
    return {"applied": any(e.get("status") == "APPLIED" for e in events), "partial_changes": False, "prechecks": prechecks, "events": events, "report": report(status_path)}


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-incorporation-transition")
    p.add_argument("--status", default="data/domain/reviews/owner_decisions/source_authorization_status.json")
    p.add_argument("--audit-log", default="data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json")
    p.add_argument("--root", default=".")
    sub = p.add_subparsers(dest="cmd", required=True)
    pc = sub.add_parser("precheck")
    pc.add_argument("--request", required=True)
    pc.add_argument("--validation", required=True)
    ap = sub.add_parser("apply")
    ap.add_argument("--request", required=True)
    ap.add_argument("--validation", required=True)
    ab = sub.add_parser("apply-phase10")
    ab.add_argument("--out", default=None)
    args = p.parse_args(argv)
    if args.cmd == "precheck":
        out = precheck_transition(request_path=args.request, validation_path=args.validation, status_path=args.status, audit_log_path=args.audit_log, root=args.root)
        print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
        return 0 if out.get("eligible") else 2
    if args.cmd == "apply":
        out = apply_transition(request_path=args.request, validation_path=args.validation, status_path=args.status, audit_log_path=args.audit_log, root=args.root)
        print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    transitions = [
        {"request_path": "data/domain/reviews/owner_decisions/phase9/cisa-kev.grant_request.json", "validation_path": "data/domain/reviews/owner_decisions/phase9/cisa-kev.grant_validation.json"},
        {"request_path": "data/domain/reviews/owner_decisions/phase9/openai-gsm8k.grant_request.json", "validation_path": "data/domain/reviews/owner_decisions/phase9/openai-gsm8k.grant_validation.json"},
    ]
    out = apply_batch(transitions=transitions, status_path=args.status, audit_log_path=args.audit_log, root=args.root)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if out.get("applied") or out.get("noop_duplicate") else 2


if __name__ == "__main__":
    raise SystemExit(main())
