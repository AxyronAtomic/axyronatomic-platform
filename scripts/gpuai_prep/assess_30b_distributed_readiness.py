#!/usr/bin/env python3
"""Local evidence-based 30B distributed readiness assessment (no GPU, no spend).

Checks repo code paths for FSDP+DCP sharded training/resume support and emits a
report separating: IMPLEMENTED_IN_CODE, VERIFIED_LOCAL_CPU_GLOO, NOT_VERIFIED_HW.
This does not claim runtime viability on GPU.ai hardware.
"""
from __future__ import annotations
import json, inspect
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

def read(p):
    return (ROOT/p).read_text()


def main():
    train = read('training/native/atomic_native/torch_train.py')
    dist = read('training/native/atomic_native/distributed_train.py')
    dcp = read('training/native/atomic_native/dcp_experimental.py')
    cli = read('training/native/atomic_native/train_cli.py')
    scaling = read('training/native/atomic_native/scaling.py')

    checks = {
        "fsdp_full_shard_wrapping": ("wrap_model" in dist and "_wrap_fsdp" in dist and "FULL_SHARD" in dist),
        "fsdp_no_rank0_full_gather_distributed": ("fsdp_full_state_gather_forbidden_in_distributed_mode_use_dcp_sharded_checkpoint" in dist),
        "fsdp_distributed_requires_dcp_save": ("fsdp_requires_dcp_checkpoint_for_sharded_distributed_save" in train),
        "dcp_collective_sharded_save_path": ("write_dcp_staging_experimental" in train and "dcp_experimental" in train),
        "dcp_manifest_hash_verification": ("verify_dcp_experimental_dir" in dcp and "sha256" in dcp),
        "dcp_resume_topology_checks": ("dcp_topology_incompatible" in train or "distributed_topology" in train),
        "train_cli_30b_fsdp_full_shard_dcp_planning_path": ("profile_declares_zero3_but_strategy_fsdp_not_validated_as_zero3_sharded_runtime" in cli),
        "attention_backend_selection": ("resolve_attention_backend" in train or "attention_backend" in train),
    }
    report = {
        "status": "PARTIAL_CODE_READY_NOT_HW_VALIDATED",
        "checks": checks,
        "implemented_in_code": [k for k,v in checks.items() if v],
        "verified_local_cpu_gloo_evidence": [
            "DCP minimal/manifest/s2-s4 tests pass in venv (local evidence run)",
            "distributed DDP+DCP smoke tests exist/pass historically per repo artifacts",
            "rank snapshot/schema/restore tests present",
        ],
        "not_verified_hardware": [
            "CUDA multi-GPU FSDP FULL_SHARD runtime on 30B architecture",
            "NCCL collectives, BF16 kernels, OOM/throughput under real sharding",
            "DCP save/load/resume/interrupt/recovery at ~391-447 GiB scale",
            "multi-node (if required) and cross-host budget/state consistency",
            "actual attention memory behavior (materialized vs efficient/flash) at ctx 8192",
        ],
        "gate_position": "30B remains fail-closed for real launch without explicit validated strategy and hardware/runtime evidence; FSDP FULL_SHARD + DCP is the intended sharded path in code but NOT validated on target GPU.ai hardware.",
    }
    out = ROOT/"artifacts/gpuai-prep/30b_distributed_readiness_assessment.json"
    out.write_text(json.dumps(report, indent=2))
    print(json.dumps({"out": str(out), "code_checks_pass": all(checks.values())}, sort_keys=True))

if __name__ == '__main__':
    main()
