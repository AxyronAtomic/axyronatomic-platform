"""SQLite-backed, transactional registry for AXYRON ATOMIC experiments.

This registry persists experiment metadata and append-only lifecycle events.
It never launches jobs, accesses checkpoints, or starts training.
"""
from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3

from .experiment import (
    ExperimentRecord,
    ExperimentSpec,
    ExperimentState,
    experiment_record_to_dict,
    transition_experiment,
)

_SCHEMA_VERSION = 1
_STATES = {state.value: state for state in ExperimentState}


class ExperimentRegistryError(RuntimeError):
    """Base exception for registry operations."""


class ExperimentAlreadyExistsError(ExperimentRegistryError):
    pass


class ExperimentNotFoundError(ExperimentRegistryError):
    pass


class ExperimentRevisionConflictError(ExperimentRegistryError):
    pass


class ExperimentRegistrySchemaError(ExperimentRegistryError):
    pass


@dataclass(frozen=True)
class ExperimentEvent:
    experiment_id: str
    revision: int
    from_state: str | None
    to_state: str
    reason: str
    operator_execution_grant: bool
    evidence_sha256: str | None
    created_at: str


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def _record_from_payload(payload: dict) -> ExperimentRecord:
    spec_data = payload["spec"]
    spec = ExperimentSpec(
        source_commit=spec_data["source_commit"],
        config=spec_data["config"],
        seed=spec_data["seed"],
        corpus_sha256=spec_data["corpus_sha256"],
        tokenizer_sha256=spec_data["tokenizer_sha256"],
        parent_checkpoint_sha256=spec_data.get("parent_checkpoint_sha256"),
        model_name=spec_data["model_name"],
        training_splits=tuple(spec_data["training_splits"]),
        selection_splits=tuple(spec_data["selection_splits"]),
    )
    record = ExperimentRecord(
        spec=spec,
        state=_STATES[payload["state"]],
        revision=payload["revision"],
        decision_log=tuple(payload["decision_log"]),
        evidence_sha256=tuple(payload["evidence_sha256"]),
    )
    record.validate()
    if record.experiment_id != payload["experiment_id"]:
        raise ExperimentRegistrySchemaError("stored_experiment_identity_mismatch")
    return record


class ExperimentRegistry:
    """A small local SQLite registry with CAS revisions and an append-only log.

    Each operation opens its own connection, making instances safe to share
    between threads/processes that use the same database file. SQLite serializes
    writers; revision checks prevent stale clients from overwriting newer state.
    """

    def __init__(self, database_path: str | Path, *, timeout_seconds: float = 10.0):
        raw_path = str(database_path)
        if raw_path == ":memory:":
            raise ValueError("persistent_registry_requires_file_backed_database")
        if (
            not isinstance(timeout_seconds, (int, float))
            or isinstance(timeout_seconds, bool)
            or not 0 < timeout_seconds < float("inf")
        ):
            raise ValueError("registry_timeout_must_be_positive_and_finite")
        self.database_path = str(Path(raw_path).expanduser())
        self.timeout_seconds = float(timeout_seconds)
        Path(self.database_path).resolve().parent.mkdir(
            parents=True, exist_ok=True
        )
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(
            self.database_path,
            timeout=self.timeout_seconds,
            isolation_level=None,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute(f"PRAGMA busy_timeout = {int(self.timeout_seconds * 1000)}")
        return connection

    def _initialize(self) -> None:
        with closing(self._connect()) as connection:
            if self.database_path != ":memory:":
                connection.execute("PRAGMA journal_mode = WAL")
                connection.execute("PRAGMA synchronous = FULL")
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version not in (0, _SCHEMA_VERSION):
                raise ExperimentRegistrySchemaError(
                    f"unsupported_registry_schema_version:{version}"
                )
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS experiments (
                    experiment_id TEXT PRIMARY KEY,
                    spec_json TEXT NOT NULL,
                    state TEXT NOT NULL,
                    revision INTEGER NOT NULL CHECK (revision >= 0),
                    decision_log_json TEXT NOT NULL,
                    evidence_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS experiment_events (
                    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    experiment_id TEXT NOT NULL REFERENCES experiments(experiment_id),
                    revision INTEGER NOT NULL CHECK (revision >= 0),
                    from_state TEXT,
                    to_state TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    operator_execution_grant INTEGER NOT NULL CHECK (
                        operator_execution_grant IN (0, 1)
                    ),
                    evidence_sha256 TEXT,
                    created_at TEXT NOT NULL,
                    UNIQUE (experiment_id, revision)
                );
                CREATE INDEX IF NOT EXISTS idx_experiments_state_updated
                    ON experiments(state, updated_at);
                CREATE INDEX IF NOT EXISTS idx_experiment_events_experiment
                    ON experiment_events(experiment_id, revision);
                CREATE TRIGGER IF NOT EXISTS experiment_events_no_update
                    BEFORE UPDATE ON experiment_events
                    BEGIN
                        SELECT RAISE(ABORT, 'experiment_event_log_is_append_only');
                    END;
                CREATE TRIGGER IF NOT EXISTS experiment_events_no_delete
                    BEFORE DELETE ON experiment_events
                    BEGIN
                        SELECT RAISE(ABORT, 'experiment_event_log_is_append_only');
                    END;
                """
            )
            connection.execute(f"PRAGMA user_version = {_SCHEMA_VERSION}")

    @staticmethod
    def _encode(value: object) -> str:
        return json.dumps(
            value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
            allow_nan=False,
        )

    @staticmethod
    def _decode_record(row: sqlite3.Row) -> ExperimentRecord:
        payload = {
            "experiment_id": row["experiment_id"],
            "spec": json.loads(row["spec_json"]),
            "state": row["state"],
            "revision": row["revision"],
            "decision_log": json.loads(row["decision_log_json"]),
            "evidence_sha256": json.loads(row["evidence_json"]),
        }
        return _record_from_payload(payload)

    def create(self, record: ExperimentRecord) -> ExperimentRecord:
        """Insert a new proposed record; duplicate identities are never replaced."""
        record.validate()
        if (
            record.state is not ExperimentState.PROPOSED
            or record.revision != 0
            or record.decision_log
            or record.evidence_sha256
        ):
            raise ValueError("registry_create_requires_pristine_proposed_record")
        payload = experiment_record_to_dict(record)
        now = _utc_now()
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                connection.execute(
                    """INSERT INTO experiments
                    (experiment_id, spec_json, state, revision, decision_log_json,
                     evidence_json, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        record.experiment_id,
                        self._encode(payload["spec"]),
                        record.state.value,
                        record.revision,
                        "[]",
                        "[]",
                        now,
                        now,
                    ),
                )
                connection.execute(
                    """INSERT INTO experiment_events
                    (experiment_id, revision, from_state, to_state, reason,
                     operator_execution_grant, evidence_sha256, created_at)
                    VALUES (?, 0, NULL, ?, ?, 0, NULL, ?)""",
                    (record.experiment_id, record.state.value, "experiment_created", now),
                )
                connection.commit()
            except sqlite3.IntegrityError as exc:
                connection.rollback()
                if "experiments.experiment_id" in str(exc) or "UNIQUE constraint failed" in str(exc):
                    raise ExperimentAlreadyExistsError(record.experiment_id) from exc
                raise
            except Exception:
                connection.rollback()
                raise
        return record

    def get(self, experiment_id: str) -> ExperimentRecord:
        with closing(self._connect()) as connection:
            row = connection.execute(
                "SELECT * FROM experiments WHERE experiment_id = ?",
                (experiment_id,),
            ).fetchone()
        if row is None:
            raise ExperimentNotFoundError(experiment_id)
        return self._decode_record(row)

    def transition(
        self,
        experiment_id: str,
        target: ExperimentState,
        *,
        expected_revision: int,
        reason: str,
        operator_execution_grant: bool = False,
        evidence_sha256: str | None = None,
    ) -> ExperimentRecord:
        """Apply a legal transition only if the caller's revision is current."""
        with closing(self._connect()) as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                row = connection.execute(
                    "SELECT * FROM experiments WHERE experiment_id = ?",
                    (experiment_id,),
                ).fetchone()
                if row is None:
                    raise ExperimentNotFoundError(experiment_id)
                current = self._decode_record(row)
                if current.revision != expected_revision:
                    raise ExperimentRevisionConflictError(
                        f"expected_revision_{expected_revision}_but_current_is_{current.revision}"
                    )
                updated = transition_experiment(
                    current,
                    target,
                    reason=reason,
                    operator_execution_grant=operator_execution_grant,
                    evidence_sha256=evidence_sha256,
                )
                now = _utc_now()
                cursor = connection.execute(
                    """UPDATE experiments
                    SET state = ?, revision = ?, decision_log_json = ?,
                        evidence_json = ?, updated_at = ?
                    WHERE experiment_id = ? AND revision = ?""",
                    (
                        updated.state.value,
                        updated.revision,
                        self._encode(list(updated.decision_log)),
                        self._encode(list(updated.evidence_sha256)),
                        now,
                        experiment_id,
                        expected_revision,
                    ),
                )
                if cursor.rowcount != 1:
                    raise ExperimentRevisionConflictError("experiment_revision_changed")
                connection.execute(
                    """INSERT INTO experiment_events
                    (experiment_id, revision, from_state, to_state, reason,
                     operator_execution_grant, evidence_sha256, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        experiment_id,
                        updated.revision,
                        current.state.value,
                        updated.state.value,
                        reason.strip(),
                        int(operator_execution_grant),
                        evidence_sha256,
                        now,
                    ),
                )
                connection.commit()
                return updated
            except Exception:
                connection.rollback()
                raise

    def list(
        self,
        *,
        state: ExperimentState | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[ExperimentRecord]:
        if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= 1000:
            raise ValueError("registry_limit_must_be_between_1_and_1000")
        if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
            raise ValueError("registry_offset_must_be_nonnegative")
        if state is not None and not isinstance(state, ExperimentState):
            raise ValueError("invalid_experiment_state_filter")
        query = "SELECT * FROM experiments"
        parameters: list[object] = []
        if state is not None:
            query += " WHERE state = ?"
            parameters.append(state.value)
        query += " ORDER BY created_at, experiment_id LIMIT ? OFFSET ?"
        parameters.extend((limit, offset))
        with closing(self._connect()) as connection:
            rows = connection.execute(query, parameters).fetchall()
        return [self._decode_record(row) for row in rows]

    def history(self, experiment_id: str) -> list[ExperimentEvent]:
        with closing(self._connect()) as connection:
            exists = connection.execute(
                "SELECT 1 FROM experiments WHERE experiment_id = ?",
                (experiment_id,),
            ).fetchone()
            if exists is None:
                raise ExperimentNotFoundError(experiment_id)
            rows = connection.execute(
                """SELECT experiment_id, revision, from_state, to_state, reason,
                          operator_execution_grant, evidence_sha256, created_at
                   FROM experiment_events WHERE experiment_id = ?
                   ORDER BY revision""",
                (experiment_id,),
            ).fetchall()
        return [
            ExperimentEvent(
                experiment_id=row["experiment_id"],
                revision=row["revision"],
                from_state=row["from_state"],
                to_state=row["to_state"],
                reason=row["reason"],
                operator_execution_grant=bool(row["operator_execution_grant"]),
                evidence_sha256=row["evidence_sha256"],
                created_at=row["created_at"],
            )
            for row in rows
        ]
