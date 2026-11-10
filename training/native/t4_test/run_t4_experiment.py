#!/usr/bin/env python3
"""Manual T4 experiment runner for the audited native AXYRON ATOMIC 2 engine.

Intended for manual execution on a Colab NVIDIA T4 after pre-flight checks pass.
Does not run automatically and must not be used for large-scale training.

Commit coherence is explicit:
- engine repo must be at expected audited engine commit (7046540...),
- prep repo/commit may differ (contains T4 scripts) and must be recorded.
"""
from __future__ import annotations

import argparse
import json
import platform
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


AUDITED_ENGINE_COMMIT = "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20"
AUDITED_BRANCH = "feat/phase11-native-completion"


def git_head(repo: Path) -> str | None:
    try:
        result = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], check=True, capture_output=True, text=True)
        return result.stdout.strip()
    except Exception:
        return None


def load_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False), encoding="utf-8")


def is_persistent_out_dir(path: Path) -> bool:
    text = str(path.resolve())
    if text.startswith("/content") and not text.startswith("/content/drive"):
        return False
    if text.startswith("/tmp") or text.startswith("/var/tmp"):
        return False
    return True


def make_domain_suite(test_texts, path: Path, context_length: int):
    # Small completion-only suite derived from reserved test split texts.
    rows = []
    domains = ("software_engineering", "cybersecurity_defensive", "reasoning")
    for index, text in enumerate(test_texts):
        tokens = text.split()
        if len(tokens) < 8:
            continue
        prompt = " ".join(tokens[:4])
        completion = " " + " ".join(tokens[4:8])
        rows.append({
            "id": f"test-suite-{index}",
            "domain": domains[index % len(domains)],
            "prompt": prompt,
            "completion": completion,
        })
    if not rows:
        raise ValueError("could_not_build_domain_suite_from_test_split")
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    return rows


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="run_t4_experiment")
    parser.add_argument("--engine-repo-root", default=".", help="Audited native engine checkout")
    parser.add_argument("--repo-root", dest="engine_repo_root_alias")
    parser.add_argument("--prep-repo-root", default=None, help="T4 prep scripts checkout")
    parser.add_argument("--config", required=True, help="JSON config (t4_safe_config.json)")
    parser.add_argument("--manifest", required=True, help="Verified corpus manifest JSON")
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--expected-engine-commit", default=AUDITED_ENGINE_COMMIT)
    parser.add_argument("--expected-commit", dest="expected_engine_commit_alias")
    parser.add_argument("--expected-prep-commit", required=True, help="Exact immutable T4 preparation commit SHA")
    parser.add_argument("--require-t4", action="store_true", default=True)
    parser.add_argument("--no-require-t4", dest="require_t4", action="store_false")
    parser.add_argument("--require-persistent-out-dir", action="store_true", default=True)
    parser.add_argument("--allow-ephemeral-out-dir", dest="require_persistent_out_dir", action="store_false")
    args = parser.parse_args(argv)

    engine_repo = Path(args.engine_repo_root_alias or args.engine_repo_root).resolve()
    prep_repo = Path(args.prep_repo_root or engine_repo).resolve()
    expected_engine = args.expected_engine_commit_alias or args.expected_engine_commit
    if len(args.expected_prep_commit) != 40 or any(ch not in "0123456789abcdef" for ch in args.expected_prep_commit.lower()):
        raise SystemExit("expected_prep_commit_must_be_full_40_char_sha")
    sys.path.insert(0, str(engine_repo / "training" / "native"))
    config = load_json(Path(args.config))
    out_dir = Path(args.out_dir)
    if args.require_persistent_out_dir and not is_persistent_out_dir(out_dir):
        raise SystemExit(f"out_dir_must_be_persistent_not_tmp_or_content:{out_dir}")
    out_dir.mkdir(parents=True, exist_ok=True)

    engine_head = git_head(engine_repo)
    prep_head = git_head(prep_repo)
    if expected_engine and engine_head != expected_engine:
        raise SystemExit(f"engine_commit_mismatch:expected={expected_engine}:actual={engine_head}")
    if args.expected_prep_commit and prep_head != args.expected_prep_commit:
        raise SystemExit(f"prep_commit_mismatch:expected={args.expected_prep_commit}:actual={prep_head}")

    try:
        import torch
    except Exception as exc:
        raise SystemExit(f"torch_required:{exc}")

    if not torch.cuda.is_available():
        raise SystemExit("cuda_not_available:no_t4_or_cuda_runtime")
    gpu_name = torch.cuda.get_device_name(0)
    if args.require_t4 and "T4" not in gpu_name.upper():
        raise SystemExit(f"t4_required_but_detected:{gpu_name}")
    if config.get("safety", {}).get("require_t4", True) and "T4" not in gpu_name.upper():
        raise SystemExit(f"config_requires_t4_but_detected:{gpu_name}")

    from atomic_native.config import AtomicModelConfig
    from atomic_native.corpus import load_manifest, verify_manifest
    from atomic_native.dataset import assert_no_contamination, load_split_texts
    from atomic_native.evaluate import evaluate_splits, load_eval_suite, run_domain_suite, write_evaluation_report
    from atomic_native.inference import generate_text, load_inference_checkpoint
    from atomic_native.resource_estimate import estimate_for_config, required_memory_gib
    from atomic_native.tokenizer import ByteBPETokenizer
    from atomic_native.torch_train import train_from_manifest

    torch.cuda.reset_peak_memory_stats()
    free_before, total_before = torch.cuda.mem_get_info(0)
    env = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "audited_engine_commit": AUDITED_ENGINE_COMMIT,
        "expected_engine_commit": expected_engine,
        "engine_git_head": engine_head,
        "expected_prep_commit": args.expected_prep_commit,
        "prep_git_head": prep_head,
        "engine_repo_root": str(engine_repo),
        "prep_repo_root": str(prep_repo),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "torch_version": torch.__version__,
        "cuda_version": getattr(torch.version, "cuda", None),
        "gpu_name": gpu_name,
        "gpu_count": torch.cuda.device_count(),
        "vram_total_gib": total_before / (1024 ** 3),
        "vram_free_gib_before": free_before / (1024 ** 3),
        "fp16_supported": torch.cuda.get_device_capability(0)[0] >= 5,
        "bf16_supported": bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)()),
        "cuda_op_check": None,
        "out_dir": str(out_dir.resolve()),
        "out_dir_persistent": is_persistent_out_dir(out_dir),
    }
    a = torch.randn((64, 64), device="cuda", dtype=torch.float16)
    b = torch.randn((64, 64), device="cuda", dtype=torch.float16)
    c = torch.matmul(a, b)
    env["cuda_op_check"] = bool(c.is_cuda and c.dtype == torch.float16)

    manifest_path = str(Path(args.manifest).resolve())
    manifest = load_manifest(manifest_path)
    manifest_hash = verify_manifest(manifest)
    assert_no_contamination(manifest)
    train_texts = load_split_texts(manifest_path, "train")
    validation_texts = load_split_texts(manifest_path, "validation")
    test_texts = load_split_texts(manifest_path, "test")
    if not test_texts:
        raise SystemExit("test_split_required_for_final_evaluation")

    tok_cfg = config.get("tokenizer", {})
    vocab_size = int(tok_cfg.get("vocab_size", 300))
    tokenizer_preview = ByteBPETokenizer.train(train_texts, vocab_size=vocab_size)

    mcfg = dict(config.get("model_config_kwargs", {}))
    mcfg["vocab_size"] = len(tokenizer_preview)
    model_config = AtomicModelConfig(**mcfg)
    tcfg = config.get("training", {})
    precision = tcfg.get("precision", "fp16")
    estimate = estimate_for_config(model_config, batch_size=int(tcfg.get("batch_size", 2)), precision=precision)
    estimate_report = {
        "parameters": estimate.parameters,
        "precision": estimate.precision,
        "fp32_adamw_training_floor_gib": estimate.fp32_adamw_training_floor_gib,
        "mixed_precision_training_floor_gib": estimate.mixed_precision_training_floor_gib,
        "mixed_precision_overhead_gib": estimate.mixed_precision_overhead_gib,
        "activation_estimate_gib": estimate.activation_estimate_gib,
        "total_estimate_gib": estimate.total_estimate_gib,
        "required_with_margin_gib": required_memory_gib(estimate, 0.1),
        "activation_is_measured_peak": False,
        "is_planning_proxy": True,
        "vram_free_gib_before_training": env["vram_free_gib_before"],
        "vram_total_gib": env["vram_total_gib"],
        "estimated_sufficient_before_model_creation": env["vram_free_gib_before"] >= required_memory_gib(estimate, 0.1),
        "note": "Estimate/proxy only. The engine performs CUDA free-memory check before model creation; peak VRAM is measured separately.",
    }
    write_json(out_dir / "environment.json", env)
    write_json(out_dir / "resource_estimate.json", estimate_report)
    print(json.dumps({"stage": "preflight", "environment": env, "resource_estimate": estimate_report}, indent=2, sort_keys=True))

    train_cfg = {
        "steps": int(tcfg.get("steps", 4)),
        "batch_size": int(tcfg.get("batch_size", 2)),
        "grad_accum_steps": int(tcfg.get("grad_accum_steps", 2)),
        "learning_rate": float(tcfg.get("learning_rate", 3e-4)),
        "eval_interval": int(tcfg.get("eval_interval", 2)),
        "eval_batches": int(tcfg.get("eval_batches", 1)),
        "checkpoint_interval": int(tcfg.get("checkpoint_interval", 2)),
        "warmup_steps": int(tcfg.get("warmup_steps", 1)),
        "scheduler_type": tcfg.get("scheduler", "cosine"),
        "precision": precision,
        "max_grad_norm": float(tcfg.get("max_grad_norm", 1.0)),
        "min_lr_ratio": float(tcfg.get("min_lr_ratio", 0.1)),
        "device": tcfg.get("device", "cuda"),
        "enforce_memory_check": bool(tcfg.get("enforce_memory_check", True)),
        "allow_memory_override": bool(tcfg.get("allow_memory_override", False)),
    }
    torch.cuda.reset_peak_memory_stats()
    started = time.time()
    result = train_from_manifest(
        manifest_path,
        output_dir=str(out_dir),
        tokenizer_out=str(out_dir / "tokenizer.json"),
        vocab_size=vocab_size,
        config_kwargs={k: v for k, v in mcfg.items() if k != "vocab_size"},
        **train_cfg,
    )
    torch.cuda.synchronize()
    elapsed = time.time() - started
    peak_alloc_gib = torch.cuda.max_memory_allocated(0) / (1024 ** 3)
    peak_reserved_gib = torch.cuda.max_memory_reserved(0) / (1024 ** 3)

    tokenizer = result["tokenizer"]
    checkpoint = out_dir / "checkpoint-last.pt"
    model, checkpoint_meta = load_inference_checkpoint(str(checkpoint), tokenizer, device=train_cfg["device"])
    split_metrics = evaluate_splits(model, tokenizer, {"train": train_texts, "validation": validation_texts, "test": test_texts}, device=train_cfg["device"])
    suite_path = out_dir / "domain_suite_test_only.jsonl"
    suite_rows = make_domain_suite(test_texts, suite_path, model.config.context_length)
    suite = load_eval_suite(str(suite_path))
    domain_report = run_domain_suite(model, tokenizer, suite, device=train_cfg["device"], max_new_tokens=int(config.get("evaluation", {}).get("max_new_tokens", 8)), seed=mcfg.get("seed", 42))
    eval_report_path = out_dir / "evaluation_report.json"
    write_evaluation_report(str(eval_report_path), {
        "split_metrics": split_metrics,
        "domain_suite": domain_report,
        "domain_suite_source": "derived_from_reserved_test_split_only",
        "test_split_used_for_training": False,
    })

    sample_generation = generate_text(model, tokenizer, "authorized test prompt", max_new_tokens=8, temperature=0.8, top_k=20, device=train_cfg["device"], seed=7)

    summary = {
        "ok": True,
        "audited_engine_commit": AUDITED_ENGINE_COMMIT,
        "engine_git_head": engine_head,
        "expected_engine_commit": expected_engine,
        "prep_git_head": prep_head,
        "expected_prep_commit": args.expected_prep_commit,
        "manifest_sha256": manifest_hash,
        "manifest_path": manifest_path,
        "config": config,
        "model_config_actual": model.config.to_dict(),
        "parameters": result.get("parameters"),
        "precision": result.get("precision"),
        "training_seconds": elapsed,
        "steps": result.get("step"),
        "history": result.get("history", []),
        "corpus_verified": result.get("corpus_verified"),
        "test_split_used_for_training": False,
        "tokenizer_learned_from_split": "train",
        "checkpoint_path": str(checkpoint),
        "checkpoint_integrity_verified": checkpoint_meta.get("integrity_verified"),
        "checkpoint_corpus_verified": checkpoint_meta.get("corpus_verified"),
        "peak_vram_allocated_gib": peak_alloc_gib,
        "peak_vram_reserved_gib": peak_reserved_gib,
        "peak_vram_is_measured": True,
        "resource_estimate_was_proxy": True,
        "memory_check": result.get("memory_check"),
        "split_metrics": split_metrics,
        "domain_suite_metric": domain_report.get("metric"),
        "prompt_tokens_included_in_loss": domain_report.get("prompt_tokens_included_in_loss"),
        "domain_suite_path": str(suite_path),
        "evaluation_report_path": str(eval_report_path),
        "sample_generation": sample_generation,
        "out_dir": str(out_dir.resolve()),
        "out_dir_persistent": is_persistent_out_dir(out_dir),
        "notes": [
            "Randomly initialized native model; no capabilities demonstrated.",
            "Small experimental run only; not a 10B model and not large-scale training.",
            "Test split reserved for evaluation; not used for tokenizer/training.",
        ],
    }
    write_json(out_dir / "experiment_summary.json", summary)
    print(json.dumps({"stage": "complete", "summary": summary}, indent=2, sort_keys=True, default=str))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
