import hashlib
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

import torch

from atomic_native.config import AtomicModelConfig
from atomic_native.dataset import ingest_jsonl
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_train import (
    read_training_checkpoint,
    sample_batch,
    train_from_manifest,
    train_native,
)


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")


class NativeManifestFlowTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        docs = []
        for index in range(12):
            docs.append({
                "id": f"doc-{index}",
                "text": f"authorized train-safe document {index} " * 8,
                "source": "fixture-source",
                "license": "CC-BY-4.0",
                "provenance": "fixture://record",
                "authorization": "record:fixture-permission",
            })
        path = os.path.join(self.td.name, "docs.jsonl")
        write_jsonl(path, docs)
        self.ingested = ingest_jsonl(path, os.path.join(self.td.name, "corpus"), seed=5)
        self.manifest_path = self.ingested["manifest_path"]

    def tearDown(self):
        self.td.cleanup()

    def test_official_flow_learns_tokenizer_only_from_train(self):
        train_texts = [row["text"] for row in self.ingested["manifest"]["train"]]
        real_train = ByteBPETokenizer.train
        captured = {}

        def capture_train(texts, vocab_size=512):
            captured["texts"] = list(texts)
            return real_train(texts, vocab_size=vocab_size)

        with mock.patch("atomic_native.torch_train.ByteBPETokenizer.train", side_effect=capture_train), \
             mock.patch("atomic_native.torch_train._train_native_impl") as mocked_train:
            mocked_train.return_value = {"model": None, "step": 0}
            result = train_from_manifest(
                self.manifest_path,
                output_dir=os.path.join(self.td.name, "out"),
                vocab_size=280,
                config_kwargs={"context_length": 8, "n_layers": 1, "d_model": 16,
                               "n_heads": 2, "d_ff": 32, "seed": 7},
                steps=1, batch_size=2, eval_interval=1, eval_batches=1,
                checkpoint_interval=1, device="cpu",
            )
        self.assertEqual(captured["texts"], train_texts)
        self.assertTrue(result["corpus_verified"])
        self.assertFalse(result["test_split_used_for_training"])
        self.assertEqual(result["manifest_hash"], self.ingested["manifest"]["manifest_sha256"])
        _, _, passed_train, passed_validation = mocked_train.call_args.args[:4]
        self.assertEqual(passed_train, train_texts)
        self.assertEqual(passed_validation, [])
        stream_train = mocked_train.call_args.kwargs.get("train_stream_spec")
        stream_validation = mocked_train.call_args.kwargs.get("validation_stream_spec")
        self.assertTrue(stream_train.path.endswith("train.jsonl"))
        self.assertTrue(stream_validation.path.endswith("validation.jsonl"))
        self.assertTrue(mocked_train.call_args.kwargs.get("_corpus_verified"))
        self.assertNotIn("corpus_verified", mocked_train.call_args.kwargs)
        self.assertNotIn("test", str(mocked_train.call_args))

    def test_low_level_training_is_marked_unverified(self):
        texts = ["native atomic training sample " * 8 for _ in range(4)]
        validation = ["validation document for native model " * 8 for _ in range(3)]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        config = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1,
                                   d_model=16, n_heads=2, d_ff=32, seed=11)
        with tempfile.TemporaryDirectory() as td:
            result = train_native(config, tokenizer, texts, validation, output_dir=td,
                                  steps=1, batch_size=2, eval_interval=1, eval_batches=1,
                                  checkpoint_interval=1, device="cpu", corpus_manifest_hash="unverified-hash")
            self.assertFalse(result["corpus_verified"])
            self.assertEqual(result["corpus_api"], "caller_supplied_texts")
            record = read_training_checkpoint(os.path.join(td, "checkpoint-last.pt"))
            self.assertFalse(record["corpus_verified"])
            self.assertEqual(record["training"]["corpus_verified"], False)
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaisesRegex(ValueError, "train_native_cannot_be_marked_corpus_verified"):
                train_native(config, tokenizer, texts, validation, output_dir=td,
                             steps=1, device="cpu", corpus_verified=True)
            with self.assertRaisesRegex(ValueError, "train_native_cannot_be_marked_corpus_verified"):
                train_native(config, tokenizer, texts, validation, output_dir=td,
                             steps=1, device="cpu", corpus_verified=False)
            with self.assertRaisesRegex(ValueError, "train_native_cannot_be_marked_corpus_verified"):
                train_native(config, tokenizer, texts, validation, output_dir=td,
                             steps=1, device="cpu", _verified_corpus_token=object())
            with self.assertRaisesRegex(ValueError, "train_native_cannot_be_marked_corpus_verified"):
                train_native(config, tokenizer, texts, validation, output_dir=td,
                             steps=1, device="cpu", _corpus_verified=True)
            with self.assertRaises(ValueError):
                train_from_manifest(
                    self.manifest_path, output_dir=td, vocab_size=280,
                    config_kwargs={"context_length": 8, "n_layers": 1, "d_model": 16,
                                   "n_heads": 2, "d_ff": 32, "seed": 7},
                    steps=1, device="cpu", corpus_verified=True)


    def test_training_batches_use_train_split_only(self):
        texts = ["train-only content alpha " * 8 for _ in range(4)]
        validation = ["validation-only content omega " * 8 for _ in range(3)]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        config = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1,
                                   d_model=16, n_heads=2, d_ff=32, seed=11)
        train_data_ids = []
        for i, t in enumerate(texts):
            if i:
                train_data_ids.extend(tokenizer.encode("\n\n"))
            train_data_ids.extend(tokenizer.encode(t))
        val_data_ids = []
        for i, t in enumerate(validation):
            if i:
                val_data_ids.extend(tokenizer.encode("\n\n"))
            val_data_ids.extend(tokenizer.encode(t))
        train_tensor = torch.tensor(train_data_ids, dtype=torch.long)
        val_tensor = torch.tensor(val_data_ids, dtype=torch.long)
        sampled = []

        def record_sample(data, batch_size, context_length, device):
            sampled.append(data.clone())
            return sample_batch(data, batch_size, context_length, device)

        def stub_eval(*args, **kwargs):
            return {"train": 1.0, "validation": 2.0}

        with tempfile.TemporaryDirectory() as td:
            with mock.patch("atomic_native.torch_train.sample_batch", side_effect=record_sample), \
                 mock.patch("atomic_native.torch_train.evaluate_loss", side_effect=stub_eval):
                train_native(config, tokenizer, texts, validation, output_dir=td,
                             steps=1, batch_size=2, grad_accum_steps=2, eval_interval=1,
                             eval_batches=1, checkpoint_interval=1, device="cpu",
                             corpus_manifest_hash="hash")
        self.assertEqual(len(sampled), 2)
        self.assertTrue(all(torch.equal(tensor, train_tensor) for tensor in sampled))
        self.assertTrue(all(not torch.equal(tensor, val_tensor) for tensor in sampled))

    def test_official_flow_rejects_tampered_manifest(self):
        with open(self.manifest_path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        manifest["counts"]["train"] += 1
        with open(self.manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle)
        with tempfile.TemporaryDirectory() as td:
            with self.assertRaises(ValueError):
                train_from_manifest(
                    self.manifest_path,
                    output_dir=td,
                    vocab_size=280,
                    config_kwargs={"context_length": 8, "n_layers": 1, "d_model": 16,
                                   "n_heads": 2, "d_ff": 32, "seed": 7},
                    steps=1, device="cpu",
                )


    def test_public_checkpoint_save_cannot_mark_corpus_verified(self):
        from atomic_native.torch_model import AtomicTorchDecoder
        from atomic_native.torch_train import save_training_checkpoint

        texts = ["native atomic training sample " * 8 for _ in range(4)]
        tokenizer = ByteBPETokenizer.train(texts, vocab_size=280)
        config = AtomicModelConfig(vocab_size=len(tokenizer), context_length=8, n_layers=1,
                                   d_model=16, n_heads=2, d_ff=32, seed=11)
        model = AtomicTorchDecoder(config)
        optimizer = torch.optim.AdamW(model.parameters())
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "low-level.pt")
            with self.assertRaisesRegex(ValueError, "save_training_checkpoint_cannot_mark_corpus_verified"):
                save_training_checkpoint(path, model, optimizer, step=1, config=config,
                                         tokenizer_hash=tokenizer.hash(), corpus_hash="b"*64,
                                         metrics={"loss": 1.0}, corpus_verified=True)
            save_training_checkpoint(path, model, optimizer, step=1, config=config,
                                     tokenizer_hash=tokenizer.hash(), corpus_hash="b"*64,
                                     metrics={"loss": 1.0})
            record = read_training_checkpoint(path)
            self.assertFalse(record["corpus_verified"])
            self.assertEqual(record["training"]["corpus_verified"], False)
            self.assertEqual(record["manifest"]["lineage"]["corpus_verified"], False)
            self.assertEqual(record["payload"]["lineage"]["corpus_api"], "caller_supplied_texts")
            self.assertEqual(record["manifest"]["training"], record["payload"]["training"])
            self.assertEqual(record["manifest"]["lineage"], record["payload"]["lineage"])

    def test_no_public_token_exposes_corpus_verification(self):
        import atomic_native.torch_train as torch_train

        self.assertFalse(hasattr(torch_train, "_OFFICIAL_CORPUS_VERIFIED_TOKEN"))
        with tempfile.TemporaryDirectory() as td:
            result = train_from_manifest(
                self.manifest_path,
                output_dir=os.path.join(td, "out"),
                vocab_size=280,
                config_kwargs={"context_length": 8, "n_layers": 1, "d_model": 16,
                               "n_heads": 2, "d_ff": 32, "seed": 7},
                steps=1, batch_size=2, eval_interval=1, eval_batches=1,
                checkpoint_interval=1, device="cpu",
            )
            self.assertTrue(result["corpus_verified"])
            record = read_training_checkpoint(os.path.join(td, "out", "checkpoint-last.pt"))
            self.assertTrue(record["corpus_verified"])
            self.assertEqual(record["training"]["corpus_verified"], True)
            self.assertEqual(record["manifest"]["training"], record["payload"]["training"])
            self.assertEqual(record["manifest"]["lineage"], record["payload"]["lineage"])


if __name__ == "__main__":
    unittest.main()
