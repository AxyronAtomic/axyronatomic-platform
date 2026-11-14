from __future__ import annotations

import argparse
import json

from .preflight import preflight_manifest
from .torch_train import train_from_manifest


def _config_kwargs(args):
    return {
        "context_length": args.context_length,
        "n_layers": args.layers,
        "d_model": args.width,
        "n_heads": args.heads,
        "d_ff": args.ff_width,
        "dropout": args.dropout,
        "seed": args.seed,
        "init": "random",
    }


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-torch")
    parser.add_argument("--manifest", required=True,
                        help="Verified atomic-corpus-manifest-v1 JSON; test split is never used")
    parser.add_argument("--tokenizer-out", default=None,
                        help="Tokenizer path; defaults to OUT_DIR/tokenizer.json")
    parser.add_argument("--out-dir", default="./out-atomic2")
    parser.add_argument("--vocab-size", type=int, default=2048)
    parser.add_argument("--context-length", type=int, default=512)
    parser.add_argument("--layers", type=int, default=6)
    parser.add_argument("--width", type=int, default=256)
    parser.add_argument("--heads", type=int, default=8)
    parser.add_argument("--ff-width", type=int, default=1024)
    parser.add_argument("--dropout", type=float, default=0.0)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--steps", type=int, default=1000)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--learning-rate", type=float, default=3e-4)
    parser.add_argument("--eval-interval", type=int, default=100)
    parser.add_argument("--eval-batches", type=int, default=10)
    parser.add_argument("--checkpoint-interval", type=int, default=500)
    parser.add_argument("--warmup-steps", type=int, default=0)
    parser.add_argument("--scheduler", choices=("cosine", "linear", "constant"), default="cosine")
    parser.add_argument("--grad-accum-steps", type=int, default=1)
    parser.add_argument("--precision", choices=("fp32", "bf16", "fp16"), default="fp32")
    parser.add_argument("--max-grad-norm", type=float, default=1.0)
    parser.add_argument("--min-lr-ratio", type=float, default=0.1)
    parser.add_argument("--device")
    parser.add_argument("--no-memory-check", action="store_true")
    parser.add_argument("--grad-checkpointing", action="store_true")
    parser.add_argument("--attention-backend", default="sdpa", choices=("sdpa","math","flash","xformers","efficient","conventional","unknown"))
    parser.add_argument("--strict-attention-backend", action="store_true")
    parser.add_argument("--allow-memory-override", action="store_true")
    parser.add_argument("--resume")
    parser.add_argument("--preflight-only", action="store_true",
                        help="Verify corpus and estimate resources without starting training")
    parser.add_argument("--total-memory-gib", type=float,
                        help="Preflight only: user-supplied/provided total memory (GiB); never treated as measured")
    parser.add_argument("--free-memory-gib", type=float,
                        help="Preflight only: user-supplied/provided free memory (GiB); never treated as measured")
    parser.add_argument("--measure-device-memory", action="store_true",
                        help="Preflight only: attempt real device memory measurement via runtime APIs; if unavailable, NOT_VERIFIABLE/BLOCKED")
    parser.add_argument("--safety-margin", type=float, default=0.1)
    args = parser.parse_args(argv)

    if args.preflight_only:
        result = preflight_manifest(
            args.manifest,
            tokenizer_vocab_size=args.vocab_size,
            config_kwargs=_config_kwargs(args),
            batch_size=args.batch_size,
            precision=args.precision,
            grad_checkpointing=args.grad_checkpointing,
            grad_accum_steps=args.grad_accum_steps,
            attention_backend=args.attention_backend,
            strict_attention_backend=args.strict_attention_backend,
            device=args.device or "cpu",
            total_memory_gib=args.total_memory_gib,
            free_memory_gib=args.free_memory_gib,
            measure_device_memory=args.measure_device_memory,
            safety_margin=args.safety_margin,
            reject_if_insufficient=not args.allow_memory_override,
        )
        print(json.dumps(result, ensure_ascii=False))
        return result

    raise SystemExit("direct_torch_training_cli_disabled: only the independently authorized train_cli path may execute training")

    if args.total_memory_gib is not None or args.free_memory_gib is not None:
        parser.error("--total-memory-gib and --free-memory-gib are only valid with --preflight-only")

    result = train_from_manifest(
        args.manifest,
        output_dir=args.out_dir,
        tokenizer_out=args.tokenizer_out,
        vocab_size=args.vocab_size,
        config_kwargs=_config_kwargs(args),
        steps=args.steps,
        batch_size=args.batch_size,
        learning_rate=args.learning_rate,
        eval_interval=args.eval_interval,
        eval_batches=args.eval_batches,
        checkpoint_interval=args.checkpoint_interval,
        resume=args.resume,
        warmup_steps=args.warmup_steps,
        scheduler_type=args.scheduler,
        grad_accum_steps=args.grad_accum_steps,
        precision=args.precision,
        max_grad_norm=args.max_grad_norm,
        min_lr_ratio=args.min_lr_ratio,
        device=args.device,
        enforce_memory_check=not args.no_memory_check,
        allow_memory_override=args.allow_memory_override,
        grad_checkpointing=args.grad_checkpointing,
        attention_backend=args.attention_backend,
        strict_attention_backend=args.strict_attention_backend,
    )
    printable = {key: value for key, value in result.items() if key not in ("model", "tokenizer")}
    print(json.dumps(printable, ensure_ascii=False))
    return result


if __name__ == "__main__":
    main()
