"""CLI for validating a native corpus and estimating training resources."""
from __future__ import annotations

import argparse
import json

from .preflight import preflight_manifest


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-preflight")
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--vocab-size", type=int, default=32768)
    parser.add_argument("--tokenizer", required=True, help="Path to the existing approved tokenizer JSON; preflight never trains a tokenizer")
    parser.add_argument("--context-length", type=int, default=512)
    parser.add_argument("--layers", type=int, default=6)
    parser.add_argument("--width", type=int, default=256)
    parser.add_argument("--heads", type=int, default=8)
    parser.add_argument("--ff-width", type=int, default=1024)
    parser.add_argument("--dropout", type=float, default=0.0)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--precision", choices=("fp32", "fp16", "bf16"), default="fp32")
    parser.add_argument("--device", default="cpu", help="Target device for estimation context (e.g. cpu, cuda, cuda:0)")
    parser.add_argument("--total-memory-gib", type=float, help="User-supplied/provided total memory (GiB); never treated as measured")
    parser.add_argument("--free-memory-gib", type=float, help="User-supplied/provided free memory (GiB); never treated as measured")
    parser.add_argument("--measure-device-memory", action="store_true", help="Attempt real device memory measurement via runtime APIs (CUDA/system). If unavailable, reported as NOT_VERIFIABLE/BLOCKED.")
    parser.add_argument("--grad-accum-steps", type=int, default=1)
    parser.add_argument("--attention-backend", default="sdpa", choices=("sdpa","math","flash","xformers","efficient","conventional","unknown"))
    parser.add_argument("--safety-margin", type=float, default=0.1)
    parser.add_argument("--grad-checkpointing", action="store_true")
    parser.add_argument("--reject-if-insufficient", action="store_true")
    parser.add_argument("--strict-attention-backend", action="store_true")
    args = parser.parse_args(argv)

    result = preflight_manifest(
        args.manifest,
        tokenizer_vocab_size=args.vocab_size,
        tokenizer_path=args.tokenizer,
        config_kwargs={
            "context_length": args.context_length,
            "n_layers": args.layers,
            "d_model": args.width,
            "n_heads": args.heads,
            "d_ff": args.ff_width,
            "dropout": args.dropout,
            "seed": args.seed,
            "init": "random",
        },
        batch_size=args.batch_size,
        precision=args.precision,
        grad_checkpointing=args.grad_checkpointing,
        grad_accum_steps=args.grad_accum_steps,
        attention_backend=args.attention_backend,
        strict_attention_backend=args.strict_attention_backend,
        device=args.device,
        total_memory_gib=args.total_memory_gib,
        free_memory_gib=args.free_memory_gib,
        measure_device_memory=args.measure_device_memory,
        safety_margin=args.safety_margin,
        reject_if_insufficient=args.reject_if_insufficient,
    )
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
