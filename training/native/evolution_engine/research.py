"""Source-grounded, approval-gated research evidence registry.

This module records source metadata and captured excerpts supplied by an
authorized collector. It never fetches URLs, bypasses access controls, crawls,
or feeds model training. Records are ineligible for retrieval until human
review confirms both source-use authorization and a usable rights status.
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
from urllib.parse import urlsplit


_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_LICENSE = {"open_license", "public_domain", "permission_granted", "restricted", "unknown"}
_AUTHORIZATION = {"authorized", "not_authorized", "pending"}
_REVIEW = {"pending", "approved", "rejected"}
_ALLOWED_SCHEMES = {"https"}


class ResearchError(RuntimeError):
    pass


class ResearchNotFoundError(ResearchError):
    pass


class ResearchRevisionConflictError(ResearchError):
    pass


class ResearchRightsError(ResearchError):
    pass


class ResearchReview(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"


@dataclass(frozen=True)
class ResearchRecord:
    record_id: str
    task_id: str
    title: str
    source_url: str
    publisher: str
    author: str
    excerpt: str
    excerpt_sha256: str
    source_sha256: str
    license_status: str
    authorization_status: str
    review_status: ResearchReview
    reviewer_reason: str | None
    created_at: str
    revision: int


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _identity(value: str, field: str, maximum: int = 512) -> None:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"{field}_required")


def _sha(value: str, field: str) -> None:
    if not isinstance(value, str) or not _SHA256.fullmatch(value):
        raise ValueError(f"{field}_must_be_lowercase_sha256")


def _validate_url(value: str) -> str:
    _identity(value, "source_url", 2048)
    parts = urlsplit(value.strip())
    if (parts.scheme.lower() not in _ALLOWED_SCHEMES or not parts.hostname
            or parts.username is not None or parts.password is not None
            or parts.fragment):
        raise ValueError("source_url_must_be_canonical_https_without_credentials_or_fragment")
    return value.strip()


def _record_id(*, task_id: str, title: str, source_url: str,
               excerpt_sha256: str, source_sha256: str, created_at: str) -> str:
    value = {
        "task_id": task_id, "title": title, "source_url": source_url,
        "excerpt_sha256": excerpt_sha256, "source_sha256": source_sha256,
        "created_at": created_at,
    }
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"),
                     ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class ResearchRegistry:
    """Local source/evidence registry. No crawler, web client or training hook."""

    def __init__(self, database_path: str | Path, *, timeout_seconds: float = 10.0):
        if str(database_path) == ":memory:":
            raise ValueError("research_registry_requires_file_backed_database")
        if (isinstance(timeout_seconds, bool)
                or not isinstance(timeout_seconds, (int, float))
                or not 0 < timeout_seconds < float("inf")):
            raise ValueError("research_timeout_must_be_positive_and_finite")
        self.database_path = str(Path(database_path).expanduser())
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
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, 1):
                raise ResearchError(f"unsupported_research_schema_version:{version}")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS research_records (
                    record_id TEXT PRIMARY KEY,
                    task_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    source_url TEXT NOT NULL,
                    publisher TEXT NOT NULL,
                    author TEXT NOT NULL,
                    excerpt TEXT NOT NULL,
                    excerpt_sha256 TEXT NOT NULL,
                    source_sha256 TEXT NOT NULL,
                    license_status TEXT NOT NULL CHECK(license_status IN
                        ('open_license','public_domain','permission_granted','restricted','unknown')),
                    authorization_status TEXT NOT NULL CHECK(authorization_status IN
                        ('authorized','not_authorized','pending')),
                    review_status TEXT NOT NULL CHECK(review_status IN
                        ('pending','approved','rejected')),
                    reviewer_reason TEXT,
                    created_at TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK(revision >= 0)
                );
                CREATE TABLE IF NOT EXISTS research_events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    record_id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    from_status TEXT,
                    to_status TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    evidence_sha256 TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(record_id, revision)
                );
                CREATE TRIGGER IF NOT EXISTS research_payload_immutable
                    BEFORE UPDATE OF task_id,title,source_url,publisher,author,excerpt,
                        excerpt_sha256,source_sha256,license_status,authorization_status,created_at
                    ON research_records
                    BEGIN SELECT RAISE(ABORT, 'research_source_payload_is_immutable'); END;
                CREATE TRIGGER IF NOT EXISTS research_events_no_update
                    BEFORE UPDATE ON research_events
                    BEGIN SELECT RAISE(ABORT, 'research_event_log_is_append_only'); END;
                CREATE TRIGGER IF NOT EXISTS research_events_no_delete
                    BEFORE DELETE ON research_events
                    BEGIN SELECT RAISE(ABORT, 'research_event_log_is_append_only'); END;
                CREATE INDEX IF NOT EXISTS idx_research_review_task
                    ON research_records(review_status, task_id, created_at);
            """)
            db.execute("PRAGMA user_version=1")

    @staticmethod
    def _row(row: sqlite3.Row) -> ResearchRecord:
        return ResearchRecord(
            record_id=row["record_id"], task_id=row["task_id"], title=row["title"],
            source_url=row["source_url"], publisher=row["publisher"],
            author=row["author"], excerpt=row["excerpt"],
            excerpt_sha256=row["excerpt_sha256"], source_sha256=row["source_sha256"],
            license_status=row["license_status"],
            authorization_status=row["authorization_status"],
            review_status=ResearchReview(row["review_status"]),
            reviewer_reason=row["reviewer_reason"], created_at=row["created_at"],
            revision=row["revision"],
        )

    def add_source(self, *, task_id: str, title: str, source_url: str,
                   publisher: str, author: str, excerpt: str,
                   source_sha256: str, license_status: str = "unknown",
                   authorization_status: str = "pending") -> ResearchRecord:
        _identity(task_id, "research_task_id", 256)
        _identity(title, "research_title", 500)
        _identity(publisher, "research_publisher", 256)
        _identity(author, "research_author", 256)
        _identity(excerpt, "research_excerpt", 20_000)
        url = _validate_url(source_url)
        _sha(source_sha256, "research_source_sha256")
        if license_status not in _LICENSE:
            raise ValueError("invalid_research_license_status")
        if authorization_status not in _AUTHORIZATION:
            raise ValueError("invalid_research_authorization_status")
        clean_excerpt = excerpt.strip()
        excerpt_sha = hashlib.sha256(clean_excerpt.encode("utf-8")).hexdigest()
        created = _utc_now()
        clean_task, clean_title = task_id.strip(), title.strip()
        record_id = _record_id(task_id=clean_task, title=clean_title,
            source_url=url, excerpt_sha256=excerpt_sha,
            source_sha256=source_sha256, created_at=created)
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                db.execute("""INSERT INTO research_records
                    (record_id,task_id,title,source_url,publisher,author,excerpt,
                     excerpt_sha256,source_sha256,license_status,authorization_status,
                     review_status,reviewer_reason,created_at,revision)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',NULL,?,0)""",
                    (record_id, clean_task, clean_title, url, publisher.strip(),
                     author.strip(), clean_excerpt, excerpt_sha, source_sha256,
                     license_status, authorization_status, created))
                db.execute("""INSERT INTO research_events
                    (record_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                    VALUES (?,0,NULL,'pending','source_captured_pending_review',?,?)""",
                    (record_id, excerpt_sha, created))
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get(record_id)

    def get(self, record_id: str) -> ResearchRecord:
        with closing(self._connect()) as db:
            row = db.execute("SELECT * FROM research_records WHERE record_id=?",
                             (record_id,)).fetchone()
        if row is None:
            raise ResearchNotFoundError(record_id)
        return self._row(row)

    def review(self, record_id: str, *, expected_revision: int,
               decision: str, reason: str, evidence_sha256: str,
               operator_approval: bool = False) -> ResearchRecord:
        if operator_approval is not True:
            raise PermissionError("explicit_operator_review_approval_required")
        if decision not in {"approved", "rejected"}:
            raise ValueError("research_decision_must_be_approved_or_rejected")
        if (not isinstance(expected_revision, int) or isinstance(expected_revision, bool)
                or expected_revision < 0):
            raise ValueError("expected_revision_must_be_nonnegative_integer")
        _identity(reason, "research_review_reason", 1000)
        _sha(evidence_sha256, "research_review_evidence_sha256")
        now = _utc_now()
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                row = db.execute("SELECT * FROM research_records WHERE record_id=?",
                                 (record_id,)).fetchone()
                if row is None:
                    raise ResearchNotFoundError(record_id)
                current = self._row(row)
                if current.revision != expected_revision:
                    raise ResearchRevisionConflictError("research_revision_conflict")
                if current.review_status is not ResearchReview.PENDING:
                    raise ValueError("research_record_already_reviewed")
                if decision == "approved" and (
                    current.license_status not in {"open_license", "public_domain", "permission_granted"}
                    or current.authorization_status != "authorized"
                ):
                    raise ResearchRightsError(
                        "approval_requires_usable_rights_status_and_explicit_authorization"
                    )
                db.execute("""UPDATE research_records
                    SET review_status=?,reviewer_reason=?,revision=revision+1
                    WHERE record_id=? AND revision=?""",
                    (decision, reason.strip(), record_id, expected_revision))
                db.execute("""INSERT INTO research_events
                    (record_id,revision,from_status,to_status,reason,evidence_sha256,created_at)
                    VALUES (?,?,?,?,?,?,?)""",
                    (record_id, expected_revision + 1, "pending", decision,
                     reason.strip(), evidence_sha256, now))
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.get(record_id)

    def retrieve_approved(self, *, task_id: str, limit: int = 20) -> list[ResearchRecord]:
        _identity(task_id, "research_task_id", 256)
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 100:
            raise ValueError("research_limit_must_be_between_1_and_100")
        with closing(self._connect()) as db:
            rows = db.execute("""SELECT * FROM research_records
                WHERE task_id=? AND review_status='approved'
                AND authorization_status='authorized'
                AND license_status IN ('open_license','public_domain','permission_granted')
                ORDER BY created_at,record_id LIMIT ?""",
                (task_id, limit)).fetchall()
        records = [self._row(row) for row in rows]
        for record in records:
            actual = hashlib.sha256(record.excerpt.encode("utf-8")).hexdigest()
            if actual != record.excerpt_sha256:
                raise ResearchError("research_excerpt_integrity_check_failed")
        return records

    def history(self, record_id: str) -> list[dict[str, object]]:
        with closing(self._connect()) as db:
            rows = db.execute("""SELECT revision,from_status,to_status,reason,
                evidence_sha256,created_at FROM research_events
                WHERE record_id=? ORDER BY revision""", (record_id,)).fetchall()
        if not rows:
            raise ResearchNotFoundError(record_id)
        return [dict(row) for row in rows]
