"""Reproducible execution evidence records (manifests separate from heavy binaries)."""
from __future__ import annotations

import hashlib
import json
import platform
import subprocess
import sys
import time
import uuid
from dataclasses import asdict, is_dataclass
from pathlib import Path
from typing import Any

from .config import sha256_text, stable_json
from .data_pipeline import pipeline_summary
from .distributed_train import DistributedConfig, environment_summary
from .hardware import detect_hardware
from .launch import build_profile, run_preflight
from .long_context import kv_cache_equivalence, progressive_lengths, probe_context_lengths
from .providers import hardware_requirement, provider_catalog
from .scaling import SCALE_ORDER, get_preset, verify_presets


def _safe_json(obj):
    if is_dataclass(obj):
        return asdict(obj)
    if isinstance(obj, Path):
        return str(obj)
    return str(obj)


def git_commit(cwd=None):
    try:
        return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=cwd, text=True, stderr=subprocess.DEVNULL).strip()
    except Exception:
        return None


def git_branch(cwd=None):
    try:
        return subprocess.check_output(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=cwd, text=True, stderr=subprocess.DEVNULL).strip()
    except Exception:
        return None


def runtime_versions():
    info = {"python": sys.version.split()[0], "platform": platform.platform()}
    try:
        import torch
        info["torch"] = getattr(torch, "__version__", None)
        info["torch_cuda"] = getattr(getattr(torch, "version", None), "cuda", None)
        info["cuda_available"] = torch.cuda.is_available()
    except Exception:
        info["torch"] = None
        info["torch_cuda"] = None
        info["cuda_available"] = False
    return info


def verify_checkpoint_artifact(checkpoint_path: str | Path) -> dict:
    """Return artifact verification state.

    VERIFIED: binary exists and hash matches manifest checkpoint_sha256.
    FAILED: binary exists but hash mismatches manifest.
    NOT_VERIFIABLE: binary missing (cannot verify bytes/hash) or unreadable.
    MANIFEST_ONLY: manifest exists but binary missing.
    """
    p = Path(checkpoint_path)
    mp = Path(str(p) + ".manifest.json")
    status = {
        "checkpoint_path": str(p),
        "manifest_path": str(mp),
        "binary_available": p.exists(),
        "manifest_available": mp.exists(),
        "verification_state": "NOT_VERIFIABLE",
        "verified": False,
    }
    if not mp.exists() and not p.exists():
        status["reason"] = "binary_and_manifest_missing"
        return status
    if mp.exists() and not p.exists():
        status["verification_state"] = "MANIFEST_ONLY"
        status["reason"] = "binary_missing_manifest_present"
        return status
    if p.exists() and not mp.exists():
        status["verification_state"] = "NOT_VERIFIABLE"
        status["reason"] = "manifest_missing_cannot_verify_hash"
        return status
    try:
        digest = hashlib.sha256(p.read_bytes()).hexdigest()
        manifest = json.loads(mp.read_text(encoding="utf-8"))
        expected = manifest.get("checkpoint_sha256")
        status["sha256"] = digest
        status["manifest_sha256"] = expected
        status["hash_matches_manifest"] = digest == expected
        if digest == expected:
            status["verification_state"] = "VERIFIED"
            status["verified"] = True
        else:
            status["verification_state"] = "FAILED"
            status["verified"] = False
            status["reason"] = "hash_mismatch"
    except Exception as e:
        status["verification_state"] = "NOT_VERIFIABLE"
        status["verified"] = False
        status["error"] = str(e)
    return status


# backward-compatible alias
def verify_checkpoint_artifact_available(checkpoint_path: str | Path) -> dict:
    return verify_checkpoint_artifact(checkpoint_path)


def create_evidence_record(*, config: dict, hardware: dict | None = None, hashes: dict | None = None,
                           corpus: dict | None = None, dataset: dict | None = None,
                           lineage: dict | None = None, checkpoint: dict | None = None,
                           metrics: dict | None = None, result: str = "unknown",
                           errors: list | None = None, recovery_state: dict | None = None,
                           artifacts: dict | None = None, duration_seconds: float | None = None,
                           execution_id: str | None = None, attention_backend: dict | None = None,
                           cwd=None, timestamp_utc: str | None = None) -> dict:
    if timestamp_utc is None:
        timestamp_utc = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    return {
        "schema": "axyron-gpu-prep-evidence-v2",
        "execution_id": execution_id or str(uuid.uuid4()),
        "commit": git_commit(cwd=cwd),
        "branch": git_branch(cwd=cwd),
        "timestamp_utc": timestamp_utc,
        "config": config,
        "hardware": hardware or {},
        "versions": runtime_versions(),
        "cuda_available": bool((runtime_versions() or {}).get("cuda_available", False)),
        "attention_backend": attention_backend or {},
        "hashes": hashes or {},
        "corpus": corpus or {},
        "dataset": dataset or {},
        "lineage": lineage or {},
        "checkpoint": checkpoint or {},
        "metrics": metrics or {},
        "duration_seconds": duration_seconds,
        "result": result,
        "errors": errors or [],
        "recovery_state": recovery_state or {},
        "artifacts": artifacts or {},
        "notes": "Heavy binary artifacts are referenced by path/hash; verification_state must be VERIFIED only when binary exists and hash matches.",
    }


def write_evidence_record(path: str | Path, record: dict) -> str:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2, sort_keys=True, ensure_ascii=False, default=_safe_json), encoding="utf-8")
    return str(path)


MASTER_EVIDENCE_FORMAT = "axyron-atomic-gpu-training-master-evidence-v1"


def build_master_infra_evidence(*, tests_total: int | None = None,
                               tests_passed: int | None = None,
                               test_command: str | None = None,
                               dataset_manifest: str | None = None,
                               tokenizer_path: str | None = None) -> dict:
    """Build CPU evidence for the GPU training master infrastructure.

    GPU-only claims are never populated from this host. Every category is
    explicit so a reader can distinguish implemented code from measured proof.
    """
    import torch
    from .torch_model import AtomicTorchDecoder

    presets = verify_presets()
    smoke = get_preset("smoke_test")
    torch.manual_seed(0)
    tiny = AtomicTorchDecoder(smoke.config)
    ids = torch.randint(0, smoke.config.vocab_size, (1, 16))
    cache_report = kv_cache_equivalence(tiny, ids)
    probe = probe_context_lengths(tiny, lengths=[128, 512, 1024, 2048], device="cpu",
                                  cpu_max_length=2048)
    evidence = {
        "format": MASTER_EVIDENCE_FORMAT,
        "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "classification_legend": {
            "IMPLEMENTADO": "code exists and is covered by the test suite",
            "PROBADO_EN_CPU": "executed successfully on this CPU host",
            "PROBADO_EN_GPU": "executed successfully on physical GPU hardware",
            "NO_VERIFICABLE": "cannot be proven from this environment",
            "PENDIENTE": "not yet implemented or not yet executed",
        },
        "code": {
            "git_head": git_commit(),
            "branch": git_branch(),
            "worktree_dirty": bool(git_commit()),  # refined below
        },
        "hardware": detect_hardware(),
        "software": runtime_versions(),
        "tests": {
            "command": test_command,
            "total": tests_total,
            "passed": tests_passed,
            "status": ("PASS" if tests_total is not None and tests_total == tests_passed else
                       ("NOT_RECORDED" if tests_total is None else "FAIL")),
        },
        "scaling": {
            "presets": presets,
            "order": list(SCALE_ORDER),
            "smoke_realized_parameters": smoke.realized_parameters,
            "two_hundred_fifty_b_locked": get_preset("250B").locked,
        },
        "long_context": {
            "progressive_lengths": progressive_lengths(),
            "kv_cache_equivalence": cache_report,
            "cpu_probe": probe,
            "target_context": 125_000,
        },
        "distributed": {
            "environment": environment_summary(),
            "default_config": DistributedConfig().to_dict(),
        },
        "data_pipeline": pipeline_summary(),
        "providers": {
            "catalog": provider_catalog(),
            "requirement_7b": hardware_requirement("7B").to_dict(),
            "requirement_250b": hardware_requirement("250B").to_dict(),
        },
        "preflight": {
            "smoke_without_artifacts": run_preflight(
                build_profile("smoke_test"), manifest_path=dataset_manifest,
                tokenizer_path=tokenizer_path,
            ),
            "smoke_250b_locked": run_preflight(build_profile("250B")),
        },
        "status": {
            "IMPLEMENTED": [
                "architecture presets smoke_test..250B with exact parameter counts",
                "RoPE linear/NTK/dynamic scaling, RMSNorm, SwiGLU, GQA, KV cache",
                "DDP and FSDP wrapping, full state/optimizer gathering, rank partitioning",
                "tensor-parallel model/runtime integration (attention/MLP/grad-norm), TP-only and DP+TP DCP paths",
                "pipeline-parallel manual GPipe stage runtime for PP-only with DCP save/resume guards (CPU/Gloo path)",
                "optional DeepSpeed ZeRO runtime path gated on deepspeed availability (no implicit fallback)",
                "data quality filtering, exact/near dedup, packing, streaming dataset, append-only registry",
                "long-context probe harness and KV-cache equivalence test",
                "provider-agnostic launch profiles, pre-flight gates, Dockerfile and pinned requirements",
                "health monitoring, OOM/wall-clock recovery checkpoints, cost estimate passthrough",
            ],
            "TESTED_CPU_GLOO": [
                "tensor-parallel correctness/runtime and DCP save/resume/topology guards on CPU/Gloo (test_tensor_parallel_runtime)",
                "pipeline-parallel PP-only manual GPipe train/eval/DCP save+resume on CPU/Gloo (test_pipeline_parallel_runtime)",
                "distributed DCP/streaming/recovery consistency suites on CPU/Gloo where applicable",
            ],
            "TESTED_CUDA_NCCL": [],
            "NOT_VERIFIED": [
                "real CUDA kernels, measured VRAM peaks and throughput",
                "NCCL multi-GPU and multi-node DDP/FSDP/TP/PP execution, sync, recovery, performance and memory",
                "ZeRO runtime execution with installed DeepSpeed on CUDA/NCCL hardware",
                "multi-node shared filesystem/checkpoint behavior and production-scale recovery",
                "125K-context execution, retrieval and coherence quality at scale",
                "250B training feasibility, cost and duration",
                "production tokenizer at 65,536 vocabulary (no authorized corpus available)",
                "Docker image build and execution",
            ],
            "NOT_IMPLEMENTED": [],
            "UNSUPPORTED": [
                "FSDP + tensor parallel composition (fail-closed)",
                "pipeline parallel composed with tensor/data parallel or fsdp/zero strategies (fail-closed, except supported PP-only path)",
                "ZeRO composed with tensor/pipeline parallel in this trainer (fail-closed)",
                "PP training without DCP checkpoint backend (fail-closed)",
            ],
            "PENDIENTE": [
                "authorized production corpus and tokenizer",
                "physical GPU provisioning and full training",
                "independent evaluation and release authorization",
                "250B unlock evidence",
            ],
        },
    }
    try:
        status_output = subprocess.check_output(
            ["git", "status", "--porcelain"], text=True, stderr=subprocess.DEVNULL
        )
    except Exception:
        status_output = ""
    evidence["code"]["worktree_dirty"] = bool(status_output.strip())
    evidence["code"]["worktree_status_digest"] = sha256_text(status_output)
    evidence["evidence_sha256"] = sha256_text(stable_json(evidence))
    return evidence


def write_master_infra_evidence(path: str | Path, evidence: dict) -> str:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(evidence, indent=2, sort_keys=True, ensure_ascii=False).encode("utf-8")
    path.write_bytes(payload)
    return hashlib.sha256(payload).hexdigest()


def master_infra_main(argv=None):
    import argparse
    parser = argparse.ArgumentParser(prog="atomic-native-master-evidence")
    parser.add_argument("--out", default="evidence/gpu-training-prep/master-infra-cpu/evidence.json")
    parser.add_argument("--tests-total", type=int)
    parser.add_argument("--tests-passed", type=int)
    parser.add_argument("--test-command")
    parser.add_argument("--dataset-manifest")
    parser.add_argument("--tokenizer")
    args = parser.parse_args(argv)
    evidence = build_master_infra_evidence(
        tests_total=args.tests_total, tests_passed=args.tests_passed,
        test_command=args.test_command, dataset_manifest=args.dataset_manifest,
        tokenizer_path=args.tokenizer,
    )
    digest = write_master_infra_evidence(args.out, evidence)
    print(json.dumps({
        "out": args.out,
        "file_sha256": digest,
        "evidence_sha256": evidence["evidence_sha256"],
        "git_head": evidence["code"]["git_head"],
    }, indent=2))
    return evidence


if __name__ == "__main__":
    master_infra_main()
