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
import fcntl
from contextlib import contextmanager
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
    """Publish immutable generation directory.

    ``dst`` is a generation-id path and must not be an existing confirmed
    generation. To preserve prior confirmed generations, callers publish to a
    new generation id and only advance the latest pointer after verification.
    """
    parent = os.path.dirname(dst) or "."
    os.makedirs(parent, exist_ok=True)
    if os.path.lexists(dst):
        raise RuntimeError(f"dcp_publish_target_exists:{dst}")
    tmp = os.path.join(parent, ".dcp-publish-" + uuid.uuid4().hex)
    if os.path.exists(tmp):
        shutil.rmtree(tmp)
    # Move staged dir to a sibling temp location in the publish root, then
    # atomically rename to the final immutable generation path.
    os.replace(src, tmp)
    try:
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




@contextmanager
def _publish_store_lock(publish_dir: str, exclusive: bool = True):
    """Cooperative local-process lock for publish-root mutations.

    This protects against concurrent writers/cleanup on the same host only.
    It does NOT provide distributed mutual exclusion across nodes or on
    filesystems without reliable POSIX advisory locks (e.g. some NFS configs).
    """
    os.makedirs(publish_dir, exist_ok=True)
    lock_path = os.path.join(os.path.abspath(publish_dir), ".dcp_store.lock")
    fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
        yield
    finally:
        try:
            fcntl.flock(fd, fcntl.LOCK_UN)
        finally:
            os.close(fd)

LATEST_MANIFEST_NAME = "latest_verified.json"

def _safe_under(root: str, rel: str) -> str:
    root_abs = os.path.abspath(root)
    path = os.path.abspath(os.path.join(root_abs, rel))
    if os.path.commonpath((root_abs, path)) != root_abs:
        raise ValueError("dcp_path_outside_publish_root")
    return path

def _generation_is_complete(publish_dir: str, generation_id: str) -> tuple[bool, str | None, dict[str, Any] | None]:
    if not isinstance(generation_id, str) or not generation_id or "/" in generation_id or "\\" in generation_id or ".." in generation_id:
        return False, "invalid_generation_id", None
    gen_dir = os.path.join(os.path.abspath(publish_dir), generation_id)
    if not os.path.isdir(gen_dir):
        return False, "generation_dir_missing", None
    try:
        manifest = verify_dcp_experimental_dir(gen_dir)
    except Exception as e:
        return False, f"verify_failed:{type(e).__name__}:{e}", None
    if manifest.get("generation_id") not in (None, generation_id):
        # allow manifests that may omit explicit id, but reject conflicting id
        return False, "generation_id_mismatch", None
    # Completeness of a DCP generation is defined by a fully verified manifest
    # and shard/file inventory. Training payload is required by training-level
    # read/load APIs, but low-level experimental DCP generations may be valid
    # without it.
    return True, None, manifest

def list_complete_dcp_generations(publish_dir: str) -> list[dict[str, Any]]:
    pub = os.path.abspath(publish_dir)
    if not os.path.isdir(pub):
        return []
    out = []
    for name in sorted(os.listdir(pub)):
        full = os.path.join(pub, name)
        if not os.path.isdir(full) or name.startswith(".dcp-staging-") or name.startswith(".dcp-publish-"):
            continue
        ok, reason, manifest = _generation_is_complete(pub, name)
        if ok and manifest is not None:
            # use manifest mtime/file inventory hash order proxy: prefer newest by dir mtime then name
            try:
                mtime = os.path.getmtime(os.path.join(full, DCP_EXPERIMENTAL_MANIFEST))
            except Exception:
                mtime = os.path.getmtime(full)
            step = None
            try:
                with open(os.path.join(full, "train_payload.json"), "r", encoding="utf-8") as f:
                    step = (json.load(f) or {}).get("step")
            except Exception:
                step = None
            out.append({"generation_id": name, "path": full, "manifest": manifest, "mtime": mtime, "step": step})
    out.sort(key=lambda x: (x["mtime"], x["generation_id"]))
    return out

def resolve_latest_complete_dcp_generation(publish_dir: str) -> dict[str, Any] | None:
    complete = list_complete_dcp_generations(publish_dir)
    return complete[-1] if complete else None

def _write_latest_verified(publish_dir: str, generation_id: str, manifest: dict[str, Any], step: Any = None) -> str:
    pub = os.path.abspath(publish_dir)
    ok, reason, verified_manifest = _generation_is_complete(pub, generation_id)
    if not ok or verified_manifest is None:
        raise RuntimeError(f"latest_refuses_incomplete_generation:{reason}")
    payload = {
        "format": "axyron-dcp-latest-verified-v1",
        "generation_id": generation_id,
        "path": os.path.join(pub, generation_id),
        "world_size": verified_manifest.get("world_size"),
        "files_count": len(verified_manifest.get("files") or []),
        "step": step,
    }
    target = os.path.join(pub, LATEST_MANIFEST_NAME)
    data = json.dumps(payload, indent=2, sort_keys=True).encode("utf-8") + b"\n"
    fd, tmp = tempfile.mkstemp(prefix=".dcp-latest-", dir=pub)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, target)
        _fsync_directory(pub)
    finally:
        try:
            if os.path.exists(tmp):
                os.unlink(tmp)
        except Exception:
            pass
    return target

def prune_dcp_generations(publish_dir: str, *, keep_last_complete: int = 2) -> dict[str, Any]:
    """Retention/cleanup for published DCP generations (local cooperative).

    Safety rules (fail-safe):
    - Never delete the latest verified complete generation.
    - Never delete the previous complete recoverable generation (i.e. keep at least 2 complete).
    - Only delete generations that are NOT in the protected set and are older than the kept window.
      Incomplete/unverified generations may be removed if clearly not referenced as latest verified.
    - Uses publish-store lock (local-process only; not a distributed lock).
    """
    pub = os.path.abspath(publish_dir)
    if keep_last_complete < 2:
        keep_last_complete = 2
    report = {"ok": True, "deleted": [], "kept": [], "skipped": [], "reason": None}
    if not os.path.isdir(pub):
        report["skipped"].append("publish_dir_missing")
        return report
    with _publish_store_lock(pub, exclusive=True):
        complete = list_complete_dcp_generations(pub)
        latest = complete[-1] if complete else None
        protected = set()
        if latest is not None:
            protected.add(latest["generation_id"])
        if len(complete) >= 2:
            protected.add(complete[-2]["generation_id"])
        # also protect what latest_verified.json points to, if valid
        lv_path = os.path.join(pub, LATEST_MANIFEST_NAME)
        try:
            if os.path.isfile(lv_path):
                with open(lv_path, "r", encoding="utf-8") as f:
                    lv = json.load(f)
                gid = (lv or {}).get("generation_id")
                if isinstance(gid, str):
                    ok, _, _ = _generation_is_complete(pub, gid)
                    if ok:
                        protected.add(gid)
        except Exception:
            pass
        # keep newest N complete in addition (window) but never drop protected
        keep_window = set(g["generation_id"] for g in complete[-keep_last_complete:])
        protected |= keep_window
        for name in sorted(os.listdir(pub)):
            full = os.path.join(pub, name)
            if name in (LATEST_MANIFEST_NAME, ".dcp_store.lock"):
                continue
            if not os.path.isdir(full):
                continue
            # never touch staging/publish temp dirs here; caller manages lifecycle
            if name.startswith(".dcp-staging-") or name.startswith(".dcp-publish-"):
                report["skipped"].append(name)
                continue
            if name in protected:
                report["kept"].append(name)
                continue
            # safe to delete older non-protected generation directory
            try:
                shutil.rmtree(full)
                report["deleted"].append(name)
            except Exception as e:
                report["ok"] = False
                report["skipped"].append(f"{name}:{type(e).__name__}")
    return report


def write_dcp_staging_experimental(
    *,
    root_dir: str,
    model: Any,
    optimizer: Any | None = None,
    extra_state: dict[str, Any] | None = None,
    publish_dir: str | None = None,
    pre_publish_files: dict[str, Any] | None = None,
    topology: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Write DCP staging (collective). All ranks must call.

    S3+: rank0 may inject ``pre_publish_files`` (relative path -> dict/str/bytes)
    into staging before manifest generation so payload/metadata are hash-covered.
    The manifest includes per-file SHA-256 inventory. On publish, staging is moved
    atomically to ``publish_dir/<generation_id>`` (immutable generation id). If any
    rank0 finalization step fails, staging/publish state is not confirmed via this
    API's caller pointer; failures propagate collectively.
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
                "topology": topology or {},
            }
            meta_path = os.path.join(staging, "dcp_experimental_meta.json")
            with open(meta_path, "w", encoding="utf-8") as f:
                json.dump(meta, f, indent=2, sort_keys=True)
                f.write("\n")
            _fsync_directory(staging)
        except Exception as e:
            stage_err = {"err": f"{type(e).__name__}:{e}"}
    dist.barrier()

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
    finalize_err: dict[str, str] | None = None
    if rank == 0:
        try:
            # Inject caller-provided files before manifest so they are hash-covered.
            if pre_publish_files:
                for rel, content in pre_publish_files.items():
                    if not isinstance(rel, str) or not rel or rel.startswith("/") or ".." in rel.replace("\\", "/").split("/"):
                        raise ValueError(f"dcp_pre_publish_unsafe_path:{rel}")
                    target = os.path.join(staging, rel.replace("/", os.sep))
                    os.makedirs(os.path.dirname(target), exist_ok=True)
                    if isinstance(content, (dict, list)):
                        data = json.dumps(content, indent=2, ensure_ascii=False).encode("utf-8") + b"\n"
                    elif isinstance(content, str):
                        data = content.encode("utf-8")
                    elif isinstance(content, (bytes, bytearray)):
                        data = bytes(content)
                    else:
                        data = json.dumps(content, ensure_ascii=False).encode("utf-8")
                    fd, tmp = tempfile.mkstemp(prefix=".dcp-extra-", dir=os.path.dirname(target))
                    try:
                        with os.fdopen(fd, "wb") as f:
                            f.write(data)
                            f.flush()
                            os.fsync(f.fileno())
                        os.replace(tmp, target)
                    finally:
                        try:
                            if os.path.exists(tmp):
                                os.unlink(tmp)
                        except Exception:
                            pass
            manifest_info = _write_manifest_and_finalize(staging, generation_id, world_size)
            if publish_dir is not None:
                pub_root = os.path.abspath(publish_dir)
                os.makedirs(pub_root, exist_ok=True)
                dest = os.path.join(pub_root, generation_id)
                # Lock publish root to serialize generation publication/latest commit
                # against other local writers/cleanup. Not a distributed lock.
                with _publish_store_lock(pub_root, exclusive=True):
                    _atomic_replace_dir(staging, dest)
                    published_path = dest
                    staging = dest
                    # Do not advance latest here; done after collective confirmation below
                    # but keep path reserved/published immutably.
        except Exception as e:
            finalize_err = {"err": f"{type(e).__name__}:{e}"}
    dist.barrier()

    fin_list = [finalize_err]
    dist.broadcast_object_list(fin_list, src=0)
    if fin_list[0] is not None:
        raise RuntimeError(f"dcp_finalize_failed:{fin_list[0]['err']}")

    # Broadcast published_path to all ranks so every rank can verify/load the same location.
    pub_list = [published_path]
    dist.broadcast_object_list(pub_list, src=0)
    published_path = pub_list[0]

    latest_err: dict[str, str] | None = None
    latest_path: str | None = None
    if rank == 0 and published_path is not None and publish_dir is not None:
        try:
            pub_root = os.path.abspath(publish_dir)
            with _publish_store_lock(pub_root, exclusive=True):
                ok, reason, verified_manifest = _generation_is_complete(pub_root, generation_id)
                if not ok or verified_manifest is None:
                    raise RuntimeError(f"incomplete_generation_cannot_be_confirmed:{reason}")
                step_val = None
                try:
                    with open(os.path.join(published_path, "train_payload.json"), "r", encoding="utf-8") as f:
                        step_val = (json.load(f) or {}).get("step")
                except Exception:
                    step_val = None
                latest_path = _write_latest_verified(pub_root, generation_id, verified_manifest, step=step_val)
        except Exception as e:
            latest_err = {"err": f"{type(e).__name__}:{e}"}
    dist.barrier()
    latest_err_list = [latest_err]
    dist.broadcast_object_list(latest_err_list, src=0)
    if latest_err_list[0] is not None:
        raise RuntimeError(f"dcp_latest_commit_failed:{latest_err_list[0]['err']}")
    latest_list = [latest_path]
    dist.broadcast_object_list(latest_list, src=0)
    latest_path = latest_list[0]

    result: dict[str, Any] = {
        "ok": True,
        "generation_id": generation_id,
        "staging_dir": staging,
        "world_size": world_size,
        "manifest": manifest_info,
        "published_path": published_path,
        "latest_verified_path": latest_path,
    }
    return result
