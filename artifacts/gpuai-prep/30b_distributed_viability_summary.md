# 30B distributed viability (local evidence, no GPU spend)

## 1) Memory components (verified math, 29,998,454,784 params, bf16 train + fp32 AdamW master/m/v)
- Weights (bf16): 55.876 GiB
- Gradients (bf16): 55.876 GiB
- Optimizer states (fp32 master + exp_avg + exp_avg_sq = 12 B/param): 335.259 GiB
- **Static total (W+G+O): 447.012 GiB** (matches 447 GiB estimate). Config hash `30663ddb…`, arch 64L/6144/48H/8KV/20480FF/32k/RoPE-RMSNorm-SwiGLU/tied, train ctx 8192.
- FP32 full static alternative: 558.765 GiB.

## 2) Sharding & runtime strategy (implemented/guarded, not HW-validated for 30B)
- **FSDP** wrapping integrated (`distributed_train.wrap_model`, `_wrap_fsdp`, transformer auto-wrap) shards params/grads/optimizer states across ranks at runtime (ZeRO-3-like memory behavior). Legacy FULL_STATE_DICT gather path is **not** used for distributed FSDP save: `torch_train` enforces `fsdp_requires_dcp_checkpoint_for_sharded_distributed_save` and DCP save avoids full-state gather (uses distributed checkpoint/state-dict APIs + `dcp_experimental` collective sharded writer). This addresses rank-0 full-model assembly for the supported FSDP+DCP path.
- **ZeRO-3 (DeepSpeed):** config generation/optional runtime hooks exist but require DeepSpeed and are not validated/CUDA-proven here (`zero` optional, fail-closed when unavailable). Not equivalent evidence to FSDP+DCP path in this repo.
- **Activations/grad checkpointing:** gradient checkpointing supported; activation memory dominates with materialized attention. Estimator (sdpa conservative/materialized) reports ~609 GiB activation/GPU (8 ranks) → ~739 GiB/GPU required w/ margin (unrealistic if efficient attention). Efficient-attention + ckpt analytical band (no full SxS stored): ~12–60 GiB activations + overhead (model-dependent).
- **Communication:** all-reduce/reduce-scatter in DDP/FSDP, NCCL required for CUDA multi-GPU (not verified). Stream/data sharding and DDP+DCP CPU/Gloo smokes pass (see tests).

## 3) Distributed checkpoints / recovery (local CPU/Gloo evidence)
- DCP experimental collective save/load/verify/publish with per-file hashes, generation manifest, rank snapshot/RNG/dataset/optimizer/scheduler capture in training payload, resume topology/stream checks, and DDP+DCP 2-rank gloo save→resume smoke completed (`ok`, step1→step2, pointer present).
- Test evidence (venv): `81 passed, 2 skipped` covering DCP minimal/manifest/streaming/s2-s4/s6-gloo, recovery consistency, distributed streaming, rank checkpoint schema/restore/collective/torch wiring, zero optional; plus focal `91 passed` (checkpoint/launch/preflight/gates/corpus-tokenizer/distributed streaming). FSDP+CUDA+NCCL sharded save/load/resume and multi-node **NOT VERIFIED**.

## 4) Memory scenarios per GPU (static sharded FSDP/ZeRO-3; bf16+fp32 AdamW, B1 ctx8192 ckpt, 10%+2.5GiB overhead, 10% margin)
| assumption | min feasible example (analytical) | fits 80GB examples |
|---|---:|---|
| efficient+ckpt low (12 GiB act) | 8x94 GB → req 84.9 GiB | 16x80 req 45.1, 32x80 req 29.6 |
| efficient+ckpt mid (24 GiB act) | 4x192 GB → req 167.0 GiB | 16x80 req 59.1, 32x80 req 43.8 |
| efficient+ckpt high (60 GiB act) | 8x192 GB → req 143.0 GiB | 16x80 req 98.7, 32x80 req 63.6 |
| repo conservative/materialized est | — | 8x80 req ~739 GiB (**does not fit**) |

Static per-GPU: 1→447.0, 2→223.5, 4→111.75, 8→55.88, 16→27.94, 32→13.97, 64→6.98 GiB. **Conclusion:** with true ZeRO-3/FSDP sharding and efficient non-materialized attention+ckpt, 30B is memory-plausible on ~16x80GB (mid) to 32x80GB (safer/high-act); with conservative/materialized attention it is not. Real feasibility depends on CUDA kernels/attention backend, fragmentation, comm buffers, and FSDP/DCP runtime — **unverified on GPU**.

## 5) Minimum technically viable config & cost (no new offer lookup)
- **Technical minimum (analytical, unverified):** 16x 80GB-class GPUs, FSDP sharded (no rank0 gather) + DCP, bf16, grad ckpt, efficient/flash attention, ctx 8192, B1/grad-accum tuned, fast NVLink/interconnect, persistent storage for multi-TB checkpoints. Safer envelope: 32x80GB.
- **Cost:** not estimable within evidence/budget from prior catalog (≤0.20 USD/h offers were single small GPUs; multi-80GB nodes >> 25 USD total). Prior GPU.ai audit shows no verified multi-GPU 80GB offer at acceptable cost; **budget 25 USD and control guarantees insufficient**. **2026-11-17 update:** a read-only live pricing query was performed (no provisioning). 4×H200 NVL 141GB $19.14/h, 8×H200 SXM 141GB $31.05/h, 8×A100 80GB $11.25/h, 8×B200 192GB $36/h, 8×B300 288GB $42.30/h. None satisfies VRAM guardrail + ≤25 USD + validated gate simultaneously. See `30b_gpuai_instances_route_diagnosis_2026-11-17.md`.

## 6) Blockers remaining (must resolve before spend)
1. CUDA/NCCL/BF16 + FSDP/DCP save/load/resume/interrupt on real multi-GPU (and multi-node if needed) with measured VRAM/throughput.
2. Confirm attention backend avoids SxS materialization at 8k and measure actual activation peak.
3. End-to-end 30B sharded init (not rank0 full-state) and scalable checkpoint I/O.
4. Explicit authorizations (provision/gasto/inicio/eval/publicación) and provider/billing readiness.
