#!/usr/bin/env python3
"""Generate a tiny, authorized, non-confidential fixture corpus for the T4 test.

The generated JSONL is a synthetic fixture with explicit permission reference
metadata. It is not a real training corpus and does not grant rights by itself.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path


DOMAINS = ("software_engineering", "cybersecurity_defensive", "reasoning")


def make_rows(count: int = 24) -> list[dict]:
    rows = []
    for index in range(count):
        domain = DOMAINS[index % len(DOMAINS)]
        text = (
            f"AXYRON ATOMIC 2 T4 fixture {index:03d} domain {domain}. "
            "This is a synthetic, non-confidential test document for a native model engine. "
            "It describes a small, authorized example and must not be treated as training data. "
            "The purpose is to verify ingest, train, infer, and evaluate plumbing on GPU. "
        ) * 6
        rows.append({
            "id": f"t4-fixture-{index:03d}",
            "text": text,
            "source": "t4-fixture-generator",
            "license": "CC0-1.0",
            "provenance": "record:t4-fixture-generation",
            "authorization": "record:t4-fixture-authorization",
            "domain_hint": domain,
        })
    return rows


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="generate_tiny_corpus")
    parser.add_argument("--out", required=True)
    parser.add_argument("--count", type=int, default=24)
    args = parser.parse_args(argv)
    rows = make_rows(args.count)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(json.dumps({"ok": True, "out": str(out), "count": len(rows), "domains": DOMAINS}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
