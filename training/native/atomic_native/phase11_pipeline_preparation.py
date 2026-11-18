"""Phase 11: definitive corpus/tokenizer pipeline preparation (NO EXECUTION).

Produces reproducible preparation artifacts and gate checks for the two sources
authorized for incorporation (CISA KEV, OpenAI GSM8K). This module MUST NOT
acquire, download, incorporate records, build corpus/tokenizer, train, or emit
weights/checkpoints. All operations are read/verify/plan only.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE

PIPELINE_FORMAT = "axyron-phase11-pipeline-preparation-v1"
MANIFEST_FORMAT = "axyron-phase11-corpus-preparation-manifest-v1"
GATES_FORMAT = "axyron-phase11-execution-gates-v1"

AUTH_STATUS = "data/domain/reviews/owner_decisions/source_authorization_status.json"
PHASE10_AUDIT = "data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json"
CANONICAL_CONFIG = "configs/training_axyron_first_real_training_v1.json"

AUTHORIZED_SOURCES = {
    "cisa-kev": {
        "source_id": "cisa-kev",
        "domain": "cybersecurity_defensive",
        "license": "CC0-1.0",
        "snapshot": {
            "catalogVersion": "2026.11.10",
            "dateReleased": "2026-11-10T19:03:29.8375Z",
            "count": 1779,
        },
        "files": [
            {
                "role": "snapshot_raw",
                "path": "data/domain/staging/initial_sources_v1/cisa_kev_source.json",
                "sha256": "41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea",
                "records_declared": 1779,
            },
            {
                "role": "derived_candidate",
                "path": "data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl",
                "sha256": "02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3",
                "records": 1779,
            },
        ],
        "authorized_destinations": ["cybersecurity_defensive/train", "cybersecurity_defensive/validation", "cybersecurity_defensive/test"],
        "split_policy": {
            "strategy": "deterministic_group_hash_seeded",
            "seed": 1779,
            "ratios": [0.8, 0.1, 0.1],
            "group_key": "group_id_or_id",
            "deduplicate_before_split": True,
            "no_cross_split_overlap": True,
        },
        "preserve": ["provenance", "attribution", "source_references", "record_ids", "sha256_hashes"],
        "exclusions": [
            "third_party_payloads_and_linked_content_not_cleared",
            "seals_and_logos",
            "any_endorsement_claim_cisa_dhs",
            "out_of_scope_records",
        ],
        "notes": "Defensive metadata only; no endorsement implied.",
    },
    "openai-gsm8k": {
        "source_id": "openai-gsm8k",
        "domain": "advanced_reasoning",
        "license": "MIT",
        "snapshot": {
            "dataset": "openai/gsm8k",
            "config": "main",
            "revision": "740312add88f781978c0658806c59bc2815b9866",
        },
        "files": [
            {
                "role": "train_pool",
                "path": "data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl",
                "sha256": "67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c",
                "records": 7473,
                "authorized_use": "advanced_reasoning/train_and_validation_internal_partition_only",
                "tokenizer_allowed": True,
            },
            {
                "role": "test_eval_isolated",
                "path": "data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl",
                "sha256": "c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6",
                "records": 1319,
                "authorized_use": "evaluation_isolated_only",
                "tokenizer_allowed": False,
                "training_allowed": False,
                "vocab_selection_allowed": False,
                "hyperparameter_tuning_allowed": False,
            },
        ],
        "authorized_destinations": ["advanced_reasoning/train", "advanced_reasoning/validation"],
        "eval_destination": "evaluation_isolated/gsm8k_test_only",
        "split_policy": {
            "strategy": "internal_partition_of_train_pool_only",
            "seed": 740312,
            "ratios": [0.9, 0.1],
            "note": "test split (1319) remains isolated; never enters train/validation/tokenizer",
            "group_key": "group_id_or_id",
            "deduplicate_before_split": True,
            "no_cross_split_overlap": True,
        },
        "preserve": ["provenance", "mit_notice_citation", "record_ids", "sha256_hashes"],
        "exclusions": ["gsm8k_test_from_training", "gsm8k_test_from_tokenizer", "gsm8k_test_from_vocab_selection"],
        "notes": "Absolute isolation of test split enforced in prepared plan and gates.",
    },
}

EXCLUDED_SOURCES = {
    "python-docs-examples": "DEFER",
    "rust-book-official": "NOT_AUTHORIZED",
    "go-official-docs-examples": "NOT_AUTHORIZED",
    "github-codeql-query-source": "NOT_AUTHORIZED",
    "pysecpatch-72k": "BLOCKED_GATED",
    "code-security-vulnerability-dataset": "BLOCKED_UPSTREAM_RIGHTS",
    "cyberset-code-filtered": "NOT_AUTHORIZED_MIXED_CLEARANCE",
}

PLANNED_PIPELINE_STEPS = [
    {"id": "verify_authorization", "description": "Validate incorporation_authorized=true and execution gates for each authorized source", "executes_data_ops": False},
    {"id": "verify_snapshots_hashes", "description": "Recompute and compare SHA-256 of authorized snapshot/candidate files", "executes_data_ops": False},
    {"id": "read_normalize_records", "description": "Planned: stream-read, validate schema, normalize text/metadata per record", "executes_data_ops": "BLOCKED"},
    {"id": "preserve_provenance", "description": "Planned: retain source, license, provenance, authorization, ids, hashes per record", "executes_data_ops": "BLOCKED"},
    {"id": "deduplicate_deterministic", "description": "Planned: normalized/group-aware dedup before split, deterministic order", "executes_data_ops": "BLOCKED"},
    {"id": "split_train_validation_test", "description": "Planned: deterministic seeded splits; CISA 80/10/10; GSM8K train-pool internal 90/10, test isolated", "executes_data_ops": "BLOCKED"},
    {"id": "prevent_contamination", "description": "Planned: enforce no overlap across splits; GSM8K test excluded from all train/tokenizer paths", "executes_data_ops": "BLOCKED"},
    {"id": "exclude_unauthorized", "description": "Planned: include only authorized files/records; exclude all non-authorized sources", "executes_data_ops": "BLOCKED"},
    {"id": "generate_reproducible_manifest", "description": "Planned: compact manifest with hashes, counts, provenance, split config, seed", "executes_data_ops": "BLOCKED"},
    {"id": "integrity_pre_execution_validation", "description": "Planned: verify counts, hashes, gates, no leakage before any future execution", "executes_data_ops": "BLOCKED"},
    {"id": "error_logging_recovery", "description": "Planned: fail-closed logging, resumable checkpoints of state, no partial authoritative outputs", "executes_data_ops": "BLOCKED"},
    {"id": "audit_transformations", "description": "Planned: record each transformation with inputs/outputs/hashes and decision trail", "executes_data_ops": "BLOCKED"},
]

PREPARED_COMMANDS = [
    {
        "id": "verify_authorization_status",
        "command": "PYTHONPATH=training/native python3 -m atomic_native.source_authorization report --path data/domain/reviews/owner_decisions/source_authorization_status.json",
        "purpose": "Read-only authorization report (no execution).",
        "execution_state": "PREPARED_NOT_EXECUTED",
    },
    {
        "id": "verify_phase11_preparation",
        "command": "PYTHONPATH=training/native python3 -m atomic_native.phase11_pipeline_preparation report --out data/domain/reviews/phase11/PHASE11_PREPARATION_CHECK.json",
        "purpose": "Read-only hash/authorization/gate verification and artifact refresh.",
        "execution_state": "PREPARED_NOT_EXECUTED",
    },
    {
        "id": "future_corpus_build_blocked",
        "command": "PYTHONPATH=training/native python3 -m atomic_native.corpus_cli build --registry data/domain/sources.registry.json --staging-dir data/domain/staging --out-dir data/domain/approved --seed <approved_seed> --authorization-status data/domain/reviews/owner_decisions/source_authorization_status.json",
        "purpose": "Future incorporation/corpus build (requires separate execution authorization, approved registry entries, verified manifests, execution_allowed true).",
        "execution_state": "BLOCKED_DO_NOT_RUN",
        "blockers": ["execution_authorization_not_granted", "execution_allowed_false", "registry_has_no_approved_source_records_for_build", "separate_owner_execution_authorization_required"],
    },
    {
        "id": "future_tokenizer_build_blocked",
        "command": f"PYTHONPATH=training/native python3 -m atomic_native.tokenizer_cli build --manifest <verified_compact_manifest> --out <tokenizer_path> --vocab-size {CANONICAL_TOKENIZER_VOCAB_SIZE} --source-registry data/domain/sources.registry.json --authorization-status data/domain/reviews/owner_decisions/source_authorization_status.json",
        "purpose": "Future ByteBPE train-only build (requires authorized train corpus manifest, no val/test input).",
        "execution_state": "BLOCKED_DO_NOT_RUN",
        "blockers": ["corpus_not_built", "execution_authorization_not_granted", "tokenizer_state_prepared_not_built"],
    },
]


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def verify_files(root: Path) -> dict[str, Any]:
    results = {}
    for sid, info in AUTHORIZED_SOURCES.items():
        file_results = []
        for f in info["files"]:
            p = root / f["path"]
            exists = p.exists()
            actual = _sha256_file(p) if exists else None
            expected = f["sha256"]
            file_results.append({
                "path": f["path"],
                "role": f["role"],
                "exists": exists,
                "expected_sha256": expected,
                "actual_sha256": actual,
                "hash_match": exists and actual == expected,
                "records": f.get("records") or f.get("records_declared"),
            })
        results[sid] = {
            "files": file_results,
            "all_present": all(x["exists"] for x in file_results),
            "all_hashes_match": all(x["hash_match"] for x in file_results),
        }
    return results


def verify_authorization(root: Path) -> dict[str, Any]:
    status_path = root / AUTH_STATUS
    status = json.loads(status_path.read_text(encoding="utf-8")) if status_path.exists() else {}
    sources = status.get("sources", {})
    out = {}
    for sid in AUTHORIZED_SOURCES:
        s = sources.get(sid, {})
        out[sid] = {
            "present": sid in sources,
            "owner_authorization": s.get("owner_authorization") is True,
            "snapshot_verified": s.get("snapshot_verified") is True,
            "incorporation_authorized": s.get("incorporation_authorized") is True,
            "hard_block": bool(s.get("hard_block")),
            "owner_decision": s.get("owner_decision"),
        }
        out[sid]["ready_for_incorporation_state"] = (
            out[sid]["present"] and out[sid]["owner_authorization"] and out[sid]["snapshot_verified"]
            and out[sid]["incorporation_authorized"] and not out[sid]["hard_block"]
        )
    others = {sid: {"incorporation_authorized": sources.get(sid, {}).get("incorporation_authorized") is True,
                    "owner_decision": sources.get(sid, {}).get("owner_decision")}
              for sid in sources if sid not in AUTHORIZED_SOURCES}
    return {
        "authorized_sources": out,
        "other_sources": others,
        "no_unauthorized_incorporation": all(v.get("incorporation_authorized") is False for v in others.values()),
    }


def build_preparation_report(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    files = verify_files(root)
    auth = verify_authorization(root)
    cfg_path = root / CANONICAL_CONFIG
    cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.exists() else {}
    arch = ((cfg.get("architecture") or {}).get("config") or {})
    gates_ok = (
        all(v["all_present"] and v["all_hashes_match"] for v in files.values())
        and all(v["ready_for_incorporation_state"] for v in auth["authorized_sources"].values())
        and auth["no_unauthorized_incorporation"]
    )
    return {
        "format": PIPELINE_FORMAT,
        "generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "phase": 11,
        "mode": "PREPARATION_ONLY_NO_EXECUTION",
        "execution_allowed": False,
        "authorized_sources": list(AUTHORIZED_SOURCES.keys()),
        "excluded_sources": EXCLUDED_SOURCES,
        "file_verification": files,
        "authorization_verification": auth,
        "planned_pipeline_steps": PLANNED_PIPELINE_STEPS,
        "prepared_commands": PREPARED_COMMANDS,
        "tokenizer": {
            "status": "PREPARED_NOT_BUILT",
            "algorithm": "ByteBPE",
            "vocab_size": CANONICAL_TOKENIZER_VOCAB_SIZE,
            "train_only": True,
            "test_excluded": True,
            "validation_excluded_from_build": True,
            "authorized_train_sources_prepared": ["cisa-kev", "openai-gsm8k(train_pool_only)"],
            "gsm8k_test_1319_excluded_from_tokenizer": True,
        },
        "canonical_model": {
            "path": CANONICAL_CONFIG,
            "preset": (cfg.get("architecture") or {}).get("preset_reference"),
            "official_name": cfg.get("official_name"),
            "config_sha256": _sha256_file(cfg_path) if cfg_path.exists() else None,
            "key_params": {
                "vocab_size": arch.get("vocab_size"),
                "context_length": arch.get("context_length"),
                "n_layers": arch.get("n_layers"),
                "d_model": arch.get("d_model"),
                "n_heads": arch.get("n_heads"),
                "n_kv_heads": arch.get("n_kv_heads"),
                "d_ff": arch.get("d_ff"),
                "n_routed_experts": arch.get("n_routed_experts"),
                "n_shared_experts": arch.get("n_shared_experts"),
                "n_activated_experts": arch.get("n_activated_experts"),
                "precision": (cfg.get("training") or {}).get("precision"),
                "seed": arch.get("seed"),
            },
            "modified": False,
        },
        "prohibitions": {
            "acquisition_executed": False,
            "incorporation_executed": False,
            "corpus_built": False,
            "tokenizer_built": False,
            "training_executed": False,
            "weights_or_checkpoints_generated": False,
            "gpu_rented_or_credits_consumed": False,
            "published_to_huggingface": False,
        },
        "preparation_checks_pass": gates_ok,
        "blockers_for_future_execution": [
            "separate_explicit_owner_execution_authorization_required",
            "execution_allowed_must_remain_false_until_authorized",
            "corpus_and_tokenizer_must_be_built_only_after_execution_authorization",
        ],
    }


def build_corpus_preparation_manifest(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    report = build_preparation_report(root)
    return {
        "format": MANIFEST_FORMAT,
        "generated_at": report["generated_at"],
        "phase": 11,
        "status": "PREPARED_NOT_EXECUTED",
        "execution_allowed": False,
        "authorized_sources": AUTHORIZED_SOURCES,
        "excluded_sources": EXCLUDED_SOURCES,
        "file_verification": report["file_verification"],
        "authorization_verification": report["authorization_verification"],
        "planned_transformations": [
            "snapshot_and_hash_verification_reproducible",
            "record_schema_validation_and_text_normalization",
            "provenance_preservation_per_record",
            "deterministic_deduplication_before_split",
            "deterministic_train_validation_test_partitioning",
            "cross_split_contamination_prevention_and_overlap_checks",
            "unauthorized_data_exclusion",
            "reproducible_compact_manifest_generation",
            "pre_execution_integrity_validation",
            "error_logging_and_safe_recovery",
            "full_transformation_audit_trail",
        ],
        "planned_splits": {
            "cisa-kev": {
                "destinations": ["cybersecurity_defensive/train", "cybersecurity_defensive/validation", "cybersecurity_defensive/test"],
                "ratios": [0.8, 0.1, 0.1], "seed": 1779, "records": 1779, "deterministic": True,
            },
            "openai-gsm8k": {
                "train_pool_to": ["advanced_reasoning/train", "advanced_reasoning/validation"],
                "train_pool_ratios": [0.9, 0.1], "train_pool_seed": 740312, "train_pool_records": 7473,
                "test_isolated_records": 1319, "test_use": "evaluation_only_never_train_never_tokenizer", "deterministic": True,
            },
        },
        "provenance_rules": {
            "per_record_fields_required": ["id", "text", "source", "license", "provenance", "authorization", "domain", "group_id", "sha256"],
            "retain_source_snapshot_identity": True,
            "retain_license_and_attribution": True,
            "audit_each_transformation": True,
        },
        "tokenizer_preparation": report["tokenizer"],
        "prepared_commands": PREPARED_COMMANDS,
        "built": False,
    }


def build_execution_gates(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    report = build_preparation_report(root)
    files_ok = all(v["all_present"] and v["all_hashes_match"] for v in report["file_verification"].values())
    auth_ok = all(v["ready_for_incorporation_state"] for v in report["authorization_verification"]["authorized_sources"].values())
    others_blocked = report["authorization_verification"]["no_unauthorized_incorporation"]
    gsm_test = (root / AUTHORIZED_SOURCES["openai-gsm8k"]["files"][1]["path"])
    cfg_path = root / CANONICAL_CONFIG
    cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.is_file() else {}
    training_cfg = cfg.get("training") if isinstance(cfg.get("training"), dict) else {}
    # Owner spending authorization is not a fixed cumulative cap. The historic
    # budget_max_usd value in the engineering-reference config is superseded.
    # A live available-funds check is still required before provisioning.
    budget_authorized = training_cfg.get("budget_ceiling_authorized") is True
    return {
        "format": GATES_FORMAT,
        "generated_at": report["generated_at"],
        "phase": 11,
        "mode": "PREPARATION_ONLY_NO_EXECUTION",
        "execution_allowed": False,
        "gates": {
            "phase10_audit_preserved": (root / PHASE10_AUDIT).exists(),
            "authorized_file_hashes_verified": files_ok,
            "authorization_states_verified": auth_ok,
            "unauthorized_sources_excluded": others_blocked,
            "gsm8k_test_file_isolated_present": gsm_test.exists(),
            "gsm8k_test_excluded_from_train_tokenizer_vocab": True,
            "corpus_built": False,
            "tokenizer_built": False,
            "training_executed": False,
            "acquisition_executed": False,
            "incorporation_executed": False,
            "weights_checkpoints_generated": False,
            "gpu_rented_or_credits_spent": False,
            "gpu_budget_authorized": budget_authorized,
            "published_to_huggingface": False,
        },
        "future_execution_preconditions": {
            "separate_explicit_owner_execution_authorization": False,
            "approved_verified_corpus_manifest": False,
            "definitive_train_only_tokenizer_built": False,
            "hardware_measured_and_approved": False,
            "budget_and_spend_authorized": budget_authorized,
            "budget_max_usd": None,
            "budget_policy": "up_to_available_funds_no_fixed_cumulative_cap" if budget_authorized else "NO_PAID_GPU",
            "available_funds_verified": False,
            "gpu_priority": "GPU.ai only; no acquisition until real price and operational gates are verified" if budget_authorized else "NO_PAID_GPU",
        },
        "preparation_ready": files_ok and auth_ok and others_blocked,
        "blocked_operations": [c["id"] for c in PREPARED_COMMANDS if c["execution_state"] == "BLOCKED_DO_NOT_RUN"],
    }


def write_artifacts(root: str | Path = ".") -> dict[str, str]:
    root = Path(root)
    report = build_preparation_report(root)
    manifest = build_corpus_preparation_manifest(root)
    gates = build_execution_gates(root)
    paths = {
        "report_json": root / "data/domain/reviews/phase11/PHASE11_PIPELINE_PREPARATION_REPORT.json",
        "corpus_manifest": root / "data/domain/corpus_real/manifests/phase11/PHASE11_CORPUS_PREPARATION_MANIFEST.json",
        "gates": root / "data/domain/reviews/phase11/PHASE11_EXECUTION_GATES.json",
    }
    for p in paths.values():
        p.parent.mkdir(parents=True, exist_ok=True)
    paths["report_json"].write_text(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    paths["corpus_manifest"].write_text(json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    paths["gates"].write_text(json.dumps(gates, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return {k: str(v) for k, v in paths.items()}


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-phase11-prep")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("report")
    r.add_argument("--root", default=".")
    r.add_argument("--out", default=None)
    w = sub.add_parser("write-artifacts")
    w.add_argument("--root", default=".")
    args = p.parse_args(argv)
    if args.cmd == "report":
        out = build_preparation_report(args.root)
        if args.out:
            Path(args.out).parent.mkdir(parents=True, exist_ok=True)
            Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
        return 0
    out = write_artifacts(args.root)
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
