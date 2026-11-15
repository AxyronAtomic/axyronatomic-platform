"""S6 deterministic gloo multi-rank DCP experimental save+publish+verify+collective load."""
from __future__ import annotations

import json
import os
import tempfile
import unittest
import uuid

import torch
import torch.multiprocessing as mp


def _s6_worker(rank: int, init_file: str, world_size: int, pub_root: str, q):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": "29620",
        "WORLD_SIZE": str(world_size),
        "RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })
    import torch.distributed as dist

    dist.init_process_group("gloo", init_method=f"file://{init_file}", rank=rank, world_size=world_size)
    try:
        from atomic_native import dcp_experimental

        torch.manual_seed(10_000 + rank)
        model = torch.nn.Linear(4, 3)
        with torch.no_grad():
            model.weight.add_(float(rank + 1) * 0.03)
            model.bias.add_(0.007)

        saved = dcp_experimental.write_dcp_staging_experimental(
            root_dir=pub_root,
            model=model,
            optimizer=None,
            extra_state={"rank": int(rank)},
            publish_dir=pub_root,
        )
        ppath = saved.get("published_path")
        if not isinstance(ppath, str) or not ppath:
            raise RuntimeError("published_path_missing")

        # Share published path to rank0 queue once (idempotent by rank0 only)
        if rank == 0:
            q.put({"ppath": ppath})

        dist.barrier()

        # All ranks must verify the published directory collectively in spirit is not required,
        # but verification is read-only; do it on every rank to be symmetric.
        dcp_experimental.verify_dcp_experimental_dir(ppath, expected_world_size=world_size)

        dist.barrier()

        with torch.no_grad():
            model.weight.zero_()
            model.bias.zero_()
            model.weight.add_(0.12345)
            model.bias.add_(-0.54321)

        tmpl = {"model": model}
        dcp_experimental.load_dcp_experimental_dir(
            path=ppath,
            state_dict_template=tmpl,
            expected_world_size=world_size,
        )

        dist.barrier()

        if rank == 0:
            q.put({"ok": True, "world_size": world_size})
    finally:
        try:
            if dist.is_initialized():
                dist.destroy_process_group()
        except Exception:
            pass


@unittest.skipUnless(torch.distributed.is_available(), "torch.distributed unavailable")
class DcpExperimentalS6GlooTests(unittest.TestCase):
    def test_c1_two_rank_gloo_save_verify_load(self):
        import torch.multiprocessing as tmp_mp

        with tempfile.TemporaryDirectory() as td:
            pub_root = os.path.join(td, "pub")
            os.makedirs(pub_root, exist_ok=True)
            init_file = os.path.join(td, f"dcp_s6_{uuid.uuid4().hex}.init")
            with open(init_file, "wb") as f:
                f.write(b"")

            manager = mp.Manager()
            q = manager.Queue()
            try:
                tmp_mp.spawn(
                    _s6_worker,
                    args=(init_file, 2, pub_root, q),
                    nprocs=2,
                    join=True,
                    start_method="spawn",
                )
            finally:
                try:
                    os.remove(init_file)
                except FileNotFoundError:
                    pass

            items = []
            try:
                while not q.empty():
                    items.append(q.get_nowait())
            except Exception:
                pass
            manager.shutdown()

            oks = [i for i in items if isinstance(i, dict) and i.get("ok") is True]
            paths = [i for i in items if isinstance(i, dict) and isinstance(i.get("ppath"), str)]
            self.assertGreaterEqual(len(paths), 1, f"missing ppath message; got: {items}")
            self.assertGreaterEqual(len(oks), 1, f"missing ok message; got: {items}")
            ppath = paths[0]["ppath"]
            self.assertTrue(os.path.isdir(ppath), ppath)
            man = os.path.join(ppath, "dcp_experimental_manifest.json")
            self.assertTrue(os.path.isfile(man))
            with open(man, "r", encoding="utf-8") as f:
                payload = json.load(f)
            self.assertEqual(payload.get("format"), "axyron-dcp-experimental-staging-v1")
            self.assertEqual(payload.get("world_size"), 2)


if __name__ == "__main__":
    unittest.main()
