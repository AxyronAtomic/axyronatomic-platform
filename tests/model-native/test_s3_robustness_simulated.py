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
from botocore.exceptions import ClientError

from atomic_native.config import AtomicModelConfig
from atomic_native.dataset import ingest_jsonl
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.persistent_storage import PersistentStorage, sha256_file
from atomic_native.torch_train import discover_latest_checkpoint, read_training_checkpoint, train_from_manifest


def _docs(prefix, count):
    return [{"id": f"{prefix}-{i}", "text": f"{prefix} doc {i} " + ("x " * 30),
             "source": "src", "license": "CC-BY-4.0", "provenance": "p", "authorization": "record:fixture-permission"}
            for i in range(count)]


class S3RobustnessSimulatedTests(unittest.TestCase):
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
    def test_retry_recovery_after_transient_upload_failure(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        src = os.path.join(self.td.name, "big.txt")
        with open(src, "w", encoding="utf-8") as f:
            f.write("data" * 2000)
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/p", s3_region="us-east-1")
        orig = ps._s3_client
        calls = {"n": 0}
        def flaky_client():
            c = orig()
            real_upload = c.upload_file
            def up(*a, **k):
                calls["n"] += 1
                if calls["n"] == 1:
                    raise ClientError({"Error": {"Code": "500", "Message": "simulated"}}, "UploadFile")
                return real_upload(*a, **k)
            c.upload_file = up
            return c
        ps._s3_client = flaky_client
        rep = ps.sync_path_with_recovery(src, name="big.txt", max_attempts=3)
        self.assertTrue(rep.get("ok"), rep)
        self.assertTrue(rep.get("verified"), rep)
        dest = os.path.join(self.td.name, "d")
        os.makedirs(dest)
        r = ps.restore_path("s3://axyron-test/p/big.txt", dest, verify_against=rep["manifest"])
        self.assertEqual(sha256_file(src), sha256_file(os.path.join(dest, "big.txt")))

    @mock_aws
    def test_concurrent_syncs_of_distinct_artifacts_and_remote_validation(self):
        import threading
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/p", s3_region="us-east-1")
        errs = []
        def worker(i):
            try:
                src = os.path.join(self.td.name, f"a{i}.txt")
                with open(src, "w", encoding="utf-8") as f:
                    f.write(f"content-{i}")
                rep = ps.sync_path(src, name=f"a{i}.txt")
                if not rep.get("ok") or not rep.get("verified"):
                    errs.append(rep)
            except Exception as e:
                errs.append(e)
        threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
        for t in threads: t.start()
        for t in threads: t.join()
        self.assertEqual(errs, [])
        for i in range(4):
            src = os.path.join(self.td.name, f"a{i}.txt")
            val = ps.validate_remote(f"s3://axyron-test/p/a{i}.txt", local_reference_path=src)
            self.assertTrue(val.get("ok"), val)

    @mock_aws
    def test_interrupted_transfer_recovery_by_resync_restores_valid_checkpoint(self):
        conn = boto3.client("s3", region_name="us-east-1")
        conn.create_bucket(Bucket="axyron-test")
        out = os.path.join(self.td.name, "run")
        self._train(out, steps=2, checkpoint_interval=1, scheduler_total_steps=4)
        ckpt = discover_latest_checkpoint(out)
        self.assertIsNotNone(ckpt)
        ps = PersistentStorage.from_env_or_args(backend="s3", s3_uri="s3://axyron-test/run", s3_region="us-east-1")
        rep = ps.sync_checkpoint_artifacts(out, ckpt)
        self.assertTrue(rep.get("ok"), rep)
        client = boto3.client("s3", region_name="us-east-1")
        objs = client.list_objects_v2(Bucket="axyron-test", Prefix="run/").get("Contents", [])
        self.assertTrue(objs)
        keys_before = sorted(o["Key"] for o in objs)
        # simulate interrupted/incomplete remote state by deleting one synced artifact object
        client.delete_object(Bucket="axyron-test", Key=keys_before[0])
        keys_mid = sorted(o["Key"] for o in client.list_objects_v2(Bucket="axyron-test", Prefix="run/").get("Contents", []))
        self.assertLess(len(keys_mid), len(keys_before))
        # idempotent resync recovers missing object(s)
        rep2 = ps.sync_checkpoint_artifacts(out, ckpt)
        self.assertTrue(rep2.get("ok"), rep2)
        keys_after = sorted(o["Key"] for o in client.list_objects_v2(Bucket="axyron-test", Prefix="run/").get("Contents", []))
        self.assertEqual(keys_after, keys_before)
        # verify recovered remote state by downloading and comparing hashes for a sample
        sample_key = keys_after[0]
        local_sample = os.path.join(out, sample_key[len("run/"):].replace('/', os.sep))
        dl = os.path.join(self.td.name, "sample_dl")
        client.download_file("axyron-test", sample_key, dl)
        if os.path.isfile(local_sample):
            self.assertEqual(sha256_file(local_sample), sha256_file(dl))


if __name__ == '__main__':
    unittest.main()
