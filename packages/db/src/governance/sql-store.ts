import type Database from "better-sqlite3";
import type pg from "pg";
import type {
  AuthorizationApprovalRecord,
  AuthorizationDecisionRecord,
  AuthorizationGrantRecord,
  AuthorizationRequestRecord,
  CycleRecord,
  CycleTransitionRecord,
  EvidenceClass,
  EvidenceRecord,
  EvidenceVerificationRecord,
  GovernanceActorRecord,
  GovernanceStore,
  GovernanceTransaction,
  ReplayNonceRecord,
} from "@axyron/aee-contracts";

type Row = Record<string, unknown>;
type Params = unknown[];

export type GovernanceStoreErrorCode = "unique_violation" | "unavailable";

export class GovernanceStoreError extends Error {
  readonly code: GovernanceStoreErrorCode;
  constructor(code: GovernanceStoreErrorCode, cause?: unknown) {
    super(code === "unique_violation" ? "governance_unique_violation" : "governance_store_unavailable", {
      cause,
    });
    this.name = "GovernanceStoreError";
    this.code = code;
  }
}

function isUniqueViolation(error: unknown): boolean {
  const value = error as { code?: unknown; message?: unknown };
  return value?.code === "23505"
    || /UNIQUE constraint failed|duplicate key value/i.test(String(value?.message ?? ""));
}

function wrap(error: unknown): never {
  if (error instanceof GovernanceStoreError) throw error;
  if (isUniqueViolation(error)) throw new GovernanceStoreError("unique_violation", error);
  // Domain errors from authorization/evidence/cycle services carry a stable
  // snake_case code. Preserve them so callers can distinguish denial from a
  // persistence outage; never convert a security denial into a generic error.
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.includes("_") && code !== "unique_violation") throw error;
  throw new GovernanceStoreError("unavailable", error);
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string") throw new GovernanceStoreError("unavailable", new Error(`invalid_${field}`));
  return value;
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : text(value, "nullable_text");
}

function number(value: unknown, field: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new GovernanceStoreError("unavailable", new Error(`invalid_${field}`));
  return parsed;
}

function date(value: unknown, field: string): Date {
  return new Date(number(value, field));
}

function nullableDate(value: unknown, field: string): Date | null {
  return value === null || value === undefined ? null : date(value, field);
}

function bool(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function parseJson<T>(value: unknown, field: string): T {
  if (typeof value !== "string") throw new GovernanceStoreError("unavailable", new Error(`invalid_json_${field}`));
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    throw new GovernanceStoreError("unavailable", error);
  }
}

function stringify(value: unknown, field: string): string {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error(`undefined_${field}`);
    return encoded;
  } catch (error) {
    throw new GovernanceStoreError("unavailable", error);
  }
}

function assertLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new GovernanceStoreError("unavailable", new Error("invalid_limit"));
  }
  return limit;
}

function assertOffset(offset: number): number {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new GovernanceStoreError("unavailable", new Error("invalid_offset"));
  }
  return offset;
}

function mapActor(row: Row): GovernanceActorRecord {
  return { id: text(row.id, "actor_id"), role: text(row.role, "actor_role"), status: text(row.status, "actor_status") };
}

function mapGrant(row: Row): AuthorizationGrantRecord {
  return {
    id: text(row.id, "grant_id"),
    actorId: text(row.actor_id, "grant_actor"),
    permission: text(row.permission, "grant_permission"),
    resourceType: text(row.resource_type, "grant_resource_type"),
    resourceId: text(row.resource_id, "grant_resource_id"),
    grantedBy: text(row.granted_by, "grant_granted_by"),
    reason: text(row.reason, "grant_reason"),
    idempotencyKey: text(row.idempotency_key, "grant_idempotency"),
    maxUses: number(row.max_uses, "grant_max_uses"),
    usedCount: number(row.used_count, "grant_used_count"),
    validFrom: date(row.valid_from_ms, "grant_valid_from"),
    expiresAt: date(row.expires_at_ms, "grant_expires_at"),
    revokedAt: nullableDate(row.revoked_at_ms, "grant_revoked_at"),
    revokedBy: nullableText(row.revoked_by),
    revokedReason: nullableText(row.revoked_reason),
    createdAt: date(row.created_at_ms, "grant_created_at"),
  };
}

function mapRequest(row: Row): AuthorizationRequestRecord {
  return {
    id: text(row.id, "request_id"),
    actorId: text(row.actor_id, "request_actor"),
    engine: text(row.engine, "request_engine") as AuthorizationRequestRecord["engine"],
    action: text(row.action, "request_action"),
    permission: text(row.permission, "request_permission"),
    risk: text(row.risk, "request_risk") as AuthorizationRequestRecord["risk"],
    resourceType: text(row.resource_type, "request_resource_type"),
    resourceId: text(row.resource_id, "request_resource_id"),
    payloadHash: text(row.payload_hash, "request_payload_hash"),
    nonce: text(row.nonce, "request_nonce"),
    idempotencyKey: text(row.idempotency_key, "request_idempotency"),
    requestHash: text(row.request_hash, "request_hash"),
    status: text(row.status, "request_status") as AuthorizationRequestRecord["status"],
    decision: text(row.decision, "request_decision") as AuthorizationRequestRecord["decision"],
    reason: text(row.reason, "request_reason"),
    approvalsRequired: number(row.approvals_required, "request_approvals_required"),
    approvalsReceived: number(row.approvals_received, "request_approvals_received"),
    grantId: nullableText(row.grant_id),
    createdAt: date(row.created_at_ms, "request_created_at"),
    expiresAt: date(row.expires_at_ms, "request_expires_at"),
    decidedAt: nullableDate(row.decided_at_ms, "request_decided_at"),
    consumedAt: nullableDate(row.consumed_at_ms, "request_consumed_at"),
    meta: row.meta_json === null || row.meta_json === undefined ? null : parseJson(row.meta_json, "request_meta"),
  };
}

function mapApproval(row: Row): AuthorizationApprovalRecord {
  return {
    id: text(row.id, "approval_id"),
    requestId: text(row.request_id, "approval_request"),
    approverId: text(row.approver_id, "approval_approver"),
    decision: text(row.decision, "approval_decision") as AuthorizationApprovalRecord["decision"],
    nonce: text(row.nonce, "approval_nonce"),
    comment: nullableText(row.comment),
    createdAt: date(row.created_at_ms, "approval_created_at"),
    expiresAt: date(row.expires_at_ms, "approval_expires_at"),
  };
}

function mapDecision(row: Row): AuthorizationDecisionRecord {
  return {
    id: text(row.id, "decision_id"),
    requestId: text(row.request_id, "decision_request"),
    actorId: text(row.actor_id, "decision_actor"),
    action: text(row.action, "decision_action"),
    decision: text(row.decision, "decision_value") as AuthorizationDecisionRecord["decision"],
    reason: text(row.reason, "decision_reason"),
    policy: parseJson(row.policy_json, "decision_policy"),
    previousHash: nullableText(row.previous_hash),
    entryHash: text(row.entry_hash, "decision_hash"),
    createdAt: date(row.created_at_ms, "decision_created_at"),
  };
}

function mapEvidence(row: Row): EvidenceRecord {
  const attestation = row.attestation_json === null || row.attestation_json === undefined
    ? null : parseJson<EvidenceRecord["attestation"]>(row.attestation_json, "evidence_attestation");
  return {
    id: text(row.id, "evidence_id"),
    artifactId: text(row.artifact_id, "evidence_artifact"),
    artifactType: text(row.artifact_type, "evidence_artifact_type"),
    commitSha: text(row.commit_sha, "evidence_commit"),
    artifactHash: text(row.artifact_hash, "evidence_artifact_hash"),
    fileHashes: parseJson(row.file_hashes_json, "evidence_file_hashes"),
    declaredProvenance: parseJson(row.declared_provenance_json ?? row.provenance_json ?? "{}", "evidence_declared_provenance"),
    verifiedProvenance: parseJson(row.verified_provenance_json ?? "{}", "evidence_verified_provenance"),
    declaredExecutorIdentity: nullableText(row.declared_executor_identity ?? row.executor_identity),
    verifiedExecutorIdentity: nullableText(row.verified_executor_identity),
    environment: parseJson(row.environment_json, "evidence_environment"),
    command: text(row.command, "evidence_command"),
    rawResult: parseJson(row.raw_result_json, "evidence_result"),
    evidenceClass: text(row.evidence_class, "evidence_class") as EvidenceClass,
    createdByActorId: text(row.created_by_actor_id ?? row.generated_by, "evidence_creator"),
    createdBySessionId: text(row.created_by_session_id ?? "legacy-unverified-session", "evidence_creator_session"),
    declaredGeneratedBy: nullableText(row.declared_generated_by),
    attestation,
    trustLevel: text(row.trust_level ?? "local_untrusted", "evidence_trust_level") as EvidenceRecord["trustLevel"],
    attestationHash: nullableText(row.attestation_hash),
    metadata: row.metadata_json === null || row.metadata_json === undefined
      ? null : parseJson(row.metadata_json, "evidence_metadata"),
    evidenceHash: text(row.evidence_hash, "evidence_hash"),
    createdAt: date(row.created_at_ms, "evidence_created_at"),
  };
}

function mapVerification(row: Row): EvidenceVerificationRecord {
  return {
    id: text(row.id, "verification_id"),
    evidenceId: text(row.evidence_id, "verification_evidence"),
    verifierActorId: text(row.verifier_actor_id ?? row.verifier_identity, "verification_verifier"),
    verifierSessionId: text(row.verifier_session_id ?? "legacy-unverified-session", "verification_session"),
    verifierVersion: text(row.verifier_version, "verification_version"),
    targetArtifactId: text(row.target_artifact_id, "verification_artifact"),
    targetCommitSha: text(row.target_commit_sha, "verification_commit"),
    expectedEvidenceHash: text(row.expected_evidence_hash, "verification_expected_hash"),
    actualEvidenceHash: text(row.actual_evidence_hash, "verification_actual_hash"),
    status: text(row.status, "verification_status") as EvidenceVerificationRecord["status"],
    checks: parseJson(row.checks_json, "verification_checks"),
    reason: text(row.reason, "verification_reason"),
    createdAt: date(row.created_at_ms, "verification_created_at"),
  };
}

function mapCycle(row: Row): CycleRecord {
  return {
    id: text(row.id, "cycle_id"),
    correlationId: text(row.correlation_id, "cycle_correlation"),
    state: text(row.state, "cycle_state") as CycleRecord["state"],
    status: text(row.status, "cycle_status") as CycleRecord["status"],
    createdBy: text(row.created_by, "cycle_created_by"),
    idempotencyKey: text(row.idempotency_key, "cycle_idempotency"),
    budget: parseJson(row.budget_json, "cycle_budget"),
    timeoutAt: date(row.timeout_at_ms, "cycle_timeout"),
    pauseRequested: bool(row.pause_requested),
    cancelRequested: bool(row.cancel_requested),
    version: number(row.version, "cycle_version"),
    lastError: nullableText(row.last_error),
    createdAt: date(row.created_at_ms, "cycle_created_at"),
    updatedAt: date(row.updated_at_ms, "cycle_updated_at"),
  };
}

function mapTransition(row: Row): CycleTransitionRecord {
  return {
    id: text(row.id, "transition_id"),
    cycleId: text(row.cycle_id, "transition_cycle"),
    stepKey: text(row.step_key, "transition_step"),
    fromState: text(row.from_state, "transition_from") as CycleTransitionRecord["fromState"],
    toState: text(row.to_state, "transition_to") as CycleTransitionRecord["toState"],
    phase: text(row.phase, "transition_phase"),
    engine: text(row.engine, "transition_engine") as CycleTransitionRecord["engine"],
    actor: text(row.actor, "transition_actor"),
    reason: text(row.reason, "transition_reason"),
    output: row.output_json === null || row.output_json === undefined
      ? null : parseJson(row.output_json, "transition_output"),
    previousHash: nullableText(row.previous_hash),
    entryHash: text(row.entry_hash, "transition_hash"),
    createdAt: date(row.created_at_ms, "transition_created_at"),
  };
}

interface SqlConnection {
  all<T = Row>(sql: string, params?: Params): Promise<T[]>;
  get<T = Row>(sql: string, params?: Params): Promise<T | undefined>;
  run(sql: string, params?: Params): Promise<{ changes: number }>;
  lockGovernanceWrites(): Promise<void>;
}

function sqliteConnection(db: Database.Database): SqlConnection {
  return {
    all: async <T = Row>(sql: string, params: Params = []) => db.prepare(sql).all(...params) as T[],
    get: async <T = Row>(sql: string, params: Params = []) => db.prepare(sql).get(...params) as T | undefined,
    run: async (sql: string, params: Params = []) => ({ changes: db.prepare(sql).run(...params).changes }),
    lockGovernanceWrites: async () => {},
  };
}

function postgresSql(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

function postgresConnection(source: pg.Pool | pg.PoolClient): SqlConnection {
  return {
    all: async <T = Row>(sql: string, params: Params = []) => (await source.query(postgresSql(sql), params)).rows as T[],
    get: async <T = Row>(sql: string, params: Params = []) => (await source.query(postgresSql(sql), params)).rows[0] as T | undefined,
    run: async (sql: string, params: Params = []) => {
      const result = await source.query(postgresSql(sql), params);
      return { changes: result.rowCount ?? 0 };
    },
    // Transaction-scoped global lock serializes approval counts and audit-chain
    // appends across all PostgreSQL clients, including caller-owned transactions.
    lockGovernanceWrites: async () => {
      await source.query("SELECT pg_advisory_xact_lock(1094795585, 1162102597)");
    },
  };
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(work: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => { release = resolve; });
    const previous = this.tail;
    this.tail = previous.then(() => next);
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
}

function createTransaction(connection: SqlConnection): GovernanceTransaction {
  return {
    getActor: async (actorId) => {
      const row = await connection.get("SELECT id, role, status FROM users WHERE id=?", [actorId]);
      return row ? mapActor(row) : null;
    },

    findRequestByNonce: async (actorId, nonce) => {
      const row = await connection.get("SELECT * FROM aee_auth_requests WHERE actor_id=? AND nonce=?", [actorId, nonce]);
      return row ? mapRequest(row) : null;
    },
    findRequestByIdempotency: async (actorId, key) => {
      const row = await connection.get("SELECT * FROM aee_auth_requests WHERE actor_id=? AND idempotency_key=?", [actorId, key]);
      return row ? mapRequest(row) : null;
    },
    getAuthorizationRequest: async (id) => {
      const row = await connection.get("SELECT * FROM aee_auth_requests WHERE id=?", [id]);
      return row ? mapRequest(row) : null;
    },
    insertAuthorizationRequest: async (record) => {
      await connection.run(
        `INSERT INTO aee_auth_requests (
          id, actor_id, engine, action, permission, risk, resource_type, resource_id,
          payload_hash, nonce, idempotency_key, request_hash, status, decision, reason,
          approvals_required, approvals_received, grant_id, created_at_ms, expires_at_ms,
          decided_at_ms, consumed_at_ms, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id, record.actorId, record.engine, record.action, record.permission,
          record.risk, record.resourceType, record.resourceId, record.payloadHash,
          record.nonce, record.idempotencyKey, record.requestHash, record.status,
          record.decision, record.reason, record.approvalsRequired, record.approvalsReceived,
          record.grantId, record.createdAt.getTime(), record.expiresAt.getTime(),
          record.decidedAt?.getTime() ?? null, record.consumedAt?.getTime() ?? null,
          record.meta === null ? null : stringify(record.meta, "request_meta"),
        ],
      );
    },
    updateAuthorizationRequest: async (id, patch) => {
      const fields: string[] = [];
      const values: Params = [];
      if (patch.status !== undefined) { fields.push("status=?"); values.push(patch.status); }
      if (patch.decision !== undefined) { fields.push("decision=?"); values.push(patch.decision); }
      if (patch.reason !== undefined) { fields.push("reason=?"); values.push(patch.reason); }
      if (patch.approvalsReceived !== undefined) { fields.push("approvals_received=?"); values.push(patch.approvalsReceived); }
      if (patch.decidedAt !== undefined) { fields.push("decided_at_ms=?"); values.push(patch.decidedAt?.getTime() ?? null); }
      if (patch.consumedAt !== undefined) { fields.push("consumed_at_ms=?"); values.push(patch.consumedAt?.getTime() ?? null); }
      if (fields.length === 0) return;
      values.push(id);
      await connection.run(`UPDATE aee_auth_requests SET ${fields.join(", ")} WHERE id=?`, values);
    },
    consumeAuthorizationRequest: async (id, at) => {
      const result = await connection.run(
        "UPDATE aee_auth_requests SET status='consumed', consumed_at_ms=? WHERE id=? AND status='approved' AND consumed_at_ms IS NULL",
        [at.getTime(), id],
      );
      return result.changes === 1;
    },
    releaseConsumedAuthorizationRequest: async (id) => {
      const result = await connection.run(
        "UPDATE aee_auth_requests SET status='approved', consumed_at_ms=NULL WHERE id=? AND status='consumed' AND decision='allow'",
        [id],
      );
      return result.changes === 1;
    },

    insertApproval: async (record) => {
      await connection.run(
        `INSERT INTO aee_auth_approvals (
          id, request_id, approver_id, decision, nonce, comment, created_at_ms, expires_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.requestId, record.approverId, record.decision, record.nonce,
          record.comment, record.createdAt.getTime(), record.expiresAt.getTime()],
      );
    },
    getApproval: async (requestId, approverId) => {
      const row = await connection.get("SELECT * FROM aee_auth_approvals WHERE request_id=? AND approver_id=?", [requestId, approverId]);
      return row ? mapApproval(row) : null;
    },
    countApprovals: async (requestId, at) => {
      await connection.lockGovernanceWrites();
      const row = await connection.get(
        "SELECT COUNT(*) AS count FROM aee_auth_approvals WHERE request_id=? AND decision='approve' AND expires_at_ms>?",
        [requestId, at.getTime()],
      );
      return number(row?.count ?? 0, "approval_count");
    },

    insertGrant: async (record) => {
      await connection.run(
        `INSERT INTO aee_auth_grants (
          id, actor_id, permission, resource_type, resource_id, granted_by, reason,
          idempotency_key, max_uses, used_count, valid_from_ms, expires_at_ms,
          revoked_at_ms, revoked_by, revoked_reason, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.actorId, record.permission, record.resourceType,
          record.resourceId, record.grantedBy, record.reason, record.idempotencyKey,
          record.maxUses, record.usedCount, record.validFrom.getTime(), record.expiresAt.getTime(),
          record.revokedAt?.getTime() ?? null, record.revokedBy, record.revokedReason,
          record.createdAt.getTime()],
      );
    },
    getGrant: async (id) => {
      const row = await connection.get("SELECT * FROM aee_auth_grants WHERE id=?", [id]);
      return row ? mapGrant(row) : null;
    },
    findValidGrant: async (input) => {
      const row = await connection.get(
        `SELECT * FROM aee_auth_grants
         WHERE actor_id=? AND permission=? AND resource_type=? AND (resource_id=? OR resource_id='*')
           AND revoked_at_ms IS NULL AND valid_from_ms<=? AND expires_at_ms>? AND used_count<max_uses
         ORDER BY expires_at_ms DESC, created_at_ms DESC LIMIT 1`,
        [input.actorId, input.permission, input.resourceType, input.resourceId,
          input.at.getTime(), input.at.getTime()],
      );
      return row ? mapGrant(row) : null;
    },
    consumeGrant: async (id, at) => {
      const result = await connection.run(
        `UPDATE aee_auth_grants SET used_count=used_count+1
         WHERE id=? AND revoked_at_ms IS NULL AND valid_from_ms<=? AND expires_at_ms>? AND used_count<max_uses`,
        [id, at.getTime(), at.getTime()],
      );
      return result.changes === 1;
    },
    revokeGrant: async (input) => {
      const result = await connection.run(
        `UPDATE aee_auth_grants SET revoked_at_ms=?, revoked_by=?, revoked_reason=?
         WHERE id=? AND revoked_at_ms IS NULL`,
        [input.at.getTime(), input.actorId, input.reason, input.id],
      );
      return result.changes === 1;
    },
    findGrantByIdempotency: async (grantedBy, key) => {
      const row = await connection.get("SELECT * FROM aee_auth_grants WHERE granted_by=? AND idempotency_key=?", [grantedBy, key]);
      return row ? mapGrant(row) : null;
    },

    insertDecision: async (record) => {
      await connection.run(
        `INSERT INTO aee_auth_decisions (
          id, request_id, actor_id, action, decision, reason, policy_json,
          previous_hash, entry_hash, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.requestId, record.actorId, record.action, record.decision,
          record.reason, stringify(record.policy, "decision_policy"), record.previousHash,
          record.entryHash, record.createdAt.getTime()],
      );
    },
    getLastDecisionHash: async () => {
      await connection.lockGovernanceWrites();
      const row = await connection.get("SELECT entry_hash FROM aee_auth_decisions ORDER BY created_at_ms DESC, id DESC LIMIT 1");
      return row ? text(row.entry_hash, "decision_hash") : null;
    },
    listDecisions: async (limit, offset = 0) => {
      const rows = await connection.all(
        "SELECT * FROM aee_auth_decisions ORDER BY created_at_ms DESC, id DESC LIMIT ? OFFSET ?",
        [assertLimit(limit), assertOffset(offset)],
      );
      return rows.map(mapDecision);
    },

    insertReplayNonce: async (record: ReplayNonceRecord) => {
      try {
        await connection.run(
          "INSERT INTO aee_replay_nonces (id, actor_id, scope, nonce, created_at_ms, expires_at_ms) VALUES (?, ?, ?, ?, ?, ?)",
          [record.id, record.actorId, record.scope, record.nonce, record.createdAt.getTime(), record.expiresAt.getTime()],
        );
        return true;
      } catch (error) {
        if (isUniqueViolation(error)) return false;
        wrap(error);
      }
    },

    insertEvidence: async (record) => {
      await connection.run(
        `INSERT INTO aee_evidence_records (
          id, artifact_id, artifact_type, commit_sha, artifact_hash, file_hashes_json,
          declared_provenance_json, declared_executor_identity, verified_executor_identity,
          verified_provenance_json, environment_json, command, raw_result_json,
          evidence_class, created_by_actor_id, created_by_session_id, declared_generated_by,
          attestation_json, trust_level, attestation_hash, metadata_json, evidence_hash, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.artifactId, record.artifactType, record.commitSha,
          record.artifactHash, stringify(record.fileHashes, "file_hashes"),
          stringify(record.declaredProvenance, "declared_provenance"), record.declaredExecutorIdentity,
          record.verifiedExecutorIdentity, stringify(record.verifiedProvenance, "verified_provenance"),
          stringify(record.environment, "environment"), record.command,
          stringify(record.rawResult, "raw_result"), record.evidenceClass,
          record.createdByActorId, record.createdBySessionId, record.declaredGeneratedBy,
          record.attestation === null ? null : stringify(record.attestation, "attestation"),
          record.trustLevel, record.attestationHash,
          record.metadata === null ? null : stringify(record.metadata, "metadata"),
          record.evidenceHash, record.createdAt.getTime()],
      );
    },
    getEvidence: async (id) => {
      const row = await connection.get("SELECT * FROM aee_evidence_records WHERE id=?", [id]);
      return row ? mapEvidence(row) : null;
    },
    findEvidenceByHash: async (hash) => {
      const row = await connection.get("SELECT * FROM aee_evidence_records WHERE evidence_hash=?", [hash]);
      return row ? mapEvidence(row) : null;
    },
    insertEvidenceVerification: async (record) => {
      await connection.run(
        `INSERT INTO aee_evidence_verifications (
          id, evidence_id, verifier_actor_id, verifier_session_id, verifier_version, target_artifact_id,
          target_commit_sha, expected_evidence_hash, actual_evidence_hash, status,
          checks_json, reason, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.evidenceId, record.verifierActorId, record.verifierSessionId, record.verifierVersion,
          record.targetArtifactId, record.targetCommitSha, record.expectedEvidenceHash,
          record.actualEvidenceHash, record.status, stringify(record.checks, "checks"),
          record.reason, record.createdAt.getTime()],
      );
    },
    listEvidenceVerifications: async (evidenceId) => {
      const rows = await connection.all(
        "SELECT * FROM aee_evidence_verifications WHERE evidence_id=? ORDER BY created_at_ms DESC, id DESC",
        [evidenceId],
      );
      return rows.map(mapVerification);
    },
    findVerifiedEvidence: async (input) => {
      const allowed = input.minimumClass === "production"
        ? ["production"]
        : input.minimumClass === "integration" ? ["integration", "production"] : ["unit", "integration", "production"];
      const placeholders = allowed.map(() => "?").join(",");
      // Local/untrusted evidence must never satisfy independent verification.
      const trust = ["attested_verified"];
      const trustPlaceholders = trust.map(() => "?").join(",");
      const row = await connection.get(
        `SELECT v.* FROM aee_evidence_verifications v
         JOIN aee_evidence_records e ON e.id=v.evidence_id
         WHERE v.evidence_id=? AND v.target_artifact_id=? AND v.target_commit_sha=?
           AND v.status='verified' AND e.evidence_class IN (${placeholders})
           AND e.trust_level IN (${trustPlaceholders})
           AND e.verified_executor_identity IS NOT NULL
         ORDER BY v.created_at_ms DESC, v.id DESC LIMIT 1`,
        [input.evidenceId, input.targetArtifactId, input.targetCommitSha, ...allowed, ...trust],
      );
      return row ? mapVerification(row) : null;
    },
    findEvidenceVerification: async (input) => {
      const row = await connection.get(
        `SELECT * FROM aee_evidence_verifications
         WHERE evidence_id=? AND verifier_actor_id=? AND target_artifact_id=? AND target_commit_sha=?
         ORDER BY created_at_ms DESC, id DESC LIMIT 1`,
        [input.evidenceId, input.verifierActorId, input.targetArtifactId, input.targetCommitSha],
      );
      return row ? mapVerification(row) : null;
    },

    insertCycle: async (record) => {
      await connection.run(
        `INSERT INTO aee_cycles (
          id, correlation_id, state, status, created_by, idempotency_key, budget_json,
          timeout_at_ms, pause_requested, cancel_requested, version, last_error,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.correlationId, record.state, record.status, record.createdBy,
          record.idempotencyKey, stringify(record.budget, "cycle_budget"), record.timeoutAt.getTime(),
          record.pauseRequested ? 1 : 0, record.cancelRequested ? 1 : 0, record.version,
          record.lastError, record.createdAt.getTime(), record.updatedAt.getTime()],
      );
    },
    findCycleByIdempotency: async (actorId, key) => {
      const row = await connection.get("SELECT * FROM aee_cycles WHERE created_by=? AND idempotency_key=?", [actorId, key]);
      return row ? mapCycle(row) : null;
    },
    getCycle: async (id) => {
      const row = await connection.get("SELECT * FROM aee_cycles WHERE id=?", [id]);
      return row ? mapCycle(row) : null;
    },
    updateCycle: async (id, expectedVersion, patch) => {
      const fields: string[] = ["version=version+1"];
      const values: Params = [];
      if (patch.state !== undefined) { fields.push("state=?"); values.push(patch.state); }
      if (patch.status !== undefined) { fields.push("status=?"); values.push(patch.status); }
      if (patch.budget !== undefined) { fields.push("budget_json=?"); values.push(stringify(patch.budget, "cycle_budget")); }
      if (patch.pauseRequested !== undefined) { fields.push("pause_requested=?"); values.push(patch.pauseRequested ? 1 : 0); }
      if (patch.cancelRequested !== undefined) { fields.push("cancel_requested=?"); values.push(patch.cancelRequested ? 1 : 0); }
      if (patch.lastError !== undefined) { fields.push("last_error=?"); values.push(patch.lastError); }
      if (patch.updatedAt !== undefined) { fields.push("updated_at_ms=?"); values.push(patch.updatedAt.getTime()); }
      values.push(id, expectedVersion);
      const result = await connection.run(
        `UPDATE aee_cycles SET ${fields.join(", ")} WHERE id=? AND version=?`,
        values,
      );
      if (result.changes !== 1) return null;
      const row = await connection.get("SELECT * FROM aee_cycles WHERE id=?", [id]);
      return row ? mapCycle(row) : null;
    },
    insertCycleTransition: async (record) => {
      await connection.run(
        `INSERT INTO aee_cycle_transitions (
          id, cycle_id, step_key, from_state, to_state, phase, engine, actor,
          reason, output_json, previous_hash, entry_hash, created_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [record.id, record.cycleId, record.stepKey, record.fromState, record.toState,
          record.phase, record.engine, record.actor, record.reason,
          record.output === null ? null : stringify(record.output, "transition_output"),
          record.previousHash, record.entryHash, record.createdAt.getTime()],
      );
    },
    findCycleTransition: async (cycleId, stepKey) => {
      const row = await connection.get("SELECT * FROM aee_cycle_transitions WHERE cycle_id=? AND step_key=?", [cycleId, stepKey]);
      return row ? mapTransition(row) : null;
    },
    getLastCycleTransitionHash: async (cycleId) => {
      const row = await connection.get(
        "SELECT entry_hash FROM aee_cycle_transitions WHERE cycle_id=? ORDER BY created_at_ms DESC, id DESC LIMIT 1",
        [cycleId],
      );
      return row ? text(row.entry_hash, "transition_hash") : null;
    },
    listCycleTransitions: async (cycleId, limit) => {
      const rows = await connection.all(
        "SELECT * FROM aee_cycle_transitions WHERE cycle_id=? ORDER BY created_at_ms DESC, id DESC LIMIT ?",
        [cycleId, assertLimit(limit)],
      );
      return rows.map(mapTransition);
    },
  };
}

export function createSqliteGovernanceStore(sqlite: Database.Database): GovernanceStore {
  const connection = sqliteConnection(sqlite);
  const mutex = new AsyncMutex();
  return {
    transaction: <T>(work: (tx: GovernanceTransaction) => Promise<T>) => mutex.run(async () => {
      if (sqlite.inTransaction) {
        // Nested call inside a caller-owned transaction: reuse the active
        // transaction so governance + domain writes commit/rollback together.
        try { return await work(createTransaction(connection)); } catch (error) { wrap(error); }
      }
      try {
        sqlite.exec("BEGIN IMMEDIATE");
      } catch (error) {
        wrap(error);
      }
      try {
        const result = await work(createTransaction(connection));
        try {
          sqlite.exec("COMMIT");
        } catch (error) {
          try { sqlite.exec("ROLLBACK"); } catch {}
          wrap(error);
        }
        return result;
      } catch (error) {
        try { sqlite.exec("ROLLBACK"); } catch {}
        wrap(error);
      }
    }),
  };
}

/**
 * Bind governance repositories to a caller-owned PostgreSQL transaction.
 * The caller MUST have issued BEGIN and MUST commit/rollback and release the
 * same client after all domain repositories finish their work.
 */
export function createPostgresGovernanceTransaction(client: pg.PoolClient): GovernanceTransaction {
  return createTransaction(postgresConnection(client));
}

export function createPostgresGovernanceStore(pool: pg.Pool): GovernanceStore {
  return {
    transaction: async <T>(work: (tx: GovernanceTransaction) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        try {
          const result = await work(createTransaction(postgresConnection(client)));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch {}
          wrap(error);
        }
      } finally {
        client.release();
      }
    },
  };
}
