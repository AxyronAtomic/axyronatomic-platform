import os
import shutil
import tempfile
import unittest

import torch
import torch.distributed as dist
import torch.multiprocessing as mp

from atomic_native.config import AtomicModelConfig
from atomic_native.distributed_train import DistributedConfig
from atomic_native.tokenizer import ByteBPETokenizer
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.torch_train import train_native


def _set_env(rank, world_size, port):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": str(port),
        "RANK": str(rank),
        "WORLD_SIZE": str(world_size),
        "LOCAL_RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })


def _texts():
    base = "hello world distributed pipeline parallel checkpoint resume optimizer scheduler clipping rng microbatch "
    return [base + str(i) for i in range(40)]


def _tok(texts):
    return ByteBPETokenizer.train(texts, vocab_size=256)


def _cfg(vocab_size, **kw):
    base = dict(vocab_size=vocab_size, context_length=8, n_layers=4, d_model=16, n_heads=4, d_ff=32, seed=7)
    base.update(kw)
    return AtomicModelConfig(**base)


def _pp_worker(rank, world_size, port, td, out_subdir, steps, resume, batch_size, result_dict, total_horizon=None):
    _set_env(rank, world_size, port)
    try:
        texts = _texts()
        tok = _tok(texts)
        cfg = _cfg(len(tok))
        dcfg = DistributedConfig(enabled=True, strategy="ddp", backend="gloo",
                                 data_parallel_size=1, tensor_parallel_size=1, pipeline_parallel_size=world_size)
        out = os.path.join(td, out_subdir)
        res = train_native(cfg, tok, texts, texts, output_dir=out,
                           steps=steps, batch_size=batch_size, learning_rate=1e-3,
                           eval_interval=1, eval_batches=1, checkpoint_interval=1,
                           device="cpu", distributed_config=dcfg,
                           scheduler_total_steps=(total_horizon if total_horizon is not None else (steps + (1 if resume else 0))),
                           checkpoint_backend="dcp", resume=resume)
        ckpt = os.path.join(out, "checkpoint-last.pt.dcp.json")
        result_dict[rank] = {
            "ok": True,
            "step": int(res.get("step", -1)),
            "ckpt": os.path.exists(ckpt),
            "history_len": len(res.get("history", [])),
            "final_eval": res.get("final_eval"),
            "initial_eval": res.get("initial_eval"),
        }
    except Exception as e:
        import traceback
        traceback.print_exc()
        result_dict[rank] = {"ok": False, "err": repr(e)}


def _run_pp(world_size, port, td, out_subdir, steps=1, resume=None, batch_size=2, total_horizon=None):
    ctx = mp.get_context("spawn")
    with ctx.Manager() as mgr:
        rd = mgr.dict()
        ps = [ctx.Process(target=_pp_worker, args=(r, world_size, port, td, out_subdir, steps, resume, batch_size, rd, total_horizon)) for r in range(world_size)]
        for p in ps:
            p.start()
        for p in ps:
            p.join()
        return [p.exitcode for p in ps], dict(rd)



def _pp_legacy_reject_worker(rank, ws, port, rd, texts, vocab_size, cfg_dict):
    _set_env(rank, ws, port)
    from atomic_native.config import AtomicModelConfig
    from atomic_native.tokenizer import ByteBPETokenizer
    from atomic_native.distributed_train import DistributedConfig
    from atomic_native.torch_train import train_native
    tok = ByteBPETokenizer.train(texts, vocab_size=vocab_size)
    cfg = AtomicModelConfig(**cfg_dict)
    dcfg = DistributedConfig(enabled=True, strategy="ddp", backend="gloo",
                             data_parallel_size=1, tensor_parallel_size=1, pipeline_parallel_size=2)
    try:
        with tempfile.TemporaryDirectory() as td:
            train_native(cfg, tok, texts, texts, output_dir=os.path.join(td, "o"),
                         steps=1, batch_size=2, learning_rate=1e-3, eval_interval=1, eval_batches=1,
                         checkpoint_interval=1, device="cpu", distributed_config=dcfg,
                         checkpoint_backend="legacy")
        rd[rank] = "ok"
    except Exception as e:
        rd[rank] = repr(e)

class PipelineParallelRuntimeTest(unittest.TestCase):
    def test_pp2_multimicrobatch_train_eval_dcp_save_resume(self):
        if not dist.is_available():
            self.skipTest("torch.distributed unavailable")
        with tempfile.TemporaryDirectory() as td:
            exits, res = _run_pp(2, 29811, td, "run1", steps=2, resume=None, batch_size=4, total_horizon=3)
            self.assertEqual(exits, [0, 0], res)
            self.assertTrue(all(v.get("ok") for v in res.values()), res)
            self.assertTrue(all(v.get("step") == 2 for v in res.values()), res)
            self.assertTrue(all(v.get("ckpt") for v in res.values()), res)
            self.assertTrue(all(int(v.get("history_len", 0)) >= 1 for v in res.values()), res)
            ckpt = os.path.join(td, "run1", "checkpoint-last.pt.dcp.json")
            self.assertTrue(os.path.exists(ckpt))
            exits2, res2 = _run_pp(2, 29812, td, "run1", steps=1, resume=ckpt, batch_size=4, total_horizon=3)
            self.assertEqual(exits2, [0, 0], res2)
            self.assertTrue(all(v.get("ok") for v in res2.values()), res2)
            self.assertTrue(all(v.get("step") == 3 for v in res2.values()), res2)

    def test_pp_indivisible_layers_rejected(self):
        cfg = _cfg(64, n_layers=3)
        with self.assertRaisesRegex(ValueError, "n_layers_must_be_divisible_by_pipeline_parallel_size"):
            cfg  # config itself may be fine; model/stage build enforces
            m = AtomicTorchDecoder(cfg)
            m.build_pipeline_stage(0, 2)

    def test_pp_config_rejects_unsupported_combinations(self):
        d = DistributedConfig(enabled=True, strategy="ddp", pipeline_parallel_size=2, tensor_parallel_size=2)
        with self.assertRaisesRegex(ValueError, "pipeline_parallel_composed_parallelism_not_implemented"):
            d.validate()
        d = DistributedConfig(enabled=True, strategy="fsdp", pipeline_parallel_size=2)
        with self.assertRaisesRegex(ValueError, "pipeline_parallel_strategy_not_supported"):
            d.validate()
        d = DistributedConfig(enabled=True, strategy="ddp", pipeline_parallel_size=2, data_parallel_size=2)
        with self.assertRaisesRegex(ValueError, "pipeline_parallel_composed_parallelism_not_implemented"):
            d.validate()

    def test_pp_requires_dcp_checkpoint(self):
        if not dist.is_available():
            self.skipTest("torch.distributed unavailable")
        texts = _texts()
        tok = _tok(texts)
        cfg = _cfg(len(tok))
        ctx = mp.get_context("spawn")
        with ctx.Manager() as mgr:
            rd = mgr.dict()
            ps = [ctx.Process(target=_pp_legacy_reject_worker, args=(r, 2, 29813, rd, texts, len(tok), cfg.to_dict())) for r in range(2)]
            for p in ps: p.start()
            for p in ps: p.join()
            vals = list(dict(rd).values())
            self.assertTrue(any("pipeline_parallel_requires_dcp_checkpoint" in str(v) for v in vals), vals)


if __name__ == "__main__":
    unittest.main()
