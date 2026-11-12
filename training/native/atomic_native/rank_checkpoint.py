"""Versioned, framework-neutral validation for distributed rank checkpoints.

This module intentionally does not capture RNG state or perform collectives. It
validates already-captured, JSON-safe snapshots before a checkpoint can be
published or any training state can be restored.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

RANK_SNAPSHOT_FORMAT = "atomic-rank-snapshot-v1"
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


def _require(condition: bool, code: str) -> None:
    if not condition:
        raise ValueError(code)


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _sha256(value: object) -> bool:
    return isinstance(value, str) and _SHA256_RE.fullmatch(value) is not None


def _integer_bytes(value: object, code: str) -> None:
    _require(
        isinstance(value, Sequence)
        and not isinstance(value, (str, bytes, bytearray))
        and len(value) > 0
        and all(_is_int(item) and 0 <= item <= 255 for item in value),
        code,
    )


def validate_rank_snapshot_bundle(bundle: object) -> dict:
    """Validate a complete rank-indexed checkpoint bundle and return it.

    The function is pure: it does not mutate the bundle, import PyTorch, read
    files, initialize devices, or perform distributed communication.
    """
    _require(isinstance(bundle, Mapping), "rank_bundle_invalid")
    _require(bundle.get("format") == RANK_SNAPSHOT_FORMAT, "rank_bundle_unknown_format")
    _require(_is_int(bundle.get("step")) and bundle["step"] >= 0, "rank_bundle_invalid_step")
    world_size = bundle.get("world_size")
    _require(_is_int(world_size) and world_size > 0, "rank_bundle_invalid_world_size")
    _require(isinstance(bundle.get("backend"), str) and bool(bundle["backend"]), "rank_bundle_invalid_backend")
    _require(isinstance(bundle.get("strategy"), str) and bool(bundle["strategy"]), "rank_bundle_invalid_strategy")
    _require(_sha256(bundle.get("topology_fingerprint")), "rank_bundle_invalid_topology_fingerprint")
    _require(bundle.get("complete") is True, "rank_bundle_incomplete_marker")
    _require(_is_int(bundle.get("capture_protocol_version")) and bundle["capture_protocol_version"] == 1,
             "rank_bundle_invalid_capture_protocol")
    snapshots = bundle.get("snapshots")
    _require(
        isinstance(snapshots, Sequence)
        and not isinstance(snapshots, (str, bytes, bytearray))
        and len(snapshots) == world_size,
        "rank_bundle_incomplete_coverage",
    )

    seen: set[int] = set()
    shared = ("step", "world_size", "backend", "strategy", "topology_fingerprint")
    common_stream: tuple[str, str, str, int] | None = None
    stream_presence: set[bool] = set()
    for snapshot in snapshots:
        _require(isinstance(snapshot, Mapping), "rank_snapshot_invalid")
        _require(snapshot.get("format") == RANK_SNAPSHOT_FORMAT, "rank_snapshot_unknown_format")
        rank = snapshot.get("rank")
        _require(_is_int(rank) and 0 <= rank < world_size, "rank_snapshot_invalid_rank")
        _require(rank not in seen, "rank_bundle_duplicate_rank")
        seen.add(rank)
        for field in shared:
            _require(snapshot.get(field) == bundle.get(field), f"rank_snapshot_mismatch:{field}")

        rng = snapshot.get("rng")
        _require(isinstance(rng, Mapping), "rank_snapshot_rng_missing")
        python_state = rng.get("python_state")
        _require(
            isinstance(python_state, list)
            and len(python_state) == 3
            and _is_int(python_state[0])
            and isinstance(python_state[1], list)
            and len(python_state[1]) > 0
            and all(_is_int(v) and v >= 0 for v in python_state[1])
            and (python_state[2] is None or isinstance(python_state[2], (int, float))),
            "rank_snapshot_python_rng_invalid",
        )
        _integer_bytes(rng.get("torch_cpu_state"), "rank_snapshot_torch_cpu_rng_missing")
        numpy_state = rng.get("numpy_state")
        _require(isinstance(numpy_state, Mapping), "rank_snapshot_numpy_rng_missing")
        _require(isinstance(numpy_state.get("algorithm"), str) and bool(numpy_state["algorithm"]),
                 "rank_snapshot_numpy_rng_invalid")
        _require(isinstance(numpy_state.get("keys"), list) and len(numpy_state["keys"]) > 0
                 and all(_is_int(v) and v >= 0 for v in numpy_state["keys"]),
                 "rank_snapshot_numpy_rng_invalid")
        cuda_states = rng.get("cuda_states", [])
        _require(isinstance(cuda_states, list), "rank_snapshot_cuda_rng_invalid")
        cuda_devices: set[str] = set()
        for cuda in cuda_states:
            _require(isinstance(cuda, Mapping), "rank_snapshot_cuda_rng_invalid")
            device = cuda.get("device")
            _require(isinstance(device, str) and bool(device) and device not in cuda_devices,
                     "rank_snapshot_cuda_device_invalid")
            cuda_devices.add(device)
            state = cuda.get("state")
            _require(state is not None, "rank_snapshot_cuda_rng_missing")
            _integer_bytes(state, "rank_snapshot_cuda_rng_invalid")

        _integer_bytes(snapshot.get("data_generator_state"), "rank_snapshot_data_generator_missing")
        cursor = snapshot.get("stream_cursor")
        stream_presence.add(cursor is not None)
        if cursor is not None:
            _require(isinstance(cursor, Mapping), "rank_snapshot_stream_cursor_invalid")
            for field in ("source_fingerprint", "stream_plan_hash", "tokenizer_hash"):
                _require(_sha256(cursor.get(field)), f"rank_snapshot_stream_invalid:{field}")
            _require(_is_int(cursor.get("sequence_length")) and cursor["sequence_length"] > 0,
                     "rank_snapshot_stream_invalid:sequence_length")
            _require(_is_int(cursor.get("windows_consumed")) and cursor["windows_consumed"] >= 0,
                     "rank_snapshot_stream_invalid:windows_consumed")
            stream_identity = (cursor["source_fingerprint"], cursor["stream_plan_hash"], cursor["tokenizer_hash"], cursor["sequence_length"])
            if common_stream is None:
                common_stream = stream_identity
            else:
                _require(stream_identity == common_stream, "rank_bundle_stream_identity_mismatch")

    _require(seen == set(range(world_size)), "rank_bundle_incomplete_coverage")
    _require(len(stream_presence) <= 1, "rank_bundle_stream_cursor_coverage_mismatch")
    return dict(bundle)


def select_rank_snapshot(
    bundle: object,
    *,
    rank: int,
    world_size: int,
    backend: str,
    strategy: str,
    topology_fingerprint: str,
    step: int,
) -> dict:
    """Return one local rank snapshot only when runtime identity matches exactly.

    This is a pure pre-restore guard. It deliberately does not apply RNG state,
    touch a data iterator, or make distributed resume available by itself.
    """
    if not _is_int(rank) or rank < 0:
        raise ValueError("rank_bundle_runtime_invalid_rank")
    if not _is_int(world_size) or world_size < 1:
        raise ValueError("rank_bundle_runtime_invalid_world_size")
    if rank >= world_size:
        raise ValueError("rank_bundle_runtime_invalid_rank")
    if not _is_int(step) or step < 0:
        raise ValueError("rank_bundle_runtime_invalid_step")
    if not isinstance(backend, str) or not backend:
        raise ValueError("rank_bundle_runtime_invalid_backend")
    if not isinstance(strategy, str) or not strategy:
        raise ValueError("rank_bundle_runtime_invalid_strategy")
    if not _sha256(topology_fingerprint):
        raise ValueError("rank_bundle_runtime_invalid_topology_fingerprint")

    validated = validate_rank_snapshot_bundle(bundle)
    expected = {
        "world_size": world_size,
        "backend": backend,
        "strategy": strategy,
        "topology_fingerprint": topology_fingerprint,
        "step": step,
    }
    for field, value in expected.items():
        if validated.get(field) != value:
            raise ValueError(f"rank_bundle_runtime_mismatch:{field}")
    matches = [
        snapshot for snapshot in validated["snapshots"]
        if isinstance(snapshot, Mapping) and snapshot.get("rank") == rank
    ]
    if len(matches) != 1:
        raise ValueError("rank_bundle_runtime_rank_mismatch")
    return dict(matches[0])
