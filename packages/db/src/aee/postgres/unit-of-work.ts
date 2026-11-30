import type { Pool, PoolClient } from "pg";
import type {
  AeeEventRecord,
  AeePage,
  AeePageQuery,
  AeePersistenceErrorCode,
  AeeUnitOfWork,
  AeeUnitOfWorkFactory,
  AeeUnitOfWorkOptions,
  AuditLogRecord,
  CoreStateRecord,
  EngineRunRecord,
  EvaluationRecord,
  EvolutionVersionRecord,
  MemoryRecord,
  PolicyDecisionRecord,
  PromotionRequestRecord,
  RecoveryRecord,
  ResearchRecord,
} from "@axyron/aee-contracts";

type PgRow = Record<string, unknown>;
type Cursor = { createdAt: string; id: string };

class PostgresAeePersistenceError extends Error {
  readonly code: AeePersistenceErrorCode;
  readonly operation: string;
  readonly entity?: string;

  constructor(code: AeePersistenceErrorCode, operation: string, entity?: string, cause?: unknown) {
    super(`AEE PostgreSQL persistence failure: ${code}`, cause === undefined ? undefined : { cause });
    this.name = "PostgresAeePersistenceError";
    this.code = code;
    this.operation = operation;
    this.entity = entity;
  }
}

function fail(code: AeePersistenceErrorCode, operation: string, entity?: string, cause?: unknown): never {
  throw new PostgresAeePersistenceError(code, operation, entity, cause);
}

function json(value: unknown, operation: string): string {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) fail("validation", operation);
    return encoded;
  } catch (error) {
    if (error instanceof PostgresAeePersistenceError) throw error;
    fail("validation", operation, undefined, error);
  }
}

function parseJson<T>(value: unknown, fallback: T, operation: string): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch (error) {
      fail("unavailable", operation, undefined, error);
    }
  }
  if (typeof value === "object") return value as T;
  fail("unavailable", operation);
}

function asString(value: unknown, operation: string): string {
  if (typeof value !== "string") fail("unavailable", operation);
  return value;
}

function asNullableString(value: unknown, operation: string): string | null {
  return value === null || value === undefined ? null : asString(value, operation);
}

function asDate(value: unknown, operation: string): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  fail("unavailable", operation);
}

function asNullableDate(value: unknown, operation: string): Date | null {
  return value === null || value === undefined ? null : asDate(value, operation);
}

function asNumber(value: unknown, operation: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) fail("unavailable", operation);
  return parsed;
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === "1";
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string | undefined, operation: string): Cursor | null {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Cursor>;
    if (typeof parsed.createdAt !== "string" || !parsed.createdAt || typeof parsed.id !== "string" || !parsed.id) {
      fail("validation", operation);
    }
    if (!Number.isFinite(new Date(parsed.createdAt).getTime())) fail("validation", operation);
    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch (error) {
    if (error instanceof PostgresAeePersistenceError) throw error;
    fail("validation", operation, undefined, error);
  }
}

function pageLimit(query: AeePageQuery | undefined, operation: string): number {
  const limit = query?.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail("validation", operation);
  return limit;
}

function mapCore(row: PgRow): CoreStateRecord {
  return {
    id: asString(row.id, "map_core_state"),
    mode: asString(row.mode, "map_core_state") as CoreStateRecord["mode"],
    status: asString(row.status, "map_core_state") as CoreStateRecord["status"],
    version: asString(row.version, "map_core_state"),
    policyProfile: asString(row.policy_profile, "map_core_state"),
    lastDecisionAt: asNullableDate(row.last_decision_at, "map_core_state"),
    meta: parseJson(row.meta_json, null, "map_core_state"),
    createdAt: asDate(row.created_at, "map_core_state"),
    updatedAt: asDate(row.updated_at, "map_core_state"),
  };
}

function mapRun(row: PgRow): EngineRunRecord {
  return {
    id: asString(row.id, "map_engine_run"),
    engine: asString(row.engine, "map_engine_run"),
    action: asString(row.action, "map_engine_run"),
    status: asString(row.status, "map_engine_run") as EngineRunRecord["status"],
    requestedBy: asNullableString(row.requested_by, "map_engine_run"),
    input: parseJson(row.input_json, null, "map_engine_run"),
    output: parseJson(row.output_json, null, "map_engine_run"),
    error: asNullableString(row.error, "map_engine_run"),
    policyResult: asNullableString(row.policy_result, "map_engine_run"),
    linkedGpuBridgeJobId: asNullableString(row.linked_gpu_bridge_job_id, "map_engine_run"),
    createdAt: asDate(row.created_at, "map_engine_run"),
    updatedAt: asDate(row.updated_at, "map_engine_run"),
  };
}

function mapEvent(row: PgRow): AeeEventRecord {
  return {
    id: asString(row.id, "map_event"),
    kind: asString(row.kind, "map_event"),
    severity: asString(row.severity, "map_event") as AeeEventRecord["severity"],
    actor: asNullableString(row.actor, "map_event"),
    entityType: asNullableString(row.entity_type, "map_event"),
    entityId: asNullableString(row.entity_id, "map_event"),
    payload: parseJson(row.payload_json, null, "map_event"),
    createdAt: asDate(row.created_at, "map_event"),
  };
}

function mapPolicy(row: PgRow): PolicyDecisionRecord {
  return {
    id: asString(row.id, "map_policy_decision"),
    subjectType: asString(row.subject_type, "map_policy_decision"),
    subjectId: asString(row.subject_id, "map_policy_decision"),
    gate: asString(row.gate, "map_policy_decision"),
    result: asString(row.result, "map_policy_decision") as PolicyDecisionRecord["result"],
    reason: asString(row.reason, "map_policy_decision"),
    immutable: asBoolean(row.immutable),
    meta: parseJson(row.meta_json, null, "map_policy_decision"),
    createdAt: asDate(row.created_at, "map_policy_decision"),
  };
}

function mapMemory(row: PgRow): MemoryRecord {
  return {
    id: asString(row.id, "map_memory"),
    namespace: asString(row.namespace, "map_memory"),
    kind: asString(row.kind, "map_memory"),
    key: asString(row.key, "map_memory"),
    version: asNumber(row.version, "map_memory"),
    parentId: asNullableString(row.parent_id, "map_memory"),
    contentHash: asString(row.content_hash, "map_memory"),
    payload: parseJson(row.payload_json, null, "map_memory"),
    tags: parseJson(row.tags_json, [], "map_memory"),
    source: asNullableString(row.source, "map_memory"),
    createdBy: asNullableString(row.created_by, "map_memory"),
    createdAt: asDate(row.created_at, "map_memory"),
  };
}

function mapResearch(row: PgRow): ResearchRecord {
  return {
    id: asString(row.id, "map_research"),
    sourceType: asString(row.source_type, "map_research"),
    title: asString(row.title, "map_research"),
    uri: asNullableString(row.uri, "map_research"),
    status: asString(row.status, "map_research"),
    summary: asNullableString(row.summary, "map_research"),
    payload: parseJson(row.payload_json, null, "map_research"),
    governance: parseJson(row.governance_json, null, "map_research"),
    createdBy: asNullableString(row.created_by, "map_research"),
    createdAt: asDate(row.created_at, "map_research"),
  };
}

function mapEvaluation(row: PgRow): EvaluationRecord {
  return {
    id: asString(row.id, "map_evaluation"),
    subjectType: asString(row.subject_type, "map_evaluation"),
    subjectId: asString(row.subject_id, "map_evaluation"),
    suite: asString(row.suite, "map_evaluation"),
    status: asString(row.status, "map_evaluation"),
    score: row.score === null || row.score === undefined ? null : asNumber(row.score, "map_evaluation"),
    verdict: asString(row.verdict, "map_evaluation"),
    metrics: parseJson(row.metrics_json, null, "map_evaluation"),
    evidence: parseJson(row.evidence_json, null, "map_evaluation"),
    createdBy: asNullableString(row.created_by, "map_evaluation"),
    createdAt: asDate(row.created_at, "map_evaluation"),
  };
}

function mapEvolution(row: PgRow): EvolutionVersionRecord {
  return {
    id: asString(row.id, "map_evolution"),
    lineage: asString(row.lineage, "map_evolution"),
    version: asString(row.version, "map_evolution"),
    parentVersionId: asNullableString(row.parent_version_id, "map_evolution"),
    status: asString(row.status, "map_evolution"),
    artifactHash: asNullableString(row.artifact_hash, "map_evolution"),
    manifest: parseJson(row.manifest_json, null, "map_evolution"),
    gates: parseJson(row.gates_json, null, "map_evolution"),
    createdBy: asNullableString(row.created_by, "map_evolution"),
    createdAt: asDate(row.created_at, "map_evolution"),
  };
}

function mapPromotion(row: PgRow): PromotionRequestRecord {
  return {
    id: asString(row.id, "map_promotion_request"),
    versionId: asString(row.version_id, "map_promotion_request"),
    targetEnvironment: asString(row.target_environment, "map_promotion_request"),
    status: asString(row.status, "map_promotion_request"),
    decision: asString(row.decision, "map_promotion_request"),
    reasons: parseJson(row.reasons_json, null, "map_promotion_request"),
    requestedBy: asNullableString(row.requested_by, "map_promotion_request"),
    createdAt: asDate(row.created_at, "map_promotion_request"),
  };
}

function mapRecovery(row: PgRow): RecoveryRecord {
  return {
    id: asString(row.id, "map_recovery"),
    sourceType: asString(row.source_type, "map_recovery"),
    sourceId: asString(row.source_id, "map_recovery"),
    status: asString(row.status, "map_recovery"),
    diagnosis: parseJson(row.diagnosis_json, null, "map_recovery"),
    actionPlan: parseJson(row.action_plan_json, null, "map_recovery"),
    executed: asBoolean(row.executed),
    createdAt: asDate(row.created_at, "map_recovery"),
  };
}

function isPgError(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error
    && String((error as { code?: unknown }).code) === code;
}

function translate(error: unknown, operation: string, entity?: string): never {
  if (error instanceof PostgresAeePersistenceError) throw error;
  if (isPgError(error, "23505")) fail("conflict", operation, entity, error);
  if (isPgError(error, "23503") || isPgError(error, "23514") || isPgError(error, "22P02")) {
    fail("validation", operation, entity, error);
  }
  fail("unavailable", operation, entity, error);
}

type Queryable = Pick<PoolClient, "query">;

async function append(
  db: Queryable,
  sql: string,
  values: unknown[],
  operation: string,
  entity: string,
): Promise<void> {
  try {
    await db.query(sql, values);
  } catch (error) {
    translate(error, operation, entity);
  }
}

async function listPage<T>(
  db: Queryable,
  table: string,
  mapper: (row: PgRow) => T,
  filters: Array<{ sql: string; value: unknown }>,
  query: AeePageQuery | undefined,
): Promise<AeePage<T>> {
  const operation = `list_${table}`;
  const limit = pageLimit(query, operation);
  const cursor = decodeCursor(query?.cursor, operation);
  const clauses = filters.map((filter) => filter.sql);
  const values: unknown[] = filters.map((filter) => filter.value);
  if (cursor) {
    values.push(new Date(cursor.createdAt), cursor.id);
    clauses.push(`(created_at < $${values.length - 1} OR (created_at = $${values.length - 1} AND id < $${values.length}))`);
  }
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  let rows: PgRow[];
  try {
    const result = await db.query(
      `SELECT * FROM ${table}${where} ORDER BY created_at DESC, id DESC LIMIT $${values.length + 1}`,
      [...values, limit + 1],
    );
    rows = result.rows as PgRow[];
  } catch (error) {
    translate(error, operation, table);
  }
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items: items.map(mapper),
    nextCursor: hasMore && last
      ? encodeCursor({ createdAt: asDate(last.created_at, operation).toISOString(), id: String(last.id) })
      : null,
  };
}

function createRepositories(db: Queryable): AeeUnitOfWork {
  const coreState = {
    get: async (id: string) => {
      try {
        const result = await db.query("SELECT * FROM aee_core_state WHERE id = $1", [id]);
        return result.rows[0] ? mapCore(result.rows[0] as PgRow) : null;
      } catch (error) {
        translate(error, "get_core_state", "aee_core_state");
      }
    },
    initializeIfAbsent: async (record: CoreStateRecord) => {
      await append(db, `INSERT INTO aee_core_state
        (id, mode, status, version, policy_profile, last_decision_at, meta_json, created_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) ON CONFLICT (id) DO NOTHING`,
      [record.id, record.mode, record.status, record.version, record.policyProfile,
        record.lastDecisionAt, record.meta === null ? null : json(record.meta, "initialize_core_state"),
        record.createdAt, record.updatedAt],
      "initialize_core_state", "aee_core_state");
      const result = await db.query("SELECT * FROM aee_core_state WHERE id = $1", [record.id]);
      if (!result.rows[0]) fail("transaction_failed", "initialize_core_state", "aee_core_state");
      return mapCore(result.rows[0] as PgRow);
    },
    updateGuarded: async (input: Parameters<AeeUnitOfWork["coreState"]["updateGuarded"]>[0]) => {
      const patch = input.patch;
      const values: unknown[] = [patch.mode, patch.status, patch.policyProfile,
        patch.lastDecisionAt, patch.meta === null ? null : json(patch.meta, "update_core_state"),
        patch.updatedAt, input.id];
      let where = "id = $7";
      if (input.expectedUpdatedAt !== undefined) {
        values.push(input.expectedUpdatedAt);
        where += " AND updated_at = $8";
      }
      let result;
      try {
        result = await db.query(
          `UPDATE aee_core_state SET mode=$1,status=$2,policy_profile=$3,last_decision_at=$4,meta_json=$5::jsonb,updated_at=$6 WHERE ${where}`,
          values,
        );
      } catch (error) {
        translate(error, "update_core_state", "aee_core_state");
      }
      if (result.rowCount === 0) {
        const exists = await db.query("SELECT 1 FROM aee_core_state WHERE id = $1", [input.id]);
        fail(exists.rows[0] ? "conflict" : "not_found", "update_core_state", "aee_core_state");
      }
      const row = await db.query("SELECT * FROM aee_core_state WHERE id = $1", [input.id]);
      return mapCore(row.rows[0] as PgRow);
    },
  };

  const runs = {
    append: async (r: EngineRunRecord) => append(db,
      `INSERT INTO aee_engine_runs (id, engine, action, status, requested_by, input_json, output_json, error, policy_result, linked_gpu_bridge_job_id, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11,$12)`,
      [r.id, r.engine, r.action, r.status, r.requestedBy,
        r.input === null ? null : json(r.input, "append_engine_run"),
        r.output === null ? null : json(r.output, "append_engine_run"),
        r.error, r.policyResult, r.linkedGpuBridgeJobId, r.createdAt, r.updatedAt],
      "append_engine_run", "aee_engine_runs"),
    get: async (id: string) => {
      const result = await db.query("SELECT * FROM aee_engine_runs WHERE id = $1", [id]);
      return result.rows[0] ? mapRun(result.rows[0] as PgRow) : null;
    },
    list: async (query?: AeePageQuery & { engine?: string; status?: EngineRunRecord["status"] }) => {
      const filters = [];
      if (query?.engine !== undefined) filters.push({ sql: `engine = $${filters.length + 1}`, value: query.engine });
      if (query?.status !== undefined) filters.push({ sql: `status = $${filters.length + 1}`, value: query.status });
      return listPage(db, "aee_engine_runs", mapRun, filters, query);
    },
  };

  const events = {
    append: async (r: AeeEventRecord) => append(db,
      "INSERT INTO aee_events (id, kind, severity, actor, entity_type, entity_id, payload_json, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)",
      [r.id, r.kind, r.severity, r.actor, r.entityType, r.entityId,
        r.payload === null ? null : json(r.payload, "append_event"), r.createdAt],
      "append_event", "aee_events"),
    list: async (query?: AeePageQuery & { entityType?: string; entityId?: string; kind?: string }) => {
      const filters = [];
      if (query?.entityType !== undefined) filters.push({ sql: `entity_type = $${filters.length + 1}`, value: query.entityType });
      if (query?.entityId !== undefined) filters.push({ sql: `entity_id = $${filters.length + 1}`, value: query.entityId });
      if (query?.kind !== undefined) filters.push({ sql: `kind = $${filters.length + 1}`, value: query.kind });
      return listPage(db, "aee_events", mapEvent, filters, query);
    },
  };

  const policyDecisions = {
    append: async (r: PolicyDecisionRecord) => append(db,
      "INSERT INTO aee_policy_decisions (id, subject_type, subject_id, gate, result, reason, immutable, meta_json, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)",
      [r.id, r.subjectType, r.subjectId, r.gate, r.result, r.reason, r.immutable,
        r.meta === null ? null : json(r.meta, "append_policy_decision"), r.createdAt],
      "append_policy_decision", "aee_policy_decisions"),
    list: async (query?: AeePageQuery & { subjectType?: string; subjectId?: string; gate?: string }) => {
      const filters = [];
      if (query?.subjectType !== undefined) filters.push({ sql: `subject_type = $${filters.length + 1}`, value: query.subjectType });
      if (query?.subjectId !== undefined) filters.push({ sql: `subject_id = $${filters.length + 1}`, value: query.subjectId });
      if (query?.gate !== undefined) filters.push({ sql: `gate = $${filters.length + 1}`, value: query.gate });
      return listPage(db, "aee_policy_decisions", mapPolicy, filters, query);
    },
  };

  const audit = {
    append: async (r: AuditLogRecord) => append(db,
      "INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, meta_json, created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)",
      [r.id, r.actorUserId, r.action, r.targetType, r.targetId,
        r.meta === null ? null : json(r.meta, "append_audit_log"), r.createdAt],
      "append_audit_log", "audit_log"),
  };

  const memory = {
    createNextVersion: async (input: Omit<MemoryRecord, "version"> & { expectedPreviousVersion?: number | null }) => {
      try {
        await db.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
          JSON.stringify([input.namespace, input.kind, input.key]),
        ]);
        const latest = await db.query(
          "SELECT id, version FROM aee_memory_items WHERE namespace=$1 AND kind=$2 AND key=$3 ORDER BY version DESC LIMIT 1",
          [input.namespace, input.kind, input.key],
        );
        const previousRow = latest.rows[0] as PgRow | undefined;
        const previousVersion = previousRow ? asNumber(previousRow.version, "create_memory_version") : null;
        if (input.expectedPreviousVersion !== undefined && input.expectedPreviousVersion !== previousVersion) {
          fail("conflict", "create_memory_version", "aee_memory_items");
        }
        const version = (previousVersion ?? 0) + 1;
        const parentId = previousRow?.id == null ? null : String(previousRow.id);
        await db.query(
          `INSERT INTO aee_memory_items (id, namespace, kind, key, version, parent_id, content_hash, payload_json, tags_json, source, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)`,
          [input.id, input.namespace, input.kind, input.key, version, parentId, input.contentHash,
            json(input.payload, "create_memory_version"), json(input.tags, "create_memory_version"),
            input.source, input.createdBy, input.createdAt],
        );
        const row = await db.query("SELECT * FROM aee_memory_items WHERE id=$1", [input.id]);
        return mapMemory(row.rows[0] as PgRow);
      } catch (error) {
        translate(error, "create_memory_version", "aee_memory_items");
      }
    },
    getCurrent: async (query: { namespace: string; kind: string; key: string }) => {
      const result = await db.query(
        "SELECT * FROM aee_memory_items WHERE namespace=$1 AND kind=$2 AND key=$3 ORDER BY version DESC LIMIT 1",
        [query.namespace, query.kind, query.key],
      );
      return result.rows[0] ? mapMemory(result.rows[0] as PgRow) : null;
    },
    getVersion: async (query: { namespace: string; kind: string; key: string; version: number }) => {
      const result = await db.query(
        "SELECT * FROM aee_memory_items WHERE namespace=$1 AND kind=$2 AND key=$3 AND version=$4",
        [query.namespace, query.kind, query.key, query.version],
      );
      return result.rows[0] ? mapMemory(result.rows[0] as PgRow) : null;
    },
    list: async (query?: AeePageQuery & { namespace?: string; kind?: string; keyPrefix?: string }) => {
      const filters = [];
      if (query?.namespace !== undefined) filters.push({ sql: `namespace = $${filters.length + 1}`, value: query.namespace });
      if (query?.kind !== undefined) filters.push({ sql: `kind = $${filters.length + 1}`, value: query.kind });
      if (query?.keyPrefix !== undefined) {
        const escaped = query.keyPrefix.replace(/[\\%_]/g, (char) => `\\${char}`);
        filters.push({ sql: `key LIKE $${filters.length + 1} ESCAPE '\\'`, value: `${escaped}%` });
      }
      return listPage(db, "aee_memory_items", mapMemory, filters, query);
    },
  };

  const research = {
    append: async (r: ResearchRecord) => append(db,
      "INSERT INTO aee_research_items (id, source_type, title, uri, status, summary, payload_json, governance_json, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)",
      [r.id, r.sourceType, r.title, r.uri, r.status, r.summary,
        r.payload === null ? null : json(r.payload, "append_research"),
        r.governance === null ? null : json(r.governance, "append_research"), r.createdBy, r.createdAt],
      "append_research", "aee_research_items"),
    get: async (id: string) => {
      const result = await db.query("SELECT * FROM aee_research_items WHERE id=$1", [id]);
      return result.rows[0] ? mapResearch(result.rows[0] as PgRow) : null;
    },
    list: async (query?: AeePageQuery & { sourceType?: string; status?: string }) => {
      const filters = [];
      if (query?.sourceType !== undefined) filters.push({ sql: `source_type = $${filters.length + 1}`, value: query.sourceType });
      if (query?.status !== undefined) filters.push({ sql: `status = $${filters.length + 1}`, value: query.status });
      return listPage(db, "aee_research_items", mapResearch, filters, query);
    },
  };

  const evaluations = {
    append: async (r: EvaluationRecord) => {
      if (r.score !== null && !Number.isSafeInteger(r.score)) fail("validation", "append_evaluation", "aee_evaluations");
      await append(db,
        "INSERT INTO aee_evaluations (id, subject_type, subject_id, suite, status, score, verdict, metrics_json, evidence_json, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11)",
        [r.id, r.subjectType, r.subjectId, r.suite, r.status, r.score, r.verdict,
          r.metrics === null ? null : json(r.metrics, "append_evaluation"),
          r.evidence === null ? null : json(r.evidence, "append_evaluation"), r.createdBy, r.createdAt],
        "append_evaluation", "aee_evaluations");
    },
    get: async (id: string) => {
      const result = await db.query("SELECT * FROM aee_evaluations WHERE id=$1", [id]);
      return result.rows[0] ? mapEvaluation(result.rows[0] as PgRow) : null;
    },
    list: async (query?: AeePageQuery & { subjectType?: string; subjectId?: string; suite?: string }) => {
      const filters = [];
      if (query?.subjectType !== undefined) filters.push({ sql: `subject_type = $${filters.length + 1}`, value: query.subjectType });
      if (query?.subjectId !== undefined) filters.push({ sql: `subject_id = $${filters.length + 1}`, value: query.subjectId });
      if (query?.suite !== undefined) filters.push({ sql: `suite = $${filters.length + 1}`, value: query.suite });
      return listPage(db, "aee_evaluations", mapEvaluation, filters, query);
    },
  };

  const evolution = {
    appendVersion: async (r: EvolutionVersionRecord) => append(db,
      "INSERT INTO aee_evolution_versions (id, lineage, version, parent_version_id, status, artifact_hash, manifest_json, gates_json, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)",
      [r.id, r.lineage, r.version, r.parentVersionId, r.status, r.artifactHash,
        r.manifest === null ? null : json(r.manifest, "append_evolution_version"),
        r.gates === null ? null : json(r.gates, "append_evolution_version"), r.createdBy, r.createdAt],
      "append_evolution_version", "aee_evolution_versions"),
    appendPromotionRequest: async (r: PromotionRequestRecord) => append(db,
      "INSERT INTO aee_promotion_requests (id, version_id, target_environment, status, decision, reasons_json, requested_by, created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)",
      [r.id, r.versionId, r.targetEnvironment, r.status, r.decision,
        r.reasons === null ? null : json(r.reasons, "append_promotion_request"), r.requestedBy, r.createdAt],
      "append_promotion_request", "aee_promotion_requests"),
    getVersion: async (id: string) => {
      const result = await db.query("SELECT * FROM aee_evolution_versions WHERE id=$1", [id]);
      return result.rows[0] ? mapEvolution(result.rows[0] as PgRow) : null;
    },
    listVersions: async (query?: AeePageQuery & { lineage?: string }) => {
      const filters = query?.lineage === undefined ? [] : [{ sql: "lineage = $1", value: query.lineage }];
      return listPage(db, "aee_evolution_versions", mapEvolution, filters, query);
    },
    listPromotionRequests: async (query?: AeePageQuery & { versionId?: string; status?: string }) => {
      const filters = [];
      if (query?.versionId !== undefined) filters.push({ sql: `version_id = $${filters.length + 1}`, value: query.versionId });
      if (query?.status !== undefined) filters.push({ sql: `status = $${filters.length + 1}`, value: query.status });
      return listPage(db, "aee_promotion_requests", mapPromotion, filters, query);
    },
  };

  const recovery = {
    append: async (r: RecoveryRecord) => append(db,
      "INSERT INTO aee_recovery_records (id, source_type, source_id, status, diagnosis_json, action_plan_json, executed, created_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)",
      [r.id, r.sourceType, r.sourceId, r.status,
        r.diagnosis === null ? null : json(r.diagnosis, "append_recovery"),
        r.actionPlan === null ? null : json(r.actionPlan, "append_recovery"),
        r.executed, r.createdAt],
      "append_recovery", "aee_recovery_records"),
    get: async (id: string) => {
      const result = await db.query("SELECT * FROM aee_recovery_records WHERE id=$1", [id]);
      return result.rows[0] ? mapRecovery(result.rows[0] as PgRow) : null;
    },
    list: async (query?: AeePageQuery & { sourceType?: string; sourceId?: string; status?: string }) => {
      const filters = [];
      if (query?.sourceType !== undefined) filters.push({ sql: `source_type = $${filters.length + 1}`, value: query.sourceType });
      if (query?.sourceId !== undefined) filters.push({ sql: `source_id = $${filters.length + 1}`, value: query.sourceId });
      if (query?.status !== undefined) filters.push({ sql: `status = $${filters.length + 1}`, value: query.status });
      return listPage(db, "aee_recovery_records", mapRecovery, filters, query);
    },
  };

  return { coreState, runs, events, policyDecisions, audit, memory, research, evaluations, evolution, recovery };
}

/**
 * PostgreSQL unit of work bound to an existing pool. The adapter never closes
 * the pool; runtime ownership stays with the database runtime.
 */
export interface PostgresAeeUnitOfWorkFactory extends AeeUnitOfWorkFactory {
  close(): Promise<void>;
}

export function createPostgresAeeUnitOfWorkFactory(pool: Pool): PostgresAeeUnitOfWorkFactory {
  let closed = false;
  return {
    async withTransaction<T>(
      work: (uow: AeeUnitOfWork) => Promise<T>,
      options?: AeeUnitOfWorkOptions,
    ): Promise<T> {
      if (closed) fail("unavailable", "postgres_unit_of_work", "adapter_closed");
      let client: PoolClient;
      try {
        client = await pool.connect();
      } catch (error) {
        fail("unavailable", "postgres_unit_of_work", "pool_unavailable", error);
      }
      try {
        try {
          await client.query(options?.isolation === "serializable"
            ? "BEGIN ISOLATION LEVEL SERIALIZABLE"
            : "BEGIN");
        } catch (error) {
          fail("transaction_failed", "postgres_unit_of_work", undefined, error);
        }
        try {
          const result = await work(createRepositories(client));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch { /* preserve callback failure */ }
          throw error;
        }
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      closed = true;
    },
  };
}
