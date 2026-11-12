"""Collective assembly for rank-local training checkpoint snapshots.

This layer coordinates already-local captures. It does not write checkpoints,
restore state, or enable distributed resume. Every rank must call it at the
same checkpoint boundary with the same topology metadata.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any

from .rank_checkpoint import validate_rank_snapshot_bundle


def assemble_rank_snapshot_bundle(
    *,
    capture: Callable[[], Mapping[str, Any]],
    gather: Callable[[Any], list],
    step: int,
    rank: int,
    world_size: int,
    backend: str,
    strategy: str,
    topology_fingerprint: str,
) -> dict:
    """Capture locally, collectively exchange outcomes, then validate coverage.

    The first gather is deliberately a status envelope: even a rank whose
    local capture fails participates, allowing peers to fail closed rather
    than waiting forever in a later snapshot collective. The gather callback
    must be a real all-rank collective in distributed production use.
    """
    if isinstance(rank, bool) or not isinstance(rank, int) or rank < 0:
        raise ValueError("rank_checkpoint_invalid_rank")
    if isinstance(world_size, bool) or not isinstance(world_size, int) or world_size < 1 or rank >= world_size:
        raise ValueError("rank_checkpoint_invalid_world_size")

    try:
        local = dict(capture())
        envelope = {"rank": rank, "ok": True, "snapshot": local, "error": None}
    except Exception as error:
        envelope = {
            "rank": rank,
            "ok": False,
            "snapshot": None,
            "error": f"{type(error).__name__}:{error}",
        }

    gathered = gather(envelope)
    if not isinstance(gathered, list) or len(gathered) != world_size:
        raise ValueError("rank_checkpoint_collective_coverage_mismatch")
    gathered = sorted(gathered, key=lambda item: item.get("rank", -1) if isinstance(item, Mapping) else -1)
    ranks = [item.get("rank") if isinstance(item, Mapping) else None for item in gathered]
    if ranks != list(range(world_size)):
        raise ValueError("rank_checkpoint_collective_rank_mismatch")

    failures = [
        f"rank={item['rank']}:{item.get('error') or 'capture_failed'}"
        for item in gathered if item.get("ok") is not True
    ]
    if failures:
        raise ValueError("rank_checkpoint_capture_failed:" + "|".join(failures))

    snapshots = [item.get("snapshot") for item in gathered]
    bundle = {
        "format": "atomic-rank-snapshot-v1",
        "step": step,
        "world_size": world_size,
        "backend": backend,
        "strategy": strategy,
        "topology_fingerprint": topology_fingerprint,
        "capture_protocol_version": 1,
        "complete": True,
        "snapshots": snapshots,
    }
    return validate_rank_snapshot_bundle(bundle)
