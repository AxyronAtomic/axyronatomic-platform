"""Persistent, explicitly approved champion/rollback registry."""
from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3

from .evaluation import ComparisonResult
from .identity import MODEL_ID


class ChampionRegistryError(RuntimeError):
    pass


class ChampionNotFoundError(ChampionRegistryError):
    pass


class ChampionRevisionConflictError(ChampionRegistryError):
    pass


class ChampionPromotionRejectedError(ChampionRegistryError):
    pass


@dataclass(frozen=True)
class ChampionRecord:
    model_id: str
    experiment_id: str
    checkpoint_sha256: str
    validation_report_sha256: str
    policy_id: str
    suite_id: str
    revision: int
    promoted_at: str


@dataclass(frozen=True)
class ChampionEvent:
    revision: int
    previous_experiment_id: str | None
    promoted_experiment_id: str
    checkpoint_sha256: str
    comparison_sha256: str
    operator_approval: bool
    reason: str
    created_at: str


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class ChampionRegistry:
    """Single-model local champion pointer with append-only promotion history.

    Promotion requires a passing comparison and a separate explicit operator
    approval flag. This component never verifies checkpoint bytes or launches
    training; callers must supply independently verified evidence digests.
    """

    def __init__(self, database_path: str | Path, *, timeout_seconds: float = 10.0):
        raw = str(database_path)
        if raw == ":memory:":
            raise ValueError("champion_registry_requires_file_backed_database")
        if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float)) or not 0 < timeout_seconds < float("inf"):
            raise ValueError("registry_timeout_must_be_positive_and_finite")
        self.database_path = str(Path(raw).expanduser())
        self.timeout_seconds = float(timeout_seconds)
        Path(self.database_path).resolve().parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA synchronous=FULL")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, 1):
                raise ChampionRegistryError(f"unsupported_champion_schema_version:{version}")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS champion (
                    model_id TEXT PRIMARY KEY,
                    experiment_id TEXT NOT NULL,
                    checkpoint_sha256 TEXT NOT NULL,
                    validation_report_sha256 TEXT NOT NULL,
                    policy_id TEXT NOT NULL,
                    suite_id TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK(revision >= 0),
                    promoted_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS champion_events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    model_id TEXT NOT NULL,
                    revision INTEGER NOT NULL,
                    previous_experiment_id TEXT,
                    promoted_experiment_id TEXT NOT NULL,
                    checkpoint_sha256 TEXT NOT NULL,
                    comparison_sha256 TEXT NOT NULL,
                    operator_approval INTEGER NOT NULL CHECK(operator_approval IN (0,1)),
                    reason TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    UNIQUE(model_id, revision)
                );
                CREATE TRIGGER IF NOT EXISTS champion_events_no_update
                    BEFORE UPDATE ON champion_events
                    BEGIN SELECT RAISE(ABORT, 'champion_event_log_is_append_only'); END;
                CREATE TRIGGER IF NOT EXISTS champion_events_no_delete
                    BEFORE DELETE ON champion_events
                    BEGIN SELECT RAISE(ABORT, 'champion_event_log_is_append_only'); END;
            """)
            db.execute("PRAGMA user_version=1")

    def _connect(self):
        db = sqlite3.connect(self.database_path, timeout=self.timeout_seconds, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA busy_timeout = %d" % int(self.timeout_seconds * 1000))
        return db

    @staticmethod
    def _digest(value: str, field: str) -> None:
        if not isinstance(value, str) or len(value) != 64 or any(c not in "0123456789abcdef" for c in value):
            raise ValueError(f"{field}_must_be_lowercase_sha256")

    def current(self) -> ChampionRecord:
        with closing(self._connect()) as db:
            row = db.execute("SELECT * FROM champion WHERE model_id=?", (MODEL_ID,)).fetchone()
        if row is None:
            raise ChampionNotFoundError(MODEL_ID)
        return ChampionRecord(
            model_id=row["model_id"], experiment_id=row["experiment_id"],
            checkpoint_sha256=row["checkpoint_sha256"],
            validation_report_sha256=row["validation_report_sha256"],
            policy_id=row["policy_id"], suite_id=row["suite_id"],
            revision=row["revision"], promoted_at=row["promoted_at"],
        )

    def history(self) -> list[ChampionEvent]:
        with closing(self._connect()) as db:
            rows = db.execute(
                "SELECT * FROM champion_events WHERE model_id=? ORDER BY revision",
                (MODEL_ID,),
            ).fetchall()
        return [
            ChampionEvent(
                revision=r["revision"], previous_experiment_id=r["previous_experiment_id"],
                promoted_experiment_id=r["promoted_experiment_id"],
                checkpoint_sha256=r["checkpoint_sha256"],
                comparison_sha256=r["comparison_sha256"],
                operator_approval=bool(r["operator_approval"]),
                reason=r["reason"], created_at=r["created_at"],
            ) for r in rows
        ]

    def promote(
        self,
        *,
        experiment_id: str,
        checkpoint_sha256: str,
        validation_report_sha256: str,
        comparison: ComparisonResult,
        expected_revision: int | None,
        reason: str,
        operator_promotion_approval: bool = False,
    ) -> ChampionRecord:
        self._digest(experiment_id, "experiment_id")
        self._digest(checkpoint_sha256, "checkpoint_sha256")
        self._digest(validation_report_sha256, "validation_report_sha256")
        if not isinstance(reason, str) or not reason.strip():
            raise ValueError("promotion_reason_required")
        if operator_promotion_approval is not True:
            raise PermissionError("explicit_operator_promotion_approval_required")
        if not isinstance(comparison, ComparisonResult) or not comparison.eligible:
            raise ChampionPromotionRejectedError("candidate_comparison_not_eligible")
        if comparison.candidate_experiment_id != experiment_id:
            raise ChampionPromotionRejectedError("comparison_candidate_identity_mismatch")
        if comparison.candidate_report_sha256 != validation_report_sha256:
            raise ChampionPromotionRejectedError("candidate_validation_evidence_mismatch")
        if comparison.candidate_checkpoint_sha256 != checkpoint_sha256:
            raise ChampionPromotionRejectedError("candidate_checkpoint_evidence_mismatch")
        comparison_payload = {
            "policy_id": comparison.policy_id,
            "suite_id": comparison.suite_id,
            "incumbent_experiment_id": comparison.incumbent_experiment_id,
            "candidate_experiment_id": comparison.candidate_experiment_id,
            "incumbent_report_sha256": comparison.incumbent_report_sha256,
            "candidate_report_sha256": comparison.candidate_report_sha256,
            "incumbent_checkpoint_sha256": comparison.incumbent_checkpoint_sha256,
            "candidate_checkpoint_sha256": comparison.candidate_checkpoint_sha256,
            "eligible": comparison.eligible,
            "reasons": list(comparison.reasons),
            "comparisons": [
                {"metric": c.metric, "incumbent": c.incumbent, "candidate": c.candidate,
                 "delta": c.delta, "passed": c.passed, "reason": c.reason}
                for c in comparison.comparisons
            ],
        }
        import hashlib
        comparison_sha = hashlib.sha256(
            json.dumps(comparison_payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        ).hexdigest()
        now = _now()
        with closing(self._connect()) as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                row = db.execute("SELECT * FROM champion WHERE model_id=?", (MODEL_ID,)).fetchone()
                current_revision = None if row is None else row["revision"]
                if current_revision != expected_revision:
                    raise ChampionRevisionConflictError(
                        f"expected_champion_revision_{expected_revision}_current_{current_revision}"
                    )
                previous_id = None if row is None else row["experiment_id"]
                if comparison.incumbent_experiment_id != (previous_id or comparison.incumbent_experiment_id):
                    raise ChampionPromotionRejectedError("comparison_incumbent_identity_mismatch")
                next_revision = 0 if current_revision is None else current_revision + 1
                values = (
                    MODEL_ID, experiment_id, checkpoint_sha256, validation_report_sha256,
                    comparison.policy_id, comparison.suite_id, next_revision, now,
                )
                if row is None:
                    db.execute(
                        "INSERT INTO champion VALUES (?,?,?,?,?,?,?,?)", values
                    )
                else:
                    db.execute(
                        """UPDATE champion SET experiment_id=?, checkpoint_sha256=?,
                           validation_report_sha256=?, policy_id=?, suite_id=?,
                           revision=?, promoted_at=? WHERE model_id=? AND revision=?""",
                        (experiment_id, checkpoint_sha256, validation_report_sha256,
                         comparison.policy_id, comparison.suite_id, next_revision, now,
                         MODEL_ID, current_revision),
                    )
                db.execute(
                    """INSERT INTO champion_events
                    (model_id, revision, previous_experiment_id, promoted_experiment_id,
                     checkpoint_sha256, comparison_sha256, operator_approval, reason, created_at)
                    VALUES (?,?,?,?,?,?,?,?,?)""",
                    (MODEL_ID, next_revision, previous_id, experiment_id, checkpoint_sha256,
                     comparison_sha, 1, reason.strip(), now),
                )
                db.commit()
            except Exception:
                db.rollback()
                raise
        return self.current()
