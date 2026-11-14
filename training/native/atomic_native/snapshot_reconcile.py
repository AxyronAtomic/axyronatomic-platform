"""Materialize only owner-approved, hash-pinned source snapshots.

This is a local, offline operation. It never downloads data, changes approval
records, admits new sources, or touches evaluation-only GSM8K test data.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

from .source_authorization import operation_gate_status

FORMAT = "axyron-approved-snapshot-reconciliation-v1"
APPROVED_INPUTS = {
    "cisa-kev": "cisa_kev_candidate.jsonl",
    "openai-gsm8k": "gsm8k_train_candidate.jsonl",
}


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _safe_relative(root: Path, value: str, *, label: str) -> Path:
    relative = Path(value)
    if relative.is_absolute() or not relative.parts or ".." in relative.parts:
        raise ValueError(f"{label}_path_unsafe")
    candidate = root / relative
    if candidate.is_symlink():
        raise ValueError(f"{label}_path_symlink")
    resolved_root = root.resolve()
    resolved = candidate.resolve()
    if resolved_root not in resolved.parents:
        raise ValueError(f"{label}_path_outside_root")
    return candidate


def reconcile_approved_snapshots(repository_root: str | Path, *, apply: bool = False) -> dict:
    """Verify pinned staging files and optionally copy them into snapshots/.

    The operation is idempotent. Existing destinations are accepted only when
    their bytes match the approved SHA-256 exactly.
    """
    root = Path(repository_root).resolve()
    registry_path = root / "data/domain/sources.registry.json"
    authorization_path = root / "data/domain/reviews/owner_decisions/source_authorization_status.json"
    staging_root = root / "data/domain/staging/initial_sources_v1"
    snapshots_root = root / "data/domain/snapshots"
    if staging_root.is_symlink() or snapshots_root.is_symlink():
        raise ValueError("snapshot_root_symlink_unsafe")

    try:
        registry = json.loads(registry_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("source_registry_unreadable") from exc
    if registry.get("format") != "axyron-domain-corpus-source-registry-v1":
        raise ValueError("source_registry_format_invalid")
    entries = registry.get("sources")
    if not isinstance(entries, list):
        raise ValueError("source_registry_sources_invalid")

    by_id = {}
    for entry in entries:
        if isinstance(entry, dict) and entry.get("id") in APPROVED_INPUTS:
            if entry["id"] in by_id:
                raise ValueError(f"duplicate_approved_source:{entry['id']}")
            by_id[entry["id"]] = entry

    results = []
    blockers = []
    for source_id, input_name in APPROVED_INPUTS.items():
        entry = by_id.get(source_id)
        if not entry or entry.get("status") != "APPROVED":
            blockers.append(f"{source_id}:approved_registry_entry_missing")
            continue
        expected = entry.get("snapshot_sha256")
        if not isinstance(expected, str) or len(expected) != 64:
            blockers.append(f"{source_id}:approved_snapshot_hash_invalid")
            continue
        source = staging_root / input_name
        if (source.is_symlink() or not source.is_file()
                or staging_root.resolve() not in source.resolve().parents):
            blockers.append(f"{source_id}:staging_candidate_missing_or_unsafe")
            continue
        actual = _sha256(source)
        if actual != expected:
            blockers.append(f"{source_id}:staging_candidate_hash_mismatch")
            continue
        try:
            destination = _safe_relative(registry_path.parent, entry.get("snapshot_path", ""), label=source_id)
            if snapshots_root.resolve() not in destination.resolve().parents:
                raise ValueError(f"{source_id}_snapshot_path_outside_snapshot_root")
        except ValueError as exc:
            blockers.append(f"{source_id}:{exc}")
            continue
        if destination.exists():
            if not destination.is_file() or _sha256(destination) != expected:
                blockers.append(f"{source_id}:existing_snapshot_hash_mismatch")
                continue
            state = "already_verified"
        else:
            state = "verified_ready_to_copy"

        results.append({
            "source_id": source_id,
            "staging_file": str(source.relative_to(root)),
            "snapshot_file": str(destination.relative_to(root)),
            "expected_sha256": expected,
            "actual_sha256": actual,
            "status": state,
        })

    if not blockers:
        try:
            authorization = json.loads(authorization_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            authorization = {}
        for operation in ("ingestion", "tokenizer"):
            gate = operation_gate_status(str(authorization_path), operation, sorted(APPROVED_INPUTS))
            if not gate.get("allowed"):
                blockers.append(f"{operation}_authorization_gate_blocked")
        for source_id in APPROVED_INPUTS:
            owner_entry = authorization.get("sources", {}).get(source_id, {})
            registry_entry = by_id.get(source_id, {})
            if owner_entry.get("owner_authorization") is not True:
                blockers.append(f"{source_id}:owner_authorization_missing")
            if owner_entry.get("incorporation_authorized") is not True:
                blockers.append(f"{source_id}:incorporation_authorization_missing")
            if owner_entry.get("owner_authorization_reference") != registry_entry.get("authorization_reference"):
                blockers.append(f"{source_id}:owner_authorization_reference_mismatch")

    if apply and not blockers:
        for item in results:
            if item["status"] == "already_verified":
                continue
            source = root / item["staging_file"]
            destination = root / item["snapshot_file"]
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.parent.is_symlink():
                blockers.append(f"{item['source_id']}:snapshot_parent_symlink")
                continue
            fd, temp_name = tempfile.mkstemp(prefix=".axyron-snapshot-", dir=str(destination.parent))
            os.close(fd)
            temp_path = Path(temp_name)
            try:
                shutil.copyfile(source, temp_path)
                if _sha256(temp_path) != item["expected_sha256"]:
                    raise ValueError(f"{item['source_id']}:copied_snapshot_hash_mismatch")
                os.replace(temp_path, destination)
                item["status"] = "materialized_and_verified"
            finally:
                if temp_path.exists():
                    temp_path.unlink()

    return {
        "format": FORMAT,
        "status": "BLOCKED" if blockers else ("PASS" if apply else "READY"),
        "apply": bool(apply),
        "sources_checked": len(results),
        "sources": results,
        "blockers": sorted(set(blockers)),
        "safety": {
            "network_access": False,
            "owner_approval_modified": False,
            "registry_modified": False,
            "gsm8k_test_touched": False,
            "only_sources": sorted(APPROVED_INPUTS),
        },
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="axyron-snapshot-reconcile")
    parser.add_argument("--root", default=".")
    parser.add_argument("--apply", action="store_true", help="copy verified approved snapshots; default is check-only")
    args = parser.parse_args(argv)
    report = reconcile_approved_snapshots(args.root, apply=args.apply)
    print(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
    return 0 if report["status"] in ("READY", "PASS") else 2


if __name__ == "__main__":
    raise SystemExit(main())
