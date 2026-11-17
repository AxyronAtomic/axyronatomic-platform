import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

sys.path.insert(0, os.path.join(os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")), "training", "native"))

from moto import mock_aws
import boto3

from atomic_native.config import AtomicModelConfig
from atomic_native.dataset import ingest_jsonl
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.persistent_storage import PersistentStorage, sha256_file
from atomic_native.torch_train import read_training_checkpoint, train_from_manifest


def _docs(prefix, count):
    return [{"id": f"{prefix}-{i}", "text": f"{prefix} doc {i} " + ("x " * 30),
             "source": "src", "license": "CC-BY-4.0", "provenance": "p", "authorization": "record:fixture-permission"}
            for i in range(count)]


class S3IntegrityAtomicitySimulatedTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        rows = os.path.join(self.td.name, "docs.jsonl")
        with open(rows, "w", encoding="utf-8") as h:
            for r in _docs("train", 20) + _docs("validation", 12):
                h.write(json.dumps(r) + "\n")
        ing = ingest_jsonl(rows, os.path.join(self.td.name, "corpus"), seed=5)
        self.manifest_path = ing["manifest_path"]
        tok = ByteBPETokenizer.train([r["text"] for r in ing["manifest"]["train"]], vocab_size=280)
        self.tok_path = os.path.join(self.td.name, "tok.json"); tok.save(self.tok_path)
        self.cfg = AtomicModelConfig(vocab_size=len(tok), context_length=8, n_layers=1, d_model=16, n_heads=2, d_ff=32, seed=11)

    def tearDown(self):
        self.td.cleanup()

    def _train(self, out, **kw):
        args = dict(manifest_path=self.manifest_path, output_dir=out, config=self.cfg, tokenizer_path=self.tok_path,
                    streaming=True, steps=2, batch_size=2, eval_interval=10, eval_batches=1, checkpoint_interval=1, device="cpu")
        args.update(kw)
        buf = io.StringIO()
        with redirect_stdout(buf), redirect_stderr(buf):
            return train_from_manifest(**args)

    @mock_aws
    def test_multipart_like_large_object_roundtrip_verified(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        src = os.path.join(self.td.name, "large.bin")
        # >8MB to exercise transfer/multipart-capable paths in normal S3 clients
        with open(src, "wb") as f:
            f.write(os.urandom(9 * 1024 * 1024))
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/p", s3_region="us-east-1")
        rep = ps.sync_path(src, name="large.bin")
        self.assertTrue(rep.get("ok"), rep)
        self.assertTrue(rep.get("verified"), rep)
        dest = os.path.join(self.td.name, "dl.bin")
        r = ps.restore_path("s3://axyron-test/p/large.bin", dest)
        self.assertEqual(sha256_file(src), sha256_file(dest))

    @mock_aws
    def test_remote_altered_object_detected_on_validation(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        src = os.path.join(self.td.name, "f.txt")
        with open(src, "w", encoding="utf-8") as f:
            f.write("original")
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/p", s3_region="us-east-1")
        rep = ps.sync_path(src, name="f.txt")
        self.assertTrue(rep.get("ok"), rep)
        # alter remote object after sync
        conn.put_object(Bucket="axyron-test", Key="p/f.txt", Body=b"tampered")
        val = ps.validate_remote("s3://axyron-test/p/f.txt", local_reference_path=src)
        self.assertFalse(val.get("ok"), val)
        self.assertTrue(val.get("manifest") is None or isinstance(val, dict))

    @mock_aws
    def test_idempotent_restore_preserves_integrity(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        src = os.path.join(self.td.name, "dirsrc")
        os.makedirs(src)
        with open(os.path.join(src, "a.txt"), "w", encoding="utf-8") as f: f.write("a")
        with open(os.path.join(src, "b.txt"), "w", encoding="utf-8") as f: f.write("bb")
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/p", s3_region="us-east-1")
        rep = ps.sync_path(src, name="dirsrc")
        self.assertTrue(rep.get("ok"), rep)
        d1 = os.path.join(self.td.name, "r1")
        d2 = os.path.join(self.td.name, "r2")
        m = rep["manifest"]
        r1 = ps.restore_path("s3://axyron-test/p/dirsrc", d1, verify_against=m)
        r2 = ps.restore_path("s3://axyron-test/p/dirsrc", d2, verify_against=m)
        self.assertTrue(r1.get("verified"), r1)
        self.assertTrue(r2.get("verified"), r2)
        self.assertEqual(ps._manifest_for_path(d1)["files"], ps._manifest_for_path(d2)["files"])

    @mock_aws
    def test_incomplete_remote_checkpoint_detected_and_recovered_by_resync(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        out = os.path.join(self.td.name, "run")
        self._train(out, steps=2, checkpoint_interval=1, scheduler_total_steps=4)
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/run", s3_region="us-east-1")
        rep = ps.sync_path(out, name=os.path.basename(out))
        self.assertTrue(rep.get("ok"), rep)
        client = boto3.client("s3", region_name="us-east-1")
        objs = client.list_objects_v2(Bucket="axyron-test", Prefix="run/").get("Contents", [])
        self.assertTrue(objs)
        # delete several objects to simulate incomplete publication/transfer
        for o in objs[: max(1, len(objs)//3)]:
            client.delete_object(Bucket="axyron-test", Key=o["Key"])
        # validate/restore against original manifest must fail closed
        dest_bad = os.path.join(self.td.name, "bad")
        with self.assertRaises(Exception):
            ps.restore_path("s3://axyron-test/run/run", dest_bad, verify_against=rep["manifest"])
        # resync recovers
        rep2 = ps.sync_path_with_recovery(out, name=os.path.basename(out), max_attempts=3)
        self.assertTrue(rep2.get("ok"), rep2)
        dest_ok = os.path.join(self.td.name, "ok")
        r = ps.restore_path("s3://axyron-test/run/run", dest_ok, verify_against=rep2.get("manifest") or rep["manifest"])
        self.assertTrue(r.get("ok"), r)


if __name__ == "__main__":
    unittest.main()
