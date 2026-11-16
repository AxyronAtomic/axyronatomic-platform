import os
import tempfile
import unittest

import torch
import torch.distributed as dist
import torch.multiprocessing as mp

from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder


def _tp_worker(rank, world_size, results):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": "29655",
        "RANK": str(rank),
        "WORLD_SIZE": str(world_size),
        "LOCAL_RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })
    dist.init_process_group("gloo", rank=rank, world_size=world_size)
    try:
        cfg = AtomicModelConfig(
            vocab_size=64, context_length=16, n_layers=2, d_model=16,
            n_heads=4, n_kv_heads=2, d_ff=32, mlp_type="swiglu", seed=7,
        )
        torch.manual_seed(123)
        input_ids = torch.randint(0, cfg.vocab_size, (2, 8))
        with torch.no_grad():
            ref_model = AtomicTorchDecoder(cfg)
            ref_logits, _ = ref_model(input_ids)
            tp_model = AtomicTorchDecoder(cfg)
            tp_model.tensor_parallelize(world_size, rank, group=None)
            tp_logits, _ = tp_model(input_ids)
        results[rank] = {
            "maxdiff": float((ref_logits - tp_logits).abs().max()),
            "ok": bool(torch.allclose(ref_logits, tp_logits, atol=1e-5, rtol=1e-5)),
            "tp_size": int(getattr(tp_model, "tensor_parallel_size", 0)),
        }
    finally:
        if dist.is_initialized():
            dist.destroy_process_group()


@unittest.skipUnless(dist.is_available(), "torch.distributed unavailable")
class TensorParallelRuntimeTests(unittest.TestCase):
    def test_tensor_parallel_forward_matches_unsharded(self):
        ctx = mp.get_context("spawn")
        with ctx.Manager() as mgr:
            results = mgr.dict()
            procs = [ctx.Process(target=_tp_worker, args=(r, 2, results)) for r in range(2)]
            for p in procs:
                p.start()
            for p in procs:
                p.join(60)
            self.assertEqual([p.exitcode for p in procs], [0, 0])
            self.assertEqual(set(results.keys()), {0, 1})
            for rank in range(2):
                self.assertTrue(results[rank]["ok"], results[rank])
                self.assertEqual(results[rank]["tp_size"], 2)
                self.assertLess(results[rank]["maxdiff"], 1e-5)


if __name__ == "__main__":
    unittest.main()
