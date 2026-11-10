from __future__ import annotations

import sys
from pathlib import Path
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

try:
    from .config import HF_REPO_ID
except ImportError:  # pragma: no cover
    from config import HF_REPO_ID


SENSITIVE_ENV_MARKERS = ("HF_TOKEN", "HUGGINGFACE", "TOKEN", "SECRET", "KEY", "PASSWORD")


def _now():
    return datetime.now(timezone.utc).isoformat()


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def get_hf_token_from_safe_env() -> str | None:
    # Token must come from env (Colab Secrets can be injected into env by user cell manually).
    # Never read from files, never print, never persist.
    for key in ("HF_TOKEN", "HUGGINGFACE_TOKEN", "HUGGINGFACE_HUB_TOKEN"):
        val = os.environ.get(key)
        if val and str(val).strip():
            return str(val).strip()
    return None


def verify_checkpoint_for_publish(run_dir: Path, run_summary: dict) -> dict:
    checks = {"ok": False, "errors": [], "files": {}}
    ckpt = Path(run_summary.get("checkpoint_path") or (run_dir / "checkpoint-last.pt"))
    tokenizer = run_dir / "tokenizer.json"
    lineage = run_dir / "lineage.json"
    eval_report = Path(run_summary.get("evaluation_report_path") or (run_dir / "evaluation_report.json"))
    manifest_ref = run_summary.get("manifest_sha256")
    required = [ckpt, tokenizer, lineage, eval_report, run_dir / "run_summary.json"]
    for p in required:
        checks["files"][str(p)] = p.exists()
        if not p.exists():
            checks["errors"].append(f"missing_required_file:{p.name}")
    if not run_summary.get("essential_evidence_complete"):
        checks["errors"].append("essential_evidence_incomplete")
    if not run_summary.get("checkpoint_integrity_verified"):
        checks["errors"].append("checkpoint_integrity_not_verified")
    if not run_summary.get("checkpoint_corpus_verified"):
        checks["errors"].append("checkpoint_corpus_not_verified")
    if not run_summary.get("checkpoint_lineage_native_ok"):
        checks["errors"].append("checkpoint_lineage_not_native")
    if run_summary.get("test_split_used_for_training") is not False:
        checks["errors"].append("test_split_must_not_be_used_for_training")
    if not manifest_ref:
        checks["errors"].append("manifest_sha256_missing")
    # Verify checkpoint manifest digest if present.
    ckpt_manifest = ckpt.with_suffix(ckpt.suffix + ".manifest.json")
    if ckpt.exists() and ckpt_manifest.exists():
        try:
            actual = _sha256_file(ckpt)
            meta = json.loads(ckpt_manifest.read_text(encoding="utf-8"))
            if meta.get("checkpoint_sha256") != actual:
                checks["errors"].append("checkpoint_sha256_mismatch")
            if meta.get("lineage", {}).get("initialization") != "random_normal":
                checks["errors"].append("checkpoint_manifest_lineage_not_native")
        except Exception as exc:
            checks["errors"].append(f"checkpoint_manifest_verification_error:{exc}")
    else:
        checks["errors"].append("checkpoint_manifest_missing")
    checks["ok"] = len(checks["errors"]) == 0
    return checks


def publish_verified_checkpoint(run_dir: Path, run_summary: dict, plan: dict, engine_commit: str | None,
                                prep_commit: str | None, manifest_sha256: str) -> dict:
    """Publish a verified checkpoint to HF only when enabled and safe.

    Returns a record; never raises on missing token/lib when disabled/misconfigured except caller context.
    Never includes token values.
    """
    pub = plan.get("publish") or {}
    record = {
        "enabled": bool(pub.get("enabled")),
        "attempted": False,
        "published": False,
        "timestamp_utc": _now(),
        "repo_id": pub.get("repo_id") or HF_REPO_ID,
        "run_id": run_summary.get("run_id"),
        "reason": None,
    }
    if not pub.get("enabled"):
        record["reason"] = "publish_disabled"
        return record
    gate = plan.get("release_gate") or {}
    required_gate = (
        "model_architecture_complete",
        "training_and_evaluation_complete",
        "operator_release_approved",
    )
    if not all(gate.get(key) is True for key in required_gate):
        record["reason"] = "release_gate_not_satisfied"
        record["release_gate"] = {key: gate.get(key) is True for key in required_gate}
        return record
    if not pub.get("publish_only_verified", False) or not pub.get("never_overwrite_existing_versions", False) or not pub.get("no_per_step_upload", False):
        record["reason"] = "unsafe_publish_policy"
        return record
    release_gates = plan.get("release_gates") or {}
    required_gates = ("model_architecture_complete", "training_and_evaluation_complete", "operator_release_approved")
    missing_gates = [gate for gate in required_gates if release_gates.get(gate) is not True]
    if missing_gates:
        record["reason"] = "release_gates_not_satisfied:" + ",".join(missing_gates)
        return record
    checks = verify_checkpoint_for_publish(run_dir, run_summary)
    record["verification"] = checks
    if not checks["ok"]:
        record["reason"] = "verification_failed"
        return record
    token = get_hf_token_from_safe_env()
    if not token:
        record["reason"] = "hf_token_not_found_in_safe_env"
        return record
    try:
        from huggingface_hub import HfApi
    except Exception as exc:
        record["reason"] = f"huggingface_hub_unavailable:{exc}"
        return record

    run_id = run_summary.get("run_id") or "run"
    step = run_summary.get("steps_completed")
    params = run_summary.get("parameters")
    # include UTC timestamp + random suffix to guarantee unique version path (concurrency-safe, no overwrite)
    ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    nonce = hashlib.sha256(f"{run_id}:{step}:{params}:{ts}:{os.urandom(8).hex()}".encode()).hexdigest()[:12]
    version_id = f"{run_id}-step{step}-params{params}-{ts}-{nonce}"
    path_in_repo = f"verified-runs/{version_id}"
    api = HfApi(token=token)
    repo_id = record["repo_id"]
    record["version_id"] = version_id
    record["path_in_repo"] = path_in_repo
    record["attempted"] = True
    try:
        # Must be able to verify non-existence before upload; otherwise cancel (no overwrite guarantee).
        try:
            existing = api.list_repo_files(repo_id=repo_id, repo_type="model")
        except Exception as exc:
            record["reason"] = f"cannot_verify_remote_path_existence:{type(exc).__name__}"
            return record
        prefix = path_in_repo.rstrip("/") + "/"
        if any(f == path_in_repo or f.startswith(prefix) for f in existing):
            record["reason"] = "version_already_exists_no_overwrite"
            return record

        # Build metadata files (no secrets).
        meta = {
            "model_repo": repo_id,
            "version_id": version_id,
            "run_id": run_id,
            "steps_completed": step,
            "parameters": params,
            "audited_engine_commit": run_summary.get("audited_engine_commit") or engine_commit,
            "prep_commit": prep_commit,
            "manifest_sha256": manifest_sha256,
            "model_config": run_summary.get("model_config_actual"),
            "precision": run_summary.get("precision"),
            "metrics": {
                "split_metrics": run_summary.get("split_metrics"),
                "domain_suite_metric": run_summary.get("domain_suite_metric"),
                "history": run_summary.get("history", []),
            },
            "vram_peak_allocated_gib_measured": run_summary.get("peak_vram_allocated_gib_measured"),
            "vram_peak_reserved_gib_measured": run_summary.get("peak_vram_reserved_gib_measured"),
            "test_split_used_for_training": run_summary.get("test_split_used_for_training"),
            "tokenizer_learned_from_split": run_summary.get("tokenizer_learned_from_split"),
            "integrity_verified": run_summary.get("checkpoint_integrity_verified"),
            "corpus_verified": run_summary.get("checkpoint_corpus_verified"),
            "lineage_native_ok": run_summary.get("checkpoint_lineage_native_ok"),
            "published_utc": _now(),
            "notes": [
                "Verified native checkpoint snapshot; no capabilities claimed.",
                "Independent experiment config; no weight-growth transfer claimed.",
            ],
        }
        (run_dir / "hf_publish_metadata.json").write_text(json.dumps(meta, indent=2, sort_keys=True, ensure_ascii=False), encoding="utf-8")

        # Re-check immediately before upload to reduce race window; if cannot verify, cancel.
        try:
            existing2 = api.list_repo_files(repo_id=repo_id, repo_type="model")
        except Exception as exc:
            record["reason"] = f"cannot_verify_remote_path_existence_before_upload:{type(exc).__name__}"
            return record
        if any(f == path_in_repo or f.startswith(prefix) for f in existing2):
            record["reason"] = "version_already_exists_no_overwrite"
            return record

        allow_patterns = [
            "checkpoint-last.pt", "checkpoint-last.pt.manifest.json", "tokenizer.json", "lineage.json",
            "run_summary.json", "evaluation_report.json", "domain_suite_test_only.jsonl", "hf_publish_metadata.json",
            "experiment_config.json", "resource_estimate.json", "environment.json", "error_traceback.txt",
        ]
        # upload to unique version path only after existence verified (no overwrite)
        api.upload_folder(
            folder_path=str(run_dir),
            repo_id=repo_id,
            repo_type="model",
            path_in_repo=path_in_repo,
            allow_patterns=allow_patterns,
            commit_message=f"Add verified native run {version_id} (no overwrite)",
        )
        # Post-check: confirm path exists in repo (best-effort verification; cannot rewrite history here)
        try:
            existing3 = api.list_repo_files(repo_id=repo_id, repo_type="model")
            if not any(f == path_in_repo or f.startswith(prefix) for f in existing3):
                record["reason"] = "publish_post_verification_failed"
                return record
        except Exception as exc:
            record["reason"] = f"publish_post_verification_unavailable:{type(exc).__name__}"
            record["published"] = False
            return record

        record["published"] = True
        record["reason"] = "published_verified_snapshot"
        return record
    except Exception as exc:
        record["reason"] = f"publish_failed:{type(exc).__name__}:{exc}"
        return record
