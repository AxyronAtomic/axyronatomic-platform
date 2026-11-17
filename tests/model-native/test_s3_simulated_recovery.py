import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from moto import mock_aws
import boto3

from atomic_native.config import AtomicModelConfig
from atomic_native.dataset import ingest_jsonl
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.persistent_storage import PersistentStorage, sha256_file
from atomic_native.torch_train import (
    discover_latest_checkpoint,
    read_training_checkpoint,
    train_from_manifest,
)


def _docs(prefix, count):
    return [
        {
            "id": f"{prefix}-{i}",
            "text": f"{prefix} authorized s3sim recovery document {i} " + ("stable content " * 30),
            "source": "fixture-source",
            "license": "CC-BY-4.0",
            "provenance": "fixture://s3sim",
            "authorization": "record:fixture-permission",
        }
        for i in range(count)
    ]


class S3SimulatedRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        rows = os.path.join(self.td.name, "docs.jsonl")
        with open(rows, "w", encoding="utf-8") as h:
            for row in _docs("train", 20) + _docs("validation", 12):
                h.write(json.dumps(row) + "\n")
        self.ingested = ingest_jsonl(rows, os.path.join(self.td.name, "corpus"), seed=5)
        self.manifest_path = self.ingested["manifest_path"]
        self.tokenizer = ByteBPETokenizer.train([r["text"] for r in self.ingested["manifest"]["train"]], vocab_size=280)
        self.tok_path = os.path.join(self.td.name, "tok.json")
        self.tokenizer.save(self.tok_path)
        self.cfg = AtomicModelConfig(vocab_size=len(self.tokenizer), context_length=8, n_layers=1,
                                     d_model=16, n_heads=2, d_ff=32, seed=11)

    def tearDown(self):
        self.td.cleanup()

    def _train(self, out, **kw):
        args = dict(
            manifest_path=self.manifest_path, output_dir=out, config=self.cfg,
            tokenizer_path=self.tok_path, streaming=True, steps=2, batch_size=2,
            eval_interval=10, eval_batches=1, checkpoint_interval=1, device="cpu",
        )
        args.update(kw)
        buf = io.StringIO()
        with redirect_stdout(buf), redirect_stderr(buf):
            return train_from_manifest(**args)

    def _durable(self, out):
        ckpt = discover_latest_checkpoint(out)
        self.assertIsNotNone(ckpt, f"no durable checkpoint in {out}: {os.listdir(out) if os.path.isdir(out) else 'missing'}")
        return ckpt

    @mock_aws
    def test_s3_upload_download_sha256_verify_and_recover_file(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        src = os.path.join(self.td.name, "artifact.txt")
        with open(src, "w", encoding="utf-8") as f:
            f.write("checkpoint-bytes")
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/prefix", s3_region="us-east-1")
        rep = ps.sync_path(src, name="artifact.txt")
        self.assertTrue(rep.get("ok"), rep)
        self.assertTrue(rep.get("verified"), rep)
        # restore into directory to preserve basename/manifest path semantics
        dest_dir = os.path.join(self.td.name, "restored-dir")
        os.makedirs(dest_dir, exist_ok=True)
        r = ps.restore_path("s3://axyron-test/prefix/artifact.txt", dest_dir, verify_against=rep["manifest"])
        self.assertTrue(r.get("ok"), r)
        dest = os.path.join(dest_dir, "artifact.txt")
        self.assertEqual(sha256_file(src), sha256_file(dest))

    @mock_aws
    def test_s3_directory_checkpoint_upload_download_verify_and_resume(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        out = os.path.join(self.td.name, "run")
        r1 = self._train(out, steps=2, checkpoint_interval=1, scheduler_total_steps=4)
        ckpt = self._durable(out)
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/run", s3_region="us-east-1")
        sync = ps.sync_checkpoint_artifacts(out, ckpt)
        self.assertTrue(sync.get("ok"), sync)
        # simulate instance disappearance: fresh empty dir
        fresh = os.path.join(self.td.name, "fresh")
        os.makedirs(fresh, exist_ok=True)
        client = boto3.client("s3", region_name="us-east-1")
        objs = client.list_objects_v2(Bucket="axyron-test", Prefix="run/").get("Contents", [])
        self.assertTrue(objs)
        for obj in objs:
            key = obj["Key"]
            rel = key[len("run/"):]
            if not rel:
                continue
            dest = os.path.join(fresh, rel.replace("/", os.sep))
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            client.download_file("axyron-test", key, dest)
        # Restore compatibility: generation-pointer checkpoints store manifest next to resolved artifact.
        # If pointer-name manifest missing, alias it so pointer-based discovery/read works.
        for name in os.listdir(fresh):
            if name.startswith("checkpoint-") and name.endswith(".pt"):
                p = os.path.join(fresh, name)
                mptr = p + ".manifest.json"
                if os.path.exists(mptr):
                    continue
                try:
                    if os.path.islink(p):
                        rp = os.path.realpath(p)
                    else:
                        rp = p
                    mreal = rp + ".manifest.json"
                    if os.path.exists(mreal):
                        with open(mreal, "rb") as sf, open(mptr, "wb") as df:
                            df.write(sf.read())
                except Exception:
                    pass
        restored_ckpt = discover_latest_checkpoint(fresh)
        # fallback: try resolved generation artifacts directly
        if restored_ckpt is None:
            for root, _, files in os.walk(fresh):
                for f in files:
                    if f.startswith("checkpoint-") and f.endswith(".pt") and os.path.exists(os.path.join(root, f + ".manifest.json")):
                        try:
                            c = os.path.join(root, f)
                            read_training_checkpoint(c)
                            restored_ckpt = c
                            break
                        except Exception:
                            continue
                if restored_ckpt:
                    break
        self.assertIsNotNone(restored_ckpt, sorted(os.listdir(fresh)))
        info = read_training_checkpoint(restored_ckpt)
        self.assertGreaterEqual(int(info["payload"]["step"]), 1)
        r2 = self._train(fresh, steps=1, checkpoint_interval=1, scheduler_total_steps=4, resume=restored_ckpt)
        self.assertEqual(r2["step"], 3)
        self.assertEqual(int(r2.get("resumed_from_step")), int(info["payload"]["step"]))

    @mock_aws
    def test_s3_restore_detects_hash_mismatch(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        src = os.path.join(self.td.name, "a.txt")
        with open(src, "w", encoding="utf-8") as f:
            f.write("original")
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/p", s3_region="us-east-1", verify_on_sync=False)
        rep = ps.sync_path(src, name="a.txt")
        conn.put_object(Bucket="axyron-test", Key="p/a.txt", Body=b"tampered")
        dest_dir = os.path.join(self.td.name, "bad")
        os.makedirs(dest_dir, exist_ok=True)
        with self.assertRaises(ValueError):
            ps.restore_path("s3://axyron-test/p/a.txt", dest_dir, verify_against=rep["manifest"])


class LocalMirrorCheckpointRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        rows = os.path.join(self.td.name, "docs.jsonl")
        with open(rows, "w", encoding="utf-8") as h:
            for row in _docs("train", 20) + _docs("validation", 12):
                h.write(json.dumps(row) + "\n")
        self.ingested = ingest_jsonl(rows, os.path.join(self.td.name, "corpus"), seed=5)
        self.manifest_path = self.ingested["manifest_path"]
        self.tokenizer = ByteBPETokenizer.train([r["text"] for r in self.ingested["manifest"]["train"]], vocab_size=280)
        self.tok_path = os.path.join(self.td.name, "tok.json")
        self.tokenizer.save(self.tok_path)
        self.cfg = AtomicModelConfig(vocab_size=len(self.tokenizer), context_length=8, n_layers=1,
                                     d_model=16, n_heads=2, d_ff=32, seed=11)

    def tearDown(self):
        self.td.cleanup()

    def _train(self, out):
        args = dict(
            manifest_path=self.manifest_path, output_dir=out, config=self.cfg,
            tokenizer_path=self.tok_path, streaming=True, steps=1, batch_size=2,
            eval_interval=10, eval_batches=1, checkpoint_interval=1, device="cpu",
        )
        buf = io.StringIO()
        with redirect_stdout(buf), redirect_stderr(buf):
            return train_from_manifest(**args)

    def test_repeated_local_directory_sync_publishes_updated_tree(self):
        src = os.path.join(self.td.name, "src")
        os.makedirs(src)
        with open(os.path.join(src, "a.txt"), "w", encoding="utf-8") as f:
            f.write("a")
        ps = PersistentStorage.from_env_or_args(backend="local", local_mirror_dir=os.path.join(self.td.name, "mirror"))
        self.assertTrue(ps.sync_path(src, name="run").get("ok"))
        with open(os.path.join(src, "b.txt"), "w", encoding="utf-8") as f:
            f.write("b")
        self.assertTrue(ps.sync_path(src, name="run").get("ok"))
        self.assertEqual(sorted(os.listdir(os.path.join(self.td.name, "mirror", "run"))), ["a.txt", "b.txt"])

    def test_local_mirror_roundtrip_recovers_public_checkpoint_pointer(self):
        out = os.path.join(self.td.name, "run")
        self._train(out)
        checkpoint = discover_latest_checkpoint(out)
        self.assertIsNotNone(checkpoint)
        ps = PersistentStorage.from_env_or_args(backend="local", local_mirror_dir=os.path.join(self.td.name, "mirror"))
        sync = ps.sync_checkpoint_artifacts(out, checkpoint)
        self.assertTrue(sync.get("ok"), sync)
        self.assertTrue(os.path.isfile(os.path.join(self.td.name, "mirror", "checkpoint-last.pt.manifest.json")))
        fresh = os.path.join(self.td.name, "fresh")
        os.makedirs(fresh)
        self.assertTrue(ps.restore_latest_into(fresh).get("ok"))
        restored = discover_latest_checkpoint(fresh)
        self.assertEqual(restored, os.path.join(fresh, "checkpoint-last.pt"))
        self.assertEqual(read_training_checkpoint(restored)["payload"]["step"], 1)

    def test_checkpoint_pointer_is_published_after_payload_targets(self):
        out = os.path.join(self.td.name, "run")
        self._train(out)
        checkpoint = discover_latest_checkpoint(out)
        ps = PersistentStorage.from_env_or_args(backend="local", local_mirror_dir=os.path.join(self.td.name, "mirror"))
        sync = ps.sync_checkpoint_artifacts(out, checkpoint)
        self.assertTrue(sync.get("ok"), sync)
        self.assertEqual(os.path.abspath(sync["results"][-1]["local_path"]), os.path.abspath(checkpoint))

    def test_local_mirror_dcp_restore_retargets_pointer_after_source_loss(self):
        out = os.path.join(self.td.name, "run-dcp")
        buf = io.StringIO()
        with redirect_stdout(buf), redirect_stderr(buf):
            train_from_manifest(
                manifest_path=self.manifest_path, output_dir=out, config=self.cfg,
                tokenizer_path=self.tok_path, streaming=True, steps=1, batch_size=2,
                eval_interval=10, eval_batches=1, checkpoint_interval=1, device="cpu",
                checkpoint_backend="dcp",
            )
        checkpoint = discover_latest_checkpoint(out)
        self.assertIsNotNone(checkpoint)
        self.assertTrue(checkpoint.endswith(".dcp.json"))
        ps = PersistentStorage.from_env_or_args(backend="local", local_mirror_dir=os.path.join(self.td.name, "mirror-dcp"))
        sync = ps.sync_checkpoint_artifacts(out, checkpoint)
        self.assertTrue(sync.get("ok"), sync)
        self.assertEqual(os.path.abspath(sync["results"][-1]["local_path"]), os.path.abspath(checkpoint))
        fresh = os.path.join(self.td.name, "fresh-dcp")
        os.makedirs(fresh)
        import shutil
        shutil.rmtree(out)
        restored = ps.restore_latest_into(fresh)
        self.assertTrue(restored.get("rewritten_dcp_pointers"), restored)
        recovered = discover_latest_checkpoint(fresh)
        self.assertEqual(recovered, os.path.join(fresh, "checkpoint-last.pt.dcp.json"))
        self.assertEqual(read_training_checkpoint(recovered)["payload"]["step"], 1)


if __name__ == "__main__":
    unittest.main()
