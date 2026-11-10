#!/usr/bin/env python3
"""Prepare a tiny, T4-safe native training experiment (manual execution only).

This script creates a verified manifest, isolated splits, and an experiment config.
It does not start training, load large data, or require GPU.

It enforces explicit commit coherence: the audited engine repo must be at the
expected engine commit; prep commit may differ but must be explicit.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path


AUDITED_ENGINE_COMMIT = "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20"


def git_head(repo: Path) -> str | None:
    try:
        result = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], check=True, capture_output=True, text=True)
        return result.stdout.strip()
    except Exception:
        return None


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="make_t4_experiment")
    parser.add_argument("--engine-repo-root", default=".", help="Audited native engine checkout")
    parser.add_argument("--repo-root", dest="engine_repo_root_alias")
    parser.add_argument("--prep-repo-root", default=None, help="T4 prep scripts checkout")
    parser.add_argument("--expected-engine-commit", default=AUDITED_ENGINE_COMMIT)
    parser.add_argument("--expected-commit", dest="expected_engine_commit_alias")
    parser.add_argument("--expected-prep-commit", required=True, help="Exact immutable T4 preparation commit SHA")
    parser.add_argument("--corpus-jsonl", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--split", default="0.8,0.1,0.1")
    parser.add_argument("--vocab-size", type=int, default=300)
    parser.add_argument("--context-length", type=int, default=64)
    parser.add_argument("--layers", type=int, default=2)
    parser.add_argument("--width", type=int, default=64)
    parser.add_argument("--heads", type=int, default=4)
    parser.add_argument("--ff-width", type=int, default=256)
    parser.add_argument("--dropout", type=float, default=0.0)
    parser.add_argument("--steps", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--grad-accum-steps", type=int, default=2)
    parser.add_argument("--learning-rate", type=float, default=3e-4)
    parser.add_argument("--eval-interval", type=int, default=2)
    parser.add_argument("--eval-batches", type=int, default=1)
    parser.add_argument("--checkpoint-interval", type=int, default=2)
    parser.add_argument("--warmup-steps", type=int, default=1)
    parser.add_argument("--scheduler", default="cosine", choices=("cosine", "linear", "constant"))
    parser.add_argument("--precision", default="fp16", choices=("fp32", "bf16", "fp16"))
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--max-new-tokens", type=int, default=8)
    args = parser.parse_args(argv)

    engine_repo = Path(args.engine_repo_root_alias or args.engine_repo_root).resolve()
    prep_repo = Path(args.prep_repo_root or engine_repo).resolve()
    expected_engine = args.expected_engine_commit_alias or args.expected_engine_commit
    if len(args.expected_prep_commit) != 40 or any(ch not in "0123456789abcdef" for ch in args.expected_prep_commit.lower()):
        raise SystemExit("expected_prep_commit_must_be_full_40_char_sha")
    sys.path.insert(0, str(engine_repo / "training" / "native"))

    from atomic_native.config import AtomicModelConfig
    from atomic_native.dataset import ingest_jsonl, load_split_texts
    from atomic_native.resource_estimate import estimate_for_config, required_memory_gib

    engine_head = git_head(engine_repo)
    prep_head = git_head(prep_repo)
    if expected_engine and engine_head != expected_engine:
        raise SystemExit(f"engine_commit_mismatch:expected={expected_engine}:actual={engine_head}")
    if args.expected_prep_commit and prep_head != args.expected_prep_commit:
        raise SystemExit(f"prep_commit_mismatch:expected={args.expected_prep_commit}:actual={prep_head}")

    out_dir = Path(args.out_dir)
    corpus_dir = out_dir / "corpus"
    corpus_dir.mkdir(parents=True, exist_ok=True)
    split = tuple(float(part) for part in args.split.split(","))
    ingested = ingest_jsonl(args.corpus_jsonl, str(corpus_dir), seed=args.seed, split=split)  # type: ignore[arg-type]
    manifest_path = ingested["manifest_path"]

    train_texts = load_split_texts(manifest_path, "train")
    validation_texts = load_split_texts(manifest_path, "validation")
    test_texts = load_split_texts(manifest_path, "test")
    if not train_texts or not validation_texts or not test_texts:
        raise SystemExit("manifest_splits_must_be_nonempty")

    cfg = AtomicModelConfig(
        vocab_size=args.vocab_size,
        context_length=args.context_length,
        n_layers=args.layers,
        d_model=args.width,
        n_heads=args.heads,
        d_ff=args.ff_width,
        dropout=args.dropout,
        seed=args.seed,
    )
    estimate = estimate_for_config(cfg, batch_size=args.batch_size, precision=args.precision)

    experiment = {
        "audited_engine_commit": expected_engine,
        "engine_git_head": engine_head,
        "prep_git_head": prep_head,
        "expected_prep_commit": args.expected_prep_commit,
        "engine_repo_root": str(engine_repo),
        "prep_repo_root": str(prep_repo),
        "corpus_jsonl": str(Path(args.corpus_jsonl).resolve()),
        "manifest_path": manifest_path,
        "counts": ingested["counts"],
        "train_split_used_for_training": True,
        "validation_split_used_for_training": True,
        "test_split_used_for_training": False,
        "test_split_reserved_for_final_evaluation": True,
        "tokenizer": {"type": "byte_bpe_native", "learned_from_split": "train", "vocab_size_arg": args.vocab_size},
        "model_config": cfg.to_dict(),
        "training": {
            "steps": args.steps,
            "batch_size": args.batch_size,
            "grad_accum_steps": args.grad_accum_steps,
            "learning_rate": args.learning_rate,
            "eval_interval": args.eval_interval,
            "eval_batches": args.eval_batches,
            "checkpoint_interval": args.checkpoint_interval,
            "warmup_steps": args.warmup_steps,
            "scheduler": args.scheduler,
            "precision": args.precision,
            "device": args.device,
            "enforce_memory_check": True,
            "allow_memory_override": False,
        },
        "evaluation": {"max_new_tokens": args.max_new_tokens, "metric": "completion_token_cross_entropy"},
        "resource_estimate": {
            "precision": estimate.precision,
            "parameters": estimate.parameters,
            "fp32_adamw_training_floor_gib": estimate.fp32_adamw_training_floor_gib,
            "mixed_precision_training_floor_gib": estimate.mixed_precision_training_floor_gib,
            "activation_estimate_gib": estimate.activation_estimate_gib,
            "mixed_precision_overhead_gib": estimate.mixed_precision_overhead_gib,
            "total_estimate_gib": estimate.total_estimate_gib,
            "required_with_margin_gib": required_memory_gib(estimate, 0.1),
            "activation_is_measured_peak": False,
            "is_planning_proxy": True,
            "note": "Estimate based on config/vocab-size arg before tokenizer is learned; re-check with actual tokenizer vocab during manual run if needed.",
        },
        "notes": [
            "Small experimental T4-safe preparation only; not a 10B configuration.",
            "Do not execute automatically. Manual Colab run required for real GPU evidence.",
            "No pretrained weights, external tokenizers, ATOMIC 1.1, deployment, or large training.",
        ],
    }
    out_dir.mkdir(parents=True, exist_ok=True)
    config_path = out_dir / "t4_experiment_config.json"
    config_path.write_text(json.dumps(experiment, indent=2, sort_keys=True), encoding="utf-8")
    print(json.dumps({"ok": True, "out_dir": str(out_dir), "manifest_path": manifest_path, "config_path": str(config_path), "counts": ingested["counts"], "resource_estimate": experiment["resource_estimate"]}, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
