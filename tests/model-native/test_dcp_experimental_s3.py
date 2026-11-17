"""S3 experimental DCP: manifest + atomic publish (single-process gloo)."""
import json
import os
import tempfile
import unittest
import uuid

import torch
import torch.multiprocessing as mp


def _gloo_worker(rank, init_file, world_size, tmp_root, publish_dir, q):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": "29600",
        "WORLD_SIZE": str(world_size),
        "RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })
    import torch.distributed as dist

    dist.init_process_group("gloo", init_method=f"file://{init_file}", rank=rank, world_size=world_size)
    try:
        from atomic_native import dcp_experimental

        model = torch.nn.Linear(8, 4)
        result = dcp_experimental.write_dcp_staging_experimental(
            root_dir=tmp_root,
            model=model,
            optimizer=None,
            extra_state={"step": 1},
            publish_dir=publish_dir,
        )
        if rank == 0:
            q.put(result)
    finally:
        dist.destroy_process_group()
        # avoid teardown races in some torch builds
        try:
            dist.destroy_process_group()
        except Exception:
            pass


@unittest.skipUnless(torch.distributed.is_available(), "torch.distributed unavailable")
class DcpExperimentalS3Tests(unittest.TestCase):
    def test_manifest_and_publish_single_rank_gloo(self):
        with tempfile.TemporaryDirectory() as td:
            root = os.path.join(td, "dcp_root")
            pub = os.path.join(td, "published")
            init_file = os.path.join(td, f"rendezvous-{uuid.uuid4().hex}")
            manager = mp.Manager()
            q = manager.Queue()
            try:
                mp.spawn(
                    _gloo_worker,
                    args=(init_file, 1, root, pub, q),
                    nprocs=1,
                    join=True,
                )
                self.assertFalse(q.empty())
                result = q.get(timeout=5)
            finally:
                manager.shutdown()

            self.assertTrue(result["ok"])
            self.assertIsNotNone(result["published_path"])
            ppath = result["published_path"]
            self.assertTrue(os.path.isdir(ppath))
            manifest_path = os.path.join(ppath, "dcp_experimental_manifest.json")
            self.assertTrue(os.path.isfile(manifest_path))
            with open(manifest_path, "r", encoding="utf-8") as f:
                man = json.load(f)
            self.assertEqual(man["format"], "axyron-dcp-experimental-staging-v1")
            self.assertGreaterEqual(len(man["files"]), 1)
            for entry in man["files"]:
                fpath = os.path.join(ppath, entry["path"])
                self.assertTrue(os.path.isfile(fpath), entry["path"])
                # verify sha
                import hashlib

                h = hashlib.sha256()
                with open(fpath, "rb") as fh:
                    for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                        h.update(chunk)
                self.assertEqual(h.hexdigest(), entry["sha256"])
            # staging dir for this generation should not remain under root as .dcp-staging-*
            staging_left = [
                n for n in os.listdir(root)
                if n.startswith(".dcp-staging-")
            ]
            self.assertEqual(staging_left, [])


if __name__ == "__main__":
    unittest.main()
