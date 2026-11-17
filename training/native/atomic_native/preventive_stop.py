"""Centralized preventive-stop marker handling for every training entry point.

A preventive budget stop writes an on-disk marker that blocks any later start,
restart or auto-resume in the same output directory unless an operator supplies
an explicit, non-generic override reference. Marker corruption and unreadable
budget state fail closed: continuing must never depend on interpreting a
missing or partial record as "no stop".

This module performs local file operations only. It does not contact a provider,
spend money, provision infrastructure or authorize training by itself.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from datetime import datetime, timezone
from typing import Any

MARKER_FILENAME = "TRAINING_PREVENTIVE_STOP.json"
OVERRIDE_JOURNAL_FILENAME = "TRAINING_PREVENTIVE_STOP_OVERRIDES.jsonl"
BUDGET_STATE_FILENAME = "budget_session_state.json"

MARKER_FORMAT = "axyron-training-preventive-stop-v1"
OVERRIDE_FORMAT = "axyron-training-preventive-stop-override-v1"

GENERIC_OVERRIDE_REFERENCES = {
    "", "approved", "authorized", "allow", "allowed", "yes", "true", "ok",
    "none", "null", "test", "override", "resume", "continue", "force",
}

PREVENTIVE_STOP_STATUSES = {"stopped_preventive"}
PREVENTIVE_STOP_REASON_TOKENS = ("budget", "preventive")


class PreventiveStopError(RuntimeError):
    """Base class for fail-closed preventive-stop decisions."""


class PreventiveStopMarkerCorrupt(PreventiveStopError):
    """A marker or prior budget state exists but cannot be trusted."""


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def marker_path(output_dir: str) -> str:
    return os.path.join(output_dir, MARKER_FILENAME)


def override_journal_path(output_dir: str) -> str:
    return os.path.join(output_dir, OVERRIDE_JOURNAL_FILENAME)


def budget_state_path(output_dir: str) -> str:
    return os.path.join(output_dir, BUDGET_STATE_FILENAME)


def _exists_fail_closed(path: str, kind: str) -> bool:
    """Return whether a protected record exists without hiding stat errors.

    ``os.path.exists`` returns False when the path cannot be stat'ed (for
    example EACCES on a parent directory), which would silently turn a
    protected record into "absent". Only a genuine ENOENT reassures us.
    """
    try:
        os.lstat(path)
    except FileNotFoundError:
        return False
    except OSError as exc:
        raise PreventiveStopMarkerCorrupt(
            f"{kind}_stat_unreadable:{type(exc).__name__}:{exc}"
        ) from exc
    return True


def _read_json_object(path: str, kind: str) -> dict[str, Any]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            value = json.load(handle)
    except FileNotFoundError as exc:
        # lstat already established that the entry exists; a vanished or
        # dangling symlink is not evidence that no stop was recorded.
        raise PreventiveStopMarkerCorrupt(f"{kind}_vanished_after_stat") from exc
    except Exception as exc:
        raise PreventiveStopMarkerCorrupt(
            f"{kind}_unreadable:{type(exc).__name__}:{exc}"
        ) from exc
    if not isinstance(value, dict):
        raise PreventiveStopMarkerCorrupt(f"{kind}_not_an_object")
    return value


def read_marker(output_dir: str) -> dict[str, Any] | None:
    """Return a validated marker or None when absent.

    An existing marker that is unreadable, incomplete or malformed raises
    ``PreventiveStopMarkerCorrupt`` so callers fail closed.
    """
    path = marker_path(output_dir)
    if not _exists_fail_closed(path, "preventive_stop_marker"):
        return None
    marker = _read_json_object(path, "preventive_stop_marker")
    if marker.get("format") != MARKER_FORMAT:
        raise PreventiveStopMarkerCorrupt("preventive_stop_marker_format_invalid")
    reason = marker.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        raise PreventiveStopMarkerCorrupt("preventive_stop_marker_reason_missing")
    step = marker.get("step")
    if isinstance(step, bool) or not isinstance(step, int) or step < 0:
        raise PreventiveStopMarkerCorrupt("preventive_stop_marker_step_invalid")
    timestamp = marker.get("timestamp")
    if not isinstance(timestamp, str) or not timestamp.strip():
        raise PreventiveStopMarkerCorrupt("preventive_stop_marker_timestamp_missing")
    try:
        parsed_timestamp = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
    except (TypeError, ValueError) as exc:
        raise PreventiveStopMarkerCorrupt(
            "preventive_stop_marker_timestamp_invalid"
        ) from exc
    if parsed_timestamp.tzinfo is None:
        raise PreventiveStopMarkerCorrupt("preventive_stop_marker_timestamp_naive")
    session_id = marker.get("session_id")
    if session_id is not None and (not isinstance(session_id, str) or not session_id.strip()):
        raise PreventiveStopMarkerCorrupt("preventive_stop_marker_session_id_invalid")
    return marker


def _validate_budget_state(state: dict[str, Any]) -> None:
    """Reject partial budget records instead of treating them as "no stop"."""
    status = state.get("status")
    if not isinstance(status, str) or not status.strip():
        raise PreventiveStopMarkerCorrupt("budget_state_status_missing")
    if "last_step" in state:
        last_step = state["last_step"]
        if (isinstance(last_step, bool) or not isinstance(last_step, int)
                or last_step < 0):
            raise PreventiveStopMarkerCorrupt("budget_state_last_step_invalid")
    elif status not in PREVENTIVE_STOP_STATUSES:
        raise PreventiveStopMarkerCorrupt("budget_state_last_step_missing")
    for key in ("estimated_spent_usd", "session_spent_usd_estimated"):
        if key not in state:
            continue
        spent = state[key]
        if (isinstance(spent, bool) or not isinstance(spent, (int, float))
                or spent < 0):
            raise PreventiveStopMarkerCorrupt(f"budget_state_{key}_invalid")


def read_budget_state(output_dir: str) -> dict[str, Any] | None:
    path = budget_state_path(output_dir)
    if not _exists_fail_closed(path, "budget_state"):
        return None
    state = _read_json_object(path, "budget_state")
    _validate_budget_state(state)
    return state


def _prior_stop_from_budget_state(state: dict[str, Any] | None) -> dict[str, Any] | None:
    if not state:
        return None
    status = str(state.get("status") or "")
    reason = state.get("stop_reason")
    reason_text = str(reason) if reason is not None else ""
    if status in PREVENTIVE_STOP_STATUSES:
        return {"source": "budget_state", "status": status, "reason": reason_text or "preventive_stop"}
    if any(token in reason_text.lower() for token in PREVENTIVE_STOP_REASON_TOKENS):
        return {"source": "budget_state", "status": status or "unknown", "reason": reason_text}
    return None


def detect_prior_preventive_stop(output_dir: str) -> dict[str, Any] | None:
    """Detect a marker or an equivalent stopped budget state.

    Raises ``PreventiveStopMarkerCorrupt`` for unreadable/incomplete records.
    The on-disk marker is never deleted or rewritten here.
    """
    if not output_dir or not os.path.isdir(output_dir):
        return None
    marker = read_marker(output_dir)
    if marker is not None:
        return {"source": "marker", "marker": marker, "reason": marker.get("reason")}
    state = read_budget_state(output_dir)
    return _prior_stop_from_budget_state(state)


def _validate_override_reference(reference: str | None) -> str:
    text = reference.strip() if isinstance(reference, str) else ""
    if len(text) < 8 or text.lower() in GENERIC_OVERRIDE_REFERENCES:
        raise PreventiveStopError(
            "training_stopped_preventive_resume_blocked:explicit_override_reference_required"
        )
    return text


def _append_override_journal(output_dir: str, record: dict[str, Any]) -> str:
    path = override_journal_path(output_dir)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    line = json.dumps(record, sort_keys=True) + "\n"
    lock_path = path + ".lock"
    try:
        import fcntl
        with open(lock_path, "a+", encoding="utf-8") as lock_handle:
            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_EX)
            with open(path, "a", encoding="utf-8") as handle:
                handle.write(line)
                handle.flush()
                os.fsync(handle.fileno())
            fcntl.flock(lock_handle.fileno(), fcntl.LOCK_UN)
    except Exception:
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(line)
            handle.flush()
            os.fsync(handle.fileno())
    return path


def _build_override_record(output_dir: str, *, source: str, reason: str,
                           reference: str, rank: int, context: str | None,
                           prior_stop: dict[str, Any] | None = None) -> dict[str, Any]:
    record: dict[str, Any] = {
        "format": OVERRIDE_FORMAT,
        "timestamp": utc_now(),
        "action": "resume_after_preventive_stop",
        "reference": reference,
        "rank": int(rank),
        "pid": os.getpid(),
        "context": context,
        "output_dir": os.path.abspath(output_dir),
        "prior_stop_source": source,
        "prior_stop_reason": reason,
        "prior_stop": prior_stop or {"source": source, "reason": reason},
    }
    record["event_id"] = hashlib.sha256(
        json.dumps(record, sort_keys=True).encode("utf-8")
    ).hexdigest()[:24]
    return record


def _finalize_override_record(output_dir: str, record: dict[str, Any], *,
                              rank: int, record_override: bool) -> dict[str, Any]:
    journal = override_journal_path(output_dir)
    recorded = bool(record_override and int(rank) == 0)
    if recorded:
        journal = _append_override_journal(output_dir, record)
    return {
        "acknowledged": True,
        "reference": record["reference"],
        "prior_stop_source": record["prior_stop_source"],
        "prior_stop_reason": record["prior_stop_reason"],
        "journal": journal,
        "recorded": recorded,
        "record": record,
    }


def authorize_training_start(output_dir: str, *,
                             allow_resume_after_preventive_stop: bool = False,
                             override_reference: str | None = None,
                             rank: int = 0,
                             context: str | None = None,
                             record_override: bool = True) -> dict[str, Any] | None:
    """Fail closed when a prior preventive stop exists without explicit override.

    Returns override audit information when an explicit override is honored,
    otherwise None. The marker and prior stop history remain on disk.
    """
    if allow_resume_after_preventive_stop and not isinstance(allow_resume_after_preventive_stop, bool):
        raise PreventiveStopMarkerCorrupt("preventive_stop_override_must_be_boolean")
    prior = detect_prior_preventive_stop(output_dir)
    if prior is None:
        return None
    reason = str(prior.get("reason") or "preventive_stop")
    source = str(prior.get("source") or "unknown")
    if not allow_resume_after_preventive_stop:
        raise PreventiveStopError(
            f"training_stopped_preventive_resume_blocked:{reason}:source={source}"
        )
    reference = _validate_override_reference(override_reference)
    record = _build_override_record(
        output_dir, source=source, reason=reason, reference=reference,
        rank=rank, context=context,
        prior_stop=prior.get("marker") or {"source": source, "reason": reason},
    )
    return _finalize_override_record(
        output_dir, record, rank=rank, record_override=record_override
    )


def authorize_checkpoint_resume(output_dir: str, *, checkpoint: dict[str, Any],
                                allow_resume_after_preventive_stop: bool = False,
                                override_reference: str | None = None,
                                rank: int = 0,
                                context: str | None = None,
                                record_override: bool = True) -> dict[str, Any] | None:
    """Second line of defense for a checkpoint copied without its marker.

    A checkpoint saved at a preventive budget stop embeds
    ``metrics.budget_preventive=true``. If that checkpoint appears in a clean
    directory (marker and stopped budget state absent), resuming it must still
    require the same explicit operator override and write the same journal.
    """
    metrics = checkpoint.get("metrics") if isinstance(checkpoint, dict) else None
    if not isinstance(metrics, dict) or metrics.get("budget_preventive") is not True:
        return None
    reason = str(metrics.get("reason") or "preventive_stop_checkpoint")
    source = "checkpoint"
    if not allow_resume_after_preventive_stop:
        raise PreventiveStopError(
            f"training_stopped_preventive_resume_blocked:{reason}:source={source}"
        )
    reference = _validate_override_reference(override_reference)
    record = _build_override_record(
        output_dir, source=source, reason=reason, reference=reference,
        rank=rank, context=context,
        prior_stop={"source": source, "reason": reason,
                    "checkpoint_step": checkpoint.get("step")},
    )
    return _finalize_override_record(
        output_dir, record, rank=rank, record_override=record_override
    )


def write_preventive_stop_marker(output_dir: str, *, reason: str, step: int,
                                 session_id: str | None = None,
                                 extra: dict[str, Any] | None = None) -> str:
    """Atomically write a validated preventive-stop marker without deleting history."""
    if not isinstance(reason, str) or not reason.strip():
        raise ValueError("preventive_stop_reason_required")
    if isinstance(step, bool) or not isinstance(step, int) or step < 0:
        raise ValueError("preventive_stop_step_invalid")
    os.makedirs(output_dir, exist_ok=True)
    marker: dict[str, Any] = {
        "format": MARKER_FORMAT,
        "reason": reason.strip(),
        "step": int(step),
        "timestamp": utc_now(),
        "session_id": session_id,
    }
    if extra:
        marker.update({str(key): value for key, value in extra.items()
                       if str(key) not in marker})
    path = marker_path(output_dir)
    payload = json.dumps(marker, indent=2, sort_keys=True).encode("utf-8") + b"\n"
    descriptor, temporary = tempfile.mkstemp(
        prefix=".preventive-stop-", suffix=".tmp", dir=output_dir
    )
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
        try:
            directory_fd = os.open(output_dir, os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        except OSError:
            pass
    except Exception:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        try:
            with open(path, "wb") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
        except Exception:
            raise
    return path
