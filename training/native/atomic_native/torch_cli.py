from __future__ import annotations

import argparse
import json
import os

from .config import AtomicModelConfig
from .tokenizer import ByteBPETokenizer
from .corpus import load_manifest, verify_manifest
from .torch_train import train_native


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-torch")
    parser.add_argument("--manifest", required=True,
                        help="Verified atomic-corpus-manifest-v1 JSON; test split is never used")
    parser.add_argument("--tokenizer-out")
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
    parser.add_argument("--allow-memory-override", action="store_true")
    parser.add_argument("--resume")
    args = parser.parse_args(argv)

    manifest = load_manifest(args.manifest)
    manifest_hash = verify_manifest(manifest)
    train_rows = manifest.get("train", [])
    validation_rows = manifest.get("validation", [])
    if not train_rows:
        raise ValueError("corpus_manifest_train_split_empty")
    if not validation_rows:
        raise ValueError("corpus_manifest_validation_split_empty")
    train_texts = [row["text"] for row in train_rows]
    validation_texts = [row["text"] for row in validation_rows]

    # Native tokenizer is always learned from the training split only.
    # No external/pretrained tokenizer artifact can enter through this CLI.
    tokenizer = ByteBPETokenizer.train(train_texts, args.vocab_size)
    tokenizer_path = args.tokenizer_out or os.path.join(args.out_dir, "tokenizer.json")
    tokenizer.save(tokenizer_path)

    config = AtomicModelConfig(
        vocab_size=len(tokenizer), context_length=args.context_length,
        n_layers=args.layers, d_model=args.width, n_heads=args.heads,
        d_ff=args.ff_width, dropout=args.dropout, seed=args.seed,
        init="random_normal",
    )
    config.validate()
    result = train_native(
        config, tokenizer, train_texts, validation_texts,
        output_dir=args.out_dir, steps=args.steps, batch_size=args.batch_size,
        learning_rate=args.learning_rate, eval_interval=args.eval_interval,
        eval_batches=args.eval_batches, checkpoint_interval=args.checkpoint_interval,
        resume=args.resume, corpus_manifest_hash=manifest_hash,
        warmup_steps=args.warmup_steps, scheduler_type=args.scheduler,
        grad_accum_steps=args.grad_accum_steps, precision=args.precision,
        max_grad_norm=args.max_grad_norm, min_lr_ratio=args.min_lr_ratio,
        device=args.device, enforce_memory_check=not args.no_memory_check,
        allow_memory_override=args.allow_memory_override,
    )
    print(json.dumps({key: value for key, value in result.items() if key != "model"},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
