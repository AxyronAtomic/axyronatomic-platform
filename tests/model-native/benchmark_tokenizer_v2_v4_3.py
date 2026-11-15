#!/usr/bin/env python3
"""Synthetic-only V2/V4.3 differential performance benchmark."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import resource
import subprocess
import sys
import tempfile
import time
import tracemalloc

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.tokenizer_v43_incremental import learn_merges_v43


def load_v2():
    path = os.path.join(ROOT, "tests", "fixtures", "tokenizer_v2_reference.py")
    spec = importlib.util.spec_from_file_location("atomic_native._tokenizer_v2_reference", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.ByteBPETokenizer


def corpus(size, profile):
    if profile == "diverse":
        return [
            "".join(chr(0x4E00 + ((i * 193 + j * 71) % 0x4FFF)) for j in range(160))
            for i in range(size)
        ]
    base = (
        "AxyronAtomic-v1.0-APEX-AEE. Ingeniería de software, "
        "ciberseguridad defensiva y razonamiento avanzado basado en evidencia. "
    )
    return [f"doc-{i} {base}" + ("datos " * (i % 5 + 1)) for i in range(size)]


def worker(implementation, size, vocab_size, profile):
    docs = corpus(size, profile)
    tracemalloc.start()
    started = time.perf_counter()
    if implementation == "v2":
        tokenizer = load_v2().train(iter(docs), vocab_size=vocab_size)
    else:
        merges = learn_merges_v43(iter(docs), vocab_size=vocab_size)
        tokenizer = ByteBPETokenizer(merges)
    elapsed = time.perf_counter() - started
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    sample = docs[0] + " ñ ✓"
    return {
        "implementation": implementation,
        "profile": profile,
        "documents": size,
        "input_utf8_bytes": sum(len(x.encode("utf-8")) for x in docs),
        "vocab_size": len(tokenizer),
        "merge_count": len(tokenizer.merges),
        "tokenizer_hash": tokenizer.hash(),
        "sample_roundtrip": tokenizer.decode(tokenizer.encode(sample)) == sample,
        "elapsed_seconds": round(elapsed, 6),
        "tracemalloc_peak_bytes": peak,
        "max_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", nargs=3, metavar=("IMPLEMENTATION", "DOCS", "PROFILE"))
    parser.add_argument("--sizes", default="100,250,500")
    parser.add_argument("--vocab-size", type=int, default=512)
    parser.add_argument("--profile", choices=("standard", "diverse"), default="standard")
    args = parser.parse_args()

    if args.worker:
        print(json.dumps(
            worker(args.worker[0], int(args.worker[1]), args.vocab_size, args.worker[2]),
            sort_keys=True,
        ))
        return 0

    sizes = [int(x) for x in args.sizes.split(",") if x]
    if not sizes or any(x < 1 for x in sizes):
        parser.error("--sizes must contain positive comma-separated counts")

    for size in sizes:
        results = {}
        for implementation in ("v2", "v4_3"):
            command = [
                sys.executable, __file__, "--worker", implementation, str(size), args.profile,
                "--vocab-size", str(args.vocab_size),
            ]
            with tempfile.TemporaryDirectory(prefix="axyron-v43-bench-") as scratch:
                env = os.environ.copy()
                env["TMPDIR"] = scratch
                run = subprocess.run(
                    command, check=True, capture_output=True, text=True, env=env,
                )
            results[implementation] = json.loads(run.stdout.strip().splitlines()[-1])

        hashes = {item["tokenizer_hash"] for item in results.values()}
        counts = {item["merge_count"] for item in results.values()}
        roundtrips = all(item["sample_roundtrip"] for item in results.values())
        if len(hashes) != 1 or len(counts) != 1 or not roundtrips:
            raise SystemExit(f"semantic mismatch at {size} documents")
        print(json.dumps({
            "documents": size,
            "profile": args.profile,
            "equivalent_hash": True,
            "results": results,
        }, sort_keys=True), flush=True)

    print(json.dumps({
        "benchmark": "complete",
        "profile": args.profile,
        "sizes": sizes,
    }, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
