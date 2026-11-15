#!/usr/bin/env python3
"""Isolated synthetic benchmark for V2 versus incremental ByteBPE V4.3."""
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
    spec = importlib.util.spec_from_file_location("tokenizer_v2_reference_bench", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.ByteBPETokenizer


def make_corpus(size, profile):
    if profile == "diverse":
        return [
            "".join(chr(0x4E00 + ((i * 193 + j * 71) % 0x4FFF)) for j in range(160))
            for i in range(size)
        ]
    base = ("AxyronAtomic-v1.0-APEX-AEE. Ingeniería, ciberseguridad defensiva, "
            "razonamiento y software. ")
    return [f"doc-{i} " + base + ("datos " * (i % 5 + 1)) for i in range(size)]


def run_worker(impl, size, vocab, profile):
    docs = make_corpus(size, profile)
    tracemalloc.start()
    started = time.perf_counter()
    if impl == "v2":
        tokenizer = load_v2().train(iter(docs), vocab_size=vocab)
    else:
        merges = learn_merges_v43(iter(docs), vocab_size=vocab)
        tokenizer = ByteBPETokenizer(merges)
    elapsed = time.perf_counter() - started
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    sample = docs[0] + " ñ✓"
    return {
        "implementation": impl, "documents": size, "profile": profile,
        "input_bytes": sum(len(x.encode("utf-8")) for x in docs),
        "vocab_size": len(tokenizer), "merge_count": len(tokenizer.merges),
        "hash": tokenizer.hash(),
        "roundtrip": tokenizer.decode(tokenizer.encode(sample)) == sample,
        "elapsed_seconds": round(elapsed, 6),
        "tracemalloc_peak_bytes": peak,
        "max_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", nargs=3, metavar=("IMPL", "DOCS", "PROFILE"))
    parser.add_argument("--sizes", default="100,250,500")
    parser.add_argument("--vocab-size", type=int, default=512)
    parser.add_argument("--profile", choices=("standard", "diverse"), default="standard")
    args = parser.parse_args()
    if args.worker:
        print(json.dumps(run_worker(args.worker[0], int(args.worker[1]),
                                    args.vocab_size, args.worker[2]), sort_keys=True))
        return

    sizes = [int(x) for x in args.sizes.split(",") if x]
    if not sizes or any(x < 1 for x in sizes):
        parser.error("--sizes requires positive comma-separated integers")
    for size in sizes:
        results = {}
        for impl in ("v2", "v4_3"):
            command = [sys.executable, __file__, "--worker", impl, str(size),
                       args.profile, "--vocab-size", str(args.vocab_size)]
            with tempfile.TemporaryDirectory(prefix="axyron-v43-bench-") as tmp:
                env = os.environ.copy()
                env["TMPDIR"] = tmp
                proc = subprocess.run(command, check=True, capture_output=True,
                                      text=True, env=env)
            results[impl] = json.loads(proc.stdout.strip().splitlines()[-1])
        same = (results["v2"]["hash"] == results["v4_3"]["hash"]
                and results["v2"]["merge_count"] == results["v4_3"]["merge_count"]
                and results["v2"]["roundtrip"] and results["v4_3"]["roundtrip"])
        if not same:
            raise SystemExit(f"V2/V4.3 semantic mismatch at {size} documents")
        print(json.dumps({"equivalent_hash": True, "documents": size,
                          "profile": args.profile, "results": results}), flush=True)


if __name__ == "__main__":
    main()
