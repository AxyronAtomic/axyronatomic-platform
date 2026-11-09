# GPU Bridge Worker Install (Scaffold)

## Colab (prepared, not validated as real session here)
1. Open `infra/colab/AXYRON_ATOMIC_GPU_BRIDGE_worker.ipynb` in an authorized environment.
2. Admin creates worker in `/admin` or API, registers it, receives **one-time** `workerTokenOnce` (never commit). Store outside repo.
3. Set env vars only in authorized session runtime: `AXYRON_BRIDGE_URL`, `AXYRON_WORKER_SESSION_ID`, `AXYRON_WORKER_TOKEN`.
4. Run detection/auth cells manually. Run polling loop only after explicit authorization and job assignment.
5. Worker reports heartbeat/checkpoints/errors via HTTPS outbound. No inbound admin ports.

## Hardware variability
Do not assume T4. Notebook records GPU/VRAM/CUDA/PyTorch. T4 16GB is suitable for limited/experimental workloads; complete 10B+ native training is **not claimed** without validated strategy and resources.

## Recovery
On disconnect, resume from last verified checkpoint manifest when available; otherwise mark job recoverable/failed per policy. Real reconnect/resume must be validated in authorized sessions.
