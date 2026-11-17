#!/usr/bin/env python3
"""30B checkpoint persistence/recovery planning (local, no spend, no external storage).

Computes sizes and feasible retention/transfer strategies given constraints:
- resume checkpoint ~391 GiB (W+O), full state ~447 GiB/generation, DCP overhead possible
- local host free disk ~143 GB (evidence 2026-11-17), no S3/R2/volume purchase authorized
- Instances: no snapshot/stop-start/volume; data lost on termination

Outputs evidence-based mitigation options (weights-only, streamed chunk sync, retention)
without claiming durability where impossible.
"""
from __future__ import annotations
import json
from pathlib import Path

GiB = 1024**3
PARAMS = 29998454784

def main():
    sizes = {
        "weights_bf16_gib": PARAMS*2/GiB,
        "gradients_bf16_gib": PARAMS*2/GiB,
        "optimizer_fp32_master_m_v_gib": PARAMS*12/GiB,
        "resume_weights_plus_optimizer_gib": PARAMS*14/GiB,
        "full_training_state_static_gib": PARAMS*16/GiB,
        "weights_only_bf16_gib": PARAMS*2/GiB,
    }
    local = {"host_free_gib_evidence": 143.0, "can_store_full_resume_ckpt": False, "can_store_weights_only": True}
    strategies = [
        {
            "id": "weights_only_local_stream",
            "durable_resume": False,
            "feasible_without_extra_storage": "PARTIAL",
            "description": "Export/save weights-only shards (~56 GiB) and stream to local host before termination; resume requires reinitializing optimizer/scheduler state (not a true training resume).",
            "requires": ["chunked/verified transfer (rsync/scp multipart by files)", "time before termination", "egress allowed"],
            "risks": ["optimizer state lost", "interruption during transfer loses tail", "egress cost/latency unknown"],
        },
        {
            "id": "full_dcp_resume_local",
            "durable_resume": True,
            "feasible_without_extra_storage": False,
            "description": "Persist full DCP generation (>=~391-447+ GiB). Not feasible on 143 GB local host without external durable storage.",
            "requires": ["durable storage >= ~600 GiB with margin per retained generation"],
            "risks": ["impossible under stated constraints"],
        },
        {
            "id": "aggressive_retention_on_instance_disk",
            "durable_resume": "ONLY_WHILE_INSTANCE_ALIVE",
            "feasible_without_extra_storage": "CONDITIONAL",
            "description": "Keep latest complete verified DCP generation (+optional previous) on instance disk sized accordingly; enables in-session recovery but not survival across termination/disappearance.",
            "requires": ["instance disk >= checkpoint footprint + workspace", "disk billable", "no termination/failure"],
            "risks": ["total loss on terminate/reclaim/OOM-kill", "disk cost", "no post-mortem recovery"],
        },
        {
            "id": "sharded_incremental_sync_attempt",
            "durable_resume": "UNLIKELY",
            "feasible_without_extra_storage": False,
            "description": "Continuously sync DCP files incrementally; total volume still exceeds local capacity and cannot be fully retained without external storage.",
            "requires": ["external storage or much larger local disk"],
            "risks": ["incomplete set not resumable", "hash/topology mismatch"],
        },
    ]
    report = {
        "sizes_gib": {k: round(v,3) for k,v in sizes.items()},
        "local_constraint": local,
        "conclusion": "Full resumable 30B checkpoint (~391 GiB+) cannot be durably persisted under current constraints (no extra storage, 143 GB local, no instance snapshot/volume). Only non-resumable weights-only export fits locally; in-session recovery requires large billable instance disk and does not survive termination.",
        "strategies": strategies,
        "implementation_notes": [
            "DCP sharded checkpoints (dcp_experimental) avoid rank0 gather and produce per-shard files with manifests/hashes; this is the correct format for any transfer/retention.",
            "PersistentStorage supports verified local mirror and S3; S3-compatible durable backend would solve persistence but requires credentials/endpoint/cost and is NOT authorized/contracted here.",
            "Training must remain NO-GO for real run until a durable recovery target for required resume state is proven and authorized.",
        ],
    }
    out = Path(__file__).resolve().parents[2]/"artifacts/gpuai-prep/30b_checkpoint_persistence_plan.json"
    out.write_text(json.dumps(report, indent=2))
    print(json.dumps({"out": str(out), "resume_gib": round(sizes["resume_weights_plus_optimizer_gib"],3)}, sort_keys=True))

if __name__ == '__main__':
    main()
