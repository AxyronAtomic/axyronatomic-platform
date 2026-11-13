import json
import os
import sys
import tempfile
import unittest
import uuid

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch
import torch.multiprocessing as mp

from atomic_native.compact_manifest import ingest_jsonl_compact, iter_compact_split
from atomic_native.config import AtomicModelConfig
from atomic_native.corpus import CorpusDocument
from atomic_native.data_pipeline import StreamSourceSpec, StreamingTokenWindows, resolve_stream_source
from atomic_native.distributed_train import DistributedConfig, cleanup_process_group
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import evaluate_stream_loss, train_from_manifest


def _row(index):
    return {
        "id": f"gloo-{index}",
        "text": f"Gloo streaming document number {index} with enough distinct words to train. " * 4,
        "source": "fixture-source",
        "license": "CC-BY-4.0",
        "provenance": "fixture://gloo",
        "authorization": "record:fixture-permission",
    }


def _worker(rank, init_file, world_size, manifest_path, tokenizer_path, output_dir, resume, results,
            steps=1):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": "29500",
        "WORLD_SIZE": str(world_size),
        "RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })
    import torch.distributed as dist
    dist.init_process_group(
        "gloo", init_method=f"file://{init_file}", rank=rank, world_size=world_size,
    )
    try:
        from atomic_native.compact_manifest import load_compact_manifest
        tokenizer = ByteBPETokenizer.load(tokenizer_path)
        manifest = load_compact_manifest(manifest_path)
        compact_spec = resolve_stream_source(
            manifest_path, manifest, "train", tokenizer, 8, seed=7,
            rank=rank, world_size=world_size,
        )
        compact_ids = [doc.id for doc in StreamingTokenWindows(
            compact_spec, tokenizer, separator_text=None,
        ).iter_sharded_documents()]

        documents = tuple(
            CorpusDocument(
                id=f"inline-{index}", text=f"inline shard document {index} with words",
                source="fixture-source", license="CC-BY-4.0",
                provenance="fixture://inline", authorization="record:fixture-permission",
            )
            for index in range(11)
        )
        inline_spec = StreamSourceSpec(
            split="train", sequence_length=8, tokenizer_hash=tokenizer.hash(),
            manifest_hash="inline", documents=documents, seed=7,
            rank=rank, world_size=world_size,
        )
        inline_ids = [doc.id for doc in StreamingTokenWindows(
            inline_spec, tokenizer, separator_text=None,
        ).iter_sharded_documents()]

        config = AtomicModelConfig(
            vocab_size=len(tokenizer), context_length=8, n_layers=1,
            d_model=16, n_heads=2, d_ff=32, seed=7,
        )
        result = train_from_manifest(
            manifest_path, output_dir=os.path.join(output_dir, f"rank{rank}"),
            config=config, tokenizer_path=tokenizer_path, streaming=True,
            steps=steps, batch_size=2, eval_interval=1, eval_batches=1,
            checkpoint_interval=1, device="cpu",
            distributed_config=DistributedConfig(
                enabled=True, strategy="ddp", backend="gloo", data_parallel_size=world_size,
            ),
            scheduler_total_steps=max(2, steps), resume=resume,
        )
        results[rank] = {
            "compact_ids": compact_ids,
            "inline_ids": inline_ids,
            "partition": result["stream_partition"],
            "dataset_state": result["dataset_state"],
            "step": result["step"],
            "history_step": result["history"][-1]["step"],
            "recovery_incomplete": result["recovery"]["incomplete"] if result.get("recovery") else None,
        }
    finally:
        cleanup_process_group()


def _error_worker(rank, init_file, world_size, manifest_path, tokenizer_path, output_dir,
                  steps, results, resume=None):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": "29501",
        "WORLD_SIZE": str(world_size),
        "RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })
    import torch.distributed as dist
    dist.init_process_group(
        "gloo", init_method=f"file://{init_file}", rank=rank, world_size=world_size,
    )
    try:
        tokenizer = ByteBPETokenizer.load(tokenizer_path)
        config = AtomicModelConfig(
            vocab_size=len(tokenizer), context_length=8, n_layers=1,
            d_model=16, n_heads=2, d_ff=32, seed=7,
        )
        train_from_manifest(
            manifest_path, output_dir=os.path.join(output_dir, f"rank{rank}"),
            config=config, tokenizer_path=tokenizer_path, streaming=True,
            steps=steps, batch_size=2, eval_interval=1, eval_batches=1,
            checkpoint_interval=1, device="cpu",
            distributed_config=DistributedConfig(
                enabled=True, strategy="ddp", backend="gloo", data_parallel_size=world_size,
            ),
            scheduler_total_steps=max(2, steps), resume=resume,
        )
        results[rank] = "no_error"
    except Exception as exc:
        results[rank] = f"{type(exc).__name__}:{exc}"
    finally:
        cleanup_process_group()


def _unequal_rows():
    rows = []
    for index in range(60):
        words = (index % 4) + 1
        text = " ".join(f"w{(index * 13 + offset) % 97}" for offset in range(words * 12))
        rows.append({
            "id": f"unequal-{index}",
            "text": text,
            "source": "fixture-source",
            "license": "CC-BY-4.0",
            "provenance": "fixture://unequal",
            "authorization": "record:fixture-permission",
        })
    return rows


@unittest.skipUnless(torch.distributed.is_available(), "torch.distributed unavailable")
class DistributedStreamingTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        path = os.path.join(self.td.name, "docs.jsonl")
        with open(path, "w", encoding="utf-8") as handle:
            for index in range(120):
                handle.write(json.dumps(_row(index), ensure_ascii=False) + "\n")
        corpus = os.path.join(self.td.name, "corpus")
        ingest_jsonl_compact(path, corpus, seed=5)
        self.manifest_path = os.path.join(corpus, "manifest.json")
        texts = [row["text"] for row in iter_compact_split(self.manifest_path, "train")]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=300)
        self.tokenizer_path = os.path.join(self.td.name, "tokenizer.json")
        tokenizer.save(self.tokenizer_path)
        self.output_dir = os.path.join(self.td.name, "train")

    def tearDown(self):
        self.td.cleanup()

    def _run(self, resume=None, *, manifest_path=None, tokenizer_path=None,
             output_dir=None, steps=1, world_size=2):
        manager = mp.Manager()
        results = manager.dict()
        init_file = os.path.join(self.td.name, f"rendezvous-{uuid.uuid4().hex}")
        try:
            mp.spawn(
                _worker,
                args=(init_file, world_size, manifest_path or self.manifest_path,
                      tokenizer_path or self.tokenizer_path,
                      output_dir or self.output_dir, resume, results, steps),
                nprocs=world_size, join=True,
            )
            return dict(results)
        finally:
            manager.shutdown()

    def _run_errors(self, *, resume=None, steps=1, world_size=2):
        manager = mp.Manager()
        results = manager.dict()
        init_file = os.path.join(self.td.name, f"rendezvous-{uuid.uuid4().hex}")
        try:
            mp.spawn(
                _error_worker,
                args=(init_file, world_size, self.manifest_path,
                      self.tokenizer_path, os.path.join(self.td.name, "error-train"),
                      steps, results, resume),
                nprocs=world_size, join=True,
            )
            return dict(results)
        finally:
            manager.shutdown()

    def _unequal_corpus(self):
        path = os.path.join(self.td.name, "unequal.jsonl")
        with open(path, "w", encoding="utf-8") as handle:
            for row in _unequal_rows():
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        corpus = os.path.join(self.td.name, "unequal-corpus")
        ingest_jsonl_compact(path, corpus, seed=5)
        manifest_path = os.path.join(corpus, "manifest.json")
        texts = [row["text"] for row in iter_compact_split(manifest_path, "train")]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=300)
        tokenizer_path = os.path.join(self.td.name, "unequal-tokenizer.json")
        tokenizer.save(tokenizer_path)
        return manifest_path, tokenizer_path, tokenizer

    def _rank_window_counts(self, manifest_path, tokenizer, world_size=2):
        from atomic_native.compact_manifest import load_compact_manifest
        manifest = load_compact_manifest(manifest_path)
        counts = []
        for rank in range(world_size):
            spec = resolve_stream_source(
                manifest_path, manifest, "train", tokenizer, 8, seed=7,
                rank=rank, world_size=world_size,
            )
            counts.append(StreamingTokenWindows(spec, tokenizer).window_stats()["windows"])
        return counts

    def test_gloo_shards_are_disjoint_and_cover_non_divisible_split(self):
        first = self._run()
        train_ids = [row["id"] for row in iter_compact_split(self.manifest_path, "train")]
        compact_union = set(first[0]["compact_ids"]) | set(first[1]["compact_ids"])
        self.assertEqual(compact_union, set(train_ids))
        self.assertFalse(set(first[0]["compact_ids"]) & set(first[1]["compact_ids"]))

        inline_union = first[0]["inline_ids"] + first[1]["inline_ids"]
        self.assertEqual(set(inline_union), {f"inline-{index}" for index in range(11)})
        self.assertEqual(len(inline_union), 11)
        self.assertEqual(sorted(len(first[rank]["inline_ids"]) for rank in (0, 1)), [5, 6])

        for rank in (0, 1):
            self.assertEqual(first[rank]["partition"]["rank"], rank)
            self.assertEqual(first[rank]["partition"]["world_size"], 2)
            self.assertEqual(first[rank]["dataset_state"]["world_size"], 2)
        self.assertEqual(first[0]["partition"]["source_fingerprint"],
                         first[1]["partition"]["source_fingerprint"])
        plan = first[0]["partition"]["plan"]
        self.assertEqual(plan["plan_sha256"], first[1]["partition"]["plan"]["plan_sha256"])
        for rank in (0, 1):
            self.assertEqual(first[rank]["partition"]["balanced_windows"],
                             plan["training"]["balanced_windows"])
            self.assertEqual(first[rank]["partition"]["windows_consumed"], 2)
            self.assertTrue(os.path.exists(first[rank]["partition"]["plan_path"]))

    def test_window_stats_match_stream_and_truncation(self):
        manifest_path, _, tokenizer = self._unequal_corpus()
        from atomic_native.compact_manifest import load_compact_manifest
        manifest = load_compact_manifest(manifest_path)
        for rank in (0, 1):
            spec = resolve_stream_source(
                manifest_path, manifest, "train", tokenizer, 8, seed=7,
                rank=rank, world_size=2,
            )
            stream = StreamingTokenWindows(spec, tokenizer)
            stats = stream.window_stats()
            self.assertEqual(stats["windows"], sum(1 for _ in stream.iter_from()))
            limited = list(stream.iter_from(max_windows=5))
            self.assertEqual(len(limited), min(5, stats["windows"]))
            skipped = list(stream.iter_from(skip_windows=3, max_windows=4))
            self.assertEqual(len(skipped), min(4, max(0, stats["windows"] - 3)))

    def test_gloo_balanced_plan_equalizes_unequal_shard_work(self):
        manifest_path, tokenizer_path, tokenizer = self._unequal_corpus()
        counts = self._rank_window_counts(manifest_path, tokenizer)
        self.assertNotEqual(counts[0], counts[1])
        output_dir = os.path.join(self.td.name, "unequal-train")
        first = self._run(
            manifest_path=manifest_path, tokenizer_path=tokenizer_path,
            output_dir=output_dir, steps=2,
        )
        plans = [first[rank]["partition"]["plan"] for rank in (0, 1)]
        self.assertEqual(plans[0]["plan_sha256"], plans[1]["plan_sha256"])
        per_rank_windows = [item["windows"] for item in plans[0]["partition"]["train"]["per_rank"]]
        self.assertEqual(per_rank_windows, counts)
        self.assertEqual(plans[0]["partition"]["train"]["balanced_windows"], min(counts))
        self.assertEqual(plans[0]["training"]["microbatches"], 2)
        self.assertEqual(
            plans[0]["evaluation"]["train_windows"], min(min(counts), 2),
        )
        self.assertEqual(plans[0]["evaluation"]["train_batches"], 1)
        for rank in (0, 1):
            self.assertEqual(first[rank]["partition"]["windows_consumed"], 4)
            self.assertEqual(first[rank]["dataset_state"]["windows_consumed"], 4)
            self.assertEqual(first[rank]["history_step"], 2)
            self.assertEqual(first[rank]["partition"]["balanced_windows"], min(counts))
            self.assertEqual(first[rank]["dataset_state"]["balanced_windows"], min(counts))

    def test_stream_evaluation_caps_windows_and_weights_partial_batch(self):
        manifest_path, _, tokenizer = self._unequal_corpus()
        from atomic_native.compact_manifest import load_compact_manifest
        manifest = load_compact_manifest(manifest_path)
        spec = resolve_stream_source(
            manifest_path, manifest, "validation", tokenizer, 8, seed=7,
        )

        class RecordingModel(torch.nn.Module):
            def __init__(self):
                super().__init__()
                self.batch_sizes = []
                self.batch_losses = []

            def forward(self, x, y):
                self.batch_sizes.append(int(x.shape[0]))
                loss = x.float().mean()
                self.batch_losses.append(float(loss.item()))
                return None, loss

        model = RecordingModel()
        result = evaluate_stream_loss(
            model, spec, tokenizer, 8, batch_size=2, batches=3, device="cpu",
            max_windows=5,
        )
        self.assertEqual(model.batch_sizes, [2, 2, 1])
        expected = sum(loss * size for loss, size in zip(
            model.batch_losses, model.batch_sizes,
        )) / 5
        self.assertAlmostEqual(result, expected, places=6)

    def test_gloo_three_rank_balanced_plan(self):
        manifest_path, tokenizer_path, tokenizer = self._unequal_corpus()
        counts = self._rank_window_counts(manifest_path, tokenizer, world_size=3)
        output_dir = os.path.join(self.td.name, "three-rank-train")
        first = self._run(
            manifest_path=manifest_path, tokenizer_path=tokenizer_path,
            output_dir=output_dir, steps=1, world_size=3,
        )
        self.assertEqual(sorted(first), [0, 1, 2])
        plans = [first[rank]["partition"]["plan"] for rank in range(3)]
        self.assertEqual(len({plan["plan_sha256"] for plan in plans}), 1)
        self.assertEqual(
            [item["windows"] for item in plans[0]["partition"]["train"]["per_rank"]], counts,
        )
        for rank in range(3):
            self.assertEqual(first[rank]["partition"]["balanced_windows"], min(counts))
            self.assertEqual(first[rank]["partition"]["windows_consumed"], 2)
            self.assertTrue(os.path.exists(first[rank]["partition"]["plan_path"]))

    def test_gloo_insufficient_rank_shard_fails_all_ranks_coordinately(self):
        manifest_path, tokenizer_path, tokenizer = self._unequal_corpus()
        counts = self._rank_window_counts(manifest_path, tokenizer)
        steps = min(counts) // 2 + 1
        required = steps * 2
        self.assertLess(min(counts), required)
        self.assertGreaterEqual(max(counts), required)
        manager = mp.Manager()
        results = manager.dict()
        init_file = os.path.join(self.td.name, f"rendezvous-{uuid.uuid4().hex}")
        try:
            mp.spawn(
                _error_worker,
                args=(init_file, 2, manifest_path, tokenizer_path,
                      os.path.join(self.td.name, "insufficient-train"), steps, results),
                nprocs=2, join=True,
            )
            errors = dict(results)
        finally:
            manager.shutdown()
        self.assertEqual(sorted(errors), [0, 1])
        for rank in (0, 1):
            self.assertTrue(
                errors[rank].startswith("ValueError:distributed_stream_insufficient_train_windows:"),
                errors[rank],
            )
            self.assertIn(f"required={required}", errors[rank])
            self.assertIn(f"minimum={min(counts)}", errors[rank])

    def test_gloo_distributed_checkpoint_resume_fails_closed(self):
        self._run()
        checkpoint = os.path.join(self.output_dir, "rank0", "checkpoint-last.pt")
        self.assertTrue(os.path.exists(checkpoint))
        results = self._run_errors(resume=checkpoint)
        self.assertEqual(sorted(results), [0, 1])
        for rank in (0, 1):
            self.assertTrue(
                results[rank].startswith("NotImplementedError:distributed_resume_not_verified"),
                results[rank],
            )


if __name__ == "__main__":
    unittest.main()
