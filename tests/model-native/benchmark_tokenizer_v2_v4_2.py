#!/usr/bin/env python3
"""Isolated V2/V4.1/V4.2 tokenizer benchmark (synthetic corpus only)."""
from __future__ import annotations
import argparse
import importlib.util
import json
import os
import resource
import subprocess
import sys
import tempfile
import shutil
import threading
import time
import tracemalloc

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.tokenizer_v42_sqlite import learn_merges_sqlite

def load_v2():
    path = os.path.join(ROOT, "tests", "fixtures", "tokenizer_v2_reference.py")
    spec = importlib.util.spec_from_file_location("atomic_native._tokenizer_v2_reference", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.ByteBPETokenizer

def corpus(size, profile):
    if profile == "diverse":
        return ["".join(chr(0x4E00 + ((i * 193 + j * 71) % 0x4FFF)) for j in range(160)) for i in range(size)]
    base = ("AXYRON ATOMIC — Autonomous Evolution Engine. Ingeniería de software, "
            "ciberseguridad defensiva y razonamiento avanzado basado en evidencia. ")
    return [f"doc-{i} {base}" + ("datos " * (i % 5 + 1)) for i in range(size)]

def temporary_disk_bytes():
    total = 0
    try:
        entries = os.scandir(tempfile.gettempdir())
    except OSError:
        return 0
    with entries:
        for entry in entries:
            if not entry.name.startswith(("atomic-bpe-train-", "atomic-bpe-v42-")):
                continue
            if not entry.is_dir(follow_symlinks=False):
                continue
            # Count nested mmap/database files too; both implementations may
            # create implementation-specific subdirectories in their scratch area.
            for root, _, files in os.walk(entry.path):
                for name in files:
                    path = os.path.join(root, name)
                    try:
                        if not os.path.islink(path):
                            total += os.path.getsize(path)
                    except OSError:
                        pass
    return total

def worker(implementation, size, vocab_size, profile):
    docs = corpus(size, profile)
    tokenizer_class = load_v2() if implementation == "v2" else ByteBPETokenizer
    stop = threading.Event()
    disk_peak = [0]
    def sample_disk():
        while not stop.is_set():
            disk_peak[0] = max(disk_peak[0], temporary_disk_bytes())
            stop.wait(0.01)
        disk_peak[0] = max(disk_peak[0], temporary_disk_bytes())
    tracemalloc.start()
    monitor = threading.Thread(target=sample_disk, daemon=True)
    monitor.start()
    started = time.perf_counter()
    try:
        if implementation == "v4_2":
            merges = learn_merges_sqlite(iter(docs), vocab_size=vocab_size)
            tokenizer = ByteBPETokenizer(merges)
        else:
            tokenizer = tokenizer_class.train(iter(docs), vocab_size=vocab_size)
    finally:
        elapsed = time.perf_counter() - started
        stop.set()
        monitor.join()
    _, peak_bytes = tracemalloc.get_traced_memory()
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
        "tracemalloc_peak_bytes": peak_bytes,
        "max_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "sampled_temp_disk_peak_bytes": disk_peak[0],
    }

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", nargs=3, metavar=("IMPLEMENTATION", "DOCS", "PROFILE"))
    parser.add_argument("--sizes", default="20,100,500,1000,2000")
    parser.add_argument("--vocab-size", type=int, default=300)
    parser.add_argument("--profile", choices=("standard", "diverse"), default="standard")
    args = parser.parse_args()
    if args.worker:
        print(json.dumps(worker(args.worker[0], int(args.worker[1]), args.vocab_size, args.worker[2]), sort_keys=True))
        return 0
    sizes = [int(x) for x in args.sizes.split(",") if x]
    if not sizes or any(x < 1 for x in sizes):
        parser.error("--sizes must contain positive comma-separated counts")
    for size in sizes:
        results = {}
        for implementation in ("v2", "v4_1", "v4_2"):
            command = [sys.executable, __file__, "--worker", implementation, str(size), args.profile,
                       "--vocab-size", str(args.vocab_size)]
            # Give each worker a private TMPDIR. This prevents parallel CI runs
            # from contaminating sampled scratch-disk measurements.
            scratch_root = tempfile.mkdtemp(prefix="axyron-bench-scratch-")
            worker_env = os.environ.copy()
            worker_env["TMPDIR"] = scratch_root
            try:
                run = subprocess.run(
                    command, check=True, capture_output=True, text=True, env=worker_env
                )
                results[implementation] = json.loads(run.stdout.strip().splitlines()[-1])
            finally:
                shutil.rmtree(scratch_root, ignore_errors=True)
        if len({x["tokenizer_hash"] for x in results.values()}) != 1:
            raise SystemExit(f"semantic mismatch at {size} documents")
        if len({x["merge_count"] for x in results.values()}) != 1:
            raise SystemExit(f"merge count mismatch at {size} documents")
        if not all(x["sample_roundtrip"] for x in results.values()):
            raise SystemExit(f"roundtrip failure at {size} documents")
        print(json.dumps({"documents": size, "profile": args.profile, "equivalent_hash": True, "results": results}, sort_keys=True), flush=True)
    print(json.dumps({"benchmark": "complete", "profile": args.profile, "sizes": sizes}, sort_keys=True))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
