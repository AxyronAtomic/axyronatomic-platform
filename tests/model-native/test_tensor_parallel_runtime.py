import copy
import json
import os
import tempfile
import unittest

import torch
import torch.distributed as dist
import torch.multiprocessing as mp

from atomic_native.config import AtomicModelConfig
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.distributed_train import DistributedConfig, init_process_group, cleanup_process_group
from atomic_native.torch_train import train_native
from atomic_native.tokenizer import ByteBPETokenizer


def _base_cfg(**kwargs):
    base = dict(
        vocab_size=64, context_length=16, n_layers=2, d_model=16,
        n_heads=4, n_kv_heads=2, d_ff=32, mlp_type="swiglu", seed=7,
    )
    base.update(kwargs)
    return AtomicModelConfig(**base)


def _set_env(rank, world_size, port):
    os.environ.update({
        "MASTER_ADDR": "127.0.0.1",
        "MASTER_PORT": str(port),
        "RANK": str(rank),
        "WORLD_SIZE": str(world_size),
        "LOCAL_RANK": str(rank),
        "OMP_NUM_THREADS": "1",
    })


def _gather_full_grad(param, tp_size, tp_rank, group, shard_dim):
    if tp_size <= 1 or not bool(getattr(param, "_tensor_parallel_sharded", False)):
        return param.grad.detach().cpu() if param.grad is not None else None
    g = param.grad.detach().contiguous()
    parts = [torch.empty_like(g) for _ in range(tp_size)]
    dist.all_gather(parts, g, group=group)
    return torch.cat(parts, dim=shard_dim).cpu()


def _full_grad_dict(model):
    out = {}
    for name, p in model.named_parameters():
        if p.grad is None:
            continue
        tp_size = int(getattr(model, "tensor_parallel_size", 1))
        if tp_size <= 1 or not bool(getattr(p, "_tensor_parallel_sharded", False)):
            out[name] = p.grad.detach().cpu().clone()
            continue
        # infer shard dim from module/type
        shard_dim = 0
        if name.endswith("attn.proj.weight"):
            shard_dim = 1
        elif ".down.weight" in name or name.endswith("2.weight"):
            shard_dim = 1
        else:
            shard_dim = 0
        # we need group from model? not stored; assume world group for tp-only
        group = None
        g = p.grad.detach().contiguous()
        parts = [torch.empty_like(g) for _ in range(tp_size)]
        dist.all_gather(parts, g, group=group)
        out[name] = torch.cat(parts, dim=shard_dim).cpu().clone()
    return out


def _forward_backward_step_worker(rank, world_size, results, port, cfg_kwargs, dp_size, tp_size):
    _set_env(rank, world_size, port)
    dist.init_process_group("gloo", rank=rank, world_size=world_size)
    try:
        cfg = _base_cfg(**cfg_kwargs)
        torch.manual_seed(123)
        input_ids = torch.randint(0, cfg.vocab_size, (2, 8))
        targets = torch.randint(0, cfg.vocab_size, (2, 8))

        ref = AtomicTorchDecoder(cfg)
        opt_ref = torch.optim.AdamW(ref.parameters(), lr=1e-3)
        sched_ref = torch.optim.lr_scheduler.LambdaLR(opt_ref, lr_lambda=lambda s: 1.0 / (1 + s))
        ref.train()
        _, loss_ref = ref(input_ids, targets=targets)
        loss_ref.backward()
        ref_grad_norm = float(torch.nn.utils.clip_grad_norm_(ref.parameters(), 1.0))
        opt_ref.step()
        sched_ref.step()
        ref_grads = {n: p.grad.detach().cpu().clone() for n, p in ref.named_parameters() if p.grad is not None}
        ref_params = {n: p.detach().cpu().clone() for n, p in ref.named_parameters()}

        tp = AtomicTorchDecoder(cfg)
        dp_rank = rank // tp_size
        tp_rank = rank % tp_size
        tp_group = None
        dp_group = None
        if tp_size > 1:
            for d in range(dp_size):
                ranks = [d * tp_size + i for i in range(tp_size)]
                grp = dist.new_group(ranks=ranks)
                if rank in ranks:
                    tp_group = grp
        if dp_size > 1:
            for t in range(tp_size):
                ranks = [d * tp_size + t for d in range(dp_size)]
                grp = dist.new_group(ranks=ranks)
                if rank in ranks:
                    dp_group = grp
        tp.tensor_parallelize(tp_size, tp_rank, group=tp_group)
        opt_tp = torch.optim.AdamW(tp.parameters(), lr=1e-3)
        sched_tp = torch.optim.lr_scheduler.LambdaLR(opt_tp, lr_lambda=lambda s: 1.0 / (1 + s))
        tp.train()
        _, loss_tp = tp(input_ids, targets=targets)
        loss_tp.backward()
        from atomic_native.distributed_train import clip_grad_norm_tensor_parallel
        tp_grad_norm = float(clip_grad_norm_tensor_parallel(tp.parameters(), 1.0, tp_group=tp_group))
        def reconstruct(name, parts):
            if name.endswith("attn.qkv.weight"):
                n_heads, n_kv_heads, hd = cfg.n_heads, cfg.n_kv_heads, cfg.head_dim
                q_dim, kv_dim = n_heads * hd, n_kv_heads * hd
                ql, kvl = (n_heads // tp_size) * hd, (n_kv_heads // tp_size) * hd
                full = torch.empty(q_dim + 2 * kv_dim, parts[0].shape[1], dtype=parts[0].dtype)
                for r, part in enumerate(parts):
                    full[r*ql:(r+1)*ql] = part[:ql]
                    full[q_dim + r*kvl:q_dim + (r+1)*kvl] = part[ql:ql+kvl]
                    full[q_dim + kv_dim + r*kvl:q_dim + kv_dim + (r+1)*kvl] = part[ql+kvl:]
                return full
            shard_dim = 1 if (name.endswith("attn.proj.weight") or ".down.weight" in name or name.endswith("2.weight")) else 0
            return torch.cat(parts, dim=shard_dim)

        tp_grads = {}
        for name, p in tp.named_parameters():
            if p.grad is None:
                continue
            if bool(getattr(p, "_tensor_parallel_sharded", False)):
                g = p.grad.detach().contiguous()
                parts = [torch.empty_like(g) for _ in range(tp_size)]
                dist.all_gather(parts, g, group=tp_group)
                tp_grads[name] = reconstruct(name, [x.cpu() for x in parts]).clone()
            else:
                tp_grads[name] = p.grad.detach().cpu().clone()
        opt_tp.step()
        sched_tp.step()
        # RNG determinism: replicated params/state identical across TP ranks after step.
        rng_probe = torch.rand(4)
        rng_probes = [torch.empty_like(rng_probe) for _ in range(world_size)]
        dist.all_gather(rng_probes, rng_probe.contiguous(), group=dist.group.WORLD)
        rng_equal = all(torch.allclose(rng_probes[0], x) for x in rng_probes[1:])
        tp_params = {}
        for name, p in tp.named_parameters():
            if bool(getattr(p, "_tensor_parallel_sharded", False)):
                t = p.detach().contiguous()
                parts = [torch.empty_like(t) for _ in range(tp_size)]
                dist.all_gather(parts, t, group=tp_group)
                tp_params[name] = reconstruct(name, [x.cpu() for x in parts]).clone()
            else:
                tp_params[name] = p.detach().cpu().clone()

        grad_diffs = {n: float((ref_grads[n] - tp_grads[n]).abs().max()) for n in ref_grads}
        param_diffs = {n: float((ref_params[n] - tp_params[n]).abs().max()) for n in ref_params}
        # For DP+TP this worker uses identical batches (no DP grad sync) to verify
        # TP sharding correctness under DP group layout; grads/params should match
        # the unsharded single-rank reference when DP averaging is not applied.
        loss_ok = torch.isfinite(torch.tensor(loss_tp.detach()))
        results[rank] = {
            "loss_ref": float(loss_ref.detach()),
            "loss_tp": float(loss_tp.detach()),
            "grad_norm_ref": ref_grad_norm,
            "grad_norm_tp": tp_grad_norm,
            "max_grad_diff": max(grad_diffs.values()) if grad_diffs else 0.0,
            "max_param_diff": max(param_diffs.values()) if param_diffs else 0.0,
            "sched_ref": float(sched_ref.get_last_lr()[0]),
            "sched_tp": float(sched_tp.get_last_lr()[0]),
            "dp_rank": dp_rank, "tp_rank": tp_rank,
            "finite_loss": bool(torch.isfinite(loss_tp.detach())),
            "finite_grad_norm": bool(torch.isfinite(torch.tensor(float(tp_grad_norm)))),
            "rng_equal": bool(rng_equal),
        }
    finally:
        if dist.is_initialized():
            dist.destroy_process_group()


def _train_dcp_worker(rank, world_size, results, port, out_dir, tokenizer_path, texts, dp_size, tp_size, resume_path=None, steps=1):
    _set_env(rank, world_size, port)
    try:
        tokenizer = ByteBPETokenizer.load(tokenizer_path)
        cfg = _base_cfg(n_layers=1, context_length=8, vocab_size=len(tokenizer))
        dcfg = DistributedConfig(enabled=True, strategy="ddp", backend="gloo", data_parallel_size=dp_size, tensor_parallel_size=tp_size)
        result = train_native(
            cfg, tokenizer, texts, texts, output_dir=os.path.join(out_dir, f"w{world_size}_dp{dp_size}_tp{tp_size}"),
            steps=steps, batch_size=2, learning_rate=1e-3, eval_interval=1, eval_batches=1,
            checkpoint_interval=1, device="cpu", distributed_config=dcfg,
            scheduler_total_steps=max(2, steps), checkpoint_backend="dcp", resume=resume_path,
        )
        ckpt = os.path.join(out_dir, f"w{world_size}_dp{dp_size}_tp{tp_size}", "checkpoint-last.pt.dcp.json")
        ptr_step = None
        if rank == 0 and os.path.exists(ckpt):
            with open(ckpt, "r", encoding="utf-8") as f:
                ptr_step = json.load(f).get("step")
        results[rank] = {
            "ok": True,
            "step": result.get("step"),
            "history": len(result.get("history", [])),
            "has_ckpt": os.path.exists(ckpt),
            "ptr_step": ptr_step,
        }
    except Exception as e:
        results[rank] = {"ok": False, "error": f"{type(e).__name__}:{e}"}
    finally:
        cleanup_process_group()


@unittest.skipUnless(dist.is_available(), "torch.distributed unavailable")
class TensorParallelRuntimeTests(unittest.TestCase):
    def _run_mp(self, fn, world_size, args=(), timeout=120):
        ctx = mp.get_context("spawn")
        with ctx.Manager() as mgr:
            results = mgr.dict()
            procs = [ctx.Process(target=fn, args=(r, world_size, results) + args) for r in range(world_size)]
            for p in procs:
                p.start()
            for p in procs:
                p.join(timeout)
            return [p.exitcode for p in procs], dict(results)

    def test_indivisible_dimensions_rejected(self):
        cfg = _base_cfg(d_model=16, n_heads=4, n_kv_heads=2, d_ff=32)
        model = AtomicTorchDecoder(cfg)
        with self.assertRaises(ValueError):
            model.tensor_parallelize(3, 0)
        cfg2 = _base_cfg(d_model=16, n_heads=4, n_kv_heads=2, d_ff=30)
        model2 = AtomicTorchDecoder(cfg2)
        with self.assertRaises(ValueError):
            model2.tensor_parallelize(4, 0)

    def _assert_tp_equivalence(self, results, loss_tol=1e-6, grad_norm_tol=2e-5, grad_tol=2e-5, param_tol=2e-5):
        for r in results.values():
            self.assertTrue(r.get("finite_loss"), r)
            self.assertTrue(r.get("finite_grad_norm"), r)
            self.assertLess(abs(r["loss_ref"] - r["loss_tp"]), loss_tol, r)
            self.assertLess(abs(r["grad_norm_ref"] - r["grad_norm_tp"]), grad_norm_tol, r)
            self.assertLess(r["max_grad_diff"], grad_tol, r)
            self.assertLess(r["max_param_diff"], param_tol, r)
            self.assertAlmostEqual(r["sched_ref"], r["sched_tp"], places=7)
            self.assertTrue(r.get("rng_equal", False), r)

    def test_tp2_swiglu_forward_backward_optimizer_scheduler(self):
        exits, results = self._run_mp(_forward_backward_step_worker, 2, (29661, {"mlp_type": "swiglu"}, 1, 2))
        self.assertEqual(exits, [0, 0])
        self._assert_tp_equivalence(results)

    def test_tp2_gelu_forward_backward_optimizer(self):
        exits, results = self._run_mp(_forward_backward_step_worker, 2, (29662, {"mlp_type": "gelu"}, 1, 2))
        self.assertEqual(exits, [0, 0])
        self._assert_tp_equivalence(results)

    def test_tp2_moe_forward_backward_optimizer(self):
        exits, results = self._run_mp(
            _forward_backward_step_worker, 2,
            (29663, {"mlp_type": "swiglu", "n_routed_experts": 4, "n_shared_experts": 1, "n_activated_experts": 2}, 1, 2),
        )
        self.assertEqual(exits, [0, 0])
        self._assert_tp_equivalence(results, loss_tol=1e-5, grad_norm_tol=5e-5, grad_tol=5e-5, param_tol=5e-5)

    def test_dp2_tp2_forward_backward_optimizer(self):
        exits, results = self._run_mp(_forward_backward_step_worker, 4, (29664, {"mlp_type": "swiglu"}, 2, 2), timeout=180)
        self.assertEqual(exits, [0, 0, 0, 0])
        self._assert_tp_equivalence(results)

    def test_tp4_forward_backward_optimizer(self):
        exits, results = self._run_mp(_forward_backward_step_worker, 4, (29670, {"mlp_type": "swiglu", "n_kv_heads": 4}, 1, 4), timeout=180)
        self.assertEqual(exits, [0, 0, 0, 0])
        self._assert_tp_equivalence(results)

    def test_tp2_train_native_dcp_save_resume_and_topology_reject(self):
        with tempfile.TemporaryDirectory() as td:
            texts = ["hello world distributed training tensor parallel checkpoint resume " * 40] * 8
            tokenizer = ByteBPETokenizer.train(texts, vocab_size=256)
            tok_path = os.path.join(td, "tok.json")
            tokenizer.save(tok_path)
            out1 = os.path.join(td, "run")
            exits, results = self._run_mp(_train_dcp_worker, 2, (29665, out1, tok_path, texts, 1, 2, None, 1), timeout=180)
            self.assertEqual(exits, [0, 0], results)
            self.assertTrue(all(r.get("ok") for r in results.values()), results)
            self.assertTrue(all(r.get("step") == 1 for r in results.values()), results)
            ckpt = os.path.join(out1, "w2_dp1_tp2", "checkpoint-last.pt.dcp.json")
            self.assertTrue(os.path.exists(ckpt))
            self.assertEqual(results[0].get("ptr_step"), 1, results)
            # resume same topology
            exits, results = self._run_mp(_train_dcp_worker, 2, (29666, os.path.join(td, "run2"), tok_path, texts, 1, 2, ckpt, 1), timeout=180)
            self.assertEqual(exits, [0, 0], results)
            self.assertTrue(all(r.get("ok") for r in results.values()), results)
            self.assertTrue(all(r.get("step") == 2 for r in results.values()), results)
            # incompatible topology (dp=2,tp=1) must fail
            exits, results = self._run_mp(_train_dcp_worker, 2, (29667, os.path.join(td, "run3"), tok_path, texts, 2, 1, ckpt, 1), timeout=180)
            self.assertEqual(exits, [0, 0], results)
            self.assertTrue(any((not r.get("ok")) and ("dcp_resume_distributed_topology_mismatch" in r.get("error","") or "rank_bundle_runtime_mismatch" in r.get("error","")) for r in results.values()), results)

    def test_dp2_tp2_train_native_dcp_save_resume(self):
        with tempfile.TemporaryDirectory() as td:
            texts = ["hello world distributed training tensor parallel checkpoint resume " * 40] * 10
            tokenizer = ByteBPETokenizer.train(texts, vocab_size=256)
            tok_path = os.path.join(td, "tok.json")
            tokenizer.save(tok_path)
            out1 = os.path.join(td, "run")
            exits, results = self._run_mp(_train_dcp_worker, 4, (29668, out1, tok_path, texts, 2, 2, None, 1), timeout=240)
            self.assertEqual(exits, [0, 0, 0, 0], results)
            self.assertTrue(all(r.get("ok") for r in results.values()), results)
            self.assertTrue(all(r.get("step") == 1 for r in results.values()), results)
            ckpt = os.path.join(out1, "w4_dp2_tp2", "checkpoint-last.pt.dcp.json")
            self.assertTrue(os.path.exists(ckpt))
            self.assertEqual(results[0].get("ptr_step"), 1, results)
            exits, results = self._run_mp(_train_dcp_worker, 4, (29669, os.path.join(td, "run2"), tok_path, texts, 2, 2, ckpt, 1), timeout=240)
            self.assertEqual(exits, [0, 0, 0, 0], results)
            self.assertTrue(all(r.get("ok") for r in results.values()), results)
            self.assertTrue(all(r.get("step") == 2 for r in results.values()), results)


if __name__ == "__main__":
    unittest.main()
