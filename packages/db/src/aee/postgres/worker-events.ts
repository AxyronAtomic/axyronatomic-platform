import type { Pool, PoolClient } from "pg";
import type { AeeWorkerAssignment } from "@axyron/aee-contracts";

export interface AeeWorkerCompletionEvent {
  id: string;
  team: string;
  topic: string;
  payload: Readonly<Record<string, unknown>>;
  maxAttempts?: number;
}

export interface PostgresAeeWorkerCompletionInput {
  taskId: string;
  assignment: AeeWorkerAssignment;
  result: Readonly<Record<string, unknown>>;
  event: AeeWorkerCompletionEvent;
  now?: Date;
}

type Queryable = Pick<PoolClient, "query">;

function safeJson(value: unknown, errorCode: string): string {
  const seen = new Set<object>();
  let nodes = 0;
  const normalize = (entry: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > 10_000 || depth > 16) throw new Error(errorCode);
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw new Error(errorCode);
      return Object.is(entry, -0) ? 0 : entry;
    }
    if (typeof entry !== "object" || seen.has(entry)) throw new Error(errorCode);
    seen.add(entry);
    try {
      if (Array.isArray(entry)) {
        if (Object.getPrototypeOf(entry) !== Array.prototype || Object.getOwnPropertySymbols(entry).length) {
          throw new Error(errorCode);
        }
        const descriptors = Object.getOwnPropertyDescriptors(entry);
        const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
        if (!Number.isSafeInteger(length) || length < 0 || length > 10_000
          || Object.keys(descriptors).length !== length + 1) throw new Error(errorCode);
        const result: unknown[] = [];
        for (let index = 0; index < length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error(errorCode);
          result.push(normalize(descriptor.value, depth + 1));
        }
        return result;
      }
      const prototype = Object.getPrototypeOf(entry);
      if (prototype !== Object.prototype && prototype !== null) throw new Error(errorCode);
      if (Object.getOwnPropertySymbols(entry).length) throw new Error(errorCode);
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(Object.getOwnPropertyDescriptors(entry)).sort()) {
        if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error(errorCode);
        const descriptor = Object.getOwnPropertyDescriptor(entry, key);
        if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error(errorCode);
        Object.defineProperty(result, key, {
          value: normalize(descriptor.value, depth + 1),
          enumerable: true, configurable: true, writable: true,
        });
      }
      return result;
    } finally {
      seen.delete(entry);
    }
  };
  try {
    const encoded = JSON.stringify(normalize(value, 0));
    if (encoded === undefined || new TextEncoder().encode(encoded).byteLength > 256 * 1024) {
      throw new Error(errorCode);
    }
    return encoded;
  } catch (error) {
    if (error instanceof Error && error.message === errorCode) throw error;
    throw new Error(errorCode);
  }
}

/**
 * Performs the task CAS and outbox insert on a caller-owned PostgreSQL
 * transaction. Callers may include durable governance consumption in that
 * same transaction before invoking this function.
 */
interface PreparedWorkerCompletion {
  nowMs: number;
  taskId: string;
  assignment: AeeWorkerAssignment;
  event: AeeWorkerCompletionEvent;
  maxAttempts: number;
  resultJson: string;
  payloadJson: string;
}

function prepareWorkerCompletionInput(input: PostgresAeeWorkerCompletionInput): PreparedWorkerCompletion {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const { taskId, assignment, event } = input;
  const leaseExpiresAtMs = assignment?.leaseExpiresAt instanceof Date
    ? assignment.leaseExpiresAt.getTime() : Number.NaN;
  if (!Number.isSafeInteger(nowMs)
    || typeof taskId !== "string" || !taskId.trim()
    || !assignment || typeof assignment !== "object"
    || typeof assignment.taskId !== "string" || assignment.taskId !== taskId
    || typeof assignment.workerId !== "string" || !assignment.workerId.trim()
    || !Number.isSafeInteger(assignment.fencingToken) || assignment.fencingToken < 1
    || !Number.isSafeInteger(leaseExpiresAtMs)
    || typeof event !== "object" || !event
    || typeof event.id !== "string" || !event.id.trim() || event.id.length > 200
    || typeof event.team !== "string" || !event.team.trim() || event.team.length > 120
    || typeof event.topic !== "string" || !event.topic.trim() || event.topic.length > 200) {
    throw new Error("invalid_worker_completion_event");
  }
  const maxAttempts = event.maxAttempts ?? 8;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 1000) {
    throw new Error("invalid_outbox_max_attempts");
  }
  return {
    nowMs, taskId, assignment, event, maxAttempts,
    resultJson: safeJson(input.result, "invalid_worker_completion_payload"),
    payloadJson: safeJson(event.payload, "invalid_worker_completion_payload"),
  };
}

async function completePreparedWorkerTaskAndPublish(
  client: Queryable,
  prepared: PreparedWorkerCompletion,
): Promise<void> {
  const { nowMs, taskId, assignment, event, maxAttempts, resultJson, payloadJson } = prepared;
  const locked = await client.query(
    "SELECT status,worker_id,lease_expires_at_ms,fencing_token FROM aee_worker_tasks WHERE id=$1 FOR UPDATE",
    [taskId],
  );
  const row = locked.rows[0] as Record<string, unknown> | undefined;
  if (!row || row.status !== "leased" || row.worker_id !== assignment.workerId
    || Number(row.fencing_token) !== assignment.fencingToken
    || Number(row.lease_expires_at_ms) !== assignment.leaseExpiresAt.getTime()
    || Number(row.lease_expires_at_ms) <= nowMs) {
    throw new Error("stale_or_invalid_worker_lease");
  }

  const changed = await client.query(
    `UPDATE aee_worker_tasks SET status='completed',result_json=$1::jsonb,
      worker_id=NULL,assigned_at_ms=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$2
      WHERE id=$3 AND status='leased' AND worker_id=$4 AND fencing_token=$5`,
    [resultJson, nowMs, taskId, assignment.workerId, assignment.fencingToken],
  );
  if (changed.rowCount !== 1) throw new Error("stale_or_invalid_worker_lease");

  await client.query(
    `INSERT INTO aee_worker_outbox
      (id,team,topic,payload_json,status,attempts,max_attempts,available_at_ms,created_at_ms,updated_at_ms)
      VALUES($1,$2,$3,$4::jsonb,'pending',0,$5,$6,$6,$6)`,
    [event.id, event.team, event.topic, payloadJson, maxAttempts, nowMs],
  );
}

/**
 * Performs the task CAS and outbox insert on a caller-owned PostgreSQL
 * transaction. Callers may include durable governance consumption in that
 * same transaction before invoking this function.
 */
export async function completePostgresAeeWorkerTaskAndPublishInTransaction(
  client: Queryable,
  input: PostgresAeeWorkerCompletionInput,
): Promise<void> {
  await completePreparedWorkerTaskAndPublish(client, prepareWorkerCompletionInput(input));
}

/**
 * Commits a worker task completion and its outbox event on the same PostgreSQL
 * connection and transaction. Delivery is intentionally left to the outbox
 * dispatcher, after this transaction commits.
 */
export function createPostgresAeeWorkerEventCoordinator(pool: Pool) {
  return {
    async completeAndPublish(input: PostgresAeeWorkerCompletionInput): Promise<void> {
      // Validate and serialize before acquiring a connection so malformed
      // inputs never open a transaction.
      const prepared = prepareWorkerCompletionInput(input);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await completePreparedWorkerTaskAndPublish(client, prepared);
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
