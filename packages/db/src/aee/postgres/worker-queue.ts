import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import {
  AEE_WORKER_CAPABILITIES,
  AEE_WORKER_TEAMS,
  AEE_WORKER_LEGACY_TEAMS,
  evaluateAeeWorkerAssignment,
  sanitizeAeeWorkerErrorText,
  type AeeWorkerAssignment,
  type AeeWorkerDefinition,
  type AeeWorkerStatus,
  type AeeWorkerTask,
} from "@axyron/aee-contracts";
import type {
  AeeWorkerTaskRequeueAudit,
  DurableWorkerTaskRecord,
  DurableWorkerTaskStatus,
} from "../sqlite/worker-queue.ts";

type Row = Record<string, unknown>;
const REQUIRED_WORKER_PROHIBITIONS = [
  "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
] as const;

function snapshotWorkerDefinition(value: AeeWorkerDefinition): AeeWorkerDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Object.getOwnPropertySymbols(value).length) throw new Error("invalid_worker_definition");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = ["id", "name", "team", "specialty", "capabilities", "risk", "prohibited"] as const;
  if (Object.keys(descriptors).length !== keys.length
    || Object.keys(descriptors).some((key) => !(keys as readonly string[]).includes(key))) {
    throw new Error("invalid_worker_definition");
  }
  const read = (key: typeof keys[number]): unknown => {
    const descriptor = descriptors[key];
    if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("invalid_worker_definition");
    return descriptor.value;
  };
  const id = read("id");
  const name = read("name");
  const team = read("team");
  const specialty = read("specialty");
  const risk = read("risk");
  const copyStrings = (list: unknown): string[] => {
    if (!Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype
      || Object.getOwnPropertySymbols(list).length) throw new Error("invalid_worker_definition");
    const entries = Object.getOwnPropertyDescriptors(list);
    const length = (entries.length as PropertyDescriptor | undefined)?.value;
    if (!Number.isSafeInteger(length) || length < 0 || Object.keys(entries).length !== length + 1) {
      throw new Error("invalid_worker_definition");
    }
    const result: string[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = entries[String(index)];
      if (!descriptor?.enumerable || !("value" in descriptor)
        || typeof descriptor.value !== "string" || !descriptor.value.trim()) {
        throw new Error("invalid_worker_definition");
      }
      result.push(descriptor.value);
    }
    if (new Set(result).size !== result.length) throw new Error("invalid_worker_definition");
    return result;
  };
  const capabilities = copyStrings(read("capabilities"));
  const prohibited = copyStrings(read("prohibited"));
  if (typeof id !== "string" || !id.trim()
    || typeof name !== "string" || !name.trim()
    || typeof specialty !== "string" || !specialty.trim()
    || typeof team !== "string" || !(AEE_WORKER_TEAMS as readonly string[]).includes(team)
      && !(AEE_WORKER_LEGACY_TEAMS as readonly string[]).includes(team)
    || typeof risk !== "string"
    || !["read_only", "proposal", "controlled_write"].includes(risk)
    || capabilities.length === 0
    || capabilities.some((item) => !(AEE_WORKER_CAPABILITIES as readonly string[]).includes(item))
    || capabilities.includes("aee:governance:approve")
    || prohibited.length !== REQUIRED_WORKER_PROHIBITIONS.length
    || REQUIRED_WORKER_PROHIBITIONS.some((item) => !prohibited.includes(item))) {
    throw new Error("invalid_worker_definition");
  }
  return {
    id, name, team: team as AeeWorkerDefinition["team"], specialty,
    capabilities: Object.freeze(capabilities) as unknown as AeeWorkerDefinition["capabilities"],
    risk: risk as AeeWorkerDefinition["risk"],
    prohibited: REQUIRED_WORKER_PROHIBITIONS,
  };
}
const MAX_DATE_MS = 8_640_000_000_000_000;
function dateMs(value: Date, label: string): number {
  let n = Number.NaN;
  try { n = Date.prototype.getTime.call(value); } catch { /* reject non-Date receivers */ }
  if (!Number.isSafeInteger(n)) throw new Error(`invalid_${label}`);
  return n;
}
function normalizeRequeueAudit(value: AeeWorkerTaskRequeueAudit): { actorUserId: string | null; reason: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_requeue_audit");
  const actor = value.actorUserId;
  if (actor !== null && (typeof actor !== "string" || !actor.trim() || actor.length > 128)) {
    throw new Error("invalid_requeue_audit");
  }
  if (typeof value.reason !== "string" || !value.reason.trim() || value.reason.length > 500) {
    throw new Error("invalid_requeue_audit");
  }
  return { actorUserId: actor, reason: value.reason.trim() };
}
function validateWorkerResult(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Object.getOwnPropertySymbols(value).length) throw new Error("invalid_worker_result");
  return value as Readonly<Record<string, unknown>>;
}
function encode(value: unknown): string {
  const s = JSON.stringify(value);
  if (s === undefined) throw new Error("invalid_json_value");
  return s;
}
function stableEncode(value: unknown): string {
  const canonical = (item: unknown): unknown => {
    if (item instanceof Date) return item.toISOString();
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(item as Record<string, unknown>).sort()) {
        const next = canonical((item as Record<string, unknown>)[key]);
        if (next !== undefined) out[key] = next;
      }
      return out;
    }
    return item;
  };
  const s = JSON.stringify(canonical(value));
  if (s === undefined) throw new Error("invalid_json_value");
  return s;
}
function decode<T>(value: unknown): T {
  if (typeof value === "string") return JSON.parse(value) as T;
  if (value && typeof value === "object") return value as T;
  throw new Error("invalid_persisted_json");
}
function mapWorker(row: Row): DurableWorkerRecord {
  return {
    id: String(row.id),
    team: String(row.team) as AeeWorkerDefinition["team"],
    definition: decode<AeeWorkerDefinition>(row.definition_json),
    status: String(row.status) as AeeWorkerStatus,
    createdAt: new Date(Number(row.created_at_ms)),
    updatedAt: new Date(Number(row.updated_at_ms)),
  };
}
function mapTask(row: Row): DurableWorkerTaskRecord {
  const task = decode<AeeWorkerTask>(row.task_json);
  task.createdAt = new Date(task.createdAt);
  task.deadlineAt = new Date(task.deadlineAt);
  const assignment = row.worker_id == null ? null : {
    taskId: task.id, workerId: String(row.worker_id),
    assignedAt: new Date(Number(row.assigned_at_ms)),
    leaseExpiresAt: new Date(Number(row.lease_expires_at_ms)),
    fencingToken: Number(row.fencing_token),
  };
  return {
    task, status: String(row.status) as DurableWorkerTaskStatus,
    attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts),
    availableAt: new Date(Number(row.available_at_ms ?? 0)),
    assignment, result: row.result_json == null ? null : decode(row.result_json),
    lastError: row.last_error == null ? null : String(row.last_error),
  };
}
export interface DurableWorkerRecord {
  id: string;
  team: AeeWorkerDefinition["team"];
  definition: AeeWorkerDefinition;
  status: AeeWorkerStatus;
  createdAt: Date;
  updatedAt: Date;
}
export interface PostgresAeeWorkerQueue {
  registerWorker(definition: AeeWorkerDefinition, status?: AeeWorkerStatus, now?: Date): Promise<void>;
  registerWorkers(definitions: readonly AeeWorkerDefinition[], status?: AeeWorkerStatus, now?: Date): Promise<void>;
  setWorkerStatus(workerId: string, status: AeeWorkerStatus, now?: Date): Promise<void>;
  transitionWorkerStatus(workerId: string, expected: AeeWorkerStatus, next: AeeWorkerStatus, now?: Date): Promise<void>;
  enqueue(task: AeeWorkerTask, maxAttempts?: number): Promise<DurableWorkerTaskRecord>;
  claim(workerId: string, now?: Date, leaseMs?: number): Promise<AeeWorkerAssignment | null>;
  renewLease(taskId: string, assignment: AeeWorkerAssignment, now?: Date, leaseMs?: number): Promise<AeeWorkerAssignment>;
  complete(taskId: string, assignment: AeeWorkerAssignment, result: Readonly<Record<string, unknown>>, now?: Date): Promise<void>;
  fail(taskId: string, assignment: AeeWorkerAssignment, error: string, now?: Date): Promise<void>;
  reapExpired(now?: Date): Promise<number>;
  claimTask(taskId: string, workerId: string, now?: Date, leaseMs?: number): Promise<AeeWorkerAssignment | null>;
  requeue(taskId: string, audit: AeeWorkerTaskRequeueAudit, now?: Date): Promise<boolean>;
  getWorker(workerId: string): Promise<DurableWorkerRecord | null>;
  listWorkers(limit?: number): Promise<DurableWorkerRecord[]>;
  getTask(taskId: string): Promise<DurableWorkerTaskRecord | null>;
  listTasks(status?: DurableWorkerTaskStatus, limit?: number): Promise<DurableWorkerTaskRecord[]>;
}
/**
 * Apply a worker lifecycle transition using a caller-owned PostgreSQL
 * transaction. Do not BEGIN/COMMIT/release here: callers can combine this
 * with authorization consumption on the exact same PoolClient.
 */
export async function transitionPostgresAeeWorkerStatusInTransaction(
  client: Pick<PoolClient, "query">,
  input: {
    workerId: string;
    expected: AeeWorkerStatus;
    next: AeeWorkerStatus;
    now?: Date;
  },
): Promise<void> {
  const { workerId, expected, next } = input;
  const now = input.now ?? new Date();
  const nowMs = dateMs(now, "now");
  const allowed: Record<AeeWorkerStatus, readonly AeeWorkerStatus[]> = {
    registered: ["enabled", "retired"],
    enabled: ["suspended"],
    suspended: ["enabled", "retired"],
    retired: [],
  };
  if (typeof workerId !== "string" || !workerId.trim()
    || !Object.prototype.hasOwnProperty.call(allowed, expected)
    || !allowed[expected].includes(next)) {
    throw new Error("invalid_worker_status_transition");
  }
  const selected = await client.query(
    "SELECT status FROM aee_workers WHERE id=$1 FOR UPDATE",
    [workerId],
  );
  const row = selected.rows[0] as Row | undefined;
  if (!row) throw new Error("worker_not_found");
  if (row.status === next) return;
  if (row.status !== expected) throw new Error("worker_status_conflict");
  if (next === "retired") {
    const active = await client.query(
      "SELECT 1 FROM aee_worker_tasks WHERE worker_id=$1 AND status='leased' LIMIT 1",
      [workerId],
    );
    if (active.rows.length > 0) throw new Error("worker_has_active_leases");
  }
  const updated = await client.query(
    "UPDATE aee_workers SET status=$1,updated_at_ms=$2 WHERE id=$3 AND status=$4",
    [next, nowMs, workerId, expected],
  );
  if (updated.rowCount !== 1) throw new Error("worker_status_conflict");
}

/**
 * Insert or return an exactly matching worker task inside a caller-owned
 * PostgreSQL transaction. This lets authorization consumption and enqueue
 * commit or roll back as one atomic operation.
 */
export async function enqueuePostgresAeeWorkerTaskInTransaction(
  client: Pick<PoolClient, "query">,
  task: AeeWorkerTask,
  maxAttempts = 3,
): Promise<DurableWorkerTaskRecord> {
  const created = dateMs(task.createdAt, "task_created_at");
  const deadline = dateMs(task.deadlineAt, "task_deadline_at");
  if (!task.id.trim() || !task.type.trim() || deadline <= created) throw new Error("invalid_task");
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error("invalid_max_attempts");
  await client.query(`INSERT INTO aee_worker_tasks(id,task_type,status,task_json,attempts,max_attempts,created_at_ms,updated_at_ms)
    VALUES($1,$2,'queued',$3::jsonb,0,$4,$5,$5)
    ON CONFLICT(id) DO NOTHING`, [task.id, task.type, encode(task), maxAttempts, created]);
  const existing = await client.query("SELECT * FROM aee_worker_tasks WHERE id=$1 FOR UPDATE", [task.id]);
  if (!existing.rows[0]) throw new Error("worker_task_enqueue_failed");
  const record = mapTask(existing.rows[0] as Row);
  if (stableEncode(record.task) !== stableEncode(task) || record.maxAttempts !== maxAttempts) {
    throw new Error("worker_task_idempotency_conflict");
  }
  return record;
}

/** PostgreSQL durable queue. Claims use row locks with SKIP LOCKED and monotonic fencing tokens. */
export function createPostgresAeeWorkerQueue(pool: Pool): PostgresAeeWorkerQueue {
  async function requireLease(client: { query: Pool["query"] }, taskId: string, assignment: AeeWorkerAssignment, nowMs: number, allowExpired = false) {
    let leaseExpiresAtMs = Number.NaN;
    let leaseWorkerId = "";
    let fencingToken = 0;
    try {
      if (typeof taskId !== "string" || !taskId.trim()
        || !assignment || typeof assignment !== "object"
        || typeof assignment.workerId !== "string" || !assignment.workerId.trim()
        || assignment.taskId !== taskId
        || !Number.isSafeInteger(assignment.fencingToken) || assignment.fencingToken <= 0) {
        throw new Error("stale_or_invalid_worker_lease");
      }
      leaseWorkerId = assignment.workerId;
      fencingToken = assignment.fencingToken;
      leaseExpiresAtMs = dateMs(assignment.leaseExpiresAt, "lease_expires_at");
    } catch {
      throw new Error("stale_or_invalid_worker_lease");
    }
    const result = await client.query("SELECT status,worker_id,lease_expires_at_ms,fencing_token FROM aee_worker_tasks WHERE id=$1 FOR UPDATE", [taskId]);
    const row = result.rows[0] as Row | undefined;
    if (!row || row.status !== "leased" || row.worker_id !== leaseWorkerId
      || Number(row.fencing_token) !== fencingToken
      || Number(row.lease_expires_at_ms) !== leaseExpiresAtMs
      || (!allowExpired && Number(row.lease_expires_at_ms) <= nowMs)) {
      throw new Error("stale_or_invalid_worker_lease");
    }
  }
  return {
    async registerWorker(definition, status = "registered", now = new Date()) {
      if (status !== "registered") throw new Error("worker_registration_must_start_registered");
      const safeDefinition = snapshotWorkerDefinition(definition);
      const timestamp = dateMs(now, "now");
      await pool.query(`INSERT INTO aee_workers(id,team,definition_json,status,created_at_ms,updated_at_ms)
        VALUES($1,$2,$3::jsonb,$4,$5,$5) ON CONFLICT(id) DO UPDATE SET
        team=excluded.team,definition_json=excluded.definition_json,updated_at_ms=excluded.updated_at_ms
        WHERE aee_workers.status IN ('registered','suspended')`,
      [safeDefinition.id, safeDefinition.team, encode(safeDefinition), status, timestamp]);
    },
    async registerWorkers(definitions, status = "registered", now = new Date()) {
      if (status !== "registered") throw new Error("worker_registration_must_start_registered");
      const safeDefinitions = definitions.map(snapshotWorkerDefinition);
      const timestamp = dateMs(now, "now");
      const ids = new Set<string>();
      for (const definition of safeDefinitions) {
        if (ids.has(definition.id)) throw new Error("invalid_or_duplicate_worker_id");
        ids.add(definition.id);
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const definition of safeDefinitions) {
          await client.query(`INSERT INTO aee_workers(id,team,definition_json,status,created_at_ms,updated_at_ms)
            VALUES($1,$2,$3::jsonb,$4,$5,$5) ON CONFLICT(id) DO UPDATE SET
            team=excluded.team,definition_json=excluded.definition_json,updated_at_ms=excluded.updated_at_ms
            WHERE aee_workers.status IN ('registered','suspended')`,
          [definition.id, definition.team, encode(definition), status, timestamp]);
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async transitionWorkerStatus(workerId, expected, next, now = new Date()) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await transitionPostgresAeeWorkerStatusInTransaction(client, {
          workerId, expected, next, now,
        });
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async setWorkerStatus(workerId, status, now = new Date()) {
      if (typeof workerId !== "string" || !workerId.trim()
        || !["registered", "enabled", "suspended", "retired"].includes(status)) {
        throw new Error("invalid_worker_status_request");
      }
      // Compatibility API: never write lifecycle state directly. Resolve the
      // current state, then use the same locked compare-and-set transition path.
      const current = await pool.query("SELECT status FROM aee_workers WHERE id=$1", [workerId]);
      const row = current.rows[0] as Row | undefined;
      if (!row) throw new Error("worker_not_found");
      await this.transitionWorkerStatus(
        workerId,
        String(row.status) as AeeWorkerStatus,
        status,
        now,
      );
    },
    async enqueue(task, maxAttempts = 3) {
      if (!task || typeof task !== "object" || Array.isArray(task)
        || typeof task.id !== "string" || !task.id.trim()
        || typeof task.type !== "string" || !task.type.trim()) throw new Error("invalid_task");
      const created = dateMs(task.createdAt, "task_created_at");
      const deadline = dateMs(task.deadlineAt, "task_deadline_at");
      if (!task.id.trim() || !task.type.trim() || deadline <= created) throw new Error("invalid_task");
      if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error("invalid_max_attempts");
      await pool.query(`INSERT INTO aee_worker_tasks(id,task_type,status,task_json,attempts,max_attempts,available_at_ms,created_at_ms,updated_at_ms)
        VALUES($1,$2,'queued',$3::jsonb,0,$4,$5,$5,$5)
        ON CONFLICT(id) DO NOTHING`, [task.id, task.type, encode(task), maxAttempts, created]);
      const existing = await this.getTask(task.id);
      if (!existing) throw new Error("worker_task_enqueue_failed");
      // A retry may reuse the same task ID only for the exact immutable task
      // and retry budget. A different payload must never alias an existing ID.
      if (stableEncode(existing.task) !== stableEncode(task) || existing.maxAttempts !== maxAttempts) {
        throw new Error("worker_task_idempotency_conflict");
      }
      return existing;
    },
    async claim(workerId, now = new Date(), leaseMs = 30_000) {
      if (typeof workerId !== "string" || !workerId.trim()) throw new Error("invalid_worker_id");
      const nowMs = dateMs(now, "now");
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || !Number.isSafeInteger(nowMs + leaseMs)
        || nowMs + leaseMs > MAX_DATE_MS) throw new Error("invalid_lease_ms");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const wr = await client.query("SELECT definition_json,status FROM aee_workers WHERE id=$1 FOR UPDATE", [workerId]);
        if (!wr.rows[0]) throw new Error("worker_not_found");
        const worker = wr.rows[0] as Row;
        const definition = decode<AeeWorkerDefinition>(worker.definition_json);
        // Use bounded keyset pages because capability/risk policy is evaluated
        // after reading JSON task payloads. A single LIMIT 100 can starve all
        // later eligible tasks behind an incompatible prefix.
        let cursorCreatedAtMs: number | null = null;
        let cursorId: string | null = null;
        while (true) {
          const candidates = cursorCreatedAtMs === null
            ? await client.query("SELECT * FROM aee_worker_tasks WHERE status='queued' AND attempts<max_attempts AND available_at_ms<=$1 ORDER BY created_at_ms,id LIMIT 100 FOR UPDATE SKIP LOCKED", [nowMs])
            : await client.query("SELECT * FROM aee_worker_tasks WHERE status='queued' AND attempts<max_attempts AND available_at_ms<=$1 AND (created_at_ms > $2 OR (created_at_ms = $2 AND id > $3)) ORDER BY created_at_ms,id LIMIT 100 FOR UPDATE SKIP LOCKED", [nowMs, cursorCreatedAtMs, cursorId]);
          if (candidates.rows.length === 0) break;
          const lastCandidate = candidates.rows[candidates.rows.length - 1] as Row;
          cursorCreatedAtMs = Number(lastCandidate.created_at_ms);
          cursorId = String(lastCandidate.id);
          for (const raw of candidates.rows as Row[]) {
            const task = decode<AeeWorkerTask>(raw.task_json);
            task.createdAt = new Date(task.createdAt);
            task.deadlineAt = new Date(task.deadlineAt);
            if (task.deadlineAt.getTime() <= nowMs) {
              await client.query(`UPDATE aee_worker_tasks SET status='dead_letter',
                last_error='task_deadline_expired',updated_at_ms=$1
                WHERE id=$2 AND status='queued'`, [nowMs, task.id]);
              continue;
            }
            const leaseExpiresAt = new Date(Math.min(nowMs + leaseMs, task.deadlineAt.getTime()));
            const decision = evaluateAeeWorkerAssignment({worker: definition, status: String(worker.status) as AeeWorkerStatus, task, now, leaseExpiresAt});
            if (!decision.allowed) continue;
            const seq = await client.query("UPDATE aee_worker_runtime_sequence SET fencing_token=fencing_token+1 WHERE id='global' AND fencing_token < 9007199254740991 RETURNING fencing_token");
            if (seq.rowCount !== 1) throw new Error("worker_runtime_fencing_sequence_exhausted_or_missing");
            const fencingToken = Number((seq.rows[0] as Row).fencing_token);
            if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new Error("invalid_worker_runtime_fencing_token");
            const changed = await client.query(`UPDATE aee_worker_tasks SET status='leased',attempts=attempts+1,
              worker_id=$1,assigned_at_ms=$2,lease_expires_at_ms=$3,fencing_token=$4,last_error=NULL,updated_at_ms=$2
              WHERE id=$5 AND status='queued'`, [workerId, nowMs, leaseExpiresAt.getTime(), fencingToken, task.id]);
            if (changed.rowCount === 1) {
              await client.query("COMMIT");
              return {taskId: task.id, workerId, assignedAt: new Date(nowMs), leaseExpiresAt, fencingToken};
            }
          }
          if (candidates.rows.length < 100) break;
        }
        await client.query("COMMIT");
        return null;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async claimTask(taskId, workerId, now = new Date(), leaseMs = 30_000) {
      if (typeof taskId !== "string" || !taskId.trim() || typeof workerId !== "string" || !workerId.trim()) {
        throw new Error("invalid_claim_task_request");
      }
      const nowMs = dateMs(now, "now");
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || !Number.isSafeInteger(nowMs + leaseMs)
        || nowMs + leaseMs > MAX_DATE_MS) throw new Error("invalid_lease_ms");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const wr = await client.query("SELECT definition_json,status FROM aee_workers WHERE id=$1 FOR UPDATE", [workerId]);
        if (!wr.rows[0]) throw new Error("worker_not_found");
        const worker = wr.rows[0] as Row;
        const definition = decode<AeeWorkerDefinition>(worker.definition_json);
        const candidateResult = await client.query("SELECT * FROM aee_worker_tasks WHERE id=$1 FOR UPDATE", [taskId]);
        const raw = candidateResult.rows[0] as Row | undefined;
        if (!raw) { await client.query("COMMIT"); return null; }
        if (raw.status !== "queued") { await client.query("COMMIT"); return null; }
        if (Number(raw.available_at_ms ?? 0) > nowMs) { await client.query("COMMIT"); return null; }
        const task = decode<AeeWorkerTask>(raw.task_json);
        task.createdAt = new Date(task.createdAt);
        task.deadlineAt = new Date(task.deadlineAt);
        if (task.deadlineAt.getTime() <= nowMs) {
          await client.query(`UPDATE aee_worker_tasks SET status='dead_letter',
            last_error='task_deadline_expired',updated_at_ms=$1
            WHERE id=$2 AND status='queued'`, [nowMs, task.id]);
          await client.query("COMMIT"); return null;
        }
        if (Number(raw.attempts) >= Number(raw.max_attempts)) {
          await client.query(`UPDATE aee_worker_tasks SET status='dead_letter',
            last_error='max_attempts_exhausted',updated_at_ms=$1
            WHERE id=$2 AND status='queued'`, [nowMs, task.id]);
          await client.query("COMMIT"); return null;
        }
        const leaseExpiresAt = new Date(Math.min(nowMs + leaseMs, task.deadlineAt.getTime()));
        const decision = evaluateAeeWorkerAssignment({worker: definition, status: String(worker.status) as AeeWorkerStatus, task, now, leaseExpiresAt});
        if (!decision.allowed) { await client.query("COMMIT"); return null; }
        const seq = await client.query("UPDATE aee_worker_runtime_sequence SET fencing_token=fencing_token+1 WHERE id='global' AND fencing_token < 9007199254740991 RETURNING fencing_token");
          if (seq.rowCount !== 1) throw new Error("worker_runtime_fencing_sequence_exhausted_or_missing");
          const fencingToken = Number((seq.rows[0] as Row).fencing_token);
          if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new Error("invalid_worker_runtime_fencing_token");
        const changed = await client.query(`UPDATE aee_worker_tasks SET status='leased',attempts=attempts+1,
          worker_id=$1,assigned_at_ms=$2,lease_expires_at_ms=$3,fencing_token=$4,last_error=NULL,updated_at_ms=$2
          WHERE id=$5 AND status='queued'`, [workerId, nowMs, leaseExpiresAt.getTime(), fencingToken, task.id]);
        if (changed.rowCount === 1) {
          await client.query("COMMIT");
          return {taskId: task.id, workerId, assignedAt: new Date(nowMs), leaseExpiresAt, fencingToken};
        }
        await client.query("COMMIT");
        return null;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    async requeue(taskId, audit, now = new Date()) {
      if (typeof taskId !== "string" || !taskId.trim()) throw new Error("invalid_task_id");
      const safeAudit = normalizeRequeueAudit(audit);
      const nowMs = dateMs(now, "now");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const r = await client.query(
          "SELECT status,task_json,attempts,last_error FROM aee_worker_tasks WHERE id=$1 FOR UPDATE",
          [taskId],
        );
        const row = r.rows[0] as Row | undefined;
        if (!row || row.status !== "dead_letter") { await client.query("COMMIT"); return false; }
        const task = decode<AeeWorkerTask>(row.task_json);
        if (dateMs(new Date(task.deadlineAt), "task_deadline_at") <= nowMs) {
          await client.query("COMMIT"); return false;
        }
        const result = await client.query(`UPDATE aee_worker_tasks SET status='queued', attempts=0,
          available_at_ms=$1, worker_id=NULL, assigned_at_ms=NULL, lease_expires_at_ms=NULL, fencing_token=NULL, updated_at_ms=$1
          WHERE id=$2 AND status='dead_letter'`, [nowMs, taskId]);
        if (result.rowCount !== 1) { await client.query("COMMIT"); return false; }
        await client.query(`INSERT INTO aee_worker_task_events
          (id,task_id,action,actor_user_id,reason,meta_json,created_at_ms)
          VALUES($1,$2,'requeued',$3,$4,$5::jsonb,$6)`,
          [randomUUID(), taskId, safeAudit.actorUserId, safeAudit.reason,
           JSON.stringify({ previousAttempts: Number(row.attempts), previousLastError: row.last_error == null ? null : String(row.last_error) }),
           nowMs]);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async renewLease(taskId, assignment, now = new Date(), leaseMs = 30_000) {
      const nowMs = dateMs(now, "now");
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1
        || !Number.isSafeInteger(nowMs + leaseMs) || nowMs + leaseMs > MAX_DATE_MS) {
        throw new Error("invalid_lease_ms");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await requireLease(client, taskId, assignment, nowMs);
        const current = await client.query("SELECT task_json FROM aee_worker_tasks WHERE id=$1 FOR UPDATE", [taskId]);
        const row = current.rows[0] as Row | undefined;
        if (!row) throw new Error("stale_or_invalid_worker_lease");
        const task = decode<AeeWorkerTask>(row.task_json);
        const deadlineMs = dateMs(new Date(task.deadlineAt), "task_deadline_at");
        const nextExpiry = Math.min(nowMs + leaseMs, deadlineMs);
        if (nextExpiry <= nowMs) throw new Error("worker_lease_expired");
        const updated = await client.query(`UPDATE aee_worker_tasks
          SET lease_expires_at_ms=$1,updated_at_ms=$2
          WHERE id=$3 AND status='leased' AND worker_id=$4 AND fencing_token=$5`,
          [nextExpiry, nowMs, taskId, assignment.workerId, assignment.fencingToken]);
        if (updated.rowCount !== 1) throw new Error("stale_or_invalid_worker_lease");
        await client.query("COMMIT");
        return { ...assignment, leaseExpiresAt: new Date(nextExpiry) };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async complete(taskId, assignment, result, now = new Date()) {
      const safeResult = validateWorkerResult(result);
      const nowMs = dateMs(now, "now"); const client = await pool.connect();
      try {
        await client.query("BEGIN"); await requireLease(client, taskId, assignment, nowMs);
        const r = await client.query(`UPDATE aee_worker_tasks SET status='completed',result_json=$1::jsonb,
          worker_id=NULL,assigned_at_ms=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$2
          WHERE id=$3 AND status='leased' AND worker_id=$4 AND fencing_token=$5`,
        [encode(safeResult), nowMs, taskId, assignment.workerId, assignment.fencingToken]);
        if (r.rowCount !== 1) throw new Error("stale_or_invalid_worker_lease");
        await client.query("COMMIT");
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
    },
    async fail(taskId, assignment, error, now = new Date()) {
      if (typeof error !== "string") throw new Error("invalid_worker_error");
      const nowMs = dateMs(now, "now"); const client = await pool.connect();
      try {
        await client.query("BEGIN"); await requireLease(client, taskId, assignment, nowMs);
        const r = await client.query(`UPDATE aee_worker_tasks SET status=CASE WHEN attempts>=max_attempts
            OR (task_json->>'deadlineAt')::timestamptz <= to_timestamp($2 / 1000.0)
            THEN 'dead_letter' ELSE 'queued' END,
          available_at_ms=CASE WHEN attempts>=max_attempts
            OR (task_json->>'deadlineAt')::timestamptz <= to_timestamp($2 / 1000.0)
            THEN $2::bigint ELSE $2::bigint + LEAST($6::bigint, 1000::bigint * attempts) END,
          last_error=$1,worker_id=NULL,assigned_at_ms=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$2
          WHERE id=$3 AND status='leased' AND worker_id=$4 AND fencing_token=$5`,
        [sanitizeAeeWorkerErrorText(error), nowMs, taskId, assignment.workerId, assignment.fencingToken, 300_000]);
        if (r.rowCount !== 1) throw new Error("stale_or_invalid_worker_lease");
        await client.query("COMMIT");
      } catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; } finally { client.release(); }
    },
    async reapExpired(now = new Date()) {
      const nowMs = dateMs(now, "now");
      // Both recovery passes must commit together: a partial reaper could
      // otherwise release leases while leaving expired queued tasks behind.
      // An expired deadline always wins over retry availability, so a leased
      // task cannot be resurrected after its execution window has closed.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const leases = await client.query(`UPDATE aee_worker_tasks SET
          status=CASE WHEN attempts>=max_attempts
            OR (task_json->>'deadlineAt')::timestamptz <= to_timestamp($1 / 1000.0)
            THEN 'dead_letter' ELSE 'queued' END,
          last_error=CASE WHEN (task_json->>'deadlineAt')::timestamptz <= to_timestamp($1 / 1000.0)
            THEN 'task_deadline_expired' ELSE 'lease_expired' END,
          available_at_ms=$1,
          worker_id=NULL,assigned_at_ms=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$1
          WHERE status='leased' AND lease_expires_at_ms<=$1`, [nowMs]);
        const queued = await client.query(`UPDATE aee_worker_tasks SET status='dead_letter',
          last_error='task_deadline_expired',updated_at_ms=$1
          WHERE status='queued' AND (task_json->>'deadlineAt')::timestamptz <= to_timestamp($1 / 1000.0)`, [nowMs]);
        await client.query("COMMIT");
        return (leases.rowCount ?? 0) + (queued.rowCount ?? 0);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async getWorker(workerId) {
      if (typeof workerId !== "string" || !workerId.trim()) return null;
      const r = await pool.query("SELECT * FROM aee_workers WHERE id=$1", [workerId]);
      return r.rows[0] ? mapWorker(r.rows[0] as Row) : null;
    },
    async listWorkers(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
      const r = await pool.query("SELECT * FROM aee_workers ORDER BY id LIMIT $1", [limit]);
      return (r.rows as Row[]).map(mapWorker);
    },
    async getTask(taskId) {
      const r = await pool.query("SELECT * FROM aee_worker_tasks WHERE id=$1", [taskId]);
      return r.rows[0] ? mapTask(r.rows[0] as Row) : null;
    },
    async listTasks(status, limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
      const r = status === undefined
        ? await pool.query("SELECT * FROM aee_worker_tasks ORDER BY created_at_ms,id LIMIT $1", [limit])
        : await pool.query("SELECT * FROM aee_worker_tasks WHERE status=$1 ORDER BY created_at_ms,id LIMIT $2", [status, limit]);
      return (r.rows as Row[]).map(mapTask);
    },
  };
}
