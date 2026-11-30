import type Database from "better-sqlite3";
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

export type DurableWorkerTaskStatus = "queued" | "leased" | "completed" | "dead_letter";
export interface DurableWorkerTaskRecord {
  task: AeeWorkerTask;
  status: DurableWorkerTaskStatus;
  attempts: number;
  maxAttempts: number;
  availableAt: Date;
  assignment: AeeWorkerAssignment | null;
  result: Readonly<Record<string, unknown>> | null;
  lastError: string | null;
}
export interface AeeWorkerTaskRequeueAudit {
  actorUserId: string | null;
  reason: string;
}
export interface DurableWorkerRecord {
  id: string;
  team: AeeWorkerDefinition["team"];
  definition: AeeWorkerDefinition;
  status: AeeWorkerStatus;
  createdAt: Date;
  updatedAt: Date;
}
export interface SqliteAeeWorkerQueue {
  registerWorker(definition: AeeWorkerDefinition, status?: AeeWorkerStatus, now?: Date): void;
  setWorkerStatus(workerId: string, status: AeeWorkerStatus, now?: Date): void;
  transitionWorkerStatus(workerId: string, expected: AeeWorkerStatus, next: AeeWorkerStatus, now?: Date): void;
  enqueue(task: AeeWorkerTask, maxAttempts?: number): DurableWorkerTaskRecord;
  claim(workerId: string, now?: Date, leaseMs?: number): AeeWorkerAssignment | null;
  renewLease(taskId: string, assignment: AeeWorkerAssignment, now?: Date, leaseMs?: number): AeeWorkerAssignment;
  complete(taskId: string, assignment: AeeWorkerAssignment, result: Readonly<Record<string, unknown>>, now?: Date): void;
  fail(taskId: string, assignment: AeeWorkerAssignment, error: string, now?: Date): void;
  reapExpired(now?: Date): number;
  claimTask(taskId: string, workerId: string, now?: Date, leaseMs?: number): AeeWorkerAssignment | null;
  requeue(taskId: string, audit: AeeWorkerTaskRequeueAudit, now?: Date): boolean;
  getWorker(workerId: string): DurableWorkerRecord | null;
  listWorkers(limit?: number): DurableWorkerRecord[];
  getTask(taskId: string): DurableWorkerTaskRecord | null;
  listTasks(status?: DurableWorkerTaskStatus, limit?: number): DurableWorkerTaskRecord[];
}

type Row = Record<string, unknown>;

const MAX_DATE_MS = 8_640_000_000_000_000;

const REQUIRED_WORKER_PROHIBITIONS = [
  "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
] as const;

/** Validate and detach worker definitions at the persistence boundary. */
function snapshotWorkerDefinition(value: AeeWorkerDefinition): AeeWorkerDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Object.getOwnPropertySymbols(value).length) {
    throw new Error("invalid_worker_definition");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = ["id", "name", "team", "specialty", "capabilities", "risk", "prohibited"] as const;
  if (Object.keys(descriptors).length !== keys.length
    || Object.keys(descriptors).some((key) => !(keys as readonly string[]).includes(key))) {
    throw new Error("invalid_worker_definition");
  }
  const read = (key: typeof keys[number]): unknown => {
    const descriptor = descriptors[key];
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("invalid_worker_definition");
    }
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
    if (!Number.isSafeInteger(length) || length < 0
      || Object.keys(entries).length !== length + 1) throw new Error("invalid_worker_definition");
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
    || capabilities.some((capability) => !(AEE_WORKER_CAPABILITIES as readonly string[]).includes(capability))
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

function validDate(value: Date, label: string): number {
  let time: number;
  try {
    time = Date.prototype.getTime.call(value);
  } catch {
    throw new Error(`invalid_${label}`);
  }
  if (!Number.isSafeInteger(time)) throw new Error(`invalid_${label}`);
  return time;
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
  const result = JSON.stringify(value);
  if (result === undefined) throw new Error("invalid_json_value");
  return result;
}
function decode<T>(value: unknown): T {
  if (typeof value !== "string") throw new Error("invalid_persisted_json");
  return JSON.parse(value) as T;
}
function mapWorker(row: Row): DurableWorkerRecord {
  const definition = decode<AeeWorkerDefinition>(row.definition_json);
  return {
    id: String(row.id),
    team: String(row.team) as AeeWorkerDefinition["team"],
    definition,
    status: String(row.status) as AeeWorkerStatus,
    createdAt: new Date(Number(row.created_at_ms)),
    updatedAt: new Date(Number(row.updated_at_ms)),
  };
}
function mapTask(row: Row): DurableWorkerTaskRecord {
  const task = decode<AeeWorkerTask>(row.task_json);
  task.createdAt = new Date(task.createdAt);
  task.deadlineAt = new Date(task.deadlineAt);
  const assignedAt = row.assigned_at_ms === null ? null : new Date(Number(row.assigned_at_ms));
  const leaseExpiresAt = row.lease_expires_at_ms === null ? null : new Date(Number(row.lease_expires_at_ms));
  const assignment = row.worker_id === null ? null : {
    taskId: task.id,
    workerId: String(row.worker_id),
    assignedAt: assignedAt!,
    leaseExpiresAt: leaseExpiresAt!,
    fencingToken: Number(row.fencing_token),
  };
  return {
    task,
    status: String(row.status) as DurableWorkerTaskStatus,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    availableAt: new Date(Number(row.available_at_ms ?? 0)),
    assignment,
    result: row.result_json === null ? null : decode(row.result_json),
    lastError: row.last_error === null ? null : String(row.last_error),
  };
}

/**
 * Durable SQLite queue. All claims and state transitions run in BEGIN IMMEDIATE
 * transactions. This adapter does not execute handlers or perform external
 * side effects; callers must apply authorization before dispatch.
 */
export function createSqliteAeeWorkerQueue(sqlite: Database.Database): SqliteAeeWorkerQueue {
  if (!sqlite.open) throw new Error("sqlite_database_closed");
  const transaction = <T>(work: () => T): T => sqlite.transaction(work).immediate();
  const requireLease = (taskId: string, assignment: AeeWorkerAssignment, now: Date, allowExpired = false): number => {
    const nowMs = validDate(now, "now");
    let expiresAtMs: number;
    try {
      if (typeof taskId !== "string" || !taskId.trim()
        || !assignment || typeof assignment !== "object"
        || typeof assignment.workerId !== "string" || !assignment.workerId.trim()
        || assignment.taskId !== taskId
        || !Number.isSafeInteger(assignment.fencingToken) || assignment.fencingToken < 1) {
        throw new Error("invalid_assignment");
      }
      expiresAtMs = Date.prototype.getTime.call(assignment.leaseExpiresAt);
    } catch {
      throw new Error("stale_or_invalid_worker_lease");
    }
    if (!Number.isSafeInteger(expiresAtMs)) throw new Error("stale_or_invalid_worker_lease");
    const row = sqlite.prepare(`SELECT status, worker_id, lease_expires_at_ms, fencing_token
      FROM aee_worker_tasks WHERE id=?`).get(taskId) as Row | undefined;
    if (!row || row.status !== "leased" || row.worker_id !== assignment.workerId
      || Number(row.fencing_token) !== assignment.fencingToken
      || Number(row.lease_expires_at_ms) !== expiresAtMs
      || (!allowExpired && Number(row.lease_expires_at_ms) <= nowMs)) {
      throw new Error("stale_or_invalid_worker_lease");
    }
    return nowMs;
  };

  return {
    registerWorker(definition, status = "registered", now = new Date()) {
      const safeDefinition = snapshotWorkerDefinition(definition);
      const timestamp = validDate(now, "now");
      if (status !== "registered") throw new Error("worker_registration_must_start_registered");
      sqlite.prepare(`INSERT INTO aee_workers(id,team,definition_json,status,created_at_ms,updated_at_ms)
        VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET team=excluded.team, definition_json=excluded.definition_json,
        updated_at_ms=excluded.updated_at_ms
        WHERE aee_workers.status IN ('registered','suspended')`)
        .run(safeDefinition.id, safeDefinition.team, encode(safeDefinition), status, timestamp, timestamp);
    },
    transitionWorkerStatus(workerId, expected, next, now = new Date()) {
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
      const timestamp = validDate(now, "now");
      transaction(() => {
        const current = sqlite.prepare("SELECT status FROM aee_workers WHERE id=?").get(workerId) as Row | undefined;
        if (!current) throw new Error("worker_not_found");
        if (current.status !== expected) throw new Error("worker_status_conflict");
        if (next === "retired") {
          const active = sqlite.prepare("SELECT 1 FROM aee_worker_tasks WHERE worker_id=? AND status='leased' LIMIT 1")
            .get(workerId);
          if (active) throw new Error("worker_has_active_leases");
        }
        const changed = sqlite.prepare("UPDATE aee_workers SET status=?,updated_at_ms=? WHERE id=? AND status=?")
          .run(next, timestamp, workerId, expected);
        if (changed.changes !== 1) throw new Error("worker_status_conflict");
      });
    },
    setWorkerStatus(workerId, status, now = new Date()) {
      if (typeof workerId !== "string" || !workerId.trim()
        || !["registered", "enabled", "suspended", "retired"].includes(status)) {
        throw new Error("invalid_worker_status_request");
      }
      const current = sqlite.prepare("SELECT status FROM aee_workers WHERE id=?").get(workerId) as Row | undefined;
      if (!current) throw new Error("worker_not_found");
      this.transitionWorkerStatus(workerId, String(current.status) as AeeWorkerStatus, status, now);
    },
    enqueue(task, maxAttempts = 3) {
      if (!task || typeof task !== "object" || Array.isArray(task)
        || typeof task.id !== "string" || !task.id.trim()
        || typeof task.type !== "string" || !task.type.trim()) throw new Error("invalid_task");
      const createdAt = validDate(task.createdAt, "task_created_at");
      const deadlineAt = validDate(task.deadlineAt, "task_deadline_at");
      if (!task.id.trim() || !task.type.trim() || deadlineAt <= createdAt) throw new Error("invalid_task");
      if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error("invalid_max_attempts");
      sqlite.prepare(`INSERT INTO aee_worker_tasks
        (id,task_type,team,status,task_json,attempts,max_attempts,available_at_ms,created_at_ms,updated_at_ms)
        VALUES(?,?,NULL,'queued',?,0,?,?,?,?)
        ON CONFLICT(id) DO NOTHING`)
        .run(task.id, task.type, encode(task), maxAttempts, createdAt, createdAt, createdAt);
      const existing = this.getTask(task.id);
      if (!existing) throw new Error("worker_task_enqueue_failed");
      // Replaying a task ID is safe only when the full immutable task and
      // retry budget are identical to the original request.
      if (encode(existing.task) !== encode(task) || existing.maxAttempts !== maxAttempts) {
        throw new Error("worker_task_idempotency_conflict");
      }
      return existing;
    },
    claim(workerId, now = new Date(), leaseMs = 30_000) {
      if (typeof workerId !== "string" || !workerId.trim()) throw new Error("invalid_worker_id");
      const nowMs = validDate(now, "now");
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1
        || !Number.isSafeInteger(nowMs + leaseMs)
        || nowMs + leaseMs > MAX_DATE_MS) throw new Error("invalid_lease_ms");
      return transaction(() => {
        const workerRow = sqlite.prepare("SELECT definition_json,status FROM aee_workers WHERE id=?").get(workerId) as Row | undefined;
        if (!workerRow) throw new Error("worker_not_found");
        const definition = decode<AeeWorkerDefinition>(workerRow.definition_json);
        // Scan queued work in bounded keyset pages. Filtering capabilities/risk
        // happens in application policy, so a fixed first-page LIMIT can starve
        // eligible work forever when older tasks are incompatible with this worker.
        let cursorCreatedAtMs: number | null = null;
        let cursorId: string | null = null;
        while (true) {
          const candidates = (cursorCreatedAtMs === null
            ? sqlite.prepare(`SELECT * FROM aee_worker_tasks
                WHERE status='queued' AND attempts < max_attempts AND available_at_ms <= ?
                ORDER BY created_at_ms ASC, id ASC LIMIT 100`).all(nowMs)
            : sqlite.prepare(`SELECT * FROM aee_worker_tasks
                WHERE status='queued' AND attempts < max_attempts AND available_at_ms <= ?
                  AND (created_at_ms > ? OR (created_at_ms = ? AND id > ?))
                ORDER BY created_at_ms ASC, id ASC LIMIT 100`)
                .all(nowMs, cursorCreatedAtMs, cursorCreatedAtMs, cursorId)) as Row[];
          if (candidates.length === 0) break;
          const lastCandidate = candidates[candidates.length - 1]!;
          cursorCreatedAtMs = Number(lastCandidate.created_at_ms);
          cursorId = String(lastCandidate.id);
          for (const candidate of candidates) {
            const task = decode<AeeWorkerTask>(candidate.task_json);
            task.createdAt = new Date(task.createdAt);
            task.deadlineAt = new Date(task.deadlineAt);
            if (task.deadlineAt.getTime() <= nowMs) {
              sqlite.prepare(`UPDATE aee_worker_tasks SET status='dead_letter',
                last_error='task_deadline_expired',updated_at_ms=?
                WHERE id=? AND status='queued'`).run(nowMs, task.id);
              continue;
            }
            const leaseExpiresAt = new Date(Math.min(nowMs + leaseMs, task.deadlineAt.getTime()));
            const decision = evaluateAeeWorkerAssignment({
              worker: definition,
              status: String(workerRow.status) as AeeWorkerStatus,
              task, now, leaseExpiresAt,
            });
            if (!decision.allowed) continue;
            const sequence = sqlite.prepare(`UPDATE aee_worker_runtime_sequence
              SET fencing_token=fencing_token+1 WHERE id='global' AND fencing_token < 9007199254740991 RETURNING fencing_token`).get() as Row | undefined;
            if (!sequence) throw new Error("worker_runtime_fencing_sequence_exhausted_or_missing");
            const fencingToken = Number(sequence.fencing_token);
            if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new Error("invalid_worker_runtime_fencing_token");
            const changed = sqlite.prepare(`UPDATE aee_worker_tasks SET status='leased', attempts=attempts+1,
              worker_id=?, assigned_at_ms=?, lease_expires_at_ms=?, fencing_token=?, last_error=NULL, updated_at_ms=?
              WHERE id=? AND status='queued'`).run(
                workerId, nowMs, leaseExpiresAt.getTime(), fencingToken, nowMs, task.id,
              );
            if (changed.changes !== 1) continue;
            return { taskId: task.id, workerId, assignedAt: new Date(nowMs), leaseExpiresAt, fencingToken };
          }
          if (candidates.length < 100) break;
        }
        return null;
      });
    },
    claimTask(taskId, workerId, now = new Date(), leaseMs = 30_000) {
      if (typeof taskId !== "string" || !taskId.trim() || typeof workerId !== "string" || !workerId.trim()) {
        throw new Error("invalid_claim_task_request");
      }
      const nowMs = validDate(now, "now");
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1
        || !Number.isSafeInteger(nowMs + leaseMs)
        || nowMs + leaseMs > MAX_DATE_MS) throw new Error("invalid_lease_ms");
      return transaction(() => {
        const workerRow = sqlite.prepare("SELECT definition_json,status FROM aee_workers WHERE id=?").get(workerId) as Row | undefined;
        if (!workerRow) throw new Error("worker_not_found");
        const definition = decode<AeeWorkerDefinition>(workerRow.definition_json);
        const candidate = sqlite.prepare("SELECT * FROM aee_worker_tasks WHERE id=?").get(taskId) as Row | undefined;
        if (!candidate) return null;
        if (candidate.status === "dead_letter" || candidate.status === "completed") return null;
        if (candidate.status === "leased") return null;
        if (Number(candidate.available_at_ms ?? 0) > nowMs) return null;
        const task = decode<AeeWorkerTask>(candidate.task_json);
        task.createdAt = new Date(task.createdAt);
        task.deadlineAt = new Date(task.deadlineAt);
        if (task.deadlineAt.getTime() <= nowMs) {
          sqlite.prepare(`UPDATE aee_worker_tasks SET status='dead_letter',
            last_error='task_deadline_expired',updated_at_ms=?
            WHERE id=? AND status='queued'`).run(nowMs, task.id);
          return null;
        }
        const attempts = Number(candidate.attempts);
        const maxAttempts = Number(candidate.max_attempts);
        if (attempts >= maxAttempts) {
          sqlite.prepare(`UPDATE aee_worker_tasks SET status='dead_letter',
            last_error='max_attempts_exhausted',updated_at_ms=?
            WHERE id=? AND status='queued'`).run(nowMs, task.id);
          return null;
        }
        const leaseExpiresAt = new Date(Math.min(nowMs + leaseMs, task.deadlineAt.getTime()));
        const decision = evaluateAeeWorkerAssignment({
          worker: definition,
          status: String(workerRow.status) as AeeWorkerStatus,
          task, now, leaseExpiresAt,
        });
        if (!decision.allowed) return null;
        const sequence = sqlite.prepare(`UPDATE aee_worker_runtime_sequence
            SET fencing_token=fencing_token+1 WHERE id='global' AND fencing_token < 9007199254740991 RETURNING fencing_token`).get() as Row | undefined;
          if (!sequence) throw new Error("worker_runtime_fencing_sequence_exhausted_or_missing");
          const fencingToken = Number(sequence.fencing_token);
          if (!Number.isSafeInteger(fencingToken) || fencingToken < 1) throw new Error("invalid_worker_runtime_fencing_token");
        const changed = sqlite.prepare(`UPDATE aee_worker_tasks SET status='leased', attempts=attempts+1,
          worker_id=?, assigned_at_ms=?, lease_expires_at_ms=?, fencing_token=?, last_error=NULL, updated_at_ms=?
          WHERE id=? AND status='queued'`).run(
            workerId, nowMs, leaseExpiresAt.getTime(), fencingToken, nowMs, task.id,
          );
        if (changed.changes !== 1) return null;
        return { taskId: task.id, workerId, assignedAt: new Date(nowMs), leaseExpiresAt, fencingToken };
      });
    },
    requeue(taskId, audit, now = new Date()) {
      if (typeof taskId !== "string" || !taskId.trim()) throw new Error("invalid_task_id");
      const safeAudit = normalizeRequeueAudit(audit);
      const nowMs = validDate(now, "now");
      return transaction(() => {
        const row = sqlite.prepare("SELECT status, task_json, attempts, last_error FROM aee_worker_tasks WHERE id=?").get(taskId) as Row | undefined;
        if (!row) return false;
        if (row.status !== "dead_letter") return false;
        const task = decode<AeeWorkerTask>(row.task_json);
        task.deadlineAt = new Date(task.deadlineAt);
        if (task.deadlineAt.getTime() <= nowMs) return false;
        const changed = sqlite.prepare(`UPDATE aee_worker_tasks SET status='queued', attempts=0,
          available_at_ms=?, worker_id=NULL, assigned_at_ms=NULL, lease_expires_at_ms=NULL, fencing_token=NULL,
          updated_at_ms=? WHERE id=? AND status='dead_letter'`).run(nowMs, nowMs, taskId);
        if (changed.changes !== 1) return false;
        sqlite.prepare(`INSERT INTO aee_worker_task_events
          (id,task_id,action,actor_user_id,reason,meta_json,created_at_ms)
          VALUES(?,?,?,?,?,?,?)`).run(
          randomUUID(), taskId, "requeued", safeAudit.actorUserId, safeAudit.reason,
          JSON.stringify({ previousAttempts: Number(row.attempts), previousLastError: row.last_error == null ? null : String(row.last_error) }),
          nowMs,
        );
        return true;
      });
    },
    renewLease(taskId, assignment, now = new Date(), leaseMs = 30_000) {
      const nowMs = validDate(now, "now");
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1
        || !Number.isSafeInteger(nowMs + leaseMs) || nowMs + leaseMs > MAX_DATE_MS) {
        throw new Error("invalid_lease_ms");
      }
      return transaction(() => {
        requireLease(taskId, assignment, now);
        const current = sqlite.prepare("SELECT status,worker_id,lease_expires_at_ms,fencing_token FROM aee_worker_tasks WHERE id=?").get(taskId) as Row | undefined;
        if (!current) throw new Error("stale_or_invalid_worker_lease");
        const taskRow = sqlite.prepare("SELECT task_json FROM aee_worker_tasks WHERE id=?").get(taskId) as Row | undefined;
        if (!taskRow) throw new Error("worker_task_not_found");
        const persistedTask = decode<AeeWorkerTask>(taskRow.task_json);
        const deadlineMs = validDate(new Date(persistedTask.deadlineAt), "task_deadline_at");
        const nextExpiry = Math.min(nowMs + leaseMs, deadlineMs);
        if (nextExpiry <= nowMs) throw new Error("worker_lease_expired");
        const changed = sqlite.prepare("UPDATE aee_worker_tasks SET lease_expires_at_ms=?,updated_at_ms=? WHERE id=? AND status='leased' AND worker_id=? AND fencing_token=?")
          .run(nextExpiry, nowMs, taskId, assignment.workerId, assignment.fencingToken);
        if (changed.changes !== 1) throw new Error("stale_or_invalid_worker_lease");
        return { ...assignment, leaseExpiresAt: new Date(nextExpiry) };
      });
    },
    complete(taskId, assignment, result, now = new Date()) {
      const safeResult = validateWorkerResult(result);
      transaction(() => {
        const nowMs = requireLease(taskId, assignment, now);
        const changed = sqlite.prepare(`UPDATE aee_worker_tasks SET status='completed', result_json=?,
          worker_id=NULL, assigned_at_ms=NULL, lease_expires_at_ms=NULL, fencing_token=NULL, updated_at_ms=?
          WHERE id=? AND status='leased' AND worker_id=? AND fencing_token=?`)
           .run(encode(safeResult), nowMs, taskId, assignment.workerId, assignment.fencingToken);
        if (changed.changes !== 1) throw new Error("stale_or_invalid_worker_lease");
      });
    },
    fail(taskId, assignment, error, now = new Date()) {
      if (typeof error !== "string") throw new Error("invalid_worker_error");
      transaction(() => {
        const nowMs = requireLease(taskId, assignment, now);
        const nowIso = new Date(nowMs).toISOString();
        // A retry is deferred by a bounded linear backoff; a terminal failure
        // is immediately visible as dead_letter. Reaped leases do not back off
        // because they represent worker loss, not a handler-reported failure.
        const changed = sqlite.prepare(`UPDATE aee_worker_tasks SET
          status=CASE WHEN attempts >= max_attempts
            OR json_extract(task_json,'$.deadlineAt') <= ? THEN 'dead_letter' ELSE 'queued' END,
          available_at_ms=CASE WHEN attempts >= max_attempts
            OR json_extract(task_json,'$.deadlineAt') <= ? THEN ?
            ELSE ? + MIN(?, 1000 * attempts) END,
          last_error=?, worker_id=NULL, assigned_at_ms=NULL, lease_expires_at_ms=NULL,
          fencing_token=NULL, updated_at_ms=? WHERE id=? AND status='leased'
          AND worker_id=? AND fencing_token=?`)
          .run(nowIso, nowIso, nowMs, nowMs, 300_000, sanitizeAeeWorkerErrorText(error), nowMs, taskId, assignment.workerId, assignment.fencingToken);
        if (changed.changes !== 1) throw new Error("stale_or_invalid_worker_lease");
      });
    },
    reapExpired(now = new Date()) {
      const nowMs = validDate(now, "now");
      const nowIso = new Date(nowMs).toISOString();
      return transaction(() => {
        const leases = sqlite.prepare(`UPDATE aee_worker_tasks SET
          status=CASE WHEN attempts >= max_attempts
            OR json_extract(task_json,'$.deadlineAt') <= ? THEN 'dead_letter' ELSE 'queued' END,
          last_error=CASE WHEN json_extract(task_json,'$.deadlineAt') <= ?
            THEN 'task_deadline_expired' ELSE 'lease_expired' END,
          available_at_ms=?,
          worker_id=NULL, assigned_at_ms=NULL, lease_expires_at_ms=NULL,
          fencing_token=NULL, updated_at_ms=?
          WHERE status='leased' AND lease_expires_at_ms <= ?`).run(
            nowIso, nowIso, nowMs, nowMs, nowMs,
          );
        const queued = sqlite.prepare(`UPDATE aee_worker_tasks SET
          status='dead_letter',last_error='task_deadline_expired',updated_at_ms=?
          WHERE status='queued' AND json_extract(task_json,'$.deadlineAt') <= ?`)
          .run(nowMs, nowIso);
        return leases.changes + queued.changes;
      });
    },
    getTask(taskId) {
      const row = sqlite.prepare("SELECT * FROM aee_worker_tasks WHERE id=?").get(taskId) as Row | undefined;
      return row ? mapTask(row) : null;
    },
    getWorker(workerId) {
      if (typeof workerId !== "string" || !workerId.trim()) return null;
      const row = sqlite.prepare("SELECT * FROM aee_workers WHERE id=?").get(workerId) as Row | undefined;
      return row ? mapWorker(row) : null;
    },
    listWorkers(limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
      const rows = sqlite.prepare("SELECT * FROM aee_workers ORDER BY id LIMIT ?").all(limit) as Row[];
      return rows.map(mapWorker);
    },
    listTasks(status, limit = 100) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
      const rows = status === undefined
        ? sqlite.prepare("SELECT * FROM aee_worker_tasks ORDER BY created_at_ms,id LIMIT ?").all(limit) as Row[]
        : sqlite.prepare("SELECT * FROM aee_worker_tasks WHERE status=? ORDER BY created_at_ms,id LIMIT ?").all(status, limit) as Row[];
      return rows.map(mapTask);
    },
  };
}
