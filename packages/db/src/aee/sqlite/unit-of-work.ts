import Database from "better-sqlite3";
import fs from "node:fs";
import type {
  AeePage,
  AeePageQuery,
  AuditLogRecord,
  AeeUnitOfWork,
  AeeUnitOfWorkFactory,
  AeeUnitOfWorkOptions,
  AeePersistenceErrorCode,
  CoreStateRecord,
  EngineRunRecord,
  AeeEventRecord,
  PolicyDecisionRecord,
  MemoryRecord,
  ResearchRecord,
  EvaluationRecord,
  EvolutionVersionRecord,
  PromotionRequestRecord,
  RecoveryRecord,
} from "@axyron/aee-contracts";

type SqlRow = Record<string, unknown>;
type Cursor = { createdAt: number; id: string };

class SqliteAeePersistenceError extends Error {
  readonly code: AeePersistenceErrorCode;
  readonly operation: string;
  readonly entity?: string;

  constructor(code: AeePersistenceErrorCode, operation: string, entity?: string, cause?: unknown) {
    super(`AEE SQLite persistence failure: ${code}`, cause === undefined ? undefined : { cause });
    this.name = "SqliteAeePersistenceError";
    this.code = code;
    this.operation = operation;
    this.entity = entity;
  }
}

function fail(code: AeePersistenceErrorCode, operation: string, entity?: string, cause?: unknown): never {
  throw new SqliteAeePersistenceError(code, operation, entity, cause);
}

function dateMs(value: Date, operation: string): number {
  const ms = value instanceof Date ? value.getTime() : Number.NaN;
  if (!Number.isSafeInteger(ms)) fail("validation", operation);
  return ms;
}

function nullableDateMs(value: Date | null, operation: string): number | null {
  return value === null ? null : dateMs(value, operation);
}

function json(value: unknown, operation: string): string {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) fail("validation", operation);
    return encoded;
  } catch (error) {
    if (error instanceof SqliteAeePersistenceError) throw error;
    fail("validation", operation, undefined, error);
  }
}

function parseJson<T>(value: unknown, fallback: T, operation: string): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== "string") fail("unavailable", operation);
  try {
    return JSON.parse(value) as T;
  } catch (error) {
    fail("unavailable", operation, undefined, error);
  }
}

function asString(value: unknown, operation: string): string {
  if (typeof value !== "string") fail("unavailable", operation);
  return value;
}

function asNullableString(value: unknown, operation: string): string | null {
  if (value === null || value === undefined) return null;
  return asString(value, operation);
}

function asDate(value: unknown, operation: string): Date {
  const ms = Number(value);
  if (!Number.isSafeInteger(ms)) fail("unavailable", operation);
  return new Date(ms);
}

function asNullableDate(value: unknown, operation: string): Date | null {
  return value === null || value === undefined ? null : asDate(value, operation);
}

function asBoolean(value: unknown): boolean {
  return value === true || value === 1;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string | undefined, operation: string): Cursor | null {
  if (value === undefined) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<Cursor>;
    if (!Number.isSafeInteger(parsed.createdAt) || typeof parsed.id !== "string" || !parsed.id) {
      fail("validation", operation);
    }
    return { createdAt: parsed.createdAt as number, id: parsed.id };
  } catch (error) {
    if (error instanceof SqliteAeePersistenceError) throw error;
    fail("validation", operation, undefined, error);
  }
}

function pageLimit(query: AeePageQuery | undefined, operation: string): number {
  const limit = query?.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) fail("validation", operation);
  return limit;
}

function page<T>(
  sqlite: Database.Database,
  table: string,
  filters: Array<{ sql: string; value: string | number }> = [],
  query?: AeePageQuery,
): AeePage<SqlRow> {
  const operation = `list_${table}`;
  const limit = pageLimit(query, operation);
  const cursor = decodeCursor(query?.cursor, operation);
  const clauses = filters.map((filter) => filter.sql);
  const values: Array<string | number> = filters.map((filter) => filter.value);
  if (cursor) {
    clauses.push("(created_at < ? OR (created_at = ? AND id < ?))");
    values.push(cursor.createdAt, cursor.createdAt, cursor.id);
  }
  const where = clauses.length ? ` WHERE ${clauses.join(" AND ")}` : "";
  const rows = sqlite.prepare(
    `SELECT * FROM ${table}${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).all(...values, limit + 1) as SqlRow[];
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: hasMore && last
      ? encodeCursor({ createdAt: Number(last.created_at), id: String(last.id) })
      : null,
  };
}

function mapCore(row: SqlRow): CoreStateRecord {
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

function mapRun(row: SqlRow): EngineRunRecord {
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

function mapEvent(row: SqlRow): AeeEventRecord {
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

function mapPolicy(row: SqlRow): PolicyDecisionRecord {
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

function mapMemory(row: SqlRow): MemoryRecord {
  return {
    id: asString(row.id, "map_memory"),
    namespace: asString(row.namespace, "map_memory"),
    kind: asString(row.kind, "map_memory"),
    key: asString(row.key, "map_memory"),
    version: Number(row.version),
    parentId: asNullableString(row.parent_id, "map_memory"),
    contentHash: asString(row.content_hash, "map_memory"),
    payload: parseJson(row.payload_json, null, "map_memory"),
    tags: parseJson(row.tags_json, [], "map_memory"),
    source: asNullableString(row.source, "map_memory"),
    createdBy: asNullableString(row.created_by, "map_memory"),
    createdAt: asDate(row.created_at, "map_memory"),
  };
}

function mapResearch(row: SqlRow): ResearchRecord {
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

function mapEvaluation(row: SqlRow): EvaluationRecord {
  return {
    id: asString(row.id, "map_evaluation"),
    subjectType: asString(row.subject_type, "map_evaluation"),
    subjectId: asString(row.subject_id, "map_evaluation"),
    suite: asString(row.suite, "map_evaluation"),
    status: asString(row.status, "map_evaluation"),
    score: row.score === null || row.score === undefined ? null : Number(row.score),
    verdict: asString(row.verdict, "map_evaluation"),
    metrics: parseJson(row.metrics_json, null, "map_evaluation"),
    evidence: parseJson(row.evidence_json, null, "map_evaluation"),
    createdBy: asNullableString(row.created_by, "map_evaluation"),
    createdAt: asDate(row.created_at, "map_evaluation"),
  };
}

function mapEvolution(row: SqlRow): EvolutionVersionRecord {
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

function mapPromotion(row: SqlRow): PromotionRequestRecord {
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

function mapRecovery(row: SqlRow): RecoveryRecord {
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

function append(sqlite: Database.Database, sql: string, values: unknown[], operation: string, entity: string): void {
  try {
    sqlite.prepare(sql).run(...(values as any[]));
  } catch (error) {
    const sqliteCode = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    const code: AeePersistenceErrorCode = sqliteCode.startsWith("SQLITE_CONSTRAINT")
      ? "conflict"
      : "unavailable";
    fail(code, operation, entity, error);
  }
}

function hasMemoryVersionUniqueIndex(sqlite: Database.Database): boolean {
  const indexes = sqlite.prepare("PRAGMA index_list('aee_memory_items')").all() as Array<{ name: string; unique: number; partial?: number }>;
  for (const index of indexes) {
    if (Number(index.unique) !== 1 || Number(index.partial ?? 0) !== 0) continue;
    const columns = sqlite.prepare(`PRAGMA index_info('${String(index.name).replace(/'/g, "''")}')`).all() as Array<{ name: string; seqno: number }>;
    const names = columns.sort((a, b) => a.seqno - b.seqno).map((column) => column.name);
    if (names.join(",") === "namespace,kind,key,version") return true;
  }
  return false;
}

function guardRepositories(uow: AeeUnitOfWork, assertActive: () => void): AeeUnitOfWork {
  const guarded = {} as AeeUnitOfWork;
  for (const name of Object.keys(uow) as Array<keyof AeeUnitOfWork>) {
    const repository = uow[name];
    Object.defineProperty(guarded, name, {
      enumerable: true,
      value: new Proxy(repository, {
        get(target, property) {
          const value = Reflect.get(target, property);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            assertActive();
            return value(...args);
          };
        },
      }),
    });
  }
  return guarded;
}

// SQLite permits only one writer per database file. Separate adapter factories
// in this process must share a queue; per-factory queues alone still race.
const databaseTransactionTails = new Map<string, Promise<void>>();

async function acquireDatabaseTransaction(databaseKey: string): Promise<() => void> {
  const previous = databaseTransactionTails.get(databaseKey) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  databaseTransactionTails.set(databaseKey, current);
  await previous;
  return () => {
    release();
    if (databaseTransactionTails.get(databaseKey) === current) {
      databaseTransactionTails.delete(databaseKey);
    }
  };
}

async function beginImmediateWithRetry(sqlite: Database.Database): Promise<void> {
  const timeoutMs = 5_000;
  const startedAt = Date.now();
  let delayMs = 5;

  for (;;) {
    try {
      sqlite.exec("BEGIN IMMEDIATE");
      return;
    } catch (error) {
      const sqliteCode = typeof error === "object" && error !== null && "code" in error
        ? String((error as { code?: unknown }).code)
        : "";
      if (sqliteCode !== "SQLITE_BUSY" && sqliteCode !== "SQLITE_LOCKED") throw error;

      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs <= 0) throw error;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, Math.min(delayMs, remainingMs));
      });
      delayMs = Math.min(delayMs * 2, 50);
    }
  }
}

function createRepositories(sqlite: Database.Database): AeeUnitOfWork {
  const coreState = {
    get: async (id: string) => {
      const row = sqlite.prepare("SELECT * FROM aee_core_state WHERE id = ?").get(id) as SqlRow | undefined;
      return row ? mapCore(row) : null;
    },
    initializeIfAbsent: async (record: CoreStateRecord) => {
      append(sqlite, `INSERT OR IGNORE INTO aee_core_state
        (id, mode, status, version, policy_profile, last_decision_at, meta_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [record.id, record.mode, record.status, record.version, record.policyProfile,
        nullableDateMs(record.lastDecisionAt, "initialize_core_state"), record.meta === null ? null : json(record.meta, "initialize_core_state"),
        dateMs(record.createdAt, "initialize_core_state"), dateMs(record.updatedAt, "initialize_core_state")],
      "initialize_core_state", "aee_core_state");
      const row = sqlite.prepare("SELECT * FROM aee_core_state WHERE id = ?").get(record.id) as SqlRow | undefined;
      if (!row) fail("transaction_failed", "initialize_core_state", "aee_core_state");
      return mapCore(row);
    },
    updateGuarded: async (input: Parameters<AeeUnitOfWork["coreState"]["updateGuarded"]>[0]) => {
      const patch = input.patch;
      const values: unknown[] = [patch.mode, patch.status, patch.policyProfile,
        nullableDateMs(patch.lastDecisionAt, "update_core_state"), patch.meta === null ? null : json(patch.meta, "update_core_state"),
        dateMs(patch.updatedAt, "update_core_state"), input.id];
      let where = "id = ?";
      if (input.expectedUpdatedAt !== undefined) {
        where += " AND updated_at = ?";
        values.push(dateMs(input.expectedUpdatedAt, "update_core_state"));
      }
      const result = sqlite.prepare(`UPDATE aee_core_state SET mode=?, status=?, policy_profile=?, last_decision_at=?, meta_json=?, updated_at=? WHERE ${where}`).run(...values);
      if (result.changes === 0) {
        const exists = sqlite.prepare("SELECT 1 AS found FROM aee_core_state WHERE id = ?").get(input.id);
        fail(exists ? "conflict" : "not_found", "update_core_state", "aee_core_state");
      }
      const row = sqlite.prepare("SELECT * FROM aee_core_state WHERE id = ?").get(input.id) as SqlRow;
      return mapCore(row);
    },
  };

  const runs = {
    append: async (r: EngineRunRecord) => append(sqlite,
      `INSERT INTO aee_engine_runs (id, engine, action, status, requested_by, input_json, output_json, error, policy_result, linked_gpu_bridge_job_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.id, r.engine, r.action, r.status, r.requestedBy, r.input === null ? null : json(r.input, "append_engine_run"),
        r.output === null ? null : json(r.output, "append_engine_run"), r.error, r.policyResult, r.linkedGpuBridgeJobId,
        dateMs(r.createdAt, "append_engine_run"), dateMs(r.updatedAt, "append_engine_run")],
      "append_engine_run", "aee_engine_runs"),
    get: async (id: string) => {
      const row = sqlite.prepare("SELECT * FROM aee_engine_runs WHERE id=?").get(id) as SqlRow | undefined;
      return row ? mapRun(row) : null;
    },
    list: async (query?: AeePageQuery & { engine?: string; status?: EngineRunRecord["status"] }) => {
      const filters = [];
      if (query?.engine !== undefined) filters.push({ sql: "engine = ?", value: query.engine });
      if (query?.status !== undefined) filters.push({ sql: "status = ?", value: query.status });
      const result = page(sqlite, "aee_engine_runs", filters, query);
      return { items: result.items.map(mapRun), nextCursor: result.nextCursor };
    },
  };

  const events = {
    append: async (r: AeeEventRecord) => append(sqlite,
      "INSERT INTO aee_events (id, kind, severity, actor, entity_type, entity_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.kind, r.severity, r.actor, r.entityType, r.entityId, r.payload === null ? null : json(r.payload, "append_event"), dateMs(r.createdAt, "append_event")],
      "append_event", "aee_events"),
    list: async (query?: AeePageQuery & { entityType?: string; entityId?: string; kind?: string }) => {
      const filters = [];
      if (query?.entityType !== undefined) filters.push({ sql: "entity_type = ?", value: query.entityType });
      if (query?.entityId !== undefined) filters.push({ sql: "entity_id = ?", value: query.entityId });
      if (query?.kind !== undefined) filters.push({ sql: "kind = ?", value: query.kind });
      const result = page(sqlite, "aee_events", filters, query);
      return { items: result.items.map(mapEvent), nextCursor: result.nextCursor };
    },
  };

  const policyDecisions = {
    append: async (r: PolicyDecisionRecord) => append(sqlite,
      "INSERT INTO aee_policy_decisions (id, subject_type, subject_id, gate, result, reason, immutable, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.subjectType, r.subjectId, r.gate, r.result, r.reason, r.immutable ? 1 : 0, r.meta === null ? null : json(r.meta, "append_policy_decision"), dateMs(r.createdAt, "append_policy_decision")],
      "append_policy_decision", "aee_policy_decisions"),
    list: async (query?: AeePageQuery & { subjectType?: string; subjectId?: string; gate?: string }) => {
      const filters = [];
      if (query?.subjectType !== undefined) filters.push({ sql: "subject_type = ?", value: query.subjectType });
      if (query?.subjectId !== undefined) filters.push({ sql: "subject_id = ?", value: query.subjectId });
      if (query?.gate !== undefined) filters.push({ sql: "gate = ?", value: query.gate });
      const result = page(sqlite, "aee_policy_decisions", filters, query);
      return { items: result.items.map(mapPolicy), nextCursor: result.nextCursor };
    },
  };

  const audit = {
    append: async (r: AuditLogRecord) => append(sqlite,
      "INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.actorUserId, r.action, r.targetType, r.targetId,
        r.meta === null ? null : json(r.meta, "append_audit_log"), dateMs(r.createdAt, "append_audit_log")],
      "append_audit_log", "audit_log"),
  };

  const memory = {
    createNextVersion: async (input: Omit<MemoryRecord, "version"> & { expectedPreviousVersion?: number | null }) => {
      if (!hasMemoryVersionUniqueIndex(sqlite)) {
        fail("unavailable", "create_memory_version", "aee_memory_items");
      }
      const duplicate = sqlite.prepare(`SELECT 1 AS found FROM aee_memory_items
        WHERE namespace=? AND kind=? AND key=? GROUP BY version HAVING COUNT(*) > 1 LIMIT 1`)
        .get(input.namespace, input.kind, input.key);
      if (duplicate) fail("conflict", "create_memory_version", "aee_memory_items");
      const latest = sqlite.prepare(`SELECT * FROM aee_memory_items
        WHERE namespace=? AND kind=? AND key=? ORDER BY version DESC LIMIT 1`)
        .get(input.namespace, input.kind, input.key) as SqlRow | undefined;
      const previousVersion = latest ? Number(latest.version) : null;
      if (input.expectedPreviousVersion !== undefined && input.expectedPreviousVersion !== previousVersion) {
        fail("conflict", "create_memory_version", "aee_memory_items");
      }
      const version = (previousVersion ?? 0) + 1;
      if (!Number.isSafeInteger(version) || version < 1) fail("conflict", "create_memory_version", "aee_memory_items");
      const parentId = latest?.id == null ? null : String(latest.id);
      append(sqlite,
        `INSERT INTO aee_memory_items (id, namespace, kind, key, version, parent_id, content_hash, payload_json, tags_json, source, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.id, input.namespace, input.kind, input.key, version, parentId, input.contentHash,
          json(input.payload, "create_memory_version"), json(input.tags, "create_memory_version"), input.source, input.createdBy,
          dateMs(input.createdAt, "create_memory_version")],
        "create_memory_version", "aee_memory_items");
      const row = sqlite.prepare("SELECT * FROM aee_memory_items WHERE id=?").get(input.id) as SqlRow;
      return mapMemory(row);
    },
    getCurrent: async (query: { namespace: string; kind: string; key: string }) => {
      const row = sqlite.prepare("SELECT * FROM aee_memory_items WHERE namespace=? AND kind=? AND key=? ORDER BY version DESC LIMIT 1")
        .get(query.namespace, query.kind, query.key) as SqlRow | undefined;
      return row ? mapMemory(row) : null;
    },
    getVersion: async (query: { namespace: string; kind: string; key: string; version: number }) => {
      const row = sqlite.prepare("SELECT * FROM aee_memory_items WHERE namespace=? AND kind=? AND key=? AND version=?")
        .get(query.namespace, query.kind, query.key, query.version) as SqlRow | undefined;
      return row ? mapMemory(row) : null;
    },
    list: async (query?: AeePageQuery & { namespace?: string; kind?: string; keyPrefix?: string }) => {
      const filters = [];
      if (query?.namespace !== undefined) filters.push({ sql: "namespace = ?", value: query.namespace });
      if (query?.kind !== undefined) filters.push({ sql: "kind = ?", value: query.kind });
      if (query?.keyPrefix !== undefined) {
        const escaped = query.keyPrefix.replace(/[\\%_]/g, (char) => `\\${char}`);
        filters.push({ sql: "key LIKE ? ESCAPE '\\'", value: `${escaped}%` });
      }
      const result = page(sqlite, "aee_memory_items", filters, query);
      return { items: result.items.map(mapMemory), nextCursor: result.nextCursor };
    },
  };

  const research = {
    append: async (r: ResearchRecord) => append(sqlite,
      "INSERT INTO aee_research_items (id, source_type, title, uri, status, summary, payload_json, governance_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.sourceType, r.title, r.uri, r.status, r.summary, r.payload === null ? null : json(r.payload, "append_research"),
        r.governance === null ? null : json(r.governance, "append_research"), r.createdBy, dateMs(r.createdAt, "append_research")],
      "append_research", "aee_research_items"),
    get: async (id: string) => {
      const row = sqlite.prepare("SELECT * FROM aee_research_items WHERE id=?").get(id) as SqlRow | undefined;
      return row ? mapResearch(row) : null;
    },
    list: async (query?: AeePageQuery & { sourceType?: string; status?: string }) => {
      const filters = [];
      if (query?.sourceType !== undefined) filters.push({ sql: "source_type = ?", value: query.sourceType });
      if (query?.status !== undefined) filters.push({ sql: "status = ?", value: query.status });
      const result = page(sqlite, "aee_research_items", filters, query);
      return { items: result.items.map(mapResearch), nextCursor: result.nextCursor };
    },
  };

  const evaluations = {
    append: async (r: EvaluationRecord) => {
      if (r.score !== null && (!Number.isSafeInteger(r.score))) fail("validation", "append_evaluation", "aee_evaluations");
      append(sqlite,
        "INSERT INTO aee_evaluations (id, subject_type, subject_id, suite, status, score, verdict, metrics_json, evidence_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [r.id, r.subjectType, r.subjectId, r.suite, r.status, r.score, r.verdict,
          r.metrics === null ? null : json(r.metrics, "append_evaluation"),
          r.evidence === null ? null : json(r.evidence, "append_evaluation"),
          r.createdBy, dateMs(r.createdAt, "append_evaluation")],
        "append_evaluation", "aee_evaluations");
    },
    get: async (id: string) => {
      const row = sqlite.prepare("SELECT * FROM aee_evaluations WHERE id=?").get(id) as SqlRow | undefined;
      return row ? mapEvaluation(row) : null;
    },
    list: async (query?: AeePageQuery & { subjectType?: string; subjectId?: string; suite?: string }) => {
      const filters = [];
      if (query?.subjectType !== undefined) filters.push({ sql: "subject_type = ?", value: query.subjectType });
      if (query?.subjectId !== undefined) filters.push({ sql: "subject_id = ?", value: query.subjectId });
      if (query?.suite !== undefined) filters.push({ sql: "suite = ?", value: query.suite });
      const result = page(sqlite, "aee_evaluations", filters, query);
      return { items: result.items.map(mapEvaluation), nextCursor: result.nextCursor };
    },
  };

  const evolution = {
    appendVersion: async (r: EvolutionVersionRecord) => append(sqlite,
      "INSERT INTO aee_evolution_versions (id, lineage, version, parent_version_id, status, artifact_hash, manifest_json, gates_json, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.lineage, r.version, r.parentVersionId, r.status, r.artifactHash,
        r.manifest === null ? null : json(r.manifest, "append_evolution_version"),
        r.gates === null ? null : json(r.gates, "append_evolution_version"),
        r.createdBy, dateMs(r.createdAt, "append_evolution_version")],
      "append_evolution_version", "aee_evolution_versions"),
    appendPromotionRequest: async (r: PromotionRequestRecord) => append(sqlite,
      "INSERT INTO aee_promotion_requests (id, version_id, target_environment, status, decision, reasons_json, requested_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.versionId, r.targetEnvironment, r.status, r.decision,
        r.reasons === null ? null : json(r.reasons, "append_promotion_request"), r.requestedBy,
        dateMs(r.createdAt, "append_promotion_request")],
      "append_promotion_request", "aee_promotion_requests"),
    getVersion: async (id: string) => {
      const row = sqlite.prepare("SELECT * FROM aee_evolution_versions WHERE id=?").get(id) as SqlRow | undefined;
      return row ? mapEvolution(row) : null;
    },
    listVersions: async (query?: AeePageQuery & { lineage?: string }) => {
      const filters = query?.lineage === undefined ? [] : [{ sql: "lineage = ?", value: query.lineage }];
      const result = page(sqlite, "aee_evolution_versions", filters, query);
      return { items: result.items.map(mapEvolution), nextCursor: result.nextCursor };
    },
    listPromotionRequests: async (query?: AeePageQuery & { versionId?: string; status?: string }) => {
      const filters = [];
      if (query?.versionId !== undefined) filters.push({ sql: "version_id = ?", value: query.versionId });
      if (query?.status !== undefined) filters.push({ sql: "status = ?", value: query.status });
      const result = page(sqlite, "aee_promotion_requests", filters, query);
      return { items: result.items.map(mapPromotion), nextCursor: result.nextCursor };
    },
  };

  const recovery = {
    append: async (r: RecoveryRecord) => append(sqlite,
      "INSERT INTO aee_recovery_records (id, source_type, source_id, status, diagnosis_json, action_plan_json, executed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [r.id, r.sourceType, r.sourceId, r.status,
        r.diagnosis === null ? null : json(r.diagnosis, "append_recovery"),
        r.actionPlan === null ? null : json(r.actionPlan, "append_recovery"),
        r.executed ? 1 : 0, dateMs(r.createdAt, "append_recovery")],
      "append_recovery", "aee_recovery_records"),
    get: async (id: string) => {
      const row = sqlite.prepare("SELECT * FROM aee_recovery_records WHERE id=?").get(id) as SqlRow | undefined;
      return row ? mapRecovery(row) : null;
    },
    list: async (query?: AeePageQuery & { sourceType?: string; sourceId?: string; status?: string }) => {
      const filters = [];
      if (query?.sourceType !== undefined) filters.push({ sql: "source_type = ?", value: query.sourceType });
      if (query?.sourceId !== undefined) filters.push({ sql: "source_id = ?", value: query.sourceId });
      if (query?.status !== undefined) filters.push({ sql: "status = ?", value: query.status });
      const result = page(sqlite, "aee_recovery_records", filters, query);
      return { items: result.items.map(mapRecovery), nextCursor: result.nextCursor };
    },
  };

  return { coreState, runs, events, policyDecisions, audit, memory, research, evaluations, evolution, recovery };
}

/**
 * SQLite's driver is synchronous, but the shared AEE contract is asynchronous.
 * This factory holds a BEGIN IMMEDIATE transaction across the awaited callback
 * and serializes use of this connection so another factory callback cannot
 * accidentally join the same SQLite transaction.
 *
 * Callbacks must contain database work only: no network, filesystem, model,
 * training, deployment, or sandbox side effects.
 */
export interface SqliteAeeUnitOfWorkFactory extends AeeUnitOfWorkFactory {
  /** Close the adapter-owned connection after all transactions have completed. */
  close(): Promise<void>;
}

export function createSqliteAeeUnitOfWorkFactory(source: Database.Database): SqliteAeeUnitOfWorkFactory {
  if (!source.open || !source.name || source.name === ":memory:") {
    fail("validation", "create_sqlite_aee_unit_of_work", "file_backed_database_required");
  }

  // Resolve symlinks and relative paths once so factories opened through
  // different aliases of the same file share one in-process transaction queue.
  let databasePath: string;
  try {
    databasePath = fs.realpathSync(source.name);
  } catch (error) {
    fail("unavailable", "resolve_sqlite_database_path", "database_file_unavailable", error);
  }

  // Use a dedicated connection so unrelated legacy queries on the caller's
  // connection can never accidentally participate in an awaited AEE transaction.
  let sqlite: Database.Database;
  try {
    sqlite = new Database(databasePath, { fileMustExist: true });
  } catch (error) {
    fail("unavailable", "create_sqlite_aee_unit_of_work", "database_file_unavailable", error);
  }
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    // Retry SQLITE_BUSY asynchronously below; a synchronous 5s busy timeout would block the event loop.
    sqlite.pragma("busy_timeout = 0");
  } catch (error) {
    try { sqlite.close(); } catch { /* preserve the setup failure */ }
    fail("unavailable", "configure_sqlite_aee_connection", undefined, error);
  }

  let tail: Promise<void> = Promise.resolve();
  let closed = false;
  let closePromise: Promise<void> | null = null;

  return {
    async withTransaction<T>(
      work: (uow: AeeUnitOfWork) => Promise<T>,
      _options?: AeeUnitOfWorkOptions,
    ): Promise<T> {
      if (closed) fail("unavailable", "sqlite_unit_of_work", "adapter_closed");

      let release!: () => void;
      const previous = tail;
      tail = new Promise<void>((resolve) => { release = resolve; });
      await previous;
      const releaseDatabase = await acquireDatabaseTransaction(databasePath);

      try {
        try {
          await beginImmediateWithRetry(sqlite);
        } catch (error) {
          fail("transaction_failed", "sqlite_unit_of_work", undefined, error);
        }

        let active = true;
        const uow = guardRepositories(createRepositories(sqlite), () => {
          if (!active) fail("transaction_failed", "repository_outside_unit_of_work");
        });

        let result: T;
        try {
          result = await work(uow);
        } catch (error) {
          active = false;
          try { sqlite.exec("ROLLBACK"); } catch { /* preserve the callback failure */ }
          throw error;
        }

        active = false;
        try {
          sqlite.exec("COMMIT");
        } catch (error) {
          try { sqlite.exec("ROLLBACK"); } catch { /* preserve the commit failure */ }
          fail("transaction_failed", "sqlite_unit_of_work", undefined, error);
        }
        return result;
      } finally {
        releaseDatabase();
        release();
      }
    },
    close() {
      if (closePromise) return closePromise;
      closed = true;
      const pending = tail;
      closePromise = pending.then(() => {
        if (sqlite.inTransaction) fail("conflict", "close_sqlite_aee_unit_of_work", "transaction_active");
        sqlite.close();
      });
      return closePromise;
    },
  };
}
