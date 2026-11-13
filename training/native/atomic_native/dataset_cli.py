from __future__ import annotations

import argparse
import json

from .dataset import ingest_jsonl, load_split_texts
from .corpus import load_manifest, verify_manifest
from .compact_manifest import (
    ingest_jsonl_compact,
    is_compact_manifest,
    iter_compact_split,
    verify_compact_manifest,
)
from .source_registry import source_registry_report


def _split(value: str) -> tuple[float, float, float]:
    parts = [float(part) for part in value.split(",")]
    if len(parts) != 3:
        raise argparse.ArgumentTypeError("split_must_have_three_comma_separated_values")
    return tuple(parts)  # type: ignore[return-value]


def _increment(counts: dict, value) -> None:
    key = str(value or "unspecified")
    counts[key] = counts.get(key, 0) + 1


def corpus_report(manifest_path: str) -> dict:
    """Report accepted documents and specialty distribution without exposing text."""
    report = {
        "format": "axyron-corpus-composition-report-v1",
        "manifest_path": manifest_path,
        "manifest_format": "compact" if is_compact_manifest(manifest_path) else "legacy",
        "per_split": {},
        "accepted_documents": 0,
        "training_documents": 0,
        "domain_distribution": {},
        "source_distribution": {},
        "license_distribution": {},
        "test_split_used_for_training": False,
        "blockers": [],
    }
    if report["manifest_format"] == "compact":
        for split in ("train", "validation", "test"):
            count = 0
            for row in iter_compact_split(manifest_path, split):
                count += 1
                _increment(report["domain_distribution"], row.get("domain"))
                _increment(report["source_distribution"], row.get("source"))
                _increment(report["license_distribution"], row.get("license"))
            report["per_split"][split] = count
            report["accepted_documents"] += count
            if split != "test":
                report["training_documents"] += count
    else:
        manifest = load_manifest(manifest_path)
        verify_manifest(manifest)
        for split in ("train", "validation", "test"):
            rows = manifest.get(split, [])
            report["per_split"][split] = len(rows)
            report["accepted_documents"] += len(rows)
            if split != "test":
                report["training_documents"] += len(rows)
            for row in rows:
                _increment(report["domain_distribution"], row.get("domain"))
                _increment(report["source_distribution"], row.get("source"))
                _increment(report["license_distribution"], row.get("license"))
    report["domain_distribution"] = dict(sorted(report["domain_distribution"].items()))
    report["source_distribution"] = dict(sorted(report["source_distribution"].items()))
    report["license_distribution"] = dict(sorted(report["license_distribution"].items()))
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-dataset")
    sub = parser.add_subparsers(dest="cmd", required=True)
    ingest = sub.add_parser("ingest", help="Validate authorized JSONL and write isolated splits")
    ingest.add_argument("--jsonl", required=True)
    ingest.add_argument("--out-dir", required=True)
    ingest.add_argument("--seed", type=int, default=42)
    ingest.add_argument("--split", type=_split, default=(0.8, 0.1, 0.1))
    ingest.add_argument("--license", dest="default_license")
    ingest.add_argument("--provenance", dest="default_provenance")
    ingest.add_argument("--authorization", dest="default_authorization")
    ingest.add_argument("--source", dest="default_source")
    ingest.add_argument("--manifest-format", choices=("legacy", "compact"), default="compact")
    verify = sub.add_parser("verify", help="Verify a corpus manifest and print counts")
    verify.add_argument("--manifest", required=True)
    split = sub.add_parser("texts", help="Print a split as newline-separated texts")
    split.add_argument("--manifest", required=True)
    split.add_argument("--split", choices=("train", "validation", "test"), required=True)
    report = sub.add_parser("report", help="Report source approvals and corpus specialty composition")
    report.add_argument("--manifest", default=None)
    report.add_argument("--registry", default="data/domain/sources.registry.json")
    args = parser.parse_args(argv)

    if args.cmd == "ingest":
        defaults = {}
        for key, value in (
            ("license", args.default_license),
            ("provenance", args.default_provenance),
            ("authorization", args.default_authorization),
            ("source", args.default_source),
        ):
            if value:
                defaults[key] = value
        if args.manifest_format == "compact":
            result = ingest_jsonl_compact(args.jsonl, args.out_dir, seed=args.seed,
                                          split=args.split, defaults=defaults)
        else:
            result = ingest_jsonl(args.jsonl, args.out_dir, seed=args.seed,
                                  split=args.split, defaults=defaults)
        print(json.dumps({"ok": True, "manifest": result["manifest_path"],
                          "counts": result["counts"],
                          "manifest_format": result.get("manifest_format", "legacy")},
                         ensure_ascii=False))
    elif args.cmd == "verify":
        if is_compact_manifest(args.manifest):
            report = verify_compact_manifest(args.manifest)
            print(json.dumps({"ok": True, "manifest_sha256": report["manifest_sha256"],
                              "counts": report["counts"],
                              "manifest_format": report["format"],
                              "verification": report["verification"]}, ensure_ascii=False))
        else:
            manifest = load_manifest(args.manifest)
            digest = verify_manifest(manifest)
            print(json.dumps({"ok": True, "manifest_sha256": digest, "counts": manifest["counts"],
                              "manifest_format": "legacy"}, ensure_ascii=False))
    elif args.cmd == "texts":
        if is_compact_manifest(args.manifest):
            for row in iter_compact_split(args.manifest, args.split):
                print(row["text"])
        else:
            for text in load_split_texts(args.manifest, args.split):
                print(text)
    elif args.cmd == "report":
        output = {"sources": source_registry_report(args.registry)}
        if args.manifest:
            output["corpus"] = corpus_report(args.manifest)
        print(json.dumps(output, ensure_ascii=False))


if __name__ == "__main__":
    main()
