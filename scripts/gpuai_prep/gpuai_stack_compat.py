#!/usr/bin/env python3
"""GPU.ai stack compatibility analysis (local, no API calls, no spend).

Compares training image pins (Dockerfile/requirements-gpu) against known live
GPU.ai Instances offerings (captured 2026-11-17, read-only pricing query) and
documents driver/CUDA/NCCL/BF16/PyTorch compatibility risks. This does not
validate hardware; it produces evidence to gate or select an image/offer pair.
"""
from __future__ import annotations
import json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# Live offerings snapshot (2026-11-17, GET /v1/pricing, no auth). Evidence-only.
OFFERS = [
    {"id":"05d22106d92d","gpu":"4xH200 NVL","vram_gib":141,"usd_h":19.14,"region":"us-west","cuda":"12.4","driver_min":"550.54.14","available":1},
    {"id":"4b9a3724d36e","gpu":"8xH200 SXM","vram_gib":141,"usd_h":31.05,"region":"ca-central","cuda":"12.4","driver_min":"550.54.14","available":1},
    {"id":"831a199a48ce","gpu":"8xA100 80GB","vram_gib":80,"usd_h":11.25,"region":"us-central","cuda":"12.4","driver_min":"550.54.14","available":7},
    {"id":"210d71d81620","gpu":"8xA100 80GB","vram_gib":80,"usd_h":11.25,"region":"us-east","cuda":"12.4","driver_min":"550.54.14","available":4},
    {"id":"faaa650d91eb","gpu":"8xB200","vram_gib":192,"usd_h":36.00,"region":"eu-west","cuda":"12.8","driver_min":"570.26","available":1},
    {"id":"8c64a8cf1f0b","gpu":"4xB200","vram_gib":192,"usd_h":40.01,"region":"us-east","cuda":"12.8","driver_min":"570.26","available":1},
    {"id":"b5e66d92f914","gpu":"8xB300","vram_gib":288,"usd_h":42.30,"region":"india-south","cuda":"12.8","driver_min":"570.26","available":2},
]


def parse_dockerfile():
    text = (ROOT/"training/native/Dockerfile").read_text()
    base = re.search(r"^FROM\s+(.+)", text, re.M)
    torch = re.search(r"ARG TORCH_VERSION=(.+)", text)
    torch_cuda = re.search(r"ARG TORCH_CUDA_VERSION=(.+)", text)
    return {
        "base_image": base.group(1).strip() if base else None,
        "torch_version": torch.group(1).strip() if torch else None,
        "torch_cuda_version": torch_cuda.group(1).strip() if torch_cuda else None,
        "requirements": (ROOT/"training/native/requirements-gpu.txt").read_text().strip().splitlines(),
    }


def assess(image, offer):
    # Conservative static assessment; real compatibility requires on-host validation.
    reasons = []
    status = "CANDIDATE_NOT_VALIDATED"
    host_cuda = float(offer["cuda"])
    torch_cuda = float(image["torch_cuda_version"] or "0")
    if host_cuda < torch_cuda - 0.01:
        status = "LIKELY_INCOMPATIBLE"
        reasons.append(f"host_cuda_{offer['cuda']}_below_torch_wheel_cuda_{image['torch_cuda_version']}")
    elif abs(host_cuda - torch_cuda) > 0.11:
        reasons.append(f"cuda_minor_mismatch_host_{offer['cuda']}_torch_{image['torch_cuda_version']}_requires_validation")
    else:
        reasons.append(f"cuda_close_host_{offer['cuda']}_torch_{image['torch_cuda_version']}_validation_required")
    reasons.append(f"driver_min_{offer['driver_min']}_must_support_cuda_{offer['cuda']}_and_nccl_bf16")
    if "cu128" in (image["torch_version"] or "") and host_cuda < 12.8:
        reasons.append("torch_cu128_wheel_on_older_host_cuda_unverified_may_require_cu124_rebuild")
    return {"status": status, "reasons": reasons}


def main():
    image = parse_dockerfile()
    matrix = []
    for o in OFFERS:
        matrix.append({**o, "compatibility": assess(image,o)})
    report = {
        "generated_local": True,
        "image": image,
        "offers_snapshot_date": "2026-11-17",
        "notes": [
            "Static assessment only; no on-host execution performed.",
            "Compatibility requires validation of NVIDIA driver, CUDA runtime/toolkit, torch.version.cuda, NCCL, BF16 kernels, and collectives on the exact host.",
            "cu128 torch wheel built for CUDA 12.8 may not be compatible with driver/CUDA 12.4 hosts; a cu124-compatible rebuild may be required (changes reproducible stack and must be re-verified).",
            "B200/B300 offers report CUDA 12.8 but exceed USD 25/h; H200/A100 CUDA 12.4 offers are cheaper but mismatch current cu128 image pin.",
        ],
        "matrix": matrix,
    }
    out = ROOT/"artifacts/gpuai-prep/30b_stack_compatibility_matrix.json"
    out.write_text(json.dumps(report, indent=2, sort_keys=False))
    print(json.dumps({"out": str(out), "offers": len(matrix)}, sort_keys=True))

if __name__ == '__main__':
    main()
