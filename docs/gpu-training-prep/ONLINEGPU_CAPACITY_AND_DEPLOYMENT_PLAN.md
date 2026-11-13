# OnlineGPU — capacity and deployment decision

**Status:** selected provider for the first real training workload; provider integration and capacity are not yet validated. Production hosting remains a separate decision.
**Provider:** OnlineGPU — https://onlinegpu.io/
**Decision scope:** record the operator's provider choice without provisioning resources, creating an account, spending funds, uploading data, or deploying services.

## Workload placement

| Workload | Preferred capacity tier | Reason | Required safeguards |
|---|---|---|---|
| First controlled GPU experiment | On-demand initially; spot only after interruption/resume is validated | Avoid losing the first measured run while GPU/checkpoint behavior is still being qualified | Explicit owner approval, hard spend cap, preflight, checkpoint/resume, logs and artifact hashes |
| Long pretraining runs | Spot only for interruption-tolerant jobs with tested checkpoint/relaunch; otherwise on-demand or reserved | Spot may be reclaimed; uninterrupted runs need a stronger capacity promise | Checkpoint to persistent volume, poll reclaim notice/webhook, flush checkpoint, restart from newest verified checkpoint |
| Production inference/API | On-demand for variable or baseline service; reserved for predictable sustained demand | Avoid spot reclamation for user-facing latency-sensitive service | Availability monitoring, autoscaling policy, health checks, backups, access controls, spend caps and incident runbooks |
| Batch inference/evaluation | Spot where retryable; on-demand where deadlines matter | Batch work can often tolerate interruption | Idempotent jobs, durable outputs, retry limits and checkpointing |

## Provider facts to revalidate before purchase

OnlineGPU's published material currently describes:
- RTX A4000 (16 GB GDDR6; first-run fit for the 108M MoE profile remains unmeasured): spot from USD 0.03/GPU-hour and on-demand from USD 0.05/GPU-hour at the 2026-11-13 review; confirm live rate and availability in the console before launch.
- The first controlled experiment will use on-demand initially; do not use Spot until checkpoint/restart behavior is validated.
- Spot, on-demand and reserved tiers; spot capacity may be reclaimed with two minutes' notice, while on-demand is described as not reclaimed.
- Billing by started minute; persistent network storage is billed separately while it exists, including when compute is stopped.
- Nodes with up to eight GPUs for listed models; multi-node reservations/private networking are described as available on request.
- Published H100 SXM prices at the time of review: spot USD 0.55/GPU-hour, on-demand USD 0.89/GPU-hour, reserved USD 0.65/GPU-hour with a one-month minimum. Prices and capacity are dynamic and must be checked in the console before any decision.
- Published minimum prepaid credit of USD 30 and crypto payment options. Payment rails, supported networks, fees, identity requirements, service terms and refund conditions must be checked directly before funding.

These are provider-published claims, not an independent reliability, security, compliance or SLA audit. OnlineGPU is a recently launched provider; qualify it with a small non-sensitive workload before entrusting it with production model artifacts or user data.

## AXYRON ATOMIC architecture requirements

1. Keep the training control plane, experiment metadata, source code and secrets independent of any one GPU provider. The current VPS is transitional, not the permanent control plane.
2. Use immutable, versioned OCI/container images and pinned CUDA, driver, PyTorch and NCCL compatibility.
3. Put resumable checkpoints and manifests on durable persistent storage, not ephemeral local NVMe scratch.
4. Encrypt data in transit and at rest where supported; never place credentials in Git, logs, images or dataset manifests.
5. Verify storage access, snapshots/backup restore, network isolation, SSH key lifecycle, firewall behavior and instance deletion semantics before production.
6. Implement provider-neutral provisioning interfaces; OnlineGPU is the first target provider, not a hard-coded architectural dependency.
7. Measure GPU memory, throughput, interconnect bandwidth, storage throughput, network latency, failure recovery and total cost using the actual model configuration before sizing a long run.
8. For the 250B target, do not infer feasibility from a single H100 or the catalogue's maximum node size. Multi-node topology, expert/tensor/pipeline parallelism, collective communication, failure domains, storage bandwidth, capacity reservation and total budget require a separate measured design.

## First GPU candidate

The provisional first-run candidate is one RTX A4000 16 GB, subject to the actual native `first_training_moe` preflight. It is not a confirmed fit for 7B full training or larger targets. If the measured preflight fails, stop and size a larger-memory GPU; do not silently offload or reduce the model. On-demand is the initial tier to avoid reclaim during the first measured run. Published model page: https://onlinegpu.io/gpus/rtx-a4000.

The OnlineGPU API reference states that API access must be enabled per account; an API key alone does not grant access. Initial operation is console provisioning + SSH. API automation remains unimplemented.

## Authorization gates

- No account creation, payment, credit top-up, instance launch, storage creation, dataset upload, model upload, production deployment or GPU training is authorized by this document.
- The operator must approve the exact GPU model, GPU count, tier, region, storage size, estimated duration, maximum spend and workload before provisioning.
- Training remains subject to the existing training-window authorization gate. This provider selection does not override the no-training-before-2026-12-01 restriction.
- Production use requires a separate security and operational acceptance review.

## References

- Provider pricing and tiers: https://onlinegpu.io/pricing
- Provider on-demand tier: https://onlinegpu.io/on-demand
- GPU catalogue and node sizes: https://onlinegpu.io/gpus
- Provider technical documentation: https://onlinegpu.io/docs
- Provider terms: https://onlinegpu.io/legal/terms

**Current classification:** provider selected; no resources provisioned; no independent validation performed.
