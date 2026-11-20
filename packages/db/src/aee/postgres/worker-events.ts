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

/**
 * Performs the task CAS and outbox insert on a caller-owned PostgreSQL
 * transaction. Callers may include durable governance consumption in that
 * same transaction before invoking this function.
 */
export async function completePostgresAeeWorkerTaskAndPublishInTransaction(
  client: Queryable,
  input: PostgresAeeWorkerCompletionInput,
): Promise<void> {
  const now = input.now ?? new Date();
  const nowMs = now.getTime();
  const { taskId, assignment, event } = input;
  if (!Number.isSafeInteger(nowMs) || !taskId.trim()
    || assignment.taskId !== taskId || !assignment.workerId.trim()
    || !Number.isSafeInteger(assignment.fencingToken) || assignment.fencingToken < 1
    || !event.id.trim() || !event.team.trim() || !event.topic.trim()) {
    throw new Error("invalid_worker_completion_event");
  }
  const maxAttempts = event.maxAttempts ?? 8;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error("invalid_outbox_max_attempts");
  }
  const resultJson = JSON.stringify(input.result);
  const payloadJson = JSON.stringify(event.payload);
  if (resultJson === undefined || payloadJson === undefined) {
    throw new Error("invalid_worker_completion_payload");
  }

  const locked = await client.query(
    "SELECT status,worker_id,lease_expires_at_ms,fencing_token FROM aee_worker_tasks WHERE id=$1 FOR UPDATE",
    [taskId],
  );
  const row = locked.rows[0] as Record<string, unknown> | undefined;
  if (!row || row.status !== "leased" || row.worker_id !== assignment.workerId
    || Number(row.fencing_token) !== assignment.fencingToken
    || Number(row.lease_expires_at_ms) !== assignment.leaseExpiresAt.getTime()
    || Number(row.lease_expires_at_ms) <= nowMs
    || assignment.leaseExpiresAt.getTime() <= nowMs) {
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
 * Commits a worker task completion and its outbox event on the same PostgreSQL
 * connection and transaction. Delivery is intentionally left to the outbox
 * dispatcher, after this transaction commits.
 */
export function createPostgresAeeWorkerEventCoordinator(pool: Pool) {
  return {
    async completeAndPublish(input: PostgresAeeWorkerCompletionInput): Promise<void> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await completePostgresAeeWorkerTaskAndPublishInTransaction(client, input);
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
