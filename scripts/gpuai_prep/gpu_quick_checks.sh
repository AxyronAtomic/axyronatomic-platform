#!/usr/bin/env bash
set -euo pipefail
# Billable-time quick checks (RUN ONLY on authorized GPU.ai session; no training).
# Captures CUDA/BF16/NCCL/VRAM, NCCL collectives smoke (multi-GPU), and env markers. Output to OUT.
OUT="${OUT:-/mnt/vol/axyron_gpu_checks_$(date -u +%Y%m%dT%H%M%SZ)}"
mkdir -p "$OUT"
echo "out=$OUT"
export PYTHONPATH="${PYTHONPATH:-}:$(pwd)/training/native"
nvidia-smi -L | tee "$OUT/nvidia_smi_L.txt" || true
nvidia-smi --query-gpu=index,name,memory.total,memory.free,driver_version --format=csv | tee "$OUT/nvidia_smi_mem.csv" || true
python - <<'PY' | tee "$OUT/torch_cuda.json"
import json,torch
cuda=torch.cuda.is_available(); n=torch.cuda.device_count() if cuda else 0
dev=[{"i":i,"name":torch.cuda.get_device_name(i),"total_gib":round(torch.cuda.get_device_properties(i).total_memory/1024**3,3),"bf16":torch.cuda.is_bf16_supported()} for i in range(n)]
print(json.dumps({'torch':torch.__version__,'cuda':getattr(torch.version,'cuda',None),'available':cuda,'count':n,'nccl':(torch.cuda.nccl.version() if n else None),'devices':dev},indent=2))
PY
# Minimal NCCL all-reduce (2+ GPUs) - read-only compute, seconds; set NGPUS
NGPUS="${NGPUS:-$(python - <<'PY'
import torch; print(torch.cuda.device_count() if torch.cuda.is_available() else 0)
PY
)}"
if [[ "${NGPUS}" -ge 2 ]]; then
  echo "nccl_smoke_gpus=$NGPUS" | tee "$OUT/nccl_smoke.txt"
  torchrun --standalone --nproc_per_node="$NGPUS" -m atomic_native.distributed_cli >> "$OUT/nccl_smoke.txt" 2>&1 || true
else
  echo "nccl_smoke_skipped: need >=2 GPUs, have $NGPUS" | tee "$OUT/nccl_smoke.txt"
fi
echo "QUICK_CHECKS_DONE"
