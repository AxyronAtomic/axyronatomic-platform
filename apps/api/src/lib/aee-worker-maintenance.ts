import { randomUUID } from "node:crypto";
import {
  AeeWorkerEventDispatcher,
  AeeWorkerGovernance,
  AeeWorkerMaintenance,
  AeeWorkerMaintenanceRunner,
  registerAeeWorkerCatalog,
  AuthorizationService,
  type AeeWorkerDispatchAuthorizer,
  type AeeWorkerEventHandler,
} from "@axyron/aee";
import type { AeeWorkerCapability, AeeWorkerTeam } from "@axyron/aee-contracts";
import {
  createPostgresAeeOutbox,
  createPostgresAeeWorkerDeliveryCoordinator,
  createPostgresAeeWorkerMemory,
  createPostgresAeeWorkerReceipts,
  createPostgresAeeWorkerQueue,
  completePostgresAeeWorkerTaskAndPublishInTransaction,
  createPostgresGovernanceTransaction,
  type PostgresAeeWorkerCompletionInput,
  transitionPostgresAeeWorkerStatusInTransaction,
  enqueuePostgresAeeWorkerTaskInTransaction,
  PostgresAeeWorkerRecovery,
} from "@axyron/db";


type PgPool = Parameters<typeof createPostgresAeeOutbox>[0];
type AeeWorkerTask = Parameters<typeof enqueuePostgresAeeWorkerTaskInTransaction>[1];

export interface GovernedWorkerTransitionInput {
  authorization: AuthorizationService;
  requestId: string;
  actorId: string;
  nonce: string;
  workerId: string;
  expected: "registered" | "enabled" | "suspended";
  next: "enabled" | "suspended" | "retired";
  now?: Date;
}

/**
 * Atomically consumes the exact approved worker-lifecycle authorization and
 * changes the worker status on the same PostgreSQL client/transaction.
 * No worker execution or task dispatch is started by this operation.
 */
export async function transitionApiAeeWorkerStatus(
  pool: PgPool,
  input: GovernedWorkerTransitionInput,
): Promise<{ workerId: string; status: GovernedWorkerTransitionInput["next"] }> {
  const actionByNext = {
    enabled: "worker_enable",
    suspended: "worker_suspend",
    retired: "worker_retire",
  } as const;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tx = createPostgresGovernanceTransaction(client);
    const authorization = await input.authorization.consumeForActionInTransaction(tx, {
      requestId: input.requestId,
      actorId: input.actorId,
      nonce: input.nonce,
      engine: "atomic_core",
      action: actionByNext[input.next],
      resource: { type: "aee_worker", id: input.workerId },
      payload: { workerId: input.workerId, expected: input.expected, next: input.next },
      allowConsumedReplay: true,
    });
    if (!authorization.consumed) throw new Error("worker_transition_authorization_not_consumed");
    await transitionPostgresAeeWorkerStatusInTransaction(client, {
      workerId: input.workerId,
      expected: input.expected,
      next: input.next,
      now: input.now,
    });
    await client.query("COMMIT");
    return { workerId: input.workerId, status: input.next };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}


/**
 * Atomically consume the approved enqueue request and persist the task.
 * A replay is accepted only when the persisted task and retry budget match.
 */
export async function enqueueApiAeeWorkerTask(
  pool: PgPool,
  input: {
    authorization: AuthorizationService;
    requestId: string;
    actorId: string;
    nonce: string;
    task: AeeWorkerTask;
    maxAttempts?: number;
  },
) {
  const maxAttempts = input.maxAttempts ?? 3;
  const payload = { task: input.task, maxAttempts };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tx = createPostgresGovernanceTransaction(client);
    const authorization = await input.authorization.consumeForActionInTransaction(tx, {
      requestId: input.requestId,
      actorId: input.actorId,
      nonce: input.nonce,
      engine: "atomic_core",
      action: "worker_task_enqueue",
      resource: { type: "aee_worker", id: input.task.id },
      payload,
      allowConsumedReplay: true,
    });
    if (!authorization.consumed) throw new Error("worker_enqueue_authorization_not_consumed");
    const task = await enqueuePostgresAeeWorkerTaskInTransaction(client, input.task, maxAttempts);
    await client.query("COMMIT");
    return task;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Consume the exact approved completion authorization and commit the task
 * completion plus outbox event on the same PostgreSQL transaction.
 */
export interface AeeWorkerDispatchApprovalReference {
  requestId: string;
  actorId: string;
  nonce: string;
}
export type ResolveAeeWorkerDispatchApproval = (input: {
  workerId: string;
  eventId: string;
  team: AeeWorkerTeam;
  topic: string;
  requiredCapability: AeeWorkerCapability;
}) => Promise<AeeWorkerDispatchApprovalReference | null>;

/**
 * Resolves a human-approved, event-scoped dispatch request and consumes it
 * durably before the dispatcher may claim a worker receipt or invoke a handler.
 * The approval payload is bound to worker, event, team, topic and capability.
 */
export function createApiAeeWorkerDispatchAuthorizer(
  pool: PgPool,
  authorization: AuthorizationService,
  resolveApproval: ResolveAeeWorkerDispatchApproval,
): AeeWorkerDispatchAuthorizer {
  return async ({ workerId, event, team, requiredCapability }) => {
    const approval = await resolveApproval({
      workerId,
      eventId: event.id,
      team,
      topic: event.topic,
      requiredCapability,
    });
    if (!approval) return false;
    const payload = {
      workerId,
      eventId: event.id,
      team,
      topic: event.topic,
      requiredCapability,
    };
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const tx = createPostgresGovernanceTransaction(client);
      const consumed = await authorization.consumeForActionInTransaction(tx, {
        requestId: approval.requestId,
        actorId: approval.actorId,
        nonce: approval.nonce,
        engine: "atomic_core",
        action: "worker_dispatch",
        resource: { type: "aee_worker", id: workerId },
        payload,
        // Safe replay is bounded to this exact event scope; the durable
        // event/worker receipt prevents duplicate handler completion.
        allowConsumedReplay: true,
      });
      if (!consumed.consumed) {
        await client.query("ROLLBACK");
        return false;
      }
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  };
}

export interface ApiAeeWorkerDispatchRoute {
  workerId: string;
  team: AeeWorkerTeam;
  topic: string;
  requiredCapability: AeeWorkerCapability;
  handler: AeeWorkerEventHandler;
}

/**
 * Composes the durable PostgreSQL dispatch dependencies and reviewed routes.
 * It does not start a scheduler or enable maintenance; the host must separately
 * authorize and invoke a maintenance pass.
 */
export function createApiAeeWorkerDispatchRuntime(
  pool: PgPool,
  authorization: AuthorizationService,
  resolveApproval: ResolveAeeWorkerDispatchApproval,
  routes: readonly ApiAeeWorkerDispatchRoute[],
): AeeWorkerEventDispatcher {
  if (!routes.length) throw new Error("worker_dispatch_routes_required");
  const outbox = createPostgresAeeOutbox(pool);
  const receipts = createPostgresAeeWorkerReceipts(pool);
  const memory = createPostgresAeeWorkerMemory(pool);
  const delivery = createPostgresAeeWorkerDeliveryCoordinator(pool);
  const authorizeDispatch = createApiAeeWorkerDispatchAuthorizer(
    pool, authorization, resolveApproval,
  );
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, {}, memory, receipts, delivery, authorizeDispatch,
  );
  for (const route of routes) {
    dispatcher.registerForWorker(
      route.workerId, route.team, route.topic, route.requiredCapability, route.handler,
    );
  }
  return dispatcher;
}

export async function completeApiAeeWorkerTask(
  pool: PgPool,
  input: PostgresAeeWorkerCompletionInput & {
    authorization: AuthorizationService;
    requestId: string;
    actorId: string;
    nonce: string;
  },
): Promise<void> {
  const { authorization, requestId, actorId, nonce, ...completion } = input;
  const { taskId, assignment, result, event } = completion;
  const authorizationPayload = {
    taskId,
    workerId: assignment.workerId,
    fencingToken: assignment.fencingToken,
    leaseExpiresAt: assignment.leaseExpiresAt.toISOString(),
    result,
    event,
    now: completion.now?.toISOString() ?? null,
  };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tx = createPostgresGovernanceTransaction(client);
    const consumed = await authorization.consumeForActionInTransaction(tx, {
      requestId,
      actorId,
      nonce,
      engine: "atomic_core",
      action: "worker_task_complete",
      resource: { type: "aee_worker", id: taskId },
      payload: authorizationPayload,
      allowConsumedReplay: true,
    });
    if (!consumed.consumed) throw new Error("worker_completion_authorization_not_consumed");
    await completePostgresAeeWorkerTaskAndPublishInTransaction(client, completion);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Wire the AEE governance facade to the transaction-safe PostgreSQL
 * executors. The facade has no legacy split-consume mutation path.
 */
export function createApiAeeWorkerGovernance(
  pool: PgPool,
  authorization: AuthorizationService,
): AeeWorkerGovernance {
  return new AeeWorkerGovernance(authorization, {
    transition(input) {
      return transitionApiAeeWorkerStatus(pool, { authorization, ...input }).then(() => undefined);
    },
    enqueue(input) {
      return enqueueApiAeeWorkerTask(pool, { authorization, ...input });
    },
  });
}

/** Persist all reviewed worker definitions as registered without enabling execution. */
export async function syncApiAeeWorkerCatalog(pool: PgPool): Promise<number> {
  const queue = createPostgresAeeWorkerQueue(pool);
  const result = await registerAeeWorkerCatalog(queue);
  return result.registered;
}

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

/**
 * Creates the API-hosted worker maintenance runner only when explicitly
 * enabled and backed by the authoritative PostgreSQL runtime.
 *
 * Dispatch intentionally remains fail-closed: this host has no registered
 * worker handlers or durable governance authorization provider yet. The
 * runner can recover expired delivery state but cannot claim/execute events.
 */
export function createApiAeeWorkerMaintenanceRunner(
  pool: PgPool,
  env: Record<string, string | undefined> = process.env,
): AeeWorkerMaintenanceRunner | null {
  if (!enabled(env.AEE_WORKER_MAINTENANCE_ENABLED)) return null;

  const intervalMs = Number(env.AEE_WORKER_MAINTENANCE_INTERVAL_MS ?? 5_000);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 300_000) {
    throw new Error("invalid_aee_worker_maintenance_interval");
  }

  const outbox = createPostgresAeeOutbox(pool);
  const receipts = createPostgresAeeWorkerReceipts(pool);
  const memory = createPostgresAeeWorkerMemory(pool);
  const delivery = createPostgresAeeWorkerDeliveryCoordinator(pool);
  const recovery = new PostgresAeeWorkerRecovery(receipts, outbox);
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { leaseMs: intervalMs * 2, batchSize: 20 },
    memory,
    receipts,
    delivery,
  );
  const maintenance = new AeeWorkerMaintenance(recovery, dispatcher);

  return new AeeWorkerMaintenanceRunner({
    owner: env.AEE_WORKER_MAINTENANCE_OWNER?.trim() || `api-maintenance-${randomUUID()}`,
    intervalMs,
    maintenance,
    scheduler: {
      schedule(callback, delay) {
        const timer = setInterval(callback, delay);
        timer.unref();
        return () => clearInterval(timer);
      },
    },
    onResult(result) {
      console.info("aee_worker_maintenance_tick", {
        recovery: result.recovery,
        dispatchAuthorized: result.dispatchAuthorized,
      });
    },
    onError(error) {
      console.error("aee_worker_maintenance_failed", error);
    },
  });
}
