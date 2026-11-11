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
from atomic_native.torch_train import train_from_manifest


def _row(index):
    return {
        "id": f"gloo-{index}",
        "text": f"Gloo streaming document number {index} with enough distinct words to train. " * 4,
        "source": "fixture-source",
        "license": "CC-BY-4.0",
        "provenance": "fixture://gloo",
        "authorization": "record:fixture-permission",
    }


def _worker(rank, init_file, world_size, manifest_path, tokenizer_path, output_dir, resume, results):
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
            steps=1, batch_size=2, eval_interval=1, eval_batches=1,
            checkpoint_interval=1, device="cpu",
            distributed_config=DistributedConfig(
                enabled=True, strategy="ddp", backend="gloo", data_parallel_size=world_size,
            ),
            scheduler_total_steps=2, resume=resume,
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


@unittest.skipUnless(torch.distributed.is_available(), "torch.distributed unavailable")
class DistributedStreamingTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        path = os.path.join(self.td.name, "docs.jsonl")
        with open(path, "w", encoding="utf-8") as handle:
            for index in range(30):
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

    def _run(self, resume=None):
        manager = mp.Manager()
        results = manager.dict()
        init_file = os.path.join(self.td.name, f"rendezvous-{uuid.uuid4().hex}")
        try:
            mp.spawn(
                _worker,
                args=(init_file, 2, self.manifest_path, self.tokenizer_path,
                      self.output_dir, resume, results),
                nprocs=2, join=True,
            )
            return dict(results)
        finally:
            manager.shutdown()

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

    def test_gloo_distributed_checkpoint_resume_preserves_stream_state(self):
        first = self._run()
        checkpoint = os.path.join(self.output_dir, "rank0", "checkpoint-last.pt")
        self.assertTrue(os.path.exists(checkpoint))
        second = self._run(resume=checkpoint)
        for rank in (0, 1):
            self.assertEqual(first[rank]["dataset_state"]["windows_consumed"], 2)
            self.assertEqual(second[rank]["dataset_state"]["windows_consumed"], 4)
            self.assertEqual(second[rank]["dataset_state"]["world_size"], 2)
            self.assertEqual(second[rank]["history_step"], 2)
            self.assertFalse(second[rank]["recovery_incomplete"])


if __name__ == "__main__":
    unittest.main()
