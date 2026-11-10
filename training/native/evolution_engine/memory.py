"""Provenance-bound, approval-gated local memory for AXYRON ATOMIC.

This is an experiment-memory store, not model-weight learning. New entries are
pending by default; retrieval returns only approved, unexpired entries. Approval,
revocation and retention purge require explicit operator flags. No network,
training, model mutation, or external service is invoked here.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
import hashlib
import json
from pathlib import Path
import re
import sqlite3
from contextlib import closing


_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_KINDS = {"observation", "lesson", "decision"}


class MemoryErrorBase(RuntimeError):
    pass


class MemoryNotFoundError(MemoryErrorBase):
    pass


class MemoryRevisionConflictError(MemoryErrorBase):
    pass


class MemorySchemaError(MemoryErrorBase):
    pass


class MemoryStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REVOKED = "revoked"


@dataclass(frozen=True)
class MemoryEntry:
    memory_id: str
    kind: str
    title: str
    content: str
    source_type: str
    source_ref: str
    experiment_id: str
    evidence_sha256: str
    created_at: str
    expires_at: str | None
    status: MemoryStatus
    revision: int


@dataclass(frozen=True)
class MemoryEvent:
    memory_id: str
    revision: int
    from_status: str | None
    to_status: str
    reason: str
    evidence_sha256: str
    created_at: str


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("memory_timestamp_must_be_timezone_aware")
    return value.astimezone(timezone.utc).isoformat(timespec="microseconds")


def _parse_utc(value: str, field: str) -> datetime:
    if not isinstance(value, str):
        raise ValueError(f"{field}_must_be_utc_iso8601")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValueError(f"{field}_must_be_utc_iso8601") from exc
    if parsed.tzinfo is None or parsed.utcoffset() != timezone.utc.utcoffset(parsed):
        raise ValueError(f"{field}_must_be_utc_iso8601")
    return parsed.astimezone(timezone.utc)


def _digest(value: str, field: str) -> None:
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise ValueError(f"{field}_must_be_lowercase_sha256")


def _identity(value: str, field: str, maximum: int = 256) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"{field}_required")


def _memory_id(*, kind: str, title: str, content: str, source_type: str,
               source_ref: str, experiment_id: str, evidence_sha256: str,
               created_at: str, expires_at: str | None) -> str:
    payload = {
        "kind": kind, "title": title, "content": content,
        "source_type": source_type, "source_ref": source_ref,
        "experiment_id": experiment_id, "evidence_sha256": evidence_sha256,
        "created_at": created_at, "expires_at": expires_at,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"),
                         ensure_ascii=False, allow_nan=False).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


class MemoryStore:
    """Single-host SQLite store with immutable payloads and append-only status events.

    The store records observations and approved lessons with provenance. It
    never writes model parameters or training corpora. Retrieval is deterministic
    lexical matching over approved, unexpired records; semantic/vector retrieval
    is intentionally not claimed or implemented.
    """

    def __init__(self, database_path: str | Path, *, timeout_seconds: float = 10.0):
        raw = str(database_path)
        if raw == ":memory:":
            raise ValueError("memory_store_requires_file_backed_database")
        if (isinstance(timeout_seconds, bool)
                or not isinstance(timeout_seconds, (int, float))
                or not 0 < timeout_seconds < float("inf")):
            raise ValueError("memory_timeout_must_be_positive_and_finite")
        self.database_path = str(Path(raw).expanduser())
        self.timeout_seconds = float(timeout_seconds)
        Path(self.database_path).resolve().parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.database_path, timeout=self.timeout_seconds,
                             isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        db.execute(f"PRAGMA busy_timeout = {int(self.timeout_seconds * 1000)}")
        return db

    def _initialize(self) -> None:
        with closing(self._connect()) as db:
            db.execute("PRAGMA journal_mode = WAL")
            db.execute("PRAGMA synchronous = FULL")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, 1):
                raise MemorySchemaError(f"unsupported_memory_schema_version:{version}")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS memory_items (
                    memory_id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL CHECK(kind IN ('observation','lesson','decision')),
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    source_type TEXT NOT NULL,
                    source_ref TEXT NOT NULL,
                    experiment_id TEXT NOT NULL,
                    evidence_sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    expires_at TEXT,
                    status TEXT NOT NULL CHECK(status IN ('pending','approved','revoked')),
                    revision INTEGER NOT NULL CHECK(revision >= 0)
                );
                CREATE TABLE IF NOT EXISTS memory_events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    memory_id TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK(revision >= 0),
                    from_status TEXT,
                    to_status TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    evidence_sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(memory_id, revision)
                );
                CREATE TABLE IF NOT EXISTS memory_tombstones (
                    memory_id TEXT PRIMARY KEY,
                    payload_sha256 TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    purged_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_memory_status_expiry
                    ON memory_items(status, expires_at, created_at);
                CREATE INDEX IF NOT EXISTS idx_memory_experiment
                    ON memory_items(experiment_id, created_at);
                CREATE TRIGGER IF NOT EXISTS memory_events_no_update
                    BEFORE UPDATE ON memory_events
                    BEGIN SELECT RAISE(ABORT, 'memory_event_log_is_append_only'); END;
                CREATE TRIGGER IF NOT EXISTS memory_events_no_delete
                    BEFORE DELETE ON memory_events
                    BEGIN SELECT RAISE(ABORT, 'memory_event_log_is_append_only'); END;
                CREATE TRIGGER IF NOT EXISTS memory_payload_no_update
                    BEFORE UPDATE OF kind,title,content,source_type,source_ref,
                        experiment_id,evidence_sha256,created_at,expires_at
                    ON memory_items
                    BEGIN SELECT RAISE(ABORT, 'memory_payload_is_immutable'); END;
            """)
            db.execute("PRAGMA user_version = 1")

    @staticmethod
    def _row(row: sqlite3.Row) -> MemoryEntry:
        return MemoryEntry(
            memory_id=row["memory_id"], kind=row["kind"], title=row["title"],
            content=row["content"], source_type=row["source_type"],
            source_ref=row["source_ref"], experiment_id=row["experiment_id"],
            evidence_sha256=row["evidence_sha256"], created_at=row["created_at"],
            expires_at=row["expires_at"], status=MemoryStatus(row["status"]),
            revision=row["revision"],
        )

    def add(self, *, kind: str, title: str, content: str, source_type: str,
            source_ref: str, experiment_id: str, evidence_sha256: str,
            expires_at: str | None = None) -> MemoryEntry:
        """Create a pending memory. Content is never approved implicitly."""
        if kind not in _KINDS:
            raise ValueError("unsupported_memory_kind")
        _identity(title, "memory_title", 200)
        _identity(content, "memory_content", 16_000)
        _identity(source_type, "memory_source_type", 80)
        _identity(source_ref, "memory_source_ref", 2048)
        _identity(experiment_id, "memory_experiment_id")
        _digest(evidence_sha256, "memory_evidence_sha256")
        created = _iso(_utc_now())
        expiry = None
        if expires_at is not None:
            expiry = _iso(_parse_utc(expires_at, "expires_at"))
            if _parse_utc(expiry, "expires_at") <= _parse_utc(created, "created_at"):
                raise ValueError("memory_expiry_must_be_in_future")
        memory_id = _memory_id(
            kind=kind, title=title.strip(), content=content.strip(),
            source_type=source_type.strip(), source_ref=source_ref.strip(),
            experiment_id=experiment_id.strip(), evidence_sha256=evidence_sha256,
            created_at=created, expires_at=expiry,
        )
        now = created
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                db.execute("""INSERT INTO memory_items
                    (memory_id,kind,title,content,source_type,source_ref,
                     experiment_id,evidence_sha256,created_at,expires_at,status,revision)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,0)""",
                    (memory_id, kind, title.strip(), content.strip(),
                     source_type.strip(), source_ref.strip(), experiment_id.strip(),
                     evidence_sha256, created, expiry, MemoryStatus.PENDING.value))
                db.execute("""INSERT INTO memory_events
                    (memory_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                    VALUES (?,0,NULL,?,?,?,?)""",
                    (memory_id, MemoryStatus.PENDING.value, "memory_created_pending_review",
                     evidence_sha256, now))
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get(memory_id)

    def get(self, memory_id: str) -> MemoryEntry:
        with closing(self._connect()) as db:
            row = db.execute("SELECT * FROM memory_items WHERE memory_id=?",
                             (memory_id,)).fetchone()
        if row is None:
            raise MemoryNotFoundError(memory_id)
        return self._row(row)

    def _transition(self, memory_id: str, target: MemoryStatus, *,
                    expected_revision: int, reason: str,
                    evidence_sha256: str, operator_approval: bool) -> MemoryEntry:
        if operator_approval is not True:
            raise PermissionError("explicit_operator_approval_required")
        if not isinstance(expected_revision, int) or isinstance(expected_revision, bool) or expected_revision < 0:
            raise ValueError("expected_revision_must_be_nonnegative_integer")
        _identity(reason, "memory_transition_reason", 500)
        _digest(evidence_sha256, "memory_transition_evidence_sha256")
        now = _iso(_utc_now())
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                row = db.execute("SELECT * FROM memory_items WHERE memory_id=?",
                                 (memory_id,)).fetchone()
                if row is None:
                    raise MemoryNotFoundError(memory_id)
                current = self._row(row)
                if current.revision != expected_revision:
                    raise MemoryRevisionConflictError("memory_revision_conflict")
                allowed = {
                    MemoryStatus.PENDING: {MemoryStatus.APPROVED, MemoryStatus.REVOKED},
                    MemoryStatus.APPROVED: {MemoryStatus.REVOKED},
                    MemoryStatus.REVOKED: set(),
                }
                if target not in allowed[current.status]:
                    raise ValueError("illegal_memory_status_transition")
                if target is MemoryStatus.APPROVED and current.expires_at is not None:
                    if _parse_utc(current.expires_at, "expires_at") <= _utc_now():
                        raise ValueError("expired_memory_cannot_be_approved")
                db.execute("""UPDATE memory_items SET status=?,revision=revision+1
                              WHERE memory_id=? AND revision=?""",
                           (target.value, memory_id, expected_revision))
                db.execute("""INSERT INTO memory_events
                    (memory_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                    VALUES (?,?,?,?,?,?,?)""",
                    (memory_id, expected_revision + 1, current.status.value,
                     target.value, reason.strip(), evidence_sha256, now))
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get(memory_id)

    def approve(self, memory_id: str, *, expected_revision: int, reason: str,
                evidence_sha256: str, operator_approval: bool = False) -> MemoryEntry:
        return self._transition(memory_id, MemoryStatus.APPROVED,
            expected_revision=expected_revision, reason=reason,
            evidence_sha256=evidence_sha256, operator_approval=operator_approval)

    def revoke(self, memory_id: str, *, expected_revision: int, reason: str,
               evidence_sha256: str, operator_approval: bool = False) -> MemoryEntry:
        return self._transition(memory_id, MemoryStatus.REVOKED,
            expected_revision=expected_revision, reason=reason,
            evidence_sha256=evidence_sha256, operator_approval=operator_approval)

    def retrieve(self, query: str, *, limit: int = 10,
                 kind: str | None = None, experiment_id: str | None = None,
                 now: datetime | None = None) -> list[MemoryEntry]:
        """Return approved, unexpired entries ranked by deterministic token overlap."""
        if not isinstance(query, str) or not query.strip():
            raise ValueError("memory_query_required")
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
            raise ValueError("memory_limit_must_be_between_1_and_100")
        if kind is not None and kind not in _KINDS:
            raise ValueError("unsupported_memory_kind")
        if experiment_id is not None:
            _identity(experiment_id, "memory_experiment_id")
        instant = _iso(now or _utc_now())
        terms = set(re.findall(r"[a-z0-9_]{2,}", query.casefold()))
        sql = """SELECT * FROM memory_items
                 WHERE status='approved' AND (expires_at IS NULL OR expires_at > ?)"""
        args: list[object] = [instant]
        if kind is not None:
            sql += " AND kind=?"
            args.append(kind)
        if experiment_id is not None:
            sql += " AND experiment_id=?"
            args.append(experiment_id)
        with closing(self._connect()) as db:
            rows = db.execute(sql + " ORDER BY created_at DESC, memory_id", args).fetchall()
        scored = []
        for row in rows:
            entry = self._row(row)
            haystack = set(re.findall(
                r"[a-z0-9_]{2,}",
                f"{entry.title} {entry.content} {entry.kind}".casefold(),
            ))
            score = len(terms & haystack)
            if score:
                scored.append((score, entry.created_at, entry.memory_id, entry))
        scored.sort(key=lambda item: (-item[0], item[1], item[2]))
        return [item[3] for item in scored[:limit]]

    def history(self, memory_id: str) -> list[MemoryEvent]:
        with closing(self._connect()) as db:
            rows = db.execute("""SELECT * FROM memory_events WHERE memory_id=?
                                 ORDER BY revision""", (memory_id,)).fetchall()
            tombstone = db.execute("SELECT 1 FROM memory_tombstones WHERE memory_id=?",
                                   (memory_id,)).fetchone()
        if not rows and tombstone is None:
            raise MemoryNotFoundError(memory_id)
        return [MemoryEvent(
            memory_id=row["memory_id"], revision=row["revision"],
            from_status=row["from_status"], to_status=row["to_status"],
            reason=row["reason"], evidence_sha256=row["evidence_sha256"],
            created_at=row["created_at"],
        ) for row in rows]

    def purge_expired(self, *, now: datetime | None = None,
                      operator_approval: bool = False,
                      reason: str = "retention_expiry") -> int:
        """Permanently remove expired payloads, retaining digest-only tombstones."""
        if operator_approval is not True:
            raise PermissionError("explicit_operator_approval_required_for_retention_purge")
        _identity(reason, "purge_reason", 500)
        instant = _iso(now or _utc_now())
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                rows = db.execute("""SELECT memory_id,kind,title,content,source_type,
                    source_ref,experiment_id,evidence_sha256,created_at,expires_at
                    FROM memory_items WHERE expires_at IS NOT NULL AND expires_at <= ?""",
                    (instant,)).fetchall()
                for row in rows:
                    payload = {key: row[key] for key in row.keys()}
                    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"),
                                         ensure_ascii=False).encode("utf-8")
                    db.execute("""INSERT OR REPLACE INTO memory_tombstones
                        (memory_id,payload_sha256,reason,purged_at) VALUES (?,?,?,?)""",
                        (row["memory_id"], hashlib.sha256(encoded).hexdigest(),
                         reason.strip(), instant))
                    db.execute("DELETE FROM memory_items WHERE memory_id=?",
                               (row["memory_id"],))
                db.commit()
                return len(rows)
            except Exception:
                db.rollback()
                raise
