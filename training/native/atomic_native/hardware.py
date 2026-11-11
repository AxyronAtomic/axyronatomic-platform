from __future__ import annotations

import json
import platform
import subprocess
import sys
from dataclasses import asdict, dataclass

try:
    import torch
except Exception:  # pragma: no cover
    torch = None


@dataclass
class HardwareReport:
    python: str
    platform: str
    torch_version: str | None
    torch_cuda_version: str | None
    cuda_available: bool
    device_count: int
    devices: list[dict]
    cpu_count: int | None
    recommended_device: str
    bf16_supported: bool | None
    fp16_supported: bool | None
    distributed_backends: dict


def _run(cmd):
    try:
        out = subprocess.check_output(cmd, stderr=subprocess.STDOUT, text=True, timeout=5)
        return out.strip()
    except Exception:
        return None


def detect_hardware() -> dict:
    devices = []
    cuda_available = bool(torch and torch.cuda.is_available())
    device_count = torch.cuda.device_count() if cuda_available else 0
    bf16_supported = None
    fp16_supported = None
    if cuda_available:
        for idx in range(device_count):
            props = torch.cuda.get_device_properties(idx)
            total = int(getattr(props, "total_memory", 0))
            try:
                free, total_rt = torch.cuda.mem_get_info(idx)
            except Exception:
                free, total_rt = None, total
            devices.append({
                "index": idx,
                "name": torch.cuda.get_device_name(idx),
                "total_memory_bytes": total,
                "runtime_total_memory_bytes": int(total_rt) if total_rt is not None else None,
                "runtime_free_memory_bytes": int(free) if free is not None else None,
                "compute_capability": [int(props.major), int(props.minor)],
                "multi_processor_count": int(getattr(props, "multi_processor_count", 0) or 0),
            })
        bf16_supported = bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
        fp16_supported = True
    recommended = "cpu"
    if cuda_available and device_count > 0:
        recommended = "cuda"
    elif torch and getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        recommended = "mps"
    distributed = {"nccl": False, "gloo": False, "mpi": False}
    if torch and torch.distributed.is_available():
        for backend in list(distributed):
            try:
                distributed[backend] = bool(torch.distributed.is_backend_available(backend))
            except Exception:
                distributed[backend] = False
    report = HardwareReport(
        python=sys.version.split()[0],
        platform=platform.platform(),
        torch_version=getattr(torch, "__version__", None),
        torch_cuda_version=getattr(getattr(torch, "version", None), "cuda", None),
        cuda_available=cuda_available,
        device_count=device_count,
        devices=devices,
        cpu_count=os_cpu_count(),
        recommended_device=recommended,
        bf16_supported=bf16_supported,
        fp16_supported=fp16_supported,
        distributed_backends=distributed,
    )
    payload = asdict(report)
    payload["nvidia_smi"] = bool(_run(["bash", "-lc", "command -v nvidia-smi"]))
    payload["status"] = "detected"
    return payload


def os_cpu_count():
    try:
        import os
        return os.cpu_count()
    except Exception:
        return None


def main(argv=None):
    payload = detect_hardware()
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
