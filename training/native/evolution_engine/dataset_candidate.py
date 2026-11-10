"""Approval-gated dataset-candidate manifests derived from approved learning proposals.

A candidate is metadata/provenance only: this module never copies source text,
creates a training corpus, exports examples, starts training, or changes weights.
"""
from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
import hashlib
import json
from pathlib import Path
import re
import sqlite3

from .learning import LearningEngine, LearningStatus
from .memory import MemoryStatus
from .research import ResearchReview

_SHA = re.compile(r"^[0-9a-f]{64}$")


class DatasetCandidateError(RuntimeError):
    pass


class DatasetCandidateNotFoundError(DatasetCandidateError):
    pass


class DatasetCandidateRevisionConflictError(DatasetCandidateError):
    pass


class DatasetCandidateSourceError(DatasetCandidateError):
    pass


class DatasetCandidateStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    REVOKED = "revoked"


@dataclass(frozen=True)
class DatasetCandidate:
    candidate_id: str
    learning_proposal_id: str
    manifest_sha256: str
    manifest_json: str
    status: DatasetCandidateStatus
    revision: int
    reviewer_reason: str | None
    created_at: str
    updated_at: str


@dataclass(frozen=True)
class DatasetCandidateEvent:
    candidate_id: str
    revision: int
    from_status: str | None
    to_status: str
    reason: str
    evidence_sha256: str
    created_at: str


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, allow_nan=False).encode("utf-8")


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _digest(value: str, field: str) -> None:
    if not isinstance(value, str) or not _SHA.fullmatch(value):
        raise ValueError(f"{field}_must_be_lowercase_sha256")


def _identity(value: str, field: str, maximum: int = 256) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"{field}_required")


class DatasetCandidateRegistry:
    """Local SQLite registry for immutable, approval-gated candidate manifests."""

    def __init__(self, database_path: str | Path, *, learning_engine: LearningEngine,
                 timeout_seconds: float = 10.0):
        if str(database_path) == ":memory:":
            raise ValueError("dataset_candidate_registry_requires_file_backed_database")
        if not isinstance(learning_engine, LearningEngine):
            raise TypeError("dataset_candidate_registry_requires_learning_engine")
        if (isinstance(timeout_seconds, bool)
                or not isinstance(timeout_seconds, (int, float))
                or not 0 < timeout_seconds < float("inf")):
            raise ValueError("dataset_candidate_timeout_must_be_positive_and_finite")
        self.database_path = str(Path(database_path).expanduser())
        self.learning_engine = learning_engine
        self.timeout_seconds = float(timeout_seconds)
        Path(self.database_path).resolve().parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.database_path, timeout=self.timeout_seconds,
                             isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        db.execute(f"PRAGMA busy_timeout={int(self.timeout_seconds * 1000)}")
        return db

    def _initialize(self) -> None:
        with closing(self._connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=FULL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS dataset_candidates (
                    candidate_id TEXT PRIMARY KEY,
                    learning_proposal_id TEXT NOT NULL UNIQUE,
                    manifest_sha256 TEXT NOT NULL,
                    manifest_json TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN
                        ('pending','approved','rejected','revoked')),
                    revision INTEGER NOT NULL CHECK(revision >= 0),
                    reviewer_reason TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS dataset_candidate_events (
                    candidate_id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    from_status TEXT,
                    to_status TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    evidence_sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY(candidate_id, revision),
                    FOREIGN KEY(candidate_id) REFERENCES dataset_candidates(candidate_id)
                );
                CREATE TRIGGER IF NOT EXISTS dataset_candidate_payload_immutable
                BEFORE UPDATE OF learning_proposal_id, manifest_sha256, manifest_json,
                    created_at ON dataset_candidates
                BEGIN SELECT RAISE(ABORT, 'dataset_candidate_payload_immutable'); END;
                CREATE TRIGGER IF NOT EXISTS dataset_candidate_events_no_update
                BEFORE UPDATE ON dataset_candidate_events
                BEGIN SELECT RAISE(ABORT, 'dataset_candidate_events_append_only'); END;
                CREATE TRIGGER IF NOT EXISTS dataset_candidate_events_no_delete
                BEFORE DELETE ON dataset_candidate_events
                BEGIN SELECT RAISE(ABORT, 'dataset_candidate_events_append_only'); END;
            """)

    @staticmethod
    def _row(row: sqlite3.Row) -> DatasetCandidate:
        return DatasetCandidate(
            candidate_id=row["candidate_id"],
            learning_proposal_id=row["learning_proposal_id"],
            manifest_sha256=row["manifest_sha256"],
            manifest_json=row["manifest_json"],
            status=DatasetCandidateStatus(row["status"]),
            revision=row["revision"],
            reviewer_reason=row["reviewer_reason"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def _source_snapshot(self, proposal):
        if proposal.status is not LearningStatus.APPROVED:
            raise DatasetCandidateSourceError("learning_proposal_not_approved")
        memory = []
        for source_id in proposal.memory_ids:
            item = self.learning_engine.memory_store.get(source_id)
            if item.status is not MemoryStatus.APPROVED:
                raise DatasetCandidateSourceError("memory_source_not_approved")
            if item.expires_at is not None:
                expiry = datetime.fromisoformat(item.expires_at.replace("Z", "+00:00"))
                if expiry.tzinfo is None or expiry <= datetime.now(timezone.utc):
                    raise DatasetCandidateSourceError("memory_source_expired")
            memory.append({
                "id": item.memory_id, "revision": item.revision,
                "evidence_sha256": item.evidence_sha256,
                "content_sha256": hashlib.sha256(item.content.encode("utf-8")).hexdigest(),
                "source_type": item.source_type, "source_ref": item.source_ref,
            })
        research = []
        for source_id in proposal.research_ids:
            item = self.learning_engine.research_registry.get(source_id)
            if (item.review_status is not ResearchReview.APPROVED
                    or item.authorization_status != "authorized"
                    or item.license_status not in
                    {"open_license", "public_domain", "permission_granted"}):
                raise DatasetCandidateSourceError("research_source_rights_not_cleared")
            excerpt_hash = hashlib.sha256(item.excerpt.encode("utf-8")).hexdigest()
            if excerpt_hash != item.excerpt_sha256:
                raise DatasetCandidateSourceError("research_excerpt_integrity_mismatch")
            research.append({
                "id": item.record_id, "revision": item.revision,
                "source_sha256": item.source_sha256,
                "excerpt_sha256": item.excerpt_sha256,
                "license_status": item.license_status,
                "authorization_status": item.authorization_status,
                "source_url": item.source_url,
            })
        if not memory and not research:
            raise DatasetCandidateSourceError("dataset_candidate_requires_sources")
        return {"memory": memory, "research": research}

    def create_from_learning(self, proposal_id: str) -> DatasetCandidate:
        _identity(proposal_id, "learning_proposal_id", 64)
        _digest(proposal_id, "learning_proposal_id")
        proposal = self.learning_engine.get(proposal_id)
        sources = self._source_snapshot(proposal)
        manifest = {
            "schema_version": 1,
            "candidate_type": "provenance_only",
            "learning_proposal_id": proposal.proposal_id,
            "learning_payload_sha256": proposal.payload_sha256,
            "learning_source_evidence_sha256": proposal.source_evidence_sha256,
            "learning_revision": proposal.revision,
            "objective": proposal.objective,
            "rationale": proposal.rationale,
            "sources": sources,
            "training_data_exported": False,
            "training_started": False,
        }
        manifest_json = _canonical(manifest).decode("utf-8")
        manifest_sha = hashlib.sha256(manifest_json.encode("utf-8")).hexdigest()
        candidate_id = hashlib.sha256(_canonical({
            "learning_proposal_id": proposal.proposal_id,
            "manifest_sha256": manifest_sha,
        })).hexdigest()
        now = _now()
        with closing(self._connect()) as db:
            try:
                db.execute("""INSERT INTO dataset_candidates
                    (candidate_id,learning_proposal_id,manifest_sha256,manifest_json,
                     status,revision,reviewer_reason,created_at,updated_at)
                    VALUES (?,?,?,?,'pending',0,NULL,?,?)""",
                    (candidate_id, proposal.proposal_id, manifest_sha,
                     manifest_json, now, now))
                db.execute("""INSERT INTO dataset_candidate_events
                    (candidate_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                    VALUES (?,0,NULL,'pending','candidate_manifest_created',?,?)""",
                    (candidate_id, manifest_sha, now))
            except sqlite3.IntegrityError as exc:
                raise DatasetCandidateError(
                    "candidate_already_exists_or_invalid") from exc
        return self.get(candidate_id)

    def get(self, candidate_id: str) -> DatasetCandidate:
        _identity(candidate_id, "dataset_candidate_id", 64)
        _digest(candidate_id, "dataset_candidate_id")
        with closing(self._connect()) as db:
            row = db.execute("SELECT * FROM dataset_candidates WHERE candidate_id=?",
                             (candidate_id,)).fetchone()
        if row is None:
            raise DatasetCandidateNotFoundError(candidate_id)
        return self._row(row)


    def list(self, *, limit: int = 100, offset: int = 0,
             status: DatasetCandidateStatus | None = None) -> tuple[DatasetCandidate, ...]:
        """Return a stable page of candidates, optionally filtered by lifecycle state."""
        if (not isinstance(limit, int) or isinstance(limit, bool)
                or not 1 <= limit <= 1000):
            raise ValueError("dataset_candidate_limit_must_be_between_1_and_1000")
        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
            raise ValueError("dataset_candidate_offset_must_be_nonnegative")
        if status is not None and not isinstance(status, DatasetCandidateStatus):
            raise ValueError("invalid_dataset_candidate_status_filter")
        with closing(self._connect()) as db:
            if status is None:
                rows = db.execute(
                    """SELECT * FROM dataset_candidates
                       ORDER BY created_at, candidate_id LIMIT ? OFFSET ?""",
                    (limit, offset),
                ).fetchall()
            else:
                rows = db.execute(
                    """SELECT * FROM dataset_candidates WHERE status=?
                       ORDER BY created_at, candidate_id LIMIT ? OFFSET ?""",
                    (status.value, limit, offset),
                ).fetchall()
        return tuple(self._row(row) for row in rows)

    def history(self, candidate_id: str) -> tuple[DatasetCandidateEvent, ...]:
        self.get(candidate_id)
        with closing(self._connect()) as db:
            rows = db.execute("""SELECT * FROM dataset_candidate_events
                WHERE candidate_id=? ORDER BY revision""", (candidate_id,)).fetchall()
        return tuple(DatasetCandidateEvent(
            candidate_id=row["candidate_id"], revision=row["revision"],
            from_status=row["from_status"], to_status=row["to_status"],
            reason=row["reason"], evidence_sha256=row["evidence_sha256"],
            created_at=row["created_at"],
        ) for row in rows)

    def review(self, candidate_id: str, *, expected_revision: int,
               decision: str, reason: str, evidence_sha256: str,
               operator_approval: bool = False) -> DatasetCandidate:
        if operator_approval is not True:
            raise PermissionError("explicit_operator_dataset_candidate_approval_required")
        if decision not in {"approved", "rejected", "revoked"}:
            raise ValueError("invalid_dataset_candidate_decision")
        if (not isinstance(expected_revision, int) or isinstance(expected_revision, bool)
                or expected_revision < 0):
            raise ValueError("dataset_candidate_expected_revision_must_be_nonnegative")
        _identity(reason, "dataset_candidate_review_reason", 1000)
        _digest(evidence_sha256, "dataset_candidate_review_evidence_sha256")
        now = _now()
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM dataset_candidates WHERE candidate_id=?",
                             (candidate_id,)).fetchone()
            if row is None:
                db.rollback()
                raise DatasetCandidateNotFoundError(candidate_id)
            current = self._row(row)
            if current.revision != expected_revision:
                db.rollback()
                raise DatasetCandidateRevisionConflictError(
                    "dataset_candidate_revision_conflict")
            allowed = {
                DatasetCandidateStatus.PENDING: {
                    DatasetCandidateStatus.APPROVED, DatasetCandidateStatus.REJECTED},
                DatasetCandidateStatus.APPROVED: {DatasetCandidateStatus.REVOKED},
                DatasetCandidateStatus.REJECTED: set(),
                DatasetCandidateStatus.REVOKED: set(),
            }
            target = DatasetCandidateStatus(decision)
            if target not in allowed[current.status]:
                db.rollback()
                raise DatasetCandidateError("invalid_dataset_candidate_transition")
            if target is DatasetCandidateStatus.APPROVED:
                proposal = self.learning_engine.get(current.learning_proposal_id)
                current_manifest = json.loads(current.manifest_json)
                current_sources = self._source_snapshot(proposal)
                if proposal.revision != current_manifest["learning_revision"]:
                    db.rollback()
                    raise DatasetCandidateSourceError("learning_proposal_revision_changed")
                if current_sources != current_manifest["sources"]:
                    db.rollback()
                    raise DatasetCandidateSourceError("dataset_candidate_sources_changed")
                expected_manifest_sha = hashlib.sha256(
                    current.manifest_json.encode("utf-8")).hexdigest()
                if expected_manifest_sha != current.manifest_sha256:
                    db.rollback()
                    raise DatasetCandidateSourceError("dataset_candidate_manifest_integrity_mismatch")
            db.execute("""UPDATE dataset_candidates
                SET status=?,revision=revision+1,reviewer_reason=?,updated_at=?
                WHERE candidate_id=? AND revision=?""",
                (target.value, reason.strip(), now, candidate_id, expected_revision))
            db.execute("""INSERT INTO dataset_candidate_events
                (candidate_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                VALUES (?,?,?,?,?,?,?)""",
                (candidate_id, expected_revision + 1, current.status.value,
                 target.value, reason.strip(), evidence_sha256, now))
            db.commit()
        return self.get(candidate_id)
