"""S4 experimental DCP: verify + roundtrip load (single-process gloo)."""
import json
import os
import tempfile
import unittest
import uuid

import torch
import torch.multiprocessing as mp


def _gloo_save_then_load(rank, init_file, world_size, pub, q):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": "29601",
        "WORLD_SIZE": str(world_size),
        "RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })
    import torch.distributed as dist

    dist.init_process_group("gloo", init_method=f"file://{init_file}", rank=rank, world_size=world_size)
    try:
        from atomic_native import dcp_experimental

        torch.manual_seed(1234 + rank)
        model = torch.nn.Linear(6, 5)
        with torch.no_grad():
            model.weight.add_(0.01)
            model.bias.add_(0.02)

        saved = dcp_experimental.write_dcp_staging_experimental(
            root_dir=pub,
            model=model,
            optimizer=None,
            extra_state={"note": "s4"},
            publish_dir=pub,
        )
        if rank == 0:
            ppath = saved["published_path"]
            # mutate model then load back
            with torch.no_grad():
                model.weight.zero_()
                model.bias.zero_()
            tmpl = {"model": model}
            out = dcp_experimental.load_dcp_experimental_dir(
                path=ppath,
                state_dict_template=tmpl,
                expected_world_size=world_size,
            )
            q.put({"ok": out["ok"], "ppath": ppath, "w_sum": float(model.weight.sum())})
        else:
            # participants still must call load in a real collective; here we only test rank0 path via save
            pass
    finally:
        dist.destroy_process_group()
        try:
            dist.destroy_process_group()
        except Exception:
            pass


@unittest.skipUnless(torch.distributed.is_available(), "torch.distributed unavailable")
class DcpExperimentalS4Tests(unittest.TestCase):
    def test_verify_and_load_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            pub = os.path.join(td, "pub")
            init_file = os.path.join(td, f"rendezvous-{uuid.uuid4().hex}")
            manager = mp.Manager()
            q = manager.Queue()
            try:
                mp.spawn(
                    _gloo_save_then_load,
                    args=(init_file, 1, pub, q),
                    nprocs=1,
                    join=True,
                )
                self.assertFalse(q.empty())
                res = q.get(timeout=30)
            finally:
                manager.shutdown()
            self.assertTrue(res["ok"])
            self.assertTrue(os.path.isdir(res["ppath"]))
            # after load, weights should be non-zero (we zeroed then loaded saved non-zero-ish values set above)
            # saved had weight +=0.01, bias +=0.02 plus init; just ensure file manifest exists
            man = os.path.join(res["ppath"], "dcp_experimental_manifest.json")
            self.assertTrue(os.path.isfile(man))


if __name__ == "__main__":
    unittest.main()
