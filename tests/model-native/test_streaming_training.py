import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.config import AtomicModelConfig
from atomic_native.data_pipeline import StreamingTokenWindows, resolve_stream_source
from atomic_native.dataset import ingest_jsonl
from atomic_native.tokenizer import ByteBPETokenizer
import torch
from atomic_native.torch_train import train_from_manifest, _checkpoint_artifact_paths


def _docs(prefix, count):
    return [
        {
            "id": f"{prefix}-{index}",
            "text": f"{prefix} authorized streaming document number {index} " * 10,
            "source": "fixture-source",
            "license": "CC-BY-4.0",
            "provenance": "fixture://streaming",
            "authorization": "record:fixture-permission",
        }
        for index in range(count)
    ]


def _config(vocab_size, context_length=8, seed=7):
    return AtomicModelConfig(
        vocab_size=vocab_size, context_length=context_length, n_layers=1,
        d_model=16, n_heads=2, d_ff=32, seed=seed,
    )


def _checkpoint_manifest(path):
    _, manifest_path, _ = _checkpoint_artifact_paths(path)
    with open(manifest_path, "r", encoding="utf-8") as handle:
        return json.load(handle)


class StreamingTrainingTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        rows = os.path.join(self.td.name, "docs.jsonl")
        with open(rows, "w", encoding="utf-8") as handle:
            for row in _docs("train", 10) + _docs("validation", 4):
                handle.write(json.dumps(row) + "\n")
        self.ingested = ingest_jsonl(rows, os.path.join(self.td.name, "corpus"), seed=5)
        self.manifest_path = self.ingested["manifest_path"]

    def tearDown(self):
        self.td.cleanup()

    def _train(self, name, *, steps, checkpoint_interval=1, **kwargs):
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in self.ingested["manifest"]["train"]], vocab_size=280,
        )
        out = os.path.join(self.td.name, name)
        tokenizer_path = os.path.join(self.td.name, f"{name}-tokenizer.json")
        tokenizer.save(tokenizer_path)
        result = train_from_manifest(
            self.manifest_path, output_dir=out, config=_config(len(tokenizer)),
            tokenizer_path=tokenizer_path, streaming=True, steps=steps, batch_size=2,
            eval_interval=1, eval_batches=1, checkpoint_interval=checkpoint_interval, device="cpu",
            **kwargs,
        )
        return result, out


    def test_supplied_read_only_tokenizer_is_not_rewritten(self):
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in self.ingested["manifest"]["train"]], vocab_size=280,
        )
        tokenizer_path = os.path.join(self.td.name, "immutable-tokenizer.json")
        tokenizer.save(tokenizer_path)
        with open(tokenizer_path, "rb") as handle:
            original = handle.read()
        os.chmod(tokenizer_path, 0o444)
        out = os.path.join(self.td.name, "immutable-tokenizer-run")
        with mock.patch.object(ByteBPETokenizer, "save", side_effect=AssertionError("supplied-tokenizer-must-not-be-saved")):
            result = train_from_manifest(
                self.manifest_path, output_dir=out, config=_config(len(tokenizer)),
                tokenizer_path=tokenizer_path, streaming=True, steps=1, batch_size=2,
                eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu",
            )
        with open(tokenizer_path, "rb") as handle:
            self.assertEqual(handle.read(), original)
        self.assertEqual(result["tokenizer_path"], tokenizer_path)


    def test_authorization_revalidated_before_optimizer_and_checkpoint(self):
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in self.ingested["manifest"]["train"]], vocab_size=280,
        )
        tokenizer_path = os.path.join(self.td.name, "grant-tokenizer.json")
        tokenizer.save(tokenizer_path)
        calls = []
        def revalidate():
            calls.append("verified")
        out = os.path.join(self.td.name, "grant-revalidated")
        train_from_manifest(
            self.manifest_path, output_dir=out, config=_config(len(tokenizer)),
            tokenizer_path=tokenizer_path, streaming=True, steps=1, batch_size=2,
            eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu",
            authorization_revalidator=revalidate,
        )
        self.assertGreaterEqual(len(calls), 2)
        self.assertTrue(os.path.isfile(os.path.join(out, "checkpoint-last.pt")))

    def test_authorization_denial_prevents_checkpoint_publication(self):
        tokenizer = ByteBPETokenizer.train(
            [row["text"] for row in self.ingested["manifest"]["train"]], vocab_size=280,
        )
        tokenizer_path = os.path.join(self.td.name, "denied-tokenizer.json")
        tokenizer.save(tokenizer_path)
        out = os.path.join(self.td.name, "grant-denied")
        def deny():
            raise PermissionError("signed_grant_revoked")
        # The training loop wraps a local authorization failure in a
        # stable fail-closed runtime error before any optimizer step.
        with self.assertRaisesRegex(RuntimeError, "optimizer_authorization_revalidation_failed"):
            train_from_manifest(
                self.manifest_path, output_dir=out, config=_config(len(tokenizer)),
                tokenizer_path=tokenizer_path, streaming=True, steps=1, batch_size=2,
                eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu",
                authorization_revalidator=deny,
            )
        self.assertFalse(os.path.exists(os.path.join(out, "checkpoint-last.pt")))

    def test_streaming_never_materializes_whole_corpus_tensor(self):
        with mock.patch("atomic_native.torch_train.encode_texts", side_effect=AssertionError("full-corpus-encode")):
            result, out = self._train("bounded", steps=2)
        self.assertTrue(result["streaming"])
        manifest = _checkpoint_manifest(os.path.join(out, "checkpoint-last.pt"))
        state = manifest["dataset_state"]
        self.assertEqual(state["format"], "atomic-stream-dataset-state-v1")
        self.assertEqual(state["split"], "train")
        self.assertEqual(state["windows_consumed"], 4)

    def test_streaming_is_deterministic(self):
        first, _ = self._train("first", steps=2)
        second, _ = self._train("second", steps=2)
        self.assertEqual(first["history"][-1]["train"], second["history"][-1]["train"])
        self.assertEqual(first["history"][-1]["validation"], second["history"][-1]["validation"])
        self.assertEqual(first["history"][-1]["step"], second["history"][-1]["step"])

    def test_streaming_resume_matches_uninterrupted(self):
        uninterrupted, _ = self._train("full", steps=3)
        partial, partial_dir = self._train("partial", steps=2, scheduler_total_steps=3)
        resumed, resumed_dir = self._train(
            "resumed", steps=1, scheduler_total_steps=3,
            resume=os.path.join(partial_dir, "checkpoint-last.pt"),
        )
        self.assertEqual(resumed["step"], 3)
        self.assertAlmostEqual(
            resumed["history"][-1]["train"], uninterrupted["history"][-1]["train"], places=6,
        )
        self.assertAlmostEqual(
            resumed["history"][-1]["validation"], uninterrupted["history"][-1]["validation"], places=6,
        )
        state = _checkpoint_manifest(os.path.join(resumed_dir, "checkpoint-last.pt"))["dataset_state"]
        self.assertEqual(state["windows_consumed"], 6)

    def test_scheduler_horizon_is_persisted_and_resume_mismatch_is_rejected(self):
        _, partial_dir = self._train("scheduler", steps=2, scheduler_total_steps=4)
        checkpoint = os.path.join(partial_dir, "checkpoint-last.pt")
        manifest = _checkpoint_manifest(checkpoint)
        self.assertEqual(manifest["training"]["scheduler_total_steps"], 4)
        resumed, _ = self._train("scheduler-resumed", steps=1, resume=checkpoint)
        self.assertEqual(resumed["history"][-1]["step"], 3)
        with self.assertRaisesRegex(ValueError, "resume_scheduler_horizon_mismatch"):
            self._train("scheduler-wrong", steps=1, scheduler_total_steps=5, resume=checkpoint)
        with self.assertRaisesRegex(ValueError, "invalid_scheduler_total_steps|resume_scheduler_horizon_mismatch"):
            self._train("scheduler-short", steps=1, scheduler_total_steps=2, resume=checkpoint)

    def test_train_cli_exposes_scheduler_horizon(self):
        from atomic_native.train_cli import _parser
        args = _parser().parse_args([
            "--profile", "smoke_test", "--manifest", "manifest.json",
            "--scheduler-total-steps", "9",
        ])
        self.assertEqual(args.scheduler_total_steps, 9)

    def test_streaming_uses_hash_verified_split_files_without_contamination(self):
        manifest = self.ingested["manifest"]
        tokenizer = ByteBPETokenizer.train([row["text"] for row in manifest["train"]], vocab_size=280)
        train_spec = resolve_stream_source(self.manifest_path, manifest, "train", tokenizer, 8)
        validation_spec = resolve_stream_source(self.manifest_path, manifest, "validation", tokenizer, 8)
        self.assertNotEqual(train_spec.path, validation_spec.path)
        self.assertTrue(train_spec.path.endswith("train.jsonl"))
        self.assertTrue(validation_spec.path.endswith("validation.jsonl"))
        self.assertNotEqual(train_spec.fingerprint(), validation_spec.fingerprint())
        train_documents = list(StreamingTokenWindows(train_spec, tokenizer).spec.document_factory())
        with open(train_spec.path, "r", encoding="utf-8") as handle:
            expected = [json.loads(line)["text"] for line in handle]
        self.assertEqual([document.text for document in train_documents], expected)


    @staticmethod
    def _rewrite_checkpoint(path, mutate):
        with open(path, "rb") as handle:
            payload = torch.load(handle, map_location="cpu", weights_only=True)
        mutate(payload)
        buffer = io.BytesIO()
        torch.save(payload, buffer)
        data = buffer.getvalue()
        with open(path, "wb") as handle:
            handle.write(data)
        _, manifest_path, _ = _checkpoint_artifact_paths(path)
        with open(manifest_path, "r", encoding="utf-8") as handle:
            manifest = json.load(handle)
        manifest["checkpoint_sha256"] = hashlib.sha256(data).hexdigest()
        manifest["dataset_state"] = payload.get("dataset_state")
        with open(manifest_path, "w", encoding="utf-8") as handle:
            json.dump(manifest, handle, indent=2, sort_keys=True)

    def test_streaming_resume_rejects_missing_dataset_state(self):
        _, out = self._train("missing-state", steps=1)
        checkpoint = os.path.join(out, "checkpoint-last.pt")
        self._rewrite_checkpoint(checkpoint, lambda payload: payload.pop("dataset_state", None))
        tokenizer_path = os.path.join(self.td.name, "missing-state-tokenizer.json")
        with self.assertRaisesRegex(ValueError, "resume_missing_dataset_state_for_streaming"):
            train_from_manifest(
                self.manifest_path, output_dir=os.path.join(self.td.name, "missing-state-resume"),
                config=_config(len(ByteBPETokenizer.load(tokenizer_path))),
                tokenizer_path=tokenizer_path, streaming=True, steps=1, batch_size=2,
                eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu",
                resume=checkpoint,
            )

    def test_streaming_resume_rejects_source_fingerprint_mismatch(self):
        _, out = self._train("fingerprint", steps=1)
        checkpoint = os.path.join(out, "checkpoint-last.pt")

        def corrupt(payload):
            payload["dataset_state"]["source_fingerprint"] = "0" * 64

        self._rewrite_checkpoint(checkpoint, corrupt)
        tokenizer_path = os.path.join(self.td.name, "fingerprint-tokenizer.json")
        with self.assertRaisesRegex(ValueError, "resume_stream_source_fingerprint_mismatch"):
            train_from_manifest(
                self.manifest_path, output_dir=os.path.join(self.td.name, "fingerprint-resume"),
                config=_config(len(ByteBPETokenizer.load(tokenizer_path))),
                tokenizer_path=tokenizer_path, streaming=True, steps=1, batch_size=2,
                eval_interval=1, eval_batches=1, checkpoint_interval=1, device="cpu",
                resume=checkpoint,
            )


    def test_interrupt_mid_step_commits_only_completed_windows(self):
        original_step = torch.optim.AdamW.step
        calls = {"count": 0}

        def interrupt_second_step(optimizer, *args, **kwargs):
            calls["count"] += 1
            if calls["count"] == 2:
                raise KeyboardInterrupt
            return original_step(optimizer, *args, **kwargs)

        with mock.patch.object(torch.optim.AdamW, "step", autospec=True,
                               side_effect=interrupt_second_step):
            interrupted, interrupted_dir = self._train("interrupted", steps=2)
        self.assertTrue(interrupted["interrupted"])
        self.assertEqual(interrupted["step"], 1)
        # Mid-step interrupts must not publish a new checkpoint. Resume from
        # the last durable checkpoint, committed after step 1.
        durable_checkpoint = os.path.join(interrupted_dir, "checkpoint-last.pt")
        state = _checkpoint_manifest(durable_checkpoint)["dataset_state"]
        self.assertEqual(state["windows_consumed"], 2)

        uninterrupted, _ = self._train("interrupt-reference", steps=2)
        resumed, _ = self._train(
            "interrupt-resume", steps=1, scheduler_total_steps=2,
            resume=durable_checkpoint,
        )
        self.assertAlmostEqual(
            resumed["history"][-1]["train"], uninterrupted["history"][-1]["train"], places=6,
        )

    def test_streaming_resume_rejects_tampered_split_file(self):
        _, out = self._train("tamper", steps=1)
        path = os.path.join(self.ingested["split_meta"]["splits"]["train"]["path"])
        with open(path, "a", encoding="utf-8") as handle:
            handle.write("\n")
        tokenizer = ByteBPETokenizer.load(os.path.join(self.td.name, "tamper-tokenizer.json"))
        with self.assertRaisesRegex(ValueError, "split_file_digest_mismatch"):
            train_from_manifest(
                self.manifest_path, output_dir=os.path.join(self.td.name, "tamper-resume"),
                config=_config(len(tokenizer)),
                tokenizer_path=os.path.join(self.td.name, "tamper-tokenizer.json"),
                streaming=True, steps=1, batch_size=2, eval_interval=1, eval_batches=1,
                checkpoint_interval=1, device="cpu",
                resume=os.path.join(out, "checkpoint-last.pt"),
            )


if __name__ == "__main__":
    unittest.main()
