from __future__ import annotations

import argparse
import json

from .config import AtomicModelConfig
from .tokenizer import ByteBPETokenizer
from .corpus import load_manifest, verify_manifest
from .torch_train import train_native


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-torch")
    parser.add_argument("--manifest", required=True,
                        help="Verified atomic-corpus-manifest-v1 JSON; test split is never used")
    parser.add_argument("--tokenizer")
    parser.add_argument("--tokenizer-out", default="./atomic2-tokenizer.json")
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

    tokenizer = (ByteBPETokenizer.load(args.tokenizer) if args.tokenizer
                 else ByteBPETokenizer.train(train_texts, args.vocab_size))
    if not args.tokenizer:
        tokenizer.save(args.tokenizer_out)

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
    )
    print(json.dumps({key: value for key, value in result.items() if key != "model"},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
