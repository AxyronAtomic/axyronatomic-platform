#!/usr/bin/env python3
"""Reproducible V2 vs V4.1 tokenizer benchmark; each measurement runs in a fresh process."""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import resource
import subprocess
import sys
import tempfile
import threading
import time
import tracemalloc

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.tokenizer import ByteBPETokenizer


def load_v2():
    path = os.path.join(ROOT, "tests", "fixtures", "tokenizer_v2_reference.py")
    spec = importlib.util.spec_from_file_location("atomic_native._tokenizer_v2_reference", path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.ByteBPETokenizer


def corpus(size: int) -> list[str]:
    base = (
        "AXYRON ATOMIC — Autonomous Evolution Engine. Ingeniería de software, "
        "ciberseguridad defensiva y razonamiento avanzado basado en evidencia. "
    )
    return [
        f"doc-{index} {base}" + ("datos " * (index % 5 + 1))
        for index in range(size)
    ]


def temporary_disk_bytes() -> int:
    root = tempfile.gettempdir()
    total = 0
    try:
        entries = os.scandir(root)
    except OSError:
        return 0
    with entries:
        for entry in entries:
            if not entry.name.startswith("atomic-bpe-train-") or not entry.is_dir(follow_symlinks=False):
                continue
            try:
                for name in os.listdir(entry.path):
                    try:
                        total += os.path.getsize(os.path.join(entry.path, name))
                    except OSError:
                        pass
            except OSError:
                pass
    return total


def worker(implementation: str, size: int, vocab_size: int) -> dict:
    tokenizer_class = load_v2() if implementation == "v2" else ByteBPETokenizer
    docs = corpus(size)
    stop = threading.Event()
    disk_peak = [0]

    def sample_disk() -> None:
        while not stop.is_set():
            disk_peak[0] = max(disk_peak[0], temporary_disk_bytes())
            stop.wait(0.01)
        disk_peak[0] = max(disk_peak[0], temporary_disk_bytes())

    tracemalloc.start()
    monitor = threading.Thread(target=sample_disk, daemon=True)
    monitor.start()
    started = time.perf_counter()
    try:
        tokenizer = tokenizer_class.train(iter(docs), vocab_size=vocab_size)
    finally:
        elapsed = time.perf_counter() - started
        stop.set()
        monitor.join()
    current_bytes, peak_bytes = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    rss_kib = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    sample = docs[0] + " ñ ✓"
    return {
        "implementation": implementation,
        "documents": size,
        "input_utf8_bytes": sum(len(item.encode("utf-8")) for item in docs),
        "vocab_size": len(tokenizer),
        "merge_count": len(tokenizer.merges),
        "tokenizer_hash": tokenizer.hash(),
        "sample_roundtrip": tokenizer.decode(tokenizer.encode(sample)) == sample,
        "elapsed_seconds": round(elapsed, 6),
        "tracemalloc_peak_bytes": peak_bytes,
        "max_rss_kib": rss_kib,
        "sampled_temp_disk_peak_bytes": disk_peak[0],
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--worker", nargs=2, metavar=("IMPLEMENTATION", "DOCS"))
    parser.add_argument("--sizes", default="20,100,500,1000,2000")
    parser.add_argument("--vocab-size", type=int, default=300)
    args = parser.parse_args()

    if args.worker:
        implementation, raw_size = args.worker
        print(json.dumps(worker(implementation, int(raw_size), args.vocab_size), sort_keys=True))
        return 0

    sizes = [int(value) for value in args.sizes.split(",") if value]
    if not sizes or any(value < 1 for value in sizes):
        parser.error("--sizes must contain positive comma-separated document counts")

    all_results = []
    for size in sizes:
        pair = {}
        for implementation in ("v2", "v4_1"):
            command = [
                sys.executable, __file__, "--worker", implementation, str(size),
                "--vocab-size", str(args.vocab_size),
            ]
            completed = subprocess.run(command, check=True, capture_output=True, text=True)
            pair[implementation] = json.loads(completed.stdout.strip().splitlines()[-1])
        if pair["v2"]["tokenizer_hash"] != pair["v4_1"]["tokenizer_hash"]:
            raise SystemExit(f"tokenizer hash mismatch for {size} documents")
        if pair["v2"]["merge_count"] != pair["v4_1"]["merge_count"]:
            raise SystemExit(f"merge count mismatch for {size} documents")
        if not pair["v2"]["sample_roundtrip"] or not pair["v4_1"]["sample_roundtrip"]:
            raise SystemExit(f"roundtrip failure for {size} documents")
        result = {
            "documents": size,
            "equivalent_hash": True,
            "v2": pair["v2"],
            "v4_1": pair["v4_1"],
        }
        all_results.append(result)
        print(json.dumps(result, sort_keys=True), flush=True)

    print(json.dumps({"benchmark": "complete", "results": len(all_results)}, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
