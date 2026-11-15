"""Experimental DCP (PyTorch Distributed Checkpoint) writer for FSDP/DTensor workflows.

S2/S3 scaffolding: NOT wired into production training. Use only for compatibility
and staging experiments. Does not replace the monolithic checkpoint path.

Constraints (from AXYRON_FSDP_SHARDED_CHECKPOINT_DESIGN.md):
- No full-state gather as the durable path; this writer targets distributed state_dict.
- Do not call from rank0-only save flow as a drop-in replacement without S3–S6.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from typing import Any

try:
    import torch
except ImportError as exc:  # pragma: no cover
    raise ImportError("PyTorch is required") from exc

CHECKPOINT_DCP_EXPERIMENTAL_FORMAT = "axyron-dcp-experimental-staging-v1"
DCP_EXPERIMENTAL_MANIFEST = "dcp_experimental_manifest.json"


def _dcp_log_path() -> str | None:
    return os.environ.get("DCP_S6_INTERNAL_LOG", "") or None


def _dcp_mark(op: str, state: str, msg: str = "", **extra: Any) -> None:
    lp = _dcp_log_path()
    if not lp:
        return
    try:
        import torch.distributed as dist

        rank = dist.get_rank() if (dist.is_available() and dist.is_initialized()) else -1
        world = dist.get_world_size() if (dist.is_available() and dist.is_initialized()) else -1
    except Exception:
        rank, world = -1, -1
    rec = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "pid": os.getpid(),
        "rank": rank,
        "world": world,
        "op": op,
        "state": state,
        "msg": msg,
    }
    for k, v in extra.items():
        if k not in rec:
            rec[k] = v
    try:
        with open(lp, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, default=str) + "\n")
            f.flush()
            os.fsync(f.fileno())
    except Exception as e:
        print(f"[DCP_MARK_FAIL] {op} {state}: {e}", file=sys.stderr)


def _require_torch_dist():
    import torch.distributed as dist

    if not dist.is_available() or not dist.is_initialized():
        raise RuntimeError("torch_distributed_must_be_initialized_for_dcp_experiment")


def _staging_dir(root: str, generation_id: str) -> str:
    return os.path.join(os.path.abspath(root), ".dcp-staging-" + generation_id)


def _fsync_directory(directory: str) -> None:
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0)
    fd = os.open(directory, flags)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _iter_files(root: str):
    for base, _dirs, files in os.walk(root):
        for name in files:
            full = os.path.join(base, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            yield rel, full


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _atomic_replace_dir(src: str, dst: str) -> None:
    """Replace dst directory with src via a sibling temp name then os.replace."""
    parent = os.path.dirname(dst) or "."
    os.makedirs(parent, exist_ok=True)
    tmp = os.path.join(parent, ".dcp-publish-" + uuid.uuid4().hex)
    if os.path.exists(tmp):
        shutil.rmtree(tmp)
    os.replace(src, tmp)
    try:
        if os.path.lexists(dst):
            shutil.rmtree(dst)
        os.replace(tmp, dst)
        _fsync_directory(parent)
    except Exception:
        try:
            if os.path.exists(tmp):
                shutil.rmtree(tmp)
        except Exception:
            pass
        raise


def _write_manifest_and_finalize(staging: str, generation_id: str, world_size: int) -> dict[str, Any]:
    """Rank0-only: verify files, write manifest with sha256, fsync, return summary."""
    files: list[dict[str, Any]] = []
    for rel, full in sorted(_iter_files(staging)):
        if rel == DCP_EXPERIMENTAL_MANIFEST:
            continue
        st = os.lstat(full)
        if not os.path.isfile(full):
            raise RuntimeError(f"dcp_staging_unexpected_entry:{rel}")
        files.append({"path": rel, "size": int(st.st_size), "sha256": _sha256_file(full)})
    manifest = {
        "format": CHECKPOINT_DCP_EXPERIMENTAL_FORMAT,
        "generation_id": generation_id,
        "world_size": int(world_size),
        "torch_version": torch.__version__,
        "files": files,
        "publication": "staging-not-promoted",
    }
    manifest_path = os.path.join(staging, DCP_EXPERIMENTAL_MANIFEST)
    data = json.dumps(manifest, indent=2, sort_keys=True).encode("utf-8") + b"\n"
    fd, tmp = tempfile.mkstemp(prefix=".dcp-manifest-", dir=staging)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, manifest_path)
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except Exception:
            pass
    _fsync_directory(staging)
    return manifest


def verify_dcp_experimental_dir(path: str, *, expected_world_size: int | None = None) -> dict[str, Any]:
    """Validate DCP experimental directory manifest and file hashes (read-only)."""
    root = os.path.abspath(path)
    if not os.path.isdir(root):
        raise FileNotFoundError(f"dcp_dir_not_found:{root}")
    manifest_path = os.path.join(root, DCP_EXPERIMENTAL_MANIFEST)
    if not os.path.isfile(manifest_path):
        raise ValueError("dcp_manifest_missing")
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)
    if not isinstance(manifest, dict):
        raise ValueError("dcp_manifest_invalid")
    if manifest.get("format") != CHECKPOINT_DCP_EXPERIMENTAL_FORMAT:
        raise ValueError("dcp_manifest_format_mismatch")
    ws = manifest.get("world_size")
    if expected_world_size is not None:
        if not isinstance(ws, int) or ws != int(expected_world_size):
            raise ValueError("dcp_manifest_world_size_mismatch")
    files = manifest.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("dcp_manifest_files_invalid")
    seen = set()
    for entry in files:
        if not isinstance(entry, dict):
            raise ValueError("dcp_manifest_file_entry_invalid")
        rel = entry.get("path")
        if not isinstance(rel, str) or not rel or rel.startswith("/") or ".." in rel.replace("\\", "/").split("/"):
            raise ValueError("dcp_manifest_unsafe_path")
        if rel in seen:
            raise ValueError("dcp_manifest_duplicate_path")
        seen.add(rel)
        full = os.path.join(root, rel.replace("/", os.sep))
        if not os.path.isfile(full):
            raise ValueError(f"dcp_manifest_file_missing:{rel}")
        size = entry.get("size")
        if not isinstance(size, int) or size < 0:
            raise ValueError("dcp_manifest_size_invalid")
        if os.path.getsize(full) != size:
            raise ValueError(f"dcp_manifest_size_mismatch:{rel}")
        sha = entry.get("sha256")
        if not isinstance(sha, str) or len(sha) != 64:
            raise ValueError("dcp_manifest_sha_invalid")
        if _sha256_file(full) != sha:
            raise ValueError(f"dcp_manifest_sha_mismatch:{rel}")
    return manifest


def load_dcp_experimental_dir(
    *,
    path: str,
    state_dict_template: dict[str, Any],
    expected_world_size: int | None = None,
) -> dict[str, Any]:
    """Verify manifest then load DCP state into ``state_dict_template`` (collective).

    Caller must pass the same object structure used conceptually for save (e.g. {"model": model}).
    All ranks must call with the same ``path``.
    """
    t0 = time.perf_counter()
    _dcp_mark("DCP_LOAD_FUNCTION_ENTER", "START", path=path)
    _require_torch_dist()
    import torch.distributed as dist
    import torch.distributed.checkpoint as dcp

    _dcp_mark("DCP_LOAD_VALIDATE_INPUT", "START", path=path, expected_world_size=expected_world_size)
    apath = os.path.abspath(path)
    manifest = verify_dcp_experimental_dir(apath, expected_world_size=expected_world_size)
    _dcp_mark("DCP_LOAD_VALIDATE_COMPLETE", "PASS", manifest_files=len(manifest.get("files") or []))
    if expected_world_size is not None and manifest.get("world_size") != int(expected_world_size):
        raise ValueError("dcp_load_world_size_mismatch")

    _dcp_mark("DCP_LOAD_STATE_DICT_PREPARE", "START", keys=list(state_dict_template.keys()))
    # no mutation here beyond what caller passed; just log intent
    _dcp_mark("DCP_LOAD_STATE_DICT_READY", "PASS")

    _dcp_mark("DCP_LOAD_CALL_START", "START", checkpoint_id=apath)
    try:
        dcp.load(state_dict_template, checkpoint_id=apath)
    except Exception as e:
        _dcp_mark("DCP_LOAD_CALL_COMPLETE", "FAIL", err=f"{type(e).__name__}:{e}")
        raise
    _dcp_mark("DCP_LOAD_CALL_COMPLETE", "PASS", seconds=round(time.perf_counter() - t0, 4))

    _dcp_mark("DCP_LOAD_POSTPROCESS_START", "START")
    _dcp_mark("DCP_LOAD_BARRIER_START", "START")
    try:
        dist.barrier()
    except Exception as e:
        _dcp_mark("DCP_LOAD_BARRIER_COMPLETE", "FAIL", err=f"{type(e).__name__}:{e}")
        raise
    _dcp_mark("DCP_LOAD_BARRIER_COMPLETE", "PASS")
    _dcp_mark("DCP_LOAD_POSTPROCESS_COMPLETE", "PASS")

    _dcp_mark("DCP_LOAD_FUNCTION_EXIT", "PASS", seconds=round(time.perf_counter() - t0, 4))
    return {"ok": True, "path": apath, "manifest": manifest, "state": state_dict_template}


def write_dcp_staging_experimental(
    *,
    root_dir: str,
    model: Any,
    optimizer: Any | None = None,
    extra_state: dict[str, Any] | None = None,
    publish_dir: str | None = None,
) -> dict[str, Any]:
    """Write DCP staging (collective). All ranks must call.

    S3: rank0 writes ``dcp_experimental_manifest.json`` with per-file SHA-256 and
    fsyncs the staging directory. If ``publish_dir`` is set (rank0), the staging
    directory is atomically moved into ``publish_dir/<generation_id>`` (previous
    generation at that path is replaced only after staging+manifest are complete).
    On any rank0 failure before/after manifest, staging is left for inspection
    (not auto-deleted) per design note; callers should clean up explicitly.

    Returns a dict (rank0 has full summary; other ranks get minimal fields).
    """
    _require_torch_dist()
    import torch.distributed as dist

    try:
        import torch.distributed.checkpoint as dcp
    except Exception as exc:  # pragma: no cover
        raise RuntimeError(f"dcp_unavailable:{exc}") from exc

    rank = dist.get_rank() if dist.is_initialized() else 0
    world_size = dist.get_world_size() if dist.is_initialized() else 1

    # Coordinate a single generation id across all ranks (critical for collective correctness).
    if rank == 0:
        generation_id = uuid.uuid4().hex
        gid_list = [generation_id]
    else:
        gid_list = [None]
    dist.broadcast_object_list(gid_list, src=0)
    generation_id = gid_list[0]
    if not isinstance(generation_id, str) or len(generation_id) < 8:
        raise RuntimeError("invalid_generation_id_broadcast")

    root_abs = os.path.abspath(root_dir)
    staging = _staging_dir(root_abs, generation_id)

    stage_err: dict[str, str] | None = None
    if rank == 0:
        try:
            os.makedirs(root_abs, exist_ok=True)
            if os.path.exists(staging):
                shutil.rmtree(staging)
            os.makedirs(staging, exist_ok=True)
            meta = {
                "format": CHECKPOINT_DCP_EXPERIMENTAL_FORMAT,
                "generation_id": generation_id,
                "staging_dir": staging,
                "world_size": world_size,
                "torch_version": torch.__version__,
            }
            meta_path = os.path.join(staging, "dcp_experimental_meta.json")
            with open(meta_path, "w", encoding="utf-8") as f:
                json.dump(meta, f, indent=2, sort_keys=True)
                f.write("\n")
            _fsync_directory(staging)
        except Exception as e:
            stage_err = {"err": f"{type(e).__name__}:{e}"}
    dist.barrier()

    # Propagate staging prep errors to all ranks before collective save.
    err_list = [stage_err]
    dist.broadcast_object_list(err_list, src=0)
    if err_list[0] is not None:
        raise RuntimeError(f"dcp_staging_prep_failed:{err_list[0]['err']}")

    state_dict: dict[str, Any] = {"model": model}
    if optimizer is not None:
        state_dict["optimizer"] = optimizer
    if extra_state:
        state_dict["extra"] = extra_state

    dcp.save(state_dict, checkpoint_id=staging)
    dist.barrier()

    manifest_info: dict[str, Any] = {}
    published_path: str | None = None
    if rank == 0:
        try:
            manifest_info = _write_manifest_and_finalize(staging, generation_id, world_size)
            if publish_dir is not None:
                pub_root = os.path.abspath(publish_dir)
                os.makedirs(pub_root, exist_ok=True)
                dest = os.path.join(pub_root, generation_id)
                _atomic_replace_dir(staging, dest)
                published_path = dest
                staging = dest
        except Exception:
            dist.barrier()
            raise
    dist.barrier()

    # Broadcast published_path to all ranks so every rank can verify/load the same location.
    pub_list = [published_path]
    dist.broadcast_object_list(pub_list, src=0)
    published_path = pub_list[0]

    result: dict[str, Any] = {
        "ok": True,
        "generation_id": generation_id,
        "staging_dir": staging,
        "world_size": world_size,
        "manifest": manifest_info,
        "published_path": published_path,
    }
    return result
