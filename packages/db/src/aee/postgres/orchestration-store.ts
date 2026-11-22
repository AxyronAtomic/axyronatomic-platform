import type { Pool, PoolClient } from "pg";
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
  const n = Date.prototype.getTime.call(date);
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
  if (typeof value === "string") return JSON.parse(value) as T;
  if (value && typeof value === "object") return value as T;
  throw new Error("invalid_persisted_json");
}

function objectiveRow(row: Row): AeeObjectiveRecord {
  return {
    id: String(row.id), correlationId: String(row.correlation_id),
    idempotencyKey: String(row.idempotency_key), actorId: String(row.actor_id),
    title: String(row.title), description: String(row.description),
    kind: String(row.kind), priority: Number(row.priority),
    status: String(row.status) as AeeObjectiveRecord["status"],
    maxCycles: Number(row.max_cycles), cyclesExecuted: Number(row.cycles_executed),
    deadlineAt: fromNullableMs(row.deadline_at_ms),
    metadata: decode(row.metadata_json), version: Number(row.version),
    createdAt: fromMs(row.created_at_ms), updatedAt: fromMs(row.updated_at_ms),
  };
}
function taskRow(row: Row): AeePlanTaskRecord {
  return {
    id: String(row.id), objectiveId: String(row.objective_id), key: String(row.task_key),
    type: String(row.type), title: String(row.title),
    status: String(row.status) as AeePlanTaskRecord["status"],
    requiredCapabilities: decode(row.required_capabilities_json),
    risk: String(row.risk) as AeePlanTaskRecord["risk"],
    priority: Number(row.priority), dependsOn: decode(row.depends_on_json),
    payload: decode(row.payload_json), verification: decode(row.verification_json),
    preferredWorkerId: row.preferred_worker_id == null ? null : String(row.preferred_worker_id),
    attempts: Number(row.attempts), workerId: row.worker_id == null ? null : String(row.worker_id),
    result: row.result_json == null ? null : decode(row.result_json),
    resultHash: row.result_hash == null ? null : String(row.result_hash),
    error: row.error == null ? null : String(row.error),
    queueTaskId: row.queue_task_id == null ? null : String(row.queue_task_id),
    version: Number(row.version),
    createdAt: fromMs(row.created_at_ms), updatedAt: fromMs(row.updated_at_ms),
  };
}
function eventRow(row: Row): AeeObjectiveEventRecord {
  return {
    id: String(row.id), objectiveId: String(row.objective_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    kind: String(row.kind),
    severity: String(row.severity) as AeeObjectiveEventRecord["severity"],
    actor: String(row.actor), payload: decode(row.payload_json),
    createdAt: fromMs(row.created_at_ms),
  };
}
function decisionRow(row: Row): AeeObjectiveDecisionRecord {
  return {
    id: String(row.id), objectiveId: String(row.objective_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    kind: String(row.kind), actor: String(row.actor),
    reason: String(row.reason), payload: decode(row.payload_json),
    createdAt: fromMs(row.created_at_ms),
  };
}

type PgQueryable = Pick<Pool, "query"> | Pick<PoolClient, "query">;

async function createObjectiveBundleOn(db: PgQueryable, input: {
  objective: AeeObjectiveRecord;
  tasks: readonly AeePlanTaskRecord[];
  events: readonly AeeObjectiveEventRecord[];
  decisions: readonly AeeObjectiveDecisionRecord[];
}): Promise<void> {
  await db.query(`INSERT INTO aee_objectives
    (id,correlation_id,idempotency_key,actor_id,title,description,kind,priority,status,max_cycles,cycles_executed,deadline_at_ms,metadata_json,version,created_at_ms,updated_at_ms)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)`, [
      input.objective.id, input.objective.correlationId, input.objective.idempotencyKey,
      input.objective.actorId, input.objective.title, input.objective.description,
      input.objective.kind, input.objective.priority, input.objective.status,
      input.objective.maxCycles, input.objective.cyclesExecuted, toMs(input.objective.deadlineAt),
      encode(input.objective.metadata), input.objective.version,
      toMs(input.objective.createdAt), toMs(input.objective.updatedAt),
    ]);
  for (const task of input.tasks) {
    await db.query(`INSERT INTO aee_objective_tasks
      (id,objective_id,task_key,type,title,status,required_capabilities_json,risk,priority,depends_on_json,payload_json,verification_json,preferred_worker_id,attempts,worker_id,result_json,result_hash,error,queue_task_id,version,created_at_ms,updated_at_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22)`, [
        task.id, task.objectiveId, task.key, task.type, task.title, task.status,
        encode(task.requiredCapabilities), task.risk, task.priority, encode(task.dependsOn),
        encode(task.payload), encode(task.verification), task.preferredWorkerId,
        task.attempts, task.workerId, task.result === null ? null : encode(task.result),
        task.resultHash, task.error, task.queueTaskId, task.version,
        toMs(task.createdAt), toMs(task.updatedAt),
      ]);
  }
  for (const event of input.events) {
    await db.query(`INSERT INTO aee_objective_events
      (id,objective_id,task_id,kind,severity,actor,payload_json,created_at_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [
        event.id, event.objectiveId, event.taskId, event.kind, event.severity,
        event.actor, encode(event.payload), toMs(event.createdAt),
      ]);
  }
  for (const decision of input.decisions) {
    await db.query(`INSERT INTO aee_objective_decisions
      (id,objective_id,task_id,kind,actor,reason,payload_json,created_at_ms)
      VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [
        decision.id, decision.objectiveId, decision.taskId, decision.kind,
        decision.actor, decision.reason, encode(decision.payload), toMs(decision.createdAt),
      ]);
  }
}

export function createPostgresAeeOrchestrationOps(db: PgQueryable): AeeOrchestrationStore {
  return {
    async createObjectiveBundle(input) {
      await createObjectiveBundleOn(db, input);
    },
    async findObjectiveByIdempotency(actorId, idempotencyKey) {
      const r = await db.query("SELECT * FROM aee_objectives WHERE actor_id=$1 AND idempotency_key=$2", [actorId, idempotencyKey]);
      return r.rows[0] ? objectiveRow(r.rows[0] as Row) : null;
    },
    async getObjective(id) {
      const r = await db.query("SELECT * FROM aee_objectives WHERE id=$1", [id]);
      return r.rows[0] ? objectiveRow(r.rows[0] as Row) : null;
    },
    async listObjectives(limit = 100) {
      assertLimit(limit);
      const r = await db.query("SELECT * FROM aee_objectives ORDER BY updated_at_ms DESC, id DESC LIMIT $1", [limit]);
      return (r.rows as Row[]).map(objectiveRow);
    },
    async updateObjective(id, expectedVersion, patch) {
      const sets: string[] = []; const values: unknown[] = []; let i = 1;
      const add = (sql: string, value: unknown) => { sets.push(sql.replace("$n", `$${i++}`)); values.push(value); };
      if (patch.status !== undefined) add("status=$n", patch.status);
      if (patch.priority !== undefined) add("priority=$n", patch.priority);
      if (patch.cyclesExecuted !== undefined) add("cycles_executed=$n", patch.cyclesExecuted);
      if (patch.deadlineAt !== undefined) add("deadline_at_ms=$n", toMs(patch.deadlineAt));
      if (patch.metadata !== undefined) add("metadata_json=$n::jsonb", encode(patch.metadata));
      add("updated_at_ms=$n", toMs(patch.updatedAt ?? new Date()));
      values.push(expectedVersion + 1, id, expectedVersion);
      const r = await db.query(`UPDATE aee_objectives SET ${sets.join(", ")}, version=$${i++} WHERE id=$${i++} AND version=$${i}`, values);
      return r.rowCount === 1;
    },
    async getTask(id) {
      const r = await db.query("SELECT * FROM aee_objective_tasks WHERE id=$1", [id]);
      return r.rows[0] ? taskRow(r.rows[0] as Row) : null;
    },
    async listTasks(objectiveId, limit = 500) {
      assertLimit(limit);
      const r = await db.query("SELECT * FROM aee_objective_tasks WHERE objective_id=$1 ORDER BY created_at_ms ASC, id ASC LIMIT $2", [objectiveId, limit]);
      return (r.rows as Row[]).map(taskRow);
    },
    async updateTask(id, expectedVersion, patch) {
      const sets: string[] = []; const values: unknown[] = []; let i = 1;
      const add = (sql: string, value: unknown) => { sets.push(sql.replace("$n", `$${i++}`)); values.push(value); };
      if (patch.status !== undefined) add("status=$n", patch.status);
      if (patch.attempts !== undefined) add("attempts=$n", patch.attempts);
      if (patch.workerId !== undefined) add("worker_id=$n", patch.workerId);
      if (patch.result !== undefined) add("result_json=$n::jsonb", patch.result === null ? null : encode(patch.result));
      if (patch.resultHash !== undefined) add("result_hash=$n", patch.resultHash);
      if (patch.error !== undefined) add("error=$n", patch.error);
      if (patch.queueTaskId !== undefined) add("queue_task_id=$n", patch.queueTaskId);
      add("updated_at_ms=$n", toMs(patch.updatedAt ?? new Date()));
      values.push(expectedVersion + 1, id, expectedVersion);
      const r = await db.query(`UPDATE aee_objective_tasks SET ${sets.join(", ")}, version=$${i++} WHERE id=$${i++} AND version=$${i}`, values);
      return r.rowCount === 1;
    },
    async appendJournal(event, decision) {
      // A single PostgreSQL statement makes the event + decision all-or-nothing,
      // even when the caller supplies a Pool rather than a pinned PoolClient.
      await db.query(`WITH inserted_event AS (
        INSERT INTO aee_objective_events (id,objective_id,task_id,kind,severity,actor,payload_json,created_at_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING id
      )
      INSERT INTO aee_objective_decisions (id,objective_id,task_id,kind,actor,reason,payload_json,created_at_ms)
      SELECT $9,$10,$11,$12,$13,$14,$15::jsonb,$16 FROM inserted_event`, [
        event.id, event.objectiveId, event.taskId, event.kind, event.severity, event.actor,
        encode(event.payload), toMs(event.createdAt), decision.id, decision.objectiveId,
        decision.taskId, decision.kind, decision.actor, decision.reason,
        encode(decision.payload), toMs(decision.createdAt),
      ]);
    },
    async appendEvent(event) {
      await db.query(`INSERT INTO aee_objective_events (id,objective_id,task_id,kind,severity,actor,payload_json,created_at_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [
          event.id, event.objectiveId, event.taskId, event.kind, event.severity,
          event.actor, encode(event.payload), toMs(event.createdAt),
        ]);
    },
    async appendDecision(decision) {
      await db.query(`INSERT INTO aee_objective_decisions (id,objective_id,task_id,kind,actor,reason,payload_json,created_at_ms)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [
          decision.id, decision.objectiveId, decision.taskId, decision.kind,
          decision.actor, decision.reason, encode(decision.payload), toMs(decision.createdAt),
        ]);
    },
    async listEvents(objectiveId, limit = 200) {
      assertLimit(limit);
      const r = await db.query("SELECT * FROM aee_objective_events WHERE objective_id=$1 ORDER BY created_at_ms DESC, id DESC LIMIT $2", [objectiveId, limit]);
      return (r.rows as Row[]).map(eventRow);
    },
    async listDecisions(objectiveId, limit = 200) {
      assertLimit(limit);
      const r = await db.query("SELECT * FROM aee_objective_decisions WHERE objective_id=$1 ORDER BY created_at_ms DESC, id DESC LIMIT $2", [objectiveId, limit]);
      return (r.rows as Row[]).map(decisionRow);
    },
  };
}

export function createPostgresAeeOrchestrationStore(pool: Pool): AeeOrchestrationStore {
  const ops = createPostgresAeeOrchestrationOps(pool);
  return {
    ...ops,
    async createObjectiveBundle(input) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await createObjectiveBundleOn(client, input);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
