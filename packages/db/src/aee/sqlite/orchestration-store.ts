import type Database from "better-sqlite3";
import type {
  AeeObjectiveDecisionRecord,
  AeeObjectiveEventRecord,
  AeeObjectivePatch,
  AeeObjectiveRecord,
  AeeOrchestrationStore,
  AeePlanTaskPatch,
  AeePlanTaskRecord,
} from "@axyron/aee-contracts";

type Row = Record<string, unknown>;

function assertLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
}

function toMs(date: Date | null | undefined): number | null {
  if (date === null || date === undefined) return null;
  let n = Number.NaN;
  try { n = Date.prototype.getTime.call(date); } catch { /* */ }
  if (!Number.isSafeInteger(n)) throw new Error("invalid_timestamp");
  return n;
}

function fromMs(value: unknown): Date {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error("invalid_persisted_timestamp");
  return new Date(n);
}

function fromNullableMs(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return fromMs(value);
}

function encode(value: unknown): string {
  const json = JSON.stringify(value, (_k, v) => v instanceof Date ? v.toISOString() : v);
  if (json === undefined) throw new Error("invalid_json_value");
  return json;
}

function decode<T>(value: unknown): T {
  if (typeof value !== "string") throw new Error("invalid_persisted_json");
  return JSON.parse(value) as T;
}

function objectiveRow(row: Row): AeeObjectiveRecord {
  return {
    id: String(row.id),
    correlationId: String(row.correlation_id),
    idempotencyKey: String(row.idempotency_key),
    actorId: String(row.actor_id),
    title: String(row.title),
    description: String(row.description),
    kind: String(row.kind),
    priority: Number(row.priority),
    status: String(row.status) as AeeObjectiveRecord["status"],
    maxCycles: Number(row.max_cycles),
    cyclesExecuted: Number(row.cycles_executed),
    deadlineAt: fromNullableMs(row.deadline_at_ms),
    metadata: decode<Record<string, unknown>>(row.metadata_json),
    version: Number(row.version),
    createdAt: fromMs(row.created_at_ms),
    updatedAt: fromMs(row.updated_at_ms),
  };
}

function taskRow(row: Row): AeePlanTaskRecord {
  return {
    id: String(row.id),
    objectiveId: String(row.objective_id),
    key: String(row.task_key),
    type: String(row.type),
    title: String(row.title),
    status: String(row.status) as AeePlanTaskRecord["status"],
    requiredCapabilities: decode(row.required_capabilities_json),
    risk: String(row.risk) as AeePlanTaskRecord["risk"],
    priority: Number(row.priority),
    dependsOn: decode(row.depends_on_json),
    payload: decode(row.payload_json),
    verification: decode(row.verification_json),
    preferredWorkerId: row.preferred_worker_id === null ? null : String(row.preferred_worker_id),
    attempts: Number(row.attempts),
    workerId: row.worker_id === null ? null : String(row.worker_id),
    result: row.result_json === null ? null : decode(row.result_json),
    resultHash: row.result_hash === null ? null : String(row.result_hash),
    error: row.error === null ? null : String(row.error),
    queueTaskId: row.queue_task_id === null ? null : String(row.queue_task_id),
    version: Number(row.version),
    createdAt: fromMs(row.created_at_ms),
    updatedAt: fromMs(row.updated_at_ms),
  };
}

function eventRow(row: Row): AeeObjectiveEventRecord {
  return {
    id: String(row.id),
    objectiveId: String(row.objective_id),
    taskId: row.task_id === null ? null : String(row.task_id),
    kind: String(row.kind),
    severity: String(row.severity) as AeeObjectiveEventRecord["severity"],
    actor: String(row.actor),
    payload: decode(row.payload_json),
    createdAt: fromMs(row.created_at_ms),
  };
}

function decisionRow(row: Row): AeeObjectiveDecisionRecord {
  return {
    id: String(row.id),
    objectiveId: String(row.objective_id),
    taskId: row.task_id === null ? null : String(row.task_id),
    kind: String(row.kind),
    actor: String(row.actor),
    reason: String(row.reason),
    payload: decode(row.payload_json),
    createdAt: fromMs(row.created_at_ms),
  };
}

export function createSqliteAeeOrchestrationStore(sqlite: Database.Database): AeeOrchestrationStore {
  if (!sqlite.open) throw new Error("sqlite_database_closed");
  const tx = <T>(work: () => T): T => sqlite.inTransaction ? work() : sqlite.transaction(work).immediate();

  return {
    createObjectiveBundle(input) {
      tx(() => {
        sqlite.prepare(`INSERT INTO aee_objectives
          (id,correlation_id,idempotency_key,actor_id,title,description,kind,priority,status,max_cycles,cycles_executed,deadline_at_ms,metadata_json,version,created_at_ms,updated_at_ms)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            input.objective.id,
            input.objective.correlationId,
            input.objective.idempotencyKey,
            input.objective.actorId,
            input.objective.title,
            input.objective.description,
            input.objective.kind,
            input.objective.priority,
            input.objective.status,
            input.objective.maxCycles,
            input.objective.cyclesExecuted,
            toMs(input.objective.deadlineAt),
            encode(input.objective.metadata),
            input.objective.version,
            toMs(input.objective.createdAt),
            toMs(input.objective.updatedAt),
          );
        const insertTask = sqlite.prepare(`INSERT INTO aee_objective_tasks
          (id,objective_id,task_key,type,title,status,required_capabilities_json,risk,priority,depends_on_json,payload_json,verification_json,preferred_worker_id,attempts,worker_id,result_json,result_hash,error,queue_task_id,version,created_at_ms,updated_at_ms)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
        for (const task of input.tasks) {
          insertTask.run(
            task.id, task.objectiveId, task.key, task.type, task.title, task.status,
            encode(task.requiredCapabilities), task.risk, task.priority, encode(task.dependsOn),
            encode(task.payload), encode(task.verification), task.preferredWorkerId,
            task.attempts, task.workerId, task.result === null ? null : encode(task.result),
            task.resultHash, task.error, task.queueTaskId, task.version,
            toMs(task.createdAt), toMs(task.updatedAt),
          );
        }
        const insertEvent = sqlite.prepare(`INSERT INTO aee_objective_events
          (id,objective_id,task_id,kind,severity,actor,payload_json,created_at_ms)
          VALUES (?,?,?,?,?,?,?,?)`);
        for (const event of input.events) {
          insertEvent.run(
            event.id, event.objectiveId, event.taskId, event.kind, event.severity,
            event.actor, encode(event.payload), toMs(event.createdAt),
          );
        }
        const insertDecision = sqlite.prepare(`INSERT INTO aee_objective_decisions
          (id,objective_id,task_id,kind,actor,reason,payload_json,created_at_ms)
          VALUES (?,?,?,?,?,?,?,?)`);
        for (const decision of input.decisions) {
          insertDecision.run(
            decision.id, decision.objectiveId, decision.taskId, decision.kind,
            decision.actor, decision.reason, encode(decision.payload), toMs(decision.createdAt),
          );
        }
      });
    },

    findObjectiveByIdempotency(actorId, idempotencyKey) {
      const row = sqlite.prepare(`SELECT * FROM aee_objectives WHERE actor_id=? AND idempotency_key=?`)
        .get(actorId, idempotencyKey) as Row | undefined;
      return row ? objectiveRow(row) : null;
    },

    getObjective(id) {
      const row = sqlite.prepare("SELECT * FROM aee_objectives WHERE id=?").get(id) as Row | undefined;
      return row ? objectiveRow(row) : null;
    },

    listObjectives(limit = 100) {
      assertLimit(limit);
      const rows = sqlite.prepare("SELECT * FROM aee_objectives ORDER BY updated_at_ms DESC, id DESC LIMIT ?")
        .all(limit) as Row[];
      return rows.map(objectiveRow);
    },

    updateObjective(id, expectedVersion, patch) {
      const sets: string[] = [];
      const values: unknown[] = [];
      const assign = (column: string, value: unknown) => { sets.push(`${column}=?`); values.push(value); };
      if (patch.status !== undefined) assign("status", patch.status);
      if (patch.priority !== undefined) assign("priority", patch.priority);
      if (patch.cyclesExecuted !== undefined) assign("cycles_executed", patch.cyclesExecuted);
      if (patch.deadlineAt !== undefined) assign("deadline_at_ms", toMs(patch.deadlineAt));
      if (patch.metadata !== undefined) assign("metadata_json", encode(patch.metadata));
      assign("updated_at_ms", toMs(patch.updatedAt ?? new Date()));
      values.push(expectedVersion + 1, id, expectedVersion);
      const result = sqlite.prepare(`UPDATE aee_objectives SET ${sets.join(", ")}, version=? WHERE id=? AND version=?`)
        .run(...values);
      return result.changes === 1;
    },

    getTask(id) {
      const row = sqlite.prepare("SELECT * FROM aee_objective_tasks WHERE id=?").get(id) as Row | undefined;
      return row ? taskRow(row) : null;
    },

    listTasks(objectiveId, limit = 500) {
      assertLimit(limit);
      const rows = sqlite.prepare(`SELECT * FROM aee_objective_tasks WHERE objective_id=?
        ORDER BY created_at_ms ASC, id ASC LIMIT ?`).all(objectiveId, limit) as Row[];
      return rows.map(taskRow);
    },

    updateTask(id, expectedVersion, patch) {
      const sets: string[] = [];
      const values: unknown[] = [];
      const assign = (column: string, value: unknown) => { sets.push(`${column}=?`); values.push(value); };
      if (patch.status !== undefined) assign("status", patch.status);
      if (patch.attempts !== undefined) assign("attempts", patch.attempts);
      if (patch.workerId !== undefined) assign("worker_id", patch.workerId);
      if (patch.result !== undefined) assign("result_json", patch.result === null ? null : encode(patch.result));
      if (patch.resultHash !== undefined) assign("result_hash", patch.resultHash);
      if (patch.error !== undefined) assign("error", patch.error);
      if (patch.queueTaskId !== undefined) assign("queue_task_id", patch.queueTaskId);
      assign("updated_at_ms", toMs(patch.updatedAt ?? new Date()));
      values.push(expectedVersion + 1, id, expectedVersion);
      const result = sqlite.prepare(`UPDATE aee_objective_tasks SET ${sets.join(", ")}, version=? WHERE id=? AND version=?`)
        .run(...values);
      return result.changes === 1;
    },

    appendJournal(event, decision) {
      tx(() => {
        sqlite.prepare(`INSERT INTO aee_objective_events (id,objective_id,task_id,kind,severity,actor,payload_json,created_at_ms)
          VALUES (?,?,?,?,?,?,?,?)`).run(event.id, event.objectiveId, event.taskId, event.kind, event.severity,
            event.actor, encode(event.payload), toMs(event.createdAt));
        sqlite.prepare(`INSERT INTO aee_objective_decisions (id,objective_id,task_id,kind,actor,reason,payload_json,created_at_ms)
          VALUES (?,?,?,?,?,?,?,?)`).run(decision.id, decision.objectiveId, decision.taskId, decision.kind,
            decision.actor, decision.reason, encode(decision.payload), toMs(decision.createdAt));
      });
    },
    appendEvent(event) {
      sqlite.prepare(`INSERT INTO aee_objective_events
        (id,objective_id,task_id,kind,severity,actor,payload_json,created_at_ms)
        VALUES (?,?,?,?,?,?,?,?)`).run(
          event.id, event.objectiveId, event.taskId, event.kind, event.severity,
          event.actor, encode(event.payload), toMs(event.createdAt),
        );
    },

    appendDecision(decision) {
      sqlite.prepare(`INSERT INTO aee_objective_decisions
        (id,objective_id,task_id,kind,actor,reason,payload_json,created_at_ms)
        VALUES (?,?,?,?,?,?,?,?)`).run(
          decision.id, decision.objectiveId, decision.taskId, decision.kind,
          decision.actor, decision.reason, encode(decision.payload), toMs(decision.createdAt),
        );
    },

    listEvents(objectiveId, limit = 200) {
      assertLimit(limit);
      const rows = sqlite.prepare(`SELECT * FROM aee_objective_events WHERE objective_id=?
        ORDER BY created_at_ms DESC, id DESC LIMIT ?`).all(objectiveId, limit) as Row[];
      return rows.map(eventRow);
    },

    listDecisions(objectiveId, limit = 200) {
      assertLimit(limit);
      const rows = sqlite.prepare(`SELECT * FROM aee_objective_decisions WHERE objective_id=?
        ORDER BY created_at_ms DESC, id DESC LIMIT ?`).all(objectiveId, limit) as Row[];
      return rows.map(decisionRow);
    },
  };
}
