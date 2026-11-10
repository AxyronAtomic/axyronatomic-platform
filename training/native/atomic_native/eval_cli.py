from __future__ import annotations

import argparse
import json

from .dataset import load_split_texts
from .evaluate import evaluate_splits, load_eval_suite, run_domain_suite, write_evaluation_report
from .inference import load_inference_checkpoint
from .tokenizer import ByteBPETokenizer


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-eval")
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--tokenizer", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--suite")
    parser.add_argument("--out", required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--max-new-tokens", type=int, default=16)
    parser.add_argument("--temperature", type=float, default=1.0)
    parser.add_argument("--top-k", type=int)
    parser.add_argument("--top-p", type=float)
    parser.add_argument("--seed", type=int)
    args = parser.parse_args(argv)

    tokenizer = ByteBPETokenizer.load(args.tokenizer)
    model, metadata = load_inference_checkpoint(args.checkpoint, tokenizer, device=args.device)
    def load_optional_split(name):
        try:
            return load_split_texts(args.manifest, name)
        except ValueError as exc:
            if str(exc).startswith("corpus_split_empty:"):
                return []
            raise

    splits = {
        "train": load_optional_split("train"),
        "validation": load_optional_split("validation"),
        "test": load_optional_split("test"),
    }
    report = {
        "checkpoint": metadata,
        "splits": evaluate_splits(model, tokenizer, splits, device=args.device),
    }
    if args.suite:
        report["domain_suite"] = run_domain_suite(
            model, tokenizer, load_eval_suite(args.suite), device=args.device,
            max_new_tokens=args.max_new_tokens, temperature=args.temperature,
            top_k=args.top_k, top_p=args.top_p, seed=args.seed,
        )
    write_evaluation_report(args.out, report)
    print(json.dumps({"ok": True, "report": args.out, "splits": {name: value["loss"] for name, value in report["splits"].items()}}, ensure_ascii=False))


if __name__ == "__main__":
    main()
