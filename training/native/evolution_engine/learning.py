"""Approval-gated learning proposals from verified AEE memory and research.

This module does not write training corpora, launch training, modify weights,
or automatically turn approved knowledge into model updates.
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

from .memory import MemoryStatus, MemoryStore
from .research import ResearchRegistry, ResearchReview

_SHA = re.compile(r"^[0-9a-f]{64}$")
_STATES = {"pending", "approved", "rejected", "revoked"}


class LearningError(RuntimeError):
    pass


class LearningNotFoundError(LearningError):
    pass


class LearningRevisionConflictError(LearningError):
    pass


class LearningSourceError(LearningError):
    pass


class LearningStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    REVOKED = "revoked"


@dataclass(frozen=True)
class LearningProposal:
    proposal_id: str
    task_id: str
    objective: str
    rationale: str
    memory_ids: tuple[str, ...]
    research_ids: tuple[str, ...]
    source_evidence_sha256: str
    payload_sha256: str
    status: LearningStatus
    revision: int
    reviewer_reason: str | None
    created_at: str
    updated_at: str


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _identity(value: str, field: str, maximum: int = 1000) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"{field}_required")


def _digest(value: str, field: str) -> None:
    if not isinstance(value, str) or not _SHA.fullmatch(value):
        raise ValueError(f"{field}_must_be_lowercase_sha256")


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, allow_nan=False).encode("utf-8")


class LearningEngine:
    """Create and review learning proposals using approved source records only."""

    def __init__(self, database_path: str | Path, *,
                 memory_store: MemoryStore, research_registry: ResearchRegistry,
                 timeout_seconds: float = 10.0):
        if str(database_path) == ":memory:":
            raise ValueError("learning_engine_requires_file_backed_database")
        if not isinstance(memory_store, MemoryStore):
            raise TypeError("learning_engine_requires_memory_store")
        if not isinstance(research_registry, ResearchRegistry):
            raise TypeError("learning_engine_requires_research_registry")
        if (isinstance(timeout_seconds, bool)
                or not isinstance(timeout_seconds, (int, float))
                or not 0 < timeout_seconds < float("inf")):
            raise ValueError("learning_timeout_must_be_positive_and_finite")
        self.database_path = str(Path(database_path).expanduser())
        self.memory_store = memory_store
        self.research_registry = research_registry
        self.timeout_seconds = float(timeout_seconds)
        Path(self.database_path).resolve().parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.database_path, timeout=self.timeout_seconds,
                             isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=10000")
        return db

    def _initialize(self) -> None:
        with closing(self._connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS learning_proposals (
                    proposal_id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL,
                    objective TEXT NOT NULL,
                    rationale TEXT NOT NULL,
                    memory_ids_json TEXT NOT NULL,
                    research_ids_json TEXT NOT NULL,
                    source_evidence_sha256 TEXT NOT NULL,
                    payload_sha256 TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN
                        ('pending','approved','rejected','revoked')),
                    revision INTEGER NOT NULL,
                    reviewer_reason TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS learning_events (
                    proposal_id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    from_status TEXT,
                    to_status TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    evidence_sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY(proposal_id, revision)
                );
                CREATE TRIGGER IF NOT EXISTS learning_payload_immutable
                BEFORE UPDATE OF task_id, objective, rationale, memory_ids_json,
                    research_ids_json, source_evidence_sha256, payload_sha256,
                    created_at ON learning_proposals
                BEGIN SELECT RAISE(ABORT, 'learning_payload_immutable'); END;
            """)

    @staticmethod
    def _row(row: sqlite3.Row) -> LearningProposal:
        return LearningProposal(
            proposal_id=row["proposal_id"], task_id=row["task_id"],
            objective=row["objective"], rationale=row["rationale"],
            memory_ids=tuple(json.loads(row["memory_ids_json"])),
            research_ids=tuple(json.loads(row["research_ids_json"])),
            source_evidence_sha256=row["source_evidence_sha256"],
            payload_sha256=row["payload_sha256"],
            status=LearningStatus(row["status"]), revision=row["revision"],
            reviewer_reason=row["reviewer_reason"],
            created_at=row["created_at"], updated_at=row["updated_at"],
        )

    def create_proposal(self, *, task_id: str, objective: str, rationale: str,
                        memory_ids: tuple[str, ...] = (),
                        research_ids: tuple[str, ...] = ()) -> LearningProposal:
        _identity(task_id, "learning_task_id", 256)
        _identity(objective, "learning_objective", 500)
        _identity(rationale, "learning_rationale", 2000)
        if not isinstance(memory_ids, tuple) or not isinstance(research_ids, tuple):
            raise ValueError("learning_source_ids_must_be_tuples")
        if len(memory_ids) + len(research_ids) == 0 or len(memory_ids) + len(research_ids) > 50:
            raise ValueError("learning_proposal_requires_1_to_50_sources")
        if len(set(memory_ids)) != len(memory_ids) or len(set(research_ids)) != len(research_ids):
            raise ValueError("duplicate_learning_source_id")
        memory_sources = []
        for source_id in memory_ids:
            _identity(source_id, "memory_source_id", 128)
            item = self.memory_store.get(source_id)
            if item.status is not MemoryStatus.APPROVED:
                raise LearningSourceError("memory_source_not_approved")
            if item.expires_at is not None:
                expiry = datetime.fromisoformat(item.expires_at.replace("Z", "+00:00"))
                if expiry.tzinfo is None or expiry <= datetime.now(timezone.utc):
                    raise LearningSourceError("memory_source_expired")
            memory_sources.append({
                "id": item.memory_id, "revision": item.revision,
                "evidence_sha256": item.evidence_sha256,
                "content_sha256": hashlib.sha256(item.content.encode("utf-8")).hexdigest(),
            })
        research_sources = []
        for source_id in research_ids:
            _identity(source_id, "research_source_id", 128)
            item = self.research_registry.get(source_id)
            if (item.review_status is not ResearchReview.APPROVED
                    or item.authorization_status != "authorized"
                    or item.license_status not in {"open_license", "public_domain", "permission_granted"}):
                raise LearningSourceError("research_source_not_approved_or_rights_not_cleared")
            excerpt_hash = hashlib.sha256(item.excerpt.encode("utf-8")).hexdigest()
            if excerpt_hash != item.excerpt_sha256:
                raise LearningSourceError("research_excerpt_integrity_mismatch")
            research_sources.append({
                "id": item.record_id, "revision": item.revision,
                "source_sha256": item.source_sha256,
                "excerpt_sha256": item.excerpt_sha256,
            })
        evidence = {
            "task_id": task_id, "memory": memory_sources,
            "research": research_sources,
        }
        source_digest = hashlib.sha256(_canonical(evidence)).hexdigest()
        payload = {
            "task_id": task_id, "objective": objective, "rationale": rationale,
            "memory_ids": list(memory_ids), "research_ids": list(research_ids),
            "source_evidence_sha256": source_digest,
        }
        payload_digest = hashlib.sha256(_canonical(payload)).hexdigest()
        proposal_id = payload_digest
        now = _utc_now()
        with closing(self._connect()) as db:
            try:
                db.execute("""INSERT INTO learning_proposals
                    (proposal_id,task_id,objective,rationale,memory_ids_json,
                     research_ids_json,source_evidence_sha256,payload_sha256,
                     status,revision,reviewer_reason,created_at,updated_at)
                    VALUES (?,?,?,?,?,?,?,?, 'pending',0,NULL,?,?)""",
                    (proposal_id, task_id, objective, rationale,
                     json.dumps(list(memory_ids)), json.dumps(list(research_ids)),
                     source_digest, payload_digest, now, now))
                db.execute("""INSERT INTO learning_events
                    (proposal_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                    VALUES (?,0,NULL,'pending','proposal_created',?,?)""",
                    (proposal_id, source_digest, now))
            except sqlite3.IntegrityError as exc:
                raise LearningError("learning_proposal_already_exists_or_invalid") from exc
        return self.get(proposal_id)

    def get(self, proposal_id: str) -> LearningProposal:
        _identity(proposal_id, "learning_proposal_id", 64)
        _digest(proposal_id, "learning_proposal_id")
        with closing(self._connect()) as db:
            row = db.execute("SELECT * FROM learning_proposals WHERE proposal_id=?",
                             (proposal_id,)).fetchone()
        if row is None:
            raise LearningNotFoundError(proposal_id)
        return self._row(row)

    def review(self, proposal_id: str, *, expected_revision: int,
               decision: str, reason: str, evidence_sha256: str,
               operator_approval: bool = False) -> LearningProposal:
        if operator_approval is not True:
            raise PermissionError("explicit_operator_learning_approval_required")
        if decision not in {"approved", "rejected", "revoked"}:
            raise ValueError("invalid_learning_decision")
        if not isinstance(expected_revision, int) or isinstance(expected_revision, bool) or expected_revision < 0:
            raise ValueError("learning_expected_revision_must_be_nonnegative")
        _identity(reason, "learning_review_reason", 1000)
        _digest(evidence_sha256, "learning_review_evidence_sha256")
        now = _utc_now()
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM learning_proposals WHERE proposal_id=?",
                             (proposal_id,)).fetchone()
            if row is None:
                db.rollback()
                raise LearningNotFoundError(proposal_id)
            current = self._row(row)
            if current.revision != expected_revision:
                db.rollback()
                raise LearningRevisionConflictError("learning_revision_conflict")
            allowed = {
                LearningStatus.PENDING: {LearningStatus.APPROVED, LearningStatus.REJECTED},
                LearningStatus.APPROVED: {LearningStatus.REVOKED},
                LearningStatus.REJECTED: set(), LearningStatus.REVOKED: set(),
            }
            target = LearningStatus(decision)
            if target is LearningStatus.APPROVED:
                # Revalidate sources at approval time; they may have expired or
                # been revoked after proposal creation.
                for source_id in current.memory_ids:
                    source = self.memory_store.get(source_id)
                    if source.status is not MemoryStatus.APPROVED:
                        db.rollback()
                        raise LearningSourceError("memory_source_no_longer_approved")
                    if source.expires_at is not None:
                        expiry = datetime.fromisoformat(source.expires_at.replace("Z", "+00:00"))
                        if expiry.tzinfo is None or expiry <= datetime.now(timezone.utc):
                            db.rollback()
                            raise LearningSourceError("memory_source_expired")
                for source_id in current.research_ids:
                    source = self.research_registry.get(source_id)
                    if (source.review_status is not ResearchReview.APPROVED
                            or source.authorization_status != "authorized"
                            or source.license_status not in {"open_license", "public_domain", "permission_granted"}):
                        db.rollback()
                        raise LearningSourceError("research_source_no_longer_approved_or_rights_not_cleared")
                    if hashlib.sha256(source.excerpt.encode("utf-8")).hexdigest() != source.excerpt_sha256:
                        db.rollback()
                        raise LearningSourceError("research_excerpt_integrity_mismatch")
            if target not in allowed[current.status]:
                db.rollback()
                raise LearningError("illegal_learning_status_transition")
            revision = current.revision + 1
            db.execute("""UPDATE learning_proposals SET status=?,revision=?,
                reviewer_reason=?,updated_at=? WHERE proposal_id=?""",
                (target.value, revision, reason, now, proposal_id))
            db.execute("""INSERT INTO learning_events
                (proposal_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                VALUES (?,?,?,?,?,?,?)""",
                (proposal_id, revision, current.status.value, target.value,
                 reason, evidence_sha256, now))
            db.commit()
        return self.get(proposal_id)

    def history(self, proposal_id: str) -> list[dict[str, object]]:
        self.get(proposal_id)
        with closing(self._connect()) as db:
            rows = db.execute("""SELECT revision,from_status,to_status,reason,
                evidence_sha256,created_at FROM learning_events
                WHERE proposal_id=? ORDER BY revision""", (proposal_id,)).fetchall()
        return [dict(row) for row in rows]
