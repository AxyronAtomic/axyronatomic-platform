from __future__ import annotations

import argparse
import json

from .dataset import load_split_texts
from .evaluate import evaluate_splits, load_eval_suite, run_domain_suite, write_evaluation_report
from .inference import load_inference_checkpoint
from .tokenizer import ByteBPETokenizer
from .source_authorization import operation_gate_status
from .tokenizer_cli import _iter_split_rows


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-eval")
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--tokenizer", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--suite")
    parser.add_argument("--out", required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--authorization-status", default="data/domain/reviews/owner_decisions/source_authorization_status.json")
    parser.add_argument("--max-new-tokens", type=int, default=16)
    parser.add_argument("--temperature", type=float, default=1.0)
    parser.add_argument("--top-k", type=int)
    parser.add_argument("--top-p", type=float)
    parser.add_argument("--seed", type=int)
    args = parser.parse_args(argv)

    # Evaluation, especially access to the reserved test split, requires a
    # separate per-source owner grant. Check before loading model/data artifacts.
    try:
        evaluation_source_ids = sorted({
            str(row.get("source_id") or row.get("source"))
            for split_name in ("train", "validation", "test")
            for row in _iter_split_rows(args.manifest, split_name)
            if isinstance(row.get("source_id") or row.get("source"), str)
            and (row.get("source_id") or row.get("source"))
        })
    except Exception as exc:
        raise SystemExit(f"evaluation_source_authorization_manifest_unreadable:{type(exc).__name__}:{exc}") from exc
    evaluation_gate = operation_gate_status(
        args.authorization_status, "evaluation", evaluation_source_ids
    )
    if evaluation_gate.get("status") != "PASS" or evaluation_gate.get("allowed") is not True:
        failures = evaluation_gate.get("failures") or {"__status__": ["blocked"]}
        details = [
            f"{source_id}:{reason}"
            for source_id, reasons in failures.items()
            for reason in (reasons if isinstance(reasons, list) else [str(reasons)])
        ]
        raise SystemExit("evaluation_execution_authorization_blocked:" + ",".join(details))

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
