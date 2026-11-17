"""Production tokenizer build/verify helper.

The builder reads only the ``train`` split of a verified compact manifest. It
refuses validation/test material, writes a text-free sidecar and verifies the
round trip before reporting success.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

from .compact_manifest import (
    is_compact_manifest,
    iter_compact_split,
    load_compact_manifest,
    verify_compact_manifest,
)
from .corpus import load_manifest, verify_manifest
from .source_registry import license_conditions, source_registry_report, verify_source_registry
from .tokenizer import ByteBPETokenizer
from .tokenizer_v43_incremental import learn_merges_incremental
from .source_authorization import operation_gate_status

SIDECAR_FORMAT = "axyron-tokenizer-build-v1"


def _sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _manifest_is_compact(manifest_path: str) -> bool:
    try:
        return is_compact_manifest(manifest_path)
    except Exception:
        return False


def _iter_split_rows(manifest_path: str, split: str):
    if split not in ("train", "validation", "test"):
        raise ValueError(f"unsupported_manifest_split:{split}")
    if _manifest_is_compact(manifest_path):
        yield from iter_compact_split(manifest_path, split)
        return
    manifest = load_manifest(manifest_path)
    if manifest.get("version") != "atomic-corpus-manifest-v1":
        raise ValueError("unsupported_corpus_manifest")
    rows = manifest.get(split, [])
    if not isinstance(rows, list):
        raise ValueError(f"invalid_corpus_split:{split}")
    for row in rows:
        yield row


def _split_counts(manifest_path: str) -> dict:
    if _manifest_is_compact(manifest_path):
        manifest = load_compact_manifest(manifest_path)
        counts = manifest.get("counts", {})
        return {name: int(counts.get(name, 0) or 0) for name in ("train", "validation", "test", "cleaned", "input")}
    manifest = load_manifest(manifest_path)
    counts = manifest.get("counts", {})
    return {name: int(counts.get(name, 0) or 0) for name in ("train", "validation", "test", "cleaned", "input")}


def _verify_manifest(manifest_path: str) -> dict:
    if _manifest_is_compact(manifest_path):
        return verify_compact_manifest(manifest_path)
    manifest = load_manifest(manifest_path)
    digest = verify_manifest(manifest)
    return {"ok": True, "counts": manifest.get("counts", {}), "manifest_sha256": digest, "format": "legacy"}


def _load_registry(registry_path: str) -> dict:
    with open(registry_path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def _approved_sources_by_id(registry: dict) -> dict[str, dict]:
    sources = registry.get("sources")
    if not isinstance(sources, list):
        return {}
    result = {}
    for entry in sources:
        if isinstance(entry, dict) and entry.get("status") == "APPROVED":
            source_id = entry.get("id")
            if isinstance(source_id, str):
                result[source_id] = entry
    return result


def _source_policy_blockers(registry: dict) -> list[str]:
    blockers = []
    if not isinstance(registry, dict):
        return ["source_registry_format_invalid"]
    for entry in registry.get("sources", []) or []:
        if not isinstance(entry, dict) or entry.get("status") != "APPROVED":
            continue
        source_id = str(entry.get("id", "unknown"))
        license_name = str(entry.get("license", ""))
        conditions = license_conditions(license_name) if license_name else {}
        if conditions.get("copyleft") and entry.get("copyleft_review_status") != "CLEARED":
            blockers.append(f"source_{source_id}_classification_c_pending_copyleft_review")
    # Candidate and excluded registry entries are not corpus inputs. The
    # manifest/source-registry gate below verifies every actual corpus row
    # against an approved source ID, so unrelated deferred/excluded entries
    # must not prevent tokenizer construction from the approved subset.
    return sorted(set(blockers))


def _training_document_gate(manifest_path: str, registry_path: str | None) -> dict:
    gate = {
        "status": "PASS",
        "blockers": [],
        "documents_checked": 0,
        "documents_used_for_training": 0,
        "train_documents": 0,
        "validation_documents": 0,
        "test_documents": 0,
        "train_only": True,
        "validation_used": False,
        "test_used": False,
        "source_ids": [],
    }
    approved = {}
    if registry_path is not None:
        try:
            registry = _load_registry(registry_path)
            approved = _approved_sources_by_id(registry)
            gate["blockers"].extend(_source_policy_blockers(registry))
        except Exception:
            gate["blockers"].append("source_registry_unreadable")
            registry = {}
            approved = {}
    else:
        registry = {}

    try:
        counts = _split_counts(manifest_path)
        gate["train_documents"] = counts.get("train", 0)
        gate["validation_documents"] = counts.get("validation", 0)
        gate["test_documents"] = counts.get("test", 0)
        # scan all splits to enforce full traceability and non-leakage constraints
        for split in ("train", "validation", "test"):
            for row in _iter_split_rows(manifest_path, split):
                gate["documents_checked"] += 1
                source_id = row.get("source_id") or row.get("source")
                if source_id and source_id not in gate["source_ids"]:
                    gate["source_ids"].append(str(source_id))
                if split == "train":
                    gate["documents_used_for_training"] += 1
                    if registry_path is not None and approved:
                        entry = approved.get(source_id) if isinstance(source_id, str) else None
                        if entry is None:
                            entry = next((item for item in approved.values() if source_id == item.get("source_url")), None)
                        if entry is None:
                            gate["blockers"].append(f"train_source_not_approved:{row.get('id', 'unknown')}")
                            continue
                        if row.get("authorization") != entry.get("authorization_reference"):
                            gate["blockers"].append(f"train_authorization_mismatch:{row.get('id', 'unknown')}")
                        if row.get("license") != entry.get("license"):
                            gate["blockers"].append(f"train_license_mismatch:{row.get('id', 'unknown')}")
                        # explicit C/D safety: do not allow copyleft-cleared-but-unreviewed states
                        conditions = license_conditions(str(entry.get("license", "")))
                        if conditions.get("copyleft") and entry.get("copyleft_review_status") != "CLEARED":
                            gate["blockers"].append(f"train_source_copyleft_not_cleared:{row.get('id', 'unknown')}")
                else:
                    # presence is allowed in corpus manifest but never used for tokenizer training
                    pass
    except Exception:
        gate["blockers"].append("manifest_scan_failed")

    gate["source_ids"] = sorted(gate["source_ids"])
    gate["validation_used"] = False
    gate["test_used"] = False
    gate["train_only"] = gate["documents_used_for_training"] == gate["train_documents"] and not gate["validation_used"] and not gate["test_used"]
    if gate["train_documents"] < 1:
        gate["blockers"].append("train_split_empty")
    if gate["validation_documents"] < 1 or gate["test_documents"] < 1:
        gate["blockers"].append("validation_or_test_split_missing")
    if not gate["train_only"]:
        gate["blockers"].append("tokenizer_not_train_only")
    gate["blockers"] = sorted(set(gate["blockers"]))
    gate["status"] = "PASS" if not gate["blockers"] else "BLOCKED"
    return gate


def _train_texts(manifest_path: str, *, max_train_bytes: int | None):
    trained_bytes = 0
    records = 0
    for row in _iter_split_rows(manifest_path, "train"):
        text = row.get("text")
        if not isinstance(text, str) or not text:
            raise ValueError(f"train_row_text_missing:{row.get('id', 'unknown')}")
        payload = text.encode("utf-8")
        if max_train_bytes is not None and trained_bytes + len(payload) > max_train_bytes:
            remaining = max_train_bytes - trained_bytes
            if remaining <= 0:
                break
            text = payload[:remaining].decode("utf-8", errors="ignore")
            if text:
                yield text
                trained_bytes += len(text.encode("utf-8"))
                records += 1
            break
        trained_bytes += len(payload)
        records += 1
        yield text
    if records == 0:
        raise ValueError("compact_train_split_has_no_text")


def build_tokenizer(manifest_path: str, out_path: str, *, vocab_size: int = 32768,
                    source_registry: str | None = None,
                    authorization_status: str | None = None,
                    allow_unapproved_test_fixture: bool = False,
                    max_train_bytes: int | None = None,
                    special_tokens: tuple[str, ...] = ()) -> dict:
    if not isinstance(vocab_size, int) or isinstance(vocab_size, bool) or vocab_size < 256:
        raise ValueError("vocab_size_must_be_integer_at_least_256")
    if max_train_bytes is not None and (
        not isinstance(max_train_bytes, int) or isinstance(max_train_bytes, bool) or max_train_bytes < 1
    ):
        raise ValueError("max_train_bytes_must_be_positive_integer_or_none")
    if source_registry is None and not allow_unapproved_test_fixture:
        raise ValueError("source_registry_required_for_production_tokenizer")
    verification = _verify_manifest(manifest_path)
    if verification.get("ok") is not True:
        raise ValueError("manifest_verification_failed")
    if not _manifest_is_compact(manifest_path) and not allow_unapproved_test_fixture:
        raise ValueError("compact_manifest_required_for_production_tokenizer")

    # Production tokenizer generation always requires its own explicit execution
    # grant. The fixture escape hatch is limited to isolated tests without a
    # production source registry.
    fixture_mode = bool(allow_unapproved_test_fixture and source_registry is None)
    authorization_gate = None
    if not fixture_mode:
        req_sources = sorted({
            str(row.get("source_id") or row.get("source"))
            for row in _iter_split_rows(manifest_path, "train")
            if isinstance(row.get("source_id") or row.get("source"), str) and (row.get("source_id") or row.get("source"))
        })
        authorization_gate = operation_gate_status(
            authorization_status, "tokenizer", req_sources
        )
        if authorization_gate.get("status") != "PASS" or not authorization_gate.get("allowed", False):
            failures = authorization_gate.get("failures") or {"__status__": ["blocked"]}
            details = [
                f"{source_id}:{reason}"
                for source_id, reasons in failures.items()
                for reason in (reasons if isinstance(reasons, list) else [str(reasons)])
            ]
            raise ValueError("tokenizer_execution_authorization_blocked:" + ",".join(details))

    source_gate = None
    if source_registry is not None:
        source_gate = verify_source_registry(manifest_path, source_registry)
        if source_gate["status"] != "PASS":
            raise ValueError("source_registry_gate_blocked:" + ",".join(source_gate.get("blockers", [])))

    training_gate = _training_document_gate(manifest_path, source_registry)
    if source_registry is not None and training_gate["status"] != "PASS":
        raise ValueError("tokenizer_training_gate_blocked:" + ",".join(training_gate.get("blockers", [])))

    texts = _train_texts(manifest_path, max_train_bytes=max_train_bytes)
    # Only the train split reaches this incremental learner. Validation/test rows
    # are checked for provenance and isolation, never used to learn merges.
    merges = learn_merges_incremental(texts, vocab_size=vocab_size, special_tokens=special_tokens)
    tokenizer = ByteBPETokenizer(merges, special_tokens=special_tokens)
    if len(tokenizer.vocab) != vocab_size:
        raise ValueError(f"tokenizer_vocab_size_mismatch:{len(tokenizer.vocab)}!={vocab_size}")
    probe = "AxyronAtomic tokenizer verification: syntax, security, reasoning.\n" * 3
    ids = tokenizer.encode(probe)
    if not ids or tokenizer.decode(ids) != probe:
        raise ValueError("tokenizer_roundtrip_failed")
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    tokenizer_hash = tokenizer.save(str(out))
    loaded = ByteBPETokenizer.load(str(out))
    if len(loaded.vocab) != vocab_size or loaded.hash() != tokenizer_hash:
        raise ValueError("tokenizer_reload_mismatch")
    if loaded.decode(loaded.encode(probe)) != probe:
        raise ValueError("tokenizer_reload_roundtrip_failed")

    split_counts = _split_counts(manifest_path)
    train_entry = {}
    manifest_sha = verification.get("manifest_sha256")
    manifest_format = "compact" if _manifest_is_compact(manifest_path) else "legacy"
    if manifest_format == "compact":
        manifest = load_compact_manifest(manifest_path)
        train_entry = manifest.get("splits", {}).get("train", {})
        manifest_sha = manifest.get("manifest_sha256")

    sidecar = {
        "format": SIDECAR_FORMAT,
        "mode": "PRODUCTION_TRAIN_SPLIT_ONLY",
        "training_algorithm": "byte_bpe_incremental",
        "tokenizer_path": str(out),
        "tokenizer_sha256": _sha256_file(str(out)),
        "tokenizer_hash": tokenizer_hash,
        "vocab_size": len(loaded.vocab),
        "merge_count": len(loaded.merges),
        "special_tokens": list(loaded.special_tokens),
        "trained_on": ["train"],
        "validation_used": False,
        "test_used": False,
        "training_documents_used": training_gate["documents_used_for_training"],
        "train_document_count": training_gate["train_documents"],
        "validation_document_count": training_gate["validation_documents"],
        "test_document_count": training_gate["test_documents"],
        "train_only": True,
        "manifest_path": str(manifest_path),
        "manifest_format": manifest_format,
        "manifest_sha256": manifest_sha,
        "train_split_path": train_entry.get("path"),
        "train_split_sha256": train_entry.get("sha256"),
        "train_split_records": train_entry.get("records", split_counts.get("train")),
        "train_split_bytes": train_entry.get("bytes"),
        "split_counts": split_counts,
        "training_source_ids": training_gate.get("source_ids", []),
        "training_document_gate": training_gate,
        "max_train_bytes": max_train_bytes,
        "manifest_verification": {
            "ok": verification.get("ok"),
            "counts": verification.get("counts"),
            "manifest_sha256": verification.get("manifest_sha256"),
            "format": verification.get("format"),
        },
        "authorization_gate": authorization_gate,
        "source_registry_gate": source_gate,
        "source_registry_gate_status": source_gate["status"] if source_gate else "NOT_PROVIDED_TEST_FIXTURE",
        "source_registry_report": source_registry_report(source_registry) if source_registry else None,
        "roundtrip_probe_sha256": hashlib.sha256(probe.encode("utf-8")).hexdigest(),
        "roundtrip_ok": True,
        "test_fixture_allowance": bool(allow_unapproved_test_fixture and source_registry is None),
    }
    sidecar_path = str(out) + ".manifest.json"
    temporary = sidecar_path + f".tmp-{os.getpid()}"
    Path(temporary).write_text(
        json.dumps(sidecar, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    os.replace(temporary, sidecar_path)
    return sidecar


def verify_tokenizer(path: str, sidecar: str | None = None) -> dict:
    tokenizer = ByteBPETokenizer.load(path)
    sidecar_path = sidecar or (str(path) + ".manifest.json")
    result = {
        "format": "axyron-tokenizer-verify-v1",
        "tokenizer_path": str(path),
        "tokenizer_sha256": _sha256_file(str(path)),
        "tokenizer_hash": tokenizer.hash(),
        "vocab_size": len(tokenizer.vocab),
        "merge_count": len(tokenizer.merges),
        "special_tokens": list(tokenizer.special_tokens),
        "sidecar_path": sidecar_path,
        "sidecar_present": Path(sidecar_path).is_file(),
        "status": "PASS",
        "blockers": [],
    }
    if not result["sidecar_present"]:
        result["status"] = "BLOCKED"
        result["blockers"].append("tokenizer_sidecar_missing")
        return result
    payload = json.loads(Path(sidecar_path).read_text(encoding="utf-8"))
    if payload.get("format") != SIDECAR_FORMAT:
        result["status"] = "FAIL"
        result["blockers"].append("tokenizer_sidecar_format_invalid")
        return result
    checks = {
        "tokenizer_sha256": result["tokenizer_sha256"],
        "tokenizer_hash": result["tokenizer_hash"],
        "vocab_size": result["vocab_size"],
        "merge_count": result["merge_count"],
        "special_tokens": result["special_tokens"],
    }
    for key, actual in checks.items():
        if payload.get(key) != actual:
            result["blockers"].append(f"tokenizer_sidecar_mismatch:{key}")
    if payload.get("trained_on") != ["train"]:
        result["blockers"].append("tokenizer_not_trained_only_on_train")
    if payload.get("train_only") is not True:
        result["blockers"].append("tokenizer_not_train_only")
    if payload.get("validation_used") is not False or payload.get("test_used") is not False:
        result["blockers"].append("tokenizer_used_non_train_split")
    if payload.get("validation_document_count", 0) < 1 or payload.get("test_document_count", 0) < 1:
        result["blockers"].append("validation_or_test_split_missing")
    training_gate = payload.get("training_document_gate") or {}
    if training_gate.get("train_only") is not True:
        result["blockers"].append("training_document_gate_not_train_only")
    for blocker in training_gate.get("blockers", []) or []:
        result["blockers"].append(f"training_document_gate:{blocker}")
    source_status = payload.get("source_registry_gate_status")
    if source_status == "NOT_PROVIDED_TEST_FIXTURE":
        if payload.get("test_fixture_allowance") is not True:
            result["blockers"].append("tokenizer_source_registry_gate_not_pass")
    elif source_status != "PASS":
        result["blockers"].append("tokenizer_source_registry_gate_not_pass")
    result["blockers"] = sorted(set(result["blockers"]))
    if result["blockers"]:
        result["status"] = "FAIL" if any(not b.startswith("tokenizer_sidecar_missing") for b in result["blockers"]) else "BLOCKED"
        if "tokenizer_sidecar_missing" in result["blockers"]:
            result["status"] = "BLOCKED"
        elif "tokenizer_source_registry_gate_not_pass" in result["blockers"] or any(b.startswith("training_document_gate:") for b in result["blockers"]):
            result["status"] = "FAIL"
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-tokenizer")
    sub = parser.add_subparsers(dest="cmd", required=True)
    build = sub.add_parser("build", help="Train ByteBPE from the verified train split only")
    build.add_argument("--manifest", required=True)
    build.add_argument("--out", required=True)
    build.add_argument("--vocab-size", type=int, default=32768)
    build.add_argument("--source-registry", default=None)
    build.add_argument("--authorization-status", default=None)
    build.add_argument("--max-train-bytes", type=int, default=None)
    build.add_argument("--special-tokens", default="")
    build.add_argument("--allow-unapproved-test-fixture", action="store_true")
    verify = sub.add_parser("verify", help="Verify artifact and source gate sidecar")
    verify.add_argument("--tokenizer", required=True)
    verify.add_argument("--sidecar", default=None)
    args = parser.parse_args(argv)
    if args.cmd == "build":
        special_tokens = tuple(item for item in args.special_tokens.split(",") if item)
        payload = build_tokenizer(
            args.manifest, args.out, vocab_size=args.vocab_size,
            source_registry=args.source_registry,
            authorization_status=args.authorization_status,
            allow_unapproved_test_fixture=args.allow_unapproved_test_fixture,
            max_train_bytes=args.max_train_bytes,
            special_tokens=special_tokens,
        )
        print(json.dumps(payload, ensure_ascii=False))
        return payload
    payload = verify_tokenizer(args.tokenizer, args.sidecar)
    print(json.dumps(payload, ensure_ascii=False))
    return payload


if __name__ == "__main__":
    main()
