#!/usr/bin/env python3
"""Pre-flight GPU and environment check for the audited AXYRON ATOMIC 2 T4 test.

This script does not start training. It reports environment facts and exits
non-zero if a real NVIDIA T4 with working CUDA is not available.
"""
from __future__ import annotations

import argparse
import json
import platform
import subprocess
import sys
from pathlib import Path


AUDITED_COMMIT = "7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20"
AUDITED_BRANCH = "feat/phase11-native-completion"


def git_output(repo: Path, *args: str) -> str | None:
    try:
        result = subprocess.run(
            ["git", "-C", str(repo), *args],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout.strip()
    except Exception:
        return None


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="check_t4_gpu")
    parser.add_argument("--repo-root", default=".")
    parser.add_argument("--out")
    parser.add_argument("--require-t4", action="store_true")
    parser.add_argument("--require-cuda", action="store_true")
    parser.add_argument("--expected-commit", default=AUDITED_COMMIT)
    args = parser.parse_args(argv)

    repo = Path(args.repo_root).resolve()
    report = {
        "audited_branch": AUDITED_BRANCH,
        "audited_commit": AUDITED_COMMIT,
        "expected_commit": args.expected_commit,
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "repo_root": str(repo),
        "git_head": git_output(repo, "rev-parse", "HEAD"),
        "git_branch": git_output(repo, "branch", "--show-current"),
        "torch": None,
        "cuda_available": False,
        "gpu_name": None,
        "gpu_count": 0,
        "vram_total_gib": None,
        "vram_free_gib": None,
        "fp16_supported": None,
        "bf16_supported": None,
        "cuda_op_ok": None,
        "t4_detected": False,
        "errors": [],
    }

    if args.expected_commit and report["git_head"] != args.expected_commit:
        report["errors"].append(
            f"commit_mismatch:expected={args.expected_commit}:actual={report['git_head']}"
        )

    try:
        import torch

        report["torch"] = {
            "version": torch.__version__,
            "cuda_version": getattr(torch.version, "cuda", None),
        }
        report["cuda_available"] = bool(torch.cuda.is_available())
        if torch.cuda.is_available():
            count = torch.cuda.device_count()
            report["gpu_count"] = count
            name = torch.cuda.get_device_name(0)
            report["gpu_name"] = name
            report["t4_detected"] = "T4" in str(name).upper()
            free_bytes, total_bytes = torch.cuda.mem_get_info(0)
            report["vram_total_gib"] = round(total_bytes / (1024 ** 3), 3)
            report["vram_free_gib"] = round(free_bytes / (1024 ** 3), 3)
            try:
                major, _minor = torch.cuda.get_device_capability(0)
                report["fp16_supported"] = major >= 5
                report["bf16_supported"] = bool(torch.cuda.is_bf16_supported())
            except Exception as exc:  # pragma: no cover - depends on CUDA runtime
                report["errors"].append(f"dtype_capability_check_failed:{exc}")
            try:
                a = torch.randn((64, 64), device="cuda", dtype=torch.float16)
                b = torch.randn((64, 64), device="cuda", dtype=torch.float16)
                c = torch.matmul(a, b)
                report["cuda_op_ok"] = bool(torch.cuda.is_available() and c.is_cuda and c.dtype == torch.float16)
            except Exception as exc:  # pragma: no cover - depends on CUDA runtime
                report["cuda_op_ok"] = False
                report["errors"].append(f"cuda_fp16_op_failed:{exc}")
        else:
            report["errors"].append("cuda_not_available")
    except Exception as exc:
        report["errors"].append(f"torch_import_failed:{exc}")

    if args.require_cuda and not report["cuda_available"]:
        if "cuda_not_available" not in report["errors"]:
            report["errors"].append("cuda_required_but_unavailable")
    if args.require_t4 and not report["t4_detected"]:
        report["errors"].append(f"t4_required_but_not_detected:{report['gpu_name']}")
    if args.require_cuda and report["cuda_op_ok"] is False:
        if "cuda_op_ok_false" not in report["errors"]:
            report["errors"].append("cuda_op_check_failed")

    report["ok"] = len(report["errors"]) == 0
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
