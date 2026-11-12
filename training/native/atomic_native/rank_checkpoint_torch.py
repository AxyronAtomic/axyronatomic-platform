"""Framework adapter for rank-local RNG and sampler checkpoint state.

This module captures one process only. It does not perform collectives, write
checkpoint files, or enable distributed resume. The caller must gather all
rank snapshots and validate the complete bundle before publishing it.
"""
from __future__ import annotations

import copy
import math
from collections.abc import Mapping
from typing import Any

from .rank_checkpoint import select_rank_snapshot


def _plain(value: Any) -> Any:
    """Convert nested tuples/lists and scalar values into JSON-safe objects."""
    if isinstance(value, tuple):
        return [_plain(item) for item in value]
    if isinstance(value, list):
        return [_plain(item) for item in value]
    if value is None or isinstance(value, (str, bool, int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            raise ValueError("rank_snapshot_non_finite_state")
        return value
    raise ValueError("rank_snapshot_unsupported_state_value")


def _byte_list(value: Any) -> list[int]:
    cpu_value = value.detach().cpu() if hasattr(value, "detach") else value
    if hasattr(cpu_value, "tolist"):
        cpu_value = cpu_value.tolist()
    if not isinstance(cpu_value, (list, tuple)) or not cpu_value:
        raise ValueError("rank_snapshot_invalid_tensor_state")
    result = []
    for item in cpu_value:
        if isinstance(item, bool) or not isinstance(item, int) or not 0 <= item <= 255:
            raise ValueError("rank_snapshot_invalid_tensor_state")
        result.append(item)
    return result


def _numpy_state(np_module: Any) -> dict[str, Any]:
    algorithm, keys, position, has_gauss, cached_gaussian = np_module.random.get_state()
    raw_keys = keys.tolist() if hasattr(keys, "tolist") else list(keys)
    try:
        key_values = [int(value) for value in raw_keys]
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("rank_snapshot_numpy_rng_invalid") from error
    if not key_values or any(value < 0 for value in key_values):
        raise ValueError("rank_snapshot_numpy_rng_invalid")
    return {
        "algorithm": str(algorithm),
        "keys": key_values,
        "position": int(position),
        "has_gauss": int(has_gauss),
        "cached_gaussian": float(cached_gaussian),
    }


def normalize_rank_stream_cursor(cursor: Mapping[str, Any]) -> dict[str, Any]:
    """Normalize the training dataset checkpoint into the versioned rank schema."""
    if not isinstance(cursor, Mapping):
        raise ValueError("rank_snapshot_stream_cursor_invalid")
    source = cursor.get("source_fingerprint")
    plan = cursor.get("stream_plan_hash", cursor.get("stream_plan_sha256"))
    tokenizer = cursor.get("tokenizer_hash")
    sequence_length = cursor.get("sequence_length")
    windows_consumed = cursor.get("windows_consumed")
    for name, value in (("source_fingerprint", source), ("stream_plan_hash", plan), ("tokenizer_hash", tokenizer)):
        if not isinstance(value, str) or len(value) != 64 or any(ch not in "0123456789abcdef" for ch in value):
            raise ValueError(f"rank_snapshot_stream_invalid:{name}")
    if isinstance(sequence_length, bool) or not isinstance(sequence_length, int) or sequence_length < 1:
        raise ValueError("rank_snapshot_stream_invalid:sequence_length")
    if isinstance(windows_consumed, bool) or not isinstance(windows_consumed, int) or windows_consumed < 0:
        raise ValueError("rank_snapshot_stream_invalid:windows_consumed")
    return {
        "source_fingerprint": source,
        "stream_plan_hash": plan,
        "tokenizer_hash": tokenizer,
        "sequence_length": sequence_length,
        "windows_consumed": windows_consumed,
    }


def capture_rank_local_snapshot(
    *,
    step: int,
    rank: int,
    world_size: int,
    backend: str,
    strategy: str,
    topology_fingerprint: str,
    data_generator: Any,
    stream_cursor: Mapping[str, Any] | None = None,
    torch_module: Any = None,
    numpy_module: Any = None,
    random_module: Any = None,
) -> dict[str, Any]:
    """Capture this process' state as a JSON-safe rank snapshot.

    Framework modules are injectable to permit deterministic adapter tests.
    Production callers normally leave them unset and use the real libraries.
    """
    if isinstance(step, bool) or not isinstance(step, int) or step < 0:
        raise ValueError("rank_snapshot_invalid_step")
    if isinstance(rank, bool) or not isinstance(rank, int) or rank < 0:
        raise ValueError("rank_snapshot_invalid_rank")
    if isinstance(world_size, bool) or not isinstance(world_size, int) or world_size < 1 or rank >= world_size:
        raise ValueError("rank_snapshot_invalid_world_size")
    if not all(isinstance(v, str) and v for v in (backend, strategy)):
        raise ValueError("rank_snapshot_invalid_topology")
    if not isinstance(topology_fingerprint, str) or len(topology_fingerprint) != 64:
        raise ValueError("rank_snapshot_invalid_topology_fingerprint")

    if torch_module is None:
        import torch as torch_module
    if numpy_module is None:
        import numpy as numpy_module
    if random_module is None:
        import random as random_module

    python_state = _plain(random_module.getstate())
    numpy_state = _numpy_state(numpy_module)
    torch_cpu_state = _byte_list(torch_module.random.get_rng_state())
    cuda_states = []
    cuda = torch_module.cuda
    if cuda.is_available():
        for index, state in enumerate(cuda.get_rng_state_all()):
            cuda_states.append({
                "device": f"cuda:{index}:{cuda.get_device_name(index)}",
                "state": _byte_list(state),
            })

    generator_state = _byte_list(data_generator.get_state())
    snapshot = {
        "format": "atomic-rank-snapshot-v1",
        "step": step,
        "rank": rank,
        "world_size": world_size,
        "backend": backend,
        "strategy": strategy,
        "topology_fingerprint": topology_fingerprint,
        "rng": {
            "python_state": python_state,
            "torch_cpu_state": torch_cpu_state,
            "numpy_state": numpy_state,
            "cuda_states": cuda_states,
        },
        "data_generator_state": generator_state,
        "stream_cursor": normalize_rank_stream_cursor(stream_cursor) if stream_cursor is not None else None,
    }
    return snapshot



def prepare_rank_local_restore(
    bundle: Mapping[str, Any],
    *,
    rank: int,
    world_size: int,
    backend: str,
    strategy: str,
    topology_fingerprint: str,
    step: int,
    expected_stream_cursor: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate a rank snapshot and its stream identity before any state mutation.

    Returns a detached snapshot for a later restore phase. This helper does not
    mutate model, optimizer, scheduler, RNG, generator, or dataset iterator state.
    """
    snapshot = select_rank_snapshot(
        bundle,
        rank=rank,
        world_size=world_size,
        backend=backend,
        strategy=strategy,
        topology_fingerprint=topology_fingerprint,
        step=step,
    )
    cursor = snapshot.get("stream_cursor")
    if expected_stream_cursor is None:
        if cursor is not None:
            raise ValueError("rank_snapshot_unexpected_stream_cursor")
    else:
        if not isinstance(cursor, Mapping):
            raise ValueError("rank_snapshot_stream_cursor_missing")
        expected = normalize_rank_stream_cursor(expected_stream_cursor)
        actual = normalize_rank_stream_cursor(cursor)
        for key in ("source_fingerprint", "stream_plan_hash", "tokenizer_hash", "sequence_length"):
            if actual[key] != expected[key]:
                raise ValueError(f"rank_snapshot_stream_identity_mismatch:{key}")
        if actual["windows_consumed"] != expected["windows_consumed"]:
            raise ValueError("rank_snapshot_stream_cursor_mismatch")
    # Validate the complete rank-local payload shape before exposing it to
    # any caller that may mutate model/optimizer/scheduler or process state.
    rng = snapshot.get("rng")
    if not isinstance(rng, Mapping):
        raise ValueError("rank_snapshot_rng_missing")
    python_state = rng.get("python_state")
    if (
        not isinstance(python_state, list) or len(python_state) != 3
        or isinstance(python_state[0], bool) or not isinstance(python_state[0], int)
        or not isinstance(python_state[1], list) or not python_state[1]
        or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in python_state[1])
        or (python_state[2] is not None and (
            isinstance(python_state[2], bool)
            or not isinstance(python_state[2], (int, float))
            or not math.isfinite(python_state[2])
        ))
    ):
        raise ValueError("rank_snapshot_python_rng_invalid")
    numpy_state = rng.get("numpy_state")
    if not isinstance(numpy_state, Mapping):
        raise ValueError("rank_snapshot_numpy_rng_missing")
    keys = numpy_state.get("keys")
    if (
        not isinstance(numpy_state.get("algorithm"), str) or not numpy_state["algorithm"]
        or not isinstance(keys, list) or not keys
        or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > 0xFFFFFFFF for v in keys)
        or isinstance(numpy_state.get("position"), bool)
        or not isinstance(numpy_state.get("position"), int) or numpy_state["position"] < 0
        or isinstance(numpy_state.get("has_gauss"), bool)
        or numpy_state.get("has_gauss") not in (0, 1)
        or isinstance(numpy_state.get("cached_gaussian"), bool)
        or not isinstance(numpy_state.get("cached_gaussian"), (int, float))
        or not math.isfinite(numpy_state["cached_gaussian"])
    ):
        raise ValueError("rank_snapshot_numpy_rng_invalid")
    def valid_bytes(value):
        return (
            isinstance(value, list) and bool(value)
            and all(isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 255 for v in value)
        )
    if not valid_bytes(rng.get("torch_cpu_state")):
        raise ValueError("rank_snapshot_torch_cpu_rng_missing")
    if not valid_bytes(snapshot.get("data_generator_state")):
        raise ValueError("rank_snapshot_data_generator_missing")
    cuda_states = rng.get("cuda_states")
    if not isinstance(cuda_states, list):
        raise ValueError("rank_snapshot_cuda_rng_invalid")
    seen_devices = set()
    for item in cuda_states:
        if (
            not isinstance(item, Mapping)
            or not isinstance(item.get("device"), str) or not item["device"]
            or item["device"] in seen_devices
            or not valid_bytes(item.get("state"))
        ):
            raise ValueError("rank_snapshot_cuda_rng_invalid")
        seen_devices.add(item["device"])
    # The validated snapshot crosses the preflight/restore boundary. A shallow
    # copy would leave nested RNG arrays and stream metadata aliased to the
    # untrusted checkpoint payload, allowing post-validation mutation.
    return copy.deepcopy(dict(snapshot))

def _tuplify(value: Any) -> Any:
    if isinstance(value, list):
        return tuple(_tuplify(item) for item in value)
    return value


def restore_rank_local_rng(
    snapshot: Mapping[str, Any],
    *,
    data_generator: Any,
    torch_module: Any = None,
    numpy_module: Any = None,
    random_module: Any = None,
) -> None:
    """Restore local RNG only after validating every required component.

    This function intentionally does not restore model/optimizer/scheduler or
    the dataset iterator. Caller must validate the complete rank bundle,
    topology, stream cursor and checkpoint manifest before invoking it.
    """
    if not isinstance(snapshot, Mapping) or snapshot.get("format") != "atomic-rank-snapshot-v1":
        raise ValueError("rank_snapshot_unknown_format")
    rng = snapshot.get("rng")
    if not isinstance(rng, Mapping):
        raise ValueError("rank_snapshot_rng_missing")
    python_state = rng.get("python_state")
    if (
        not isinstance(python_state, list)
        or len(python_state) != 3
        or isinstance(python_state[0], bool)
        or not isinstance(python_state[0], int)
        or not isinstance(python_state[1], list)
        or not python_state[1]
        or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in python_state[1])
        or (python_state[2] is not None and (
            isinstance(python_state[2], bool)
            or not isinstance(python_state[2], (int, float))
            or not math.isfinite(python_state[2])
        ))
    ):
        raise ValueError("rank_snapshot_python_rng_invalid")
    if not isinstance(rng.get("numpy_state"), Mapping):
        raise ValueError("rank_snapshot_numpy_rng_missing")
    numpy_state = rng["numpy_state"]
    if (
        not isinstance(numpy_state.get("algorithm"), str)
        or not numpy_state["algorithm"]
        or not isinstance(numpy_state.get("keys"), list)
        or not numpy_state["keys"]
        or any(
            isinstance(v, bool) or not isinstance(v, int) or v < 0 or v > 0xFFFFFFFF
            for v in numpy_state["keys"]
        )
        or isinstance(numpy_state.get("position"), bool)
        or not isinstance(numpy_state.get("position"), int)
        or numpy_state["position"] < 0
        or isinstance(numpy_state.get("has_gauss"), bool)
        or not isinstance(numpy_state.get("has_gauss"), int)
        or numpy_state["has_gauss"] not in (0, 1)
        or isinstance(numpy_state.get("cached_gaussian"), bool)
        or not isinstance(numpy_state.get("cached_gaussian"), (int, float))
        or not math.isfinite(numpy_state["cached_gaussian"])
    ):
        raise ValueError("rank_snapshot_numpy_rng_invalid")
    torch_cpu_state = rng.get("torch_cpu_state")
    generator_state = snapshot.get("data_generator_state")
    cuda_states = rng.get("cuda_states", [])
    def valid_bytes(value):
        return (
            isinstance(value, list)
            and bool(value)
            and all(isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 255 for v in value)
        )
    if not valid_bytes(torch_cpu_state):
        raise ValueError("rank_snapshot_torch_cpu_rng_missing")
    if not valid_bytes(generator_state):
        raise ValueError("rank_snapshot_data_generator_missing")
    if not isinstance(cuda_states, list):
        raise ValueError("rank_snapshot_cuda_rng_invalid")

    if torch_module is None:
        import torch as torch_module
    if numpy_module is None:
        import numpy as numpy_module
    if random_module is None:
        import random as random_module

    # Validate device mapping and construct every restore value before mutating
    # any RNG, so a topology mismatch cannot leave partially restored state.
    cuda_values = []
    if cuda_states:
        cuda = torch_module.cuda
        if not cuda.is_available() or len(cuda_states) != cuda.device_count():
            raise ValueError("rank_snapshot_cuda_topology_mismatch")
        for index, item in enumerate(cuda_states):
            if not isinstance(item, Mapping):
                raise ValueError("rank_snapshot_cuda_rng_invalid")
            expected = f"cuda:{index}:{cuda.get_device_name(index)}"
            if item.get("device") != expected:
                raise ValueError("rank_snapshot_cuda_topology_mismatch")
            state = item.get("state")
            if not valid_bytes(state):
                raise ValueError("rank_snapshot_cuda_rng_missing")
            cuda_values.append(torch_module.tensor(state, dtype=torch_module.uint8, device="cpu"))

    cpu_value = torch_module.tensor(torch_cpu_state, dtype=torch_module.uint8, device="cpu")
    generator_value = torch_module.tensor(generator_state, dtype=torch_module.uint8, device="cpu")
    numpy_keys = numpy_module.asarray(numpy_state["keys"], dtype=numpy_module.uint32)
    numpy_value = (
        numpy_state["algorithm"],
        numpy_keys,
        int(numpy_state["position"]),
        int(numpy_state["has_gauss"]),
        float(numpy_state["cached_gaussian"]),
    )
    python_value = _tuplify(python_state)

    # All payload and topology checks above have completed. Apply local states.
    random_module.setstate(python_value)
    numpy_module.random.set_state(numpy_value)
    torch_module.random.set_rng_state(cpu_value)
    if cuda_values:
        torch_module.cuda.set_rng_state_all(cuda_values)
    data_generator.set_state(generator_value)
