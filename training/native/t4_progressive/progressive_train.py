#!/usr/bin/env python3
"""Manual progressive native training runner; OnlineGPU is the current target provider.

- No automatic execution in notebooks.
- No pretrained/external tokenizers/teachers/distillation/ATOMIC 1.1.
- Uses verified manifest flow (train_from_manifest) only.
- Treats each ladder step/config as an independent native experiment.
- Stores resumable state and evidence in OUT_DIR (must be inside the OnlineGPU persistent volume).
- Optional HF publishing is disabled by default and only for verified checkpoints.
"""
from __future__ import annotations

import sys
from pathlib import Path
_THIS_DIR = Path(__file__).resolve().parent
if str(_THIS_DIR) not in sys.path:
    sys.path.insert(0, str(_THIS_DIR))

import argparse
import json
import os
import sys
import time
import traceback
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path

try:
    from .config import AUDITED_ENGINE_COMMIT, load_json, save_default_plan, stable_json_sha256, validate_plan, write_json
    from .evidence import append_event, checkpoint_inventory, collect_software_environment, git_head, is_persistent_out_dir, sha256_file, write_jsonl
    from .publish_hf import publish_verified_checkpoint
except ImportError:  # pragma: no cover
    from config import AUDITED_ENGINE_COMMIT, load_json, save_default_plan, stable_json_sha256, validate_plan, write_json
    from evidence import append_event, checkpoint_inventory, collect_software_environment, git_head, is_persistent_out_dir, sha256_file, write_jsonl
    from publish_hf import publish_verified_checkpoint


STATE_FILE = "progressive_state.json"
SUMMARY_FILE = "experiment_summary.json"
EVENTS_FILE = "events.jsonl"


class SafeStop(RuntimeError):
    pass


def _now():
    return datetime.now(timezone.utc).isoformat()


def _load_or_init_state(out_dir: Path, plan: dict, plan_path: Path, manifest_path: Path, engine_repo: Path, prep_repo: Path, expected_prep: str | None) -> dict:
    state_path = out_dir / STATE_FILE
    if state_path.exists():
        state = load_json(state_path)
        for key in ("audited_engine_commit", "manifest_sha256", "manifest_path", "plan_sha256"):
            if key not in state:
                raise SafeStop(f"state_missing_key:{key}")
        # prep commit coherence: if previously recorded, require match; always record/check expected if provided
        if expected_prep:
            prev = state.get("expected_prep_commit")
            if prev and prev != expected_prep:
                raise SafeStop(f"state_prep_commit_mismatch:state={prev}:expected={expected_prep}")
            state["expected_prep_commit"] = expected_prep
        return state
    manifest_sha = sha256_file(manifest_path)
    state = {
        "version": "t4-progressive-state-v1",
        "created_utc": _now(),
        "updated_utc": _now(),
        "status": "initialized",
        "audited_engine_commit": AUDITED_ENGINE_COMMIT,
        "expected_engine_commit": AUDITED_ENGINE_COMMIT,
        "engine_git_head": git_head(engine_repo),
        "expected_prep_commit": expected_prep,
        "prep_git_head": git_head(prep_repo),
        "plan_path": str(plan_path),
        "plan_sha256": stable_json_sha256(plan),
        "manifest_path": str(manifest_path),
        "manifest_sha256": manifest_sha,
        "current_index": 0,
        "completed_runs": [],
        "failed_run": None,
        "last_successful_run": None,
        "stop_reason": None,
        "notes": [
            "Different ladder sizes are independent native experiments (random init) unless weight-growth is explicitly implemented and verified.",
            "No training/publish performed by state initialization.",
        ],
    }
    write_json(state_path, state)
    return state


def _save_state(out_dir: Path, state: dict):
    state["updated_utc"] = _now()
    write_json(out_dir / STATE_FILE, state)


def _save_summary(out_dir: Path, summary: dict):
    summary["updated_utc"] = _now()
    write_json(out_dir / SUMMARY_FILE, summary)


def _cuda_snapshot():
    try:
        import torch
        if not torch.cuda.is_available():
            return {"cuda_available": False}
        free, total = torch.cuda.mem_get_info(0)
        return {
            "cuda_available": True,
            "gpu_name": torch.cuda.get_device_name(0),
            "vram_total_gib": total / (1024 ** 3),
            "vram_free_gib": free / (1024 ** 3),
            "allocated_gib": torch.cuda.memory_allocated(0) / (1024 ** 3),
            "reserved_gib": torch.cuda.memory_reserved(0) / (1024 ** 3),
            "max_allocated_gib": torch.cuda.max_memory_allocated(0) / (1024 ** 3),
            "max_reserved_gib": torch.cuda.max_memory_reserved(0) / (1024 ** 3),
        }
    except Exception as exc:
        return {"cuda_available": False, "error": str(exc)}


def _make_domain_suite(test_texts, path: Path):
    rows = []
    domains = ("software_engineering", "cybersecurity_defensive", "reasoning")
    for index, text in enumerate(test_texts):
        tokens = str(text).split()
        if len(tokens) < 8:
            continue
        prompt = " ".join(tokens[:4])
        completion = " " + " ".join(tokens[4:8])
        rows.append({"id": f"test-suite-{index}", "domain": domains[index % len(domains)], "prompt": prompt, "completion": completion})
    if not rows:
        raise SafeStop("could_not_build_domain_suite_from_test_split")
    write_jsonl(path, rows)
    return rows


def _is_ancestor(repo: Path, ancestor: str, descendant: str) -> bool | None:
    import subprocess
    try:
        subprocess.run(["git", "-C", str(repo), "merge-base", "--is-ancestor", ancestor, descendant], check=True, capture_output=True, text=True)
        return True
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 1:
            return False
        return None
    except Exception:
        return None

def _validate_runtime_requirements(engine_repo: Path, prep_repo: Path, expected_prep: str | None, out_dir: Path, require_onlinegpu: bool):
    persistent, reason = is_persistent_out_dir(out_dir)
    if not persistent:
        raise SafeStop(f"out_dir_must_be_persistent:{out_dir}:{reason}")
    engine_head = git_head(engine_repo)
    if engine_head != AUDITED_ENGINE_COMMIT:
        raise SafeStop(f"engine_commit_mismatch:expected={AUDITED_ENGINE_COMMIT}:actual={engine_head}")
    if not expected_prep or len(expected_prep) != 40 or any(ch not in '0123456789abcdefABCDEF' for ch in expected_prep):
        raise SafeStop("expected_prep_commit_required_full_40_hex")
    prep_head = git_head(prep_repo)
    if prep_head != expected_prep:
        raise SafeStop(f"prep_commit_mismatch:expected={expected_prep}:actual={prep_head}")
    rel = _is_ancestor(prep_repo, AUDITED_ENGINE_COMMIT, expected_prep)
    if rel is False:
        raise SafeStop(f"commit_relation_invalid:expected_engine_not_ancestor_of_prep:{AUDITED_ENGINE_COMMIT}:{expected_prep}")
    if rel is None:
        raise SafeStop("commit_relation_unverifiable")
    try:
        import torch
    except Exception as exc:
        raise SafeStop(f"torch_required:{exc}")
    if not torch.cuda.is_available():
        raise SafeStop("cuda_not_available")
    gpu = torch.cuda.get_device_name(0)
    provider = os.environ.get("AXYRON_GPU_PROVIDER", "").strip().lower()
    volume_root = Path(os.environ.get("AXYRON_PERSISTENT_VOLUME", "/mnt/vol")).resolve()
    if require_onlinegpu:
        if provider != "onlinegpu":
            raise SafeStop("onlinegpu_provider_marker_required:AXYRON_GPU_PROVIDER=onlinegpu")
        if not volume_root.exists() or not volume_root.is_dir():
            raise SafeStop(f"onlinegpu_persistent_volume_missing:{volume_root}")
        try:
            if os.path.commonpath((str(volume_root), str(out_dir.resolve()))) != str(volume_root):
                raise SafeStop(f"out_dir_must_be_inside_onlinegpu_persistent_volume:{volume_root}")
        except ValueError:
            raise SafeStop(f"out_dir_must_be_inside_onlinegpu_persistent_volume:{volume_root}")
    # basic CUDA op check
    a = torch.randn((32, 32), device="cuda", dtype=torch.float16)
    b = torch.randn((32, 32), device="cuda", dtype=torch.float16)
    c = torch.matmul(a, b)
    if not (c.is_cuda and c.dtype == torch.float16):
        raise SafeStop("cuda_fp16_op_check_failed")
    return {"engine_head": engine_head, "prep_head": prep_head, "gpu_name": gpu, "gpu_provider": provider or "unverified", "persistent_volume": str(volume_root), "cuda_ok": True, "engine_is_ancestor_of_prep": rel}


def _headroom_ok(pre_free_gib: float, peak_alloc_gib: float, peak_reserved_gib: float, post_free_gib: float,
                  total_gib: float, min_headroom_gib: float = 1.0, min_headroom_ratio: float = 0.10) -> tuple[bool, dict]:
    """Decide scaling headroom from real CUDA measurements (not proxies).

    Considers: VRAM free before run, allocated/reserved peaks measured, and free after run.
    Does NOT use (total - allocated peak) alone as margin because reserved/caching/fragmentation matter.
    """
    if total_gib <= 0:
        return False, {"ok": False, "reason": "invalid_total_vram"}
    required = max(min_headroom_gib, total_gib * min_headroom_ratio)
    # Conservative real margins
    margin_after_free = float(post_free_gib) - 0.0
    margin_vs_reserved_peak = float(total_gib) - float(peak_reserved_gib)
    margin_vs_alloc_peak = float(total_gib) - float(peak_alloc_gib)
    ok = (
        pre_free_gib >= required and
        post_free_gib >= required and
        margin_vs_reserved_peak >= required and
        margin_vs_alloc_peak >= required
    )
    detail = {
        "ok": ok,
        "required_margin_gib": required,
        "pre_free_gib_measured": float(pre_free_gib),
        "post_free_gib_measured": float(post_free_gib),
        "peak_allocated_gib_measured": float(peak_alloc_gib),
        "peak_reserved_gib_measured": float(peak_reserved_gib),
        "total_gib_measured": float(total_gib),
        "margin_total_minus_peak_alloc_gib": margin_vs_alloc_peak,
        "margin_total_minus_peak_reserved_gib": margin_vs_reserved_peak,
        "note": "headroom uses measured free/allocated/reserved/peaks; not total-minus-allocated alone",
    }
    return ok, detail




def _assert_finite_metrics(split_metrics: dict, history: list) -> tuple[bool, str | None]:
    import math
    def bad_number(v):
        try:
            f = float(v)
            return (not math.isfinite(f))
        except Exception:
            return True
    for split in ("train", "validation", "test"):
        m = (split_metrics or {}).get(split)
        if not m:
            continue
        if bad_number(m.get("loss")) or bad_number(m.get("perplexity")):
            return False, f"non_finite_split_metric:{split}"
    for item in (history or []):
        for k in ("train", "validation", "train_batch_loss", "loss"):
            if k in item and bad_number(item.get(k)):
                return False, f"non_finite_history_metric:{k}"
    return True, None

def run_progressive(plan_path: Path, manifest_path: Path, out_dir: Path, engine_repo: Path, prep_repo: Path,
                    expected_prep: str | None = None, max_runs: int | None = None, require_onlinegpu: bool = True,
                    require_persistent_out_dir: bool = True) -> dict:
    plan = load_json(plan_path)
    errors = validate_plan(plan)
    if errors:
        raise SafeStop("invalid_plan:" + ",".join(errors))
    out_dir.mkdir(parents=True, exist_ok=True)
    if require_persistent_out_dir:
        persistent, reason = is_persistent_out_dir(out_dir)
        if not persistent:
            raise SafeStop(f"out_dir_must_be_persistent:{out_dir}:{reason}")
    runtime = _validate_runtime_requirements(engine_repo, prep_repo, expected_prep, out_dir, require_onlinegpu=require_onlinegpu and plan.get("safety", {}).get("require_onlinegpu", True))
    state = _load_or_init_state(out_dir, plan, plan_path, manifest_path, engine_repo, prep_repo, expected_prep)
    if state.get("plan_sha256") != stable_json_sha256(plan):
        raise SafeStop("plan_sha256_mismatch_resume_requires_same_plan")
    if state.get("manifest_sha256") != sha256_file(manifest_path):
        raise SafeStop("manifest_sha256_mismatch_resume_requires_same_manifest")
    if state.get("audited_engine_commit") != AUDITED_ENGINE_COMMIT:
        raise SafeStop("audited_engine_commit_mismatch_in_state")
    if state.get("engine_git_head") and state.get("engine_git_head") != runtime.get("engine_head"):
        raise SafeStop("state_engine_git_head_mismatch")
    if state.get("expected_prep_commit") and expected_prep and state.get("expected_prep_commit") != expected_prep:
        raise SafeStop("state_prep_commit_mismatch")
    # Resume coherence: if any run checkpoint exists, require its integrity/lineage verifiable before continuing.
    from atomic_native.torch_train import read_training_checkpoint as _read_ckpt
    for cr in (state.get("completed_runs") or []):
        rid = cr.get("run_id")
        if not rid: continue
        ck = out_dir / "runs" / rid / "checkpoint-last.pt"
        if ck.exists():
            rec = _read_ckpt(str(ck))
            lineage = (rec.get("payload") or {}).get("lineage") or {}
            if not rec.get("integrity_verified") or lineage.get("initialization") not in ("random", "random_normal") or lineage.get("pretrained_weights_used") is not False:
                raise SafeStop(f"resume_checkpoint_integrity_or_lineage_invalid:{rid}")

    sys.path.insert(0, str(engine_repo / "training" / "native"))
    import torch
    from atomic_native.config import AtomicModelConfig
    from atomic_native.corpus import load_manifest, verify_manifest
    from atomic_native.dataset import assert_no_contamination, load_split_texts
    from atomic_native.evaluate import evaluate_splits, load_eval_suite, run_domain_suite, write_evaluation_report
    from atomic_native.inference import generate_text, load_inference_checkpoint
    from atomic_native.resource_estimate import estimate_for_config, required_memory_gib
    from atomic_native.tokenizer import ByteBPETokenizer
    from atomic_native.torch_train import train_from_manifest

    manifest = load_manifest(str(manifest_path))
    manifest_hash = verify_manifest(manifest)
    assert_no_contamination(manifest)
    train_texts = load_split_texts(str(manifest_path), "train")
    validation_texts = load_split_texts(str(manifest_path), "validation")
    test_texts = load_split_texts(str(manifest_path), "test")
    if not (train_texts and validation_texts and test_texts):
        raise SafeStop("manifest_splits_must_be_nonempty")

    summary = {
        "plan_version": plan.get("plan_version"),
        "status": "running",
        "started_utc": state.get("started_utc") or _now(),
        "finished_utc": None,
        "audited_engine_commit": AUDITED_ENGINE_COMMIT,
        "engine_git_head": runtime.get("engine_head"),
        "expected_prep_commit": expected_prep,
        "prep_git_head": runtime.get("prep_head"),
        "plan_path": str(plan_path),
        "plan_sha256": state.get("plan_sha256"),
        "manifest_path": str(manifest_path),
        "manifest_sha256": manifest_hash,
        "out_dir": str(out_dir.resolve()),
        "out_dir_persistent": is_persistent_out_dir(out_dir)[0],
        "environment_initial": collect_software_environment(engine_repo),
        "ladder_total": len(plan["ladder"]),
        "completed_runs": list(state.get("completed_runs", [])),
        "failed_run": state.get("failed_run"),
        "stop_reason": None,
        "max_viable_run_id": None,
        "publish_records": list(state.get("publish_records", [])),
        "evidence_files": {
            "state": str(out_dir / STATE_FILE),
            "events": str(out_dir / EVENTS_FILE),
            "summary": str(out_dir / SUMMARY_FILE),
        },
        "no_gpu_training_claimed": False,
    }
    state.setdefault("started_utc", summary["started_utc"])
    state["status"] = "running"
    _save_state(out_dir, state)
    _save_summary(out_dir, summary)
    append_event(out_dir / EVENTS_FILE, {"event": "start", "runtime": runtime, "manifest_sha256": manifest_hash})

    runs_done_this_call = 0
    ladder = plan["ladder"]
    idx = int(state.get("current_index", 0))
    while idx < len(ladder):
        if max_runs is not None and runs_done_this_call >= max_runs:
            summary["stop_reason"] = "max_runs_reached_for_this_invocation"
            state["stop_reason"] = summary["stop_reason"]
            state["status"] = "paused"
            break
        step = deepcopy(ladder[idx])
        run_id = step["id"]
        run_dir = out_dir / "runs" / run_id
        run_dir.mkdir(parents=True, exist_ok=True)
        resume_ckpt = run_dir / "checkpoint-last.pt"
        resuming = resume_ckpt.exists()
        append_event(out_dir / EVENTS_FILE, {"event": "run_start", "run_id": run_id, "index": idx, "resuming": resuming, "cuda": _cuda_snapshot()})

        # Build model config and proxy estimate (never claim as measured peak).
        tok_cfg = step.get("tokenizer") or {}
        vocab_size_arg = int(tok_cfg.get("vocab_size", 300))
        preview_tok = ByteBPETokenizer.train(train_texts, vocab_size=vocab_size_arg)
        mcfg = dict(step.get("model_config_kwargs") or {})
        mcfg["vocab_size"] = len(preview_tok)
        model_config = AtomicModelConfig(**mcfg)
        tcfg = dict(step.get("training") or {})
        precision = tcfg.get("precision", "fp16")
        estimate = estimate_for_config(model_config, batch_size=int(tcfg.get("batch_size", 1)), precision=precision)
        req = required_memory_gib(estimate, 0.1)
        torch.cuda.reset_peak_memory_stats()
        pre = _cuda_snapshot()
        pre_free = float(pre.get("vram_free_gib", 0.0) or 0.0)
        pre_total = float(pre.get("vram_total_gib", 0.0) or 0.0)
        if tcfg.get("enforce_memory_check", True) and pre_free < req:
            fail = {"run_id": run_id, "index": idx, "stage": "precheck", "error": "insufficient_free_vram_for_proxy_estimate", "required_with_margin_gib_proxy": req, "free_vram_gib_measured": pre_free, "total_vram_gib_measured": pre_total, "model_config": model_config.to_dict(), "parameters_estimate": estimate.parameters, "is_proxy": True}
            state["failed_run"] = fail
            state["status"] = "stopped"
            state["stop_reason"] = "insufficient_memory_precheck"
            summary["failed_run"] = fail
            summary["stop_reason"] = state["stop_reason"]
            summary["status"] = "stopped"
            append_event(out_dir / EVENTS_FILE, {"event": "run_stopped", **fail})
            _save_state(out_dir, state); _save_summary(out_dir, summary)
            return summary
        # Pre-run VRAM probe (minimal allocations) to capture measured signal before full run.
        probe = {"ok": False}
        try:
            torch.cuda.reset_peak_memory_stats()
            probe_model = None
            try:
                # tiny temporary tensor proportional to context/width as cheap probe (not training peak)
                probe_tokens = torch.randint(0, max(2, mcfg["vocab_size"]), (1, min(8, mcfg["context_length"])), device="cuda")
                _ = probe_tokens.float().sum()
                torch.cuda.synchronize()
            finally:
                del probe_tokens
            probe = {"ok": True, "max_allocated_gib_measured": torch.cuda.max_memory_allocated(0)/(1024**3), "max_reserved_gib_measured": torch.cuda.max_memory_reserved(0)/(1024**3), "is_training_peak": False}
        except Exception as exc:
            probe = {"ok": False, "error": str(exc), "traceback": traceback.format_exc()}
            fail = {"run_id": run_id, "index": idx, "stage": "vram_probe", "error": "vram_probe_failed", "detail": str(exc), "cuda": _cuda_snapshot()}
            state["failed_run"] = fail; state["status"] = "stopped"; state["stop_reason"] = "vram_probe_failed"
            summary["failed_run"] = fail; summary["stop_reason"] = state["stop_reason"]; summary["status"] = "stopped"
            append_event(out_dir / EVENTS_FILE, {"event": "run_stopped", **fail})
            _save_state(out_dir, state); _save_summary(out_dir, summary)
            return summary

        train_cfg = {
            "steps": int(tcfg.get("steps", 2)),
            "batch_size": int(tcfg.get("batch_size", 1)),
            "grad_accum_steps": int(tcfg.get("grad_accum_steps", 1)),
            "learning_rate": float(tcfg.get("learning_rate", 3e-4)),
            "eval_interval": int(tcfg.get("eval_interval", 1)),
            "eval_batches": int(tcfg.get("eval_batches", 1)),
            "checkpoint_interval": int(tcfg.get("checkpoint_interval", 1)),
            "warmup_steps": int(tcfg.get("warmup_steps", 0)),
            "scheduler_type": tcfg.get("scheduler", "cosine"),
            "precision": precision,
            "max_grad_norm": float(tcfg.get("max_grad_norm", 1.0)),
            "min_lr_ratio": float(tcfg.get("min_lr_ratio", 0.1)),
            "device": tcfg.get("device", "cuda"),
            "enforce_memory_check": bool(tcfg.get("enforce_memory_check", True)),
            "allow_memory_override": bool(plan.get("safety", {}).get("allow_memory_override", False) and tcfg.get("allow_memory_override", False)),
        }
        if resume_ckpt.exists():
            train_cfg["resume"] = str(resume_ckpt)
        run_started = time.time()
        torch.cuda.reset_peak_memory_stats()
        try:
            result = train_from_manifest(
                str(manifest_path), output_dir=str(run_dir), tokenizer_out=str(run_dir / "tokenizer.json"),
                vocab_size=vocab_size_arg, config_kwargs={k: v for k, v in mcfg.items() if k != "vocab_size"},
                **train_cfg,
            )
            torch.cuda.synchronize()
        except Exception as exc:
            err = str(exc)
            is_mem = isinstance(exc, (getattr(torch.cuda, "OutOfMemoryError", RuntimeError), RuntimeError)) and ("out of memory" in err.lower() or "insufficient_free_memory" in err)
            fail = {"run_id": run_id, "index": idx, "stage": "training", "error": err, "error_type": type(exc).__name__, "traceback": traceback.format_exc(), "is_memory_error": bool(is_mem), "cuda_after_error": _cuda_snapshot(), "model_config": model_config.to_dict(), "training": train_cfg, "estimate_proxy": {"required_with_margin_gib": req, "parameters": estimate.parameters, "is_proxy": True}}
            state["failed_run"] = fail
            state["status"] = "stopped"
            state["stop_reason"] = "memory_error" if is_mem else "training_error"
            summary["failed_run"] = fail
            summary["stop_reason"] = state["stop_reason"]
            summary["status"] = "stopped"
            append_event(out_dir / EVENTS_FILE, {"event": "run_failed", **{k: v for k, v in fail.items() if k != "traceback"}, "traceback_path": str(run_dir / "error_traceback.txt")})
            (run_dir / "error_traceback.txt").write_text(traceback.format_exc(), encoding="utf-8")
            _save_state(out_dir, state); _save_summary(out_dir, summary)
            return summary
        run_elapsed = time.time() - run_started
        peak_alloc = torch.cuda.max_memory_allocated(0) / (1024 ** 3)
        peak_reserved = torch.cuda.max_memory_reserved(0) / (1024 ** 3)
        post = _cuda_snapshot()
        post_free = float(post.get("vram_free_gib", 0.0) or 0.0)

        # Final evaluation on reserved test split AFTER training.
        tokenizer = result["tokenizer"]
        checkpoint = run_dir / "checkpoint-last.pt"
        model, ckpt_meta = load_inference_checkpoint(str(checkpoint), tokenizer, device=train_cfg["device"])
        split_metrics = evaluate_splits(model, tokenizer, {"train": train_texts, "validation": validation_texts, "test": test_texts}, device=train_cfg["device"])
        suite_path = run_dir / "domain_suite_test_only.jsonl"
        _make_domain_suite(test_texts, suite_path)
        suite = load_eval_suite(str(suite_path))
        domain_report = run_domain_suite(model, tokenizer, suite, device=train_cfg["device"], max_new_tokens=int(step.get("evaluation", {}).get("max_new_tokens", 8)), seed=mcfg.get("seed", 42))
        eval_report_path = run_dir / "evaluation_report.json"
        write_evaluation_report(str(eval_report_path), {"split_metrics": split_metrics, "domain_suite": domain_report, "domain_suite_source": "derived_from_reserved_test_split_only", "test_split_used_for_training": False})
        sample_generation = generate_text(model, tokenizer, "authorized test prompt", max_new_tokens=int(step.get("evaluation", {}).get("max_new_tokens", 8)), temperature=0.8, top_k=20, device=train_cfg["device"], seed=7)

        # Explicit finite checks (train/val losses/metrics and history). Stop scaling on NaN/Inf/invalid.
        finite_ok, finite_reason = _assert_finite_metrics(split_metrics, result.get("history", []))
        if not finite_ok:
            fail = {"run_id": run_id, "index": idx, "stage": "metrics_validation", "error": finite_reason, "split_metrics": split_metrics}
            state["failed_run"] = fail; state["status"] = "stopped"; state["stop_reason"] = "non_finite_or_invalid_metrics"
            summary["failed_run"] = fail; summary["stop_reason"] = state["stop_reason"]; summary["status"] = "stopped"
            append_event(out_dir / EVENTS_FILE, {"event": "run_stopped", **fail})
            _save_state(out_dir, state); _save_summary(out_dir, summary)
            return summary

        # Integrity/lineage checks for publish eligibility.
        from atomic_native.torch_train import read_training_checkpoint
        ckpt_record = read_training_checkpoint(str(checkpoint))
        integrity_ok = bool(ckpt_record.get("integrity_verified"))
        corpus_verified = bool(ckpt_record.get("corpus_verified"))
        lineage = (ckpt_record.get("payload") or {}).get("lineage") or {}
        lineage_ok = lineage.get("initialization") in ("random", "random_normal") and lineage.get("base_weights") is None and lineage.get("teacher_model") is None and lineage.get("atomic_1_1_used") is False and lineage.get("pretrained_weights_used") is False
        essential_ok = integrity_ok and corpus_verified and lineage_ok and split_metrics.get("test") is not None and finite_ok

        run_summary = {
            "run_id": run_id, "index": idx, "kind": step.get("kind", "train"), "resumed": resuming,
            "description": step.get("description"),
            "independent_experiment": True,
            "weights_carried_from_previous_run": False,
            "started_utc": _now(), "elapsed_seconds": run_elapsed,
            "model_config_actual": model.config.to_dict(), "parameters": result.get("parameters"),
            "precision": result.get("precision"), "steps_completed": result.get("step"),
            "history": result.get("history", []),
            "split_metrics": split_metrics, "domain_suite_metric": domain_report.get("metric"),
            "prompt_tokens_included_in_loss": domain_report.get("prompt_tokens_included_in_loss"),
            "test_split_used_for_training": False,
            "corpus_verified": result.get("corpus_verified"),
            "tokenizer_learned_from_split": "train",
            "manifest_sha256": manifest_hash,
            "resource_estimate_proxy": {"parameters": estimate.parameters, "required_with_margin_gib": req, "total_estimate_gib": estimate.total_estimate_gib, "activation_estimate_gib": estimate.activation_estimate_gib, "is_proxy": True, "activation_is_measured_peak": False},
            "vram_before_gib_measured": pre,
            "vram_probe": probe,
            "peak_vram_allocated_gib_measured": peak_alloc,
            "peak_vram_reserved_gib_measured": peak_reserved,
            "peak_vram_is_measured": True,
            "headroom_after_peak_gib_measured": (pre_total - peak_alloc) if pre_total else None,
            "vram_free_before_gib_measured": pre_free,
            "vram_free_after_gib_measured": post_free,
            "checkpoint_path": str(checkpoint),
            "checkpoint_integrity_verified": integrity_ok,
            "checkpoint_corpus_verified": corpus_verified,
            "checkpoint_lineage_native_ok": lineage_ok,
            "essential_evidence_complete": essential_ok,
            "evaluation_report_path": str(eval_report_path),
            "sample_generation": sample_generation,
            "checkpoints": checkpoint_inventory(run_dir),
            "memory_check": result.get("memory_check"),
            "cuda_after": _cuda_snapshot(),
        }
        write_json(run_dir / "run_summary.json", run_summary)

        if not essential_ok:
            fail = {"run_id": run_id, "index": idx, "stage": "verification", "error": "essential_evidence_or_integrity_incomplete", "run_summary_path": str(run_dir / "run_summary.json")}
            state["failed_run"] = fail; state["status"] = "stopped"; state["stop_reason"] = "verification_failed"
            summary["failed_run"] = fail; summary["stop_reason"] = state["stop_reason"]; summary["status"] = "stopped"
            append_event(out_dir / EVENTS_FILE, {"event": "run_stopped", **fail})
            _save_state(out_dir, state); _save_summary(out_dir, summary)
            return summary

        # Publish (optional, interval-based, verified only, no overwrite, never per-step).
        publish_record = {"enabled": False, "attempted": False}
        pub = plan.get("publish") or {}
        every_n = int(pub.get("every_n_successful_runs") or 0)
        if pub.get("enabled") and every_n > 0 and ((len(state.get("completed_runs", [])) + 1) % every_n == 0):
            publish_record["enabled"] = True
            publish_record = publish_verified_checkpoint(
                run_dir=run_dir, run_summary=run_summary, plan=plan,
                engine_commit=runtime.get("engine_head"), prep_commit=runtime.get("prep_head"),
                manifest_sha256=manifest_hash,
            )
            state.setdefault("publish_records", []).append(publish_record)
            summary.setdefault("publish_records", []).append(publish_record)
            append_event(out_dir / EVENTS_FILE, {"event": "publish", "run_id": run_id, "record": publish_record})

        # Mark success and decide whether to continue scaling.
        state.setdefault("completed_runs", []).append({"run_id": run_id, "index": idx, "status": "success", "peak_vram_allocated_gib_measured": peak_alloc, "parameters": run_summary.get("parameters"), "publish": publish_record})
        state["last_successful_run"] = run_id
        state["max_viable_run_id"] = run_id
        summary["completed_runs"] = list(state["completed_runs"])
        summary["max_viable_run_id"] = run_id
        summary["last_successful_run"] = run_id
        _save_state(out_dir, state); _save_summary(out_dir, summary)
        append_event(out_dir / EVENTS_FILE, {"event": "run_success", "run_id": run_id, "index": idx, "peak_vram_allocated_gib_measured": peak_alloc, "headroom_after_peak_gib_measured": run_summary.get("headroom_after_peak_gib_measured")})

        # Do not continue scaling if headroom unsafe for next larger config (real measured margins).
        headroom_ok, headroom_detail = _headroom_ok(pre_free, peak_alloc, peak_reserved, post_free, pre_total)
        run_summary["headroom_decision"] = headroom_detail
        # store measured after-run free as well
        run_summary["vram_after_gib_measured"] = post
        next_idx = idx + 1
        if next_idx >= len(ladder):
            summary["stop_reason"] = "ladder_complete"
            state["stop_reason"] = summary["stop_reason"]
            state["status"] = "completed"
            state["current_index"] = next_idx
            break
        if not headroom_ok:
            summary["stop_reason"] = "insufficient_measured_vram_headroom_for_next_config"
            state["stop_reason"] = summary["stop_reason"]
            state["status"] = "stopped_safe"
            state["current_index"] = next_idx
            append_event(out_dir / EVENTS_FILE, {"event": "scaling_stopped", "run_id": run_id, "reason": summary["stop_reason"], "headroom": headroom_detail})
            break
        idx = next_idx
        state["current_index"] = idx
        runs_done_this_call += 1
        _save_state(out_dir, state); _save_summary(out_dir, summary)

    summary["finished_utc"] = _now() if summary.get("status") != "running" else summary.get("finished_utc")
    summary["status"] = state.get("status", summary.get("status", "unknown"))
    summary["completed_runs"] = list(state.get("completed_runs", []))
    summary["no_gpu_training_claimed"] = False
    _save_state(out_dir, state); _save_summary(out_dir, summary)
    return summary


def main(argv=None):
    p = argparse.ArgumentParser(prog="progressive_train")
    sub = p.add_subparsers(dest="cmd", required=True)
    ip = sub.add_parser("init-plan")
    ip.add_argument("--out", required=True)
    ip.add_argument("--publish-enabled", action="store_true")
    rp = sub.add_parser("run")
    rp.add_argument("--engine-repo-root", required=True)
    rp.add_argument("--prep-repo-root", required=True)
    rp.add_argument("--expected-prep-commit")
    rp.add_argument("--plan", required=True)
    rp.add_argument("--manifest", required=True)
    rp.add_argument("--out-dir", required=True)
    rp.add_argument("--max-runs", type=int)
    rp.add_argument("--no-require-onlinegpu", dest="require_onlinegpu", action="store_false")
    rp.set_defaults(require_onlinegpu=True)
    args = p.parse_args(argv)
    if args.cmd == "init-plan":
        plan = save_default_plan(args.out, publish_enabled=args.publish_enabled)
        print(json.dumps({"ok": True, "path": args.out, "plan_sha256": stable_json_sha256(plan)}, indent=2, sort_keys=True))
        return 0
    if args.cmd == "run":
        summary = run_progressive(
            plan_path=Path(args.plan), manifest_path=Path(args.manifest), out_dir=Path(args.out_dir),
            engine_repo=Path(args.engine_repo_root), prep_repo=Path(args.prep_repo_root),
            expected_prep=args.expected_prep_commit, max_runs=args.max_runs, require_onlinegpu=args.require_onlinegpu,
        )
        print(json.dumps({"ok": True, "summary": summary}, indent=2, sort_keys=True, default=str))
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
