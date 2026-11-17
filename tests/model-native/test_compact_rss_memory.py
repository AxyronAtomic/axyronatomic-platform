import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.tokenizer import ByteBPETokenizer

PROBE = r'''
import json
import os
import sys

sys.path.insert(0, sys.argv[1])
kind = sys.argv[2]
manifest_path = sys.argv[3]
tokenizer_path = sys.argv[4]
output_dir = sys.argv[5]


def current_rss():
    with open("/proc/self/statm", "r", encoding="ascii") as handle:
        resident_pages = int(handle.read().split()[1])
    return resident_pages * os.sysconf("SC_PAGE_SIZE")


def peak_rss():
    with open("/proc/self/status", "r", encoding="ascii") as handle:
        for line in handle:
            if line.startswith("VmHWM:"):
                return int(line.split()[1]) * 1024
    raise RuntimeError("VmHWM unavailable")


if kind == "verify":
    from atomic_native.compact_manifest import verify_compact_manifest
    baseline = current_rss()
    baseline_peak = peak_rss()
    report = verify_compact_manifest(manifest_path)
    peak = peak_rss()
    print(json.dumps({
        "kind": kind,
        "baseline_rss_bytes": baseline,
        "baseline_peak_rss_bytes": baseline_peak,
        "peak_rss_bytes": peak,
        "additional_rss_bytes": max(0, peak - baseline_peak),
        "sqlite_index_bytes": report["verification"]["sqlite_index_bytes"],
        "cleaned_records": report["counts"]["cleaned"],
        "train_records": report["counts"]["train"],
    }))
elif kind == "train":
    import torch
    from atomic_native.config import AtomicModelConfig
    from atomic_native.tokenizer import ByteBPETokenizer
    from atomic_native.torch_train import train_from_manifest
    tokenizer = ByteBPETokenizer.load(tokenizer_path)
    config = AtomicModelConfig(
        vocab_size=len(tokenizer), context_length=8, n_layers=1,
        d_model=16, n_heads=2, d_ff=32, seed=7,
    )
    baseline = current_rss()
    baseline_peak = peak_rss()
    result = train_from_manifest(
        manifest_path, output_dir=output_dir, config=config,
        tokenizer_path=tokenizer_path, streaming=True, steps=1, batch_size=2,
        eval_interval=1, eval_batches=1, checkpoint_interval=0, device="cpu",
    )
    peak = peak_rss()
    print(json.dumps({
        "kind": kind,
        "baseline_rss_bytes": baseline,
        "baseline_peak_rss_bytes": baseline_peak,
        "peak_rss_bytes": peak,
        "additional_rss_bytes": max(0, peak - baseline_peak),
        "train_windows": result["stream_partition"]["balanced_windows"],
        "cleaned_records": result["compact_verification"]["counts"]["cleaned"],
    }))
else:
    raise SystemExit("unknown_probe_kind")
'''


def _row(index):
    return {
        "id": f"rss-{index}",
        "text": f"Resident memory probe document {index} has distinct tokens for compact verification. " * 2,
        "source": "fixture-source",
        "license": "CC-BY-4.0",
        "provenance": "fixture://rss",
        "authorization": "record:fixture-permission",
    }


@unittest.skipUnless(os.path.exists("/proc/self/statm") and sys.platform.startswith("linux"),
                     "Linux /proc RSS measurement unavailable")
class CompactRssMemoryTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        self.probe_path = os.path.join(self.td.name, "probe.py")
        with open(self.probe_path, "w", encoding="utf-8") as handle:
            handle.write(PROBE)

    def tearDown(self):
        self.td.cleanup()

    def _corpus(self, count):
        directory = os.path.join(self.td.name, f"corpus-{count}")
        os.makedirs(directory)
        source = os.path.join(directory, "docs.jsonl")
        with open(source, "w", encoding="utf-8") as handle:
            for index in range(count):
                handle.write(json.dumps(_row(index), ensure_ascii=False) + "\n")
        output = os.path.join(directory, "compact")
        ingest_jsonl_compact(source, output, seed=5)
        manifest_path = os.path.join(output, "manifest.json")
        texts = [row["text"] for row in iter_compact_split(manifest_path, "train")]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=300)
        tokenizer_path = os.path.join(directory, "tokenizer.json")
        tokenizer.save(tokenizer_path)
        return manifest_path, tokenizer_path

    def _probe(self, kind, manifest_path, tokenizer_path):
        environment = dict(os.environ)
        environment["PYTHONPATH"] = os.path.join(ROOT, "training", "native")
        environment["OMP_NUM_THREADS"] = "1"
        completed = subprocess.run(
            [sys.executable, self.probe_path, ROOT, kind, manifest_path, tokenizer_path,
             os.path.join(self.td.name, f"{kind}-train")],
            env=environment, capture_output=True, text=True, timeout=180,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)
        return json.loads(completed.stdout.strip().splitlines()[-1])

    def test_compact_verification_rss_sqlite_index_and_training_rss(self):
        try:
            import torch  # noqa: F401
        except Exception:
            self.skipTest("PyTorch not installed; training RSS probe requires torch")
        measurements = {}
        for count in (2_000, 12_000):
            manifest_path, tokenizer_path = self._corpus(count)
            verify = self._probe("verify", manifest_path, tokenizer_path)
            train = self._probe("train", manifest_path, tokenizer_path)
            measurements[count] = {"verify": verify, "train": train}
            self.assertEqual(verify["cleaned_records"], count)
            self.assertGreater(verify["sqlite_index_bytes"], 0)
            self.assertLess(verify["additional_rss_bytes"], 64 * 1024 ** 2)
            self.assertLess(train["additional_rss_bytes"], 256 * 1024 ** 2)
            self.assertGreaterEqual(train["train_windows"], 2)
        self.assertGreater(measurements[12_000]["verify"]["sqlite_index_bytes"],
                           measurements[2_000]["verify"]["sqlite_index_bytes"])
        self.assertLess(
            measurements[12_000]["train"]["additional_rss_bytes"],
            measurements[2_000]["train"]["additional_rss_bytes"] + 64 * 1024 ** 2,
        )


if __name__ == "__main__":
    unittest.main()
