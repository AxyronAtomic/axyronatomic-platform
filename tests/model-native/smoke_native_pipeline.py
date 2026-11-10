"""Real CPU smoke run: ingest -> train -> checkpoint -> infer -> evaluate.

This is not a capability benchmark. It proves the native pipeline executes end to end
with randomly initialized weights and locally learned tokenizer artifacts.
"""
import json
import os
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.dataset import ingest_jsonl, load_split_texts
from atomic_native.evaluate import evaluate_splits, load_eval_suite, run_domain_suite, write_evaluation_report
from atomic_native.inference import generate_text, load_inference_checkpoint
from atomic_native.torch_train import train_from_manifest


def main():
    with tempfile.TemporaryDirectory() as td:
        corpus = os.path.join(td, "documents.jsonl")
        domains = ("software_engineering", "cybersecurity_defensive", "reasoning")
        with open(corpus, "w", encoding="utf-8") as handle:
            for index in range(18):
                row = {
                    "id": f"smoke-{index}",
                    "text": f"authorized native smoke document {index} " * 6,
                    "source": "smoke-fixture",
                    "license": "CC-BY-4.0",
                    "provenance": "smoke://fixture",
                    "authorization": "record:smoke-fixture",
                }
                handle.write(json.dumps(row) + "\n")
        ingested = ingest_jsonl(corpus, os.path.join(td, "corpus"), seed=5)
        manifest_path = ingested["manifest_path"]
        train_texts = load_split_texts(manifest_path, "train")
        validation_texts = load_split_texts(manifest_path, "validation")
        test_texts = load_split_texts(manifest_path, "test")
        result = train_from_manifest(
            manifest_path, output_dir=td, vocab_size=300,
            config_kwargs={"context_length": 8, "n_layers": 1, "d_model": 16,
                           "n_heads": 2, "d_ff": 32, "seed": 23},
            steps=2, batch_size=2, eval_interval=1, eval_batches=1,
            checkpoint_interval=1, device="cpu",
        )
        tokenizer = result["tokenizer"]
        checkpoint = os.path.join(td, "checkpoint-last.pt")
        model, metadata = load_inference_checkpoint(checkpoint, tokenizer, device="cpu")
        generated = generate_text(model, tokenizer, "native smoke", max_new_tokens=4, top_k=8, seed=7)
        splits = evaluate_splits(model, tokenizer,
                                 {"train": train_texts, "validation": validation_texts, "test": test_texts})
        suite_path = os.path.join(td, "suite.jsonl")
        with open(suite_path, "w", encoding="utf-8") as handle:
            for index, domain in enumerate(domains):
                handle.write(json.dumps({"id": f"eval-{index}", "domain": domain,
                                         "prompt": "smoke", "completion": " ok"}) + "\n")
        suite = load_eval_suite(suite_path)
        domains_report = run_domain_suite(model, tokenizer, suite, device="cpu", max_new_tokens=2, seed=3)
        report_path = write_evaluation_report(os.path.join(td, "evaluation.json"), {
            "checkpoint": metadata,
            "splits": splits,
            "domain_suite": domains_report,
            "disclaimer": "Randomly initialized smoke model. No trained capability is claimed.",
        })
        print(json.dumps({
            "ok": True,
            "parameters": model.parameter_count(),
            "step": result["step"],
            "checkpoint": os.path.basename(checkpoint),
            "integrity_verified": metadata["integrity_verified"],
            "authenticity_verified": metadata["authenticity_verified"],
            "corpus_verified": metadata.get("corpus_verified", False),
            "generated_tokens": len(generated["generated_tokens"]),
            "split_losses": {key: round(value["loss"], 6) for key, value in splits.items()},
            "domain_metric": domains_report["metric"],
            "prompt_tokens_included_in_loss": domains_report["prompt_tokens_included_in_loss"],
            "report_written": os.path.basename(report_path),
            "test_split_used_for_training": False,
        }, sort_keys=True))


if __name__ == "__main__":
    main()
