import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod/v3";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth, requirePermission } from "../middleware/auth.ts";
import { getAeeUnitOfWorkFactory, getGovernanceStore, initState, isPostgresRuntime } from "../lib/state.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import {
  AEE_ENGINES,
  AEE_WORKERS,
  AEE_WORKER_CONTRACTS,
  AuthorizationError,
  AuthorizationService,
  assertAeeWorkerContractCoverage,
  contractBackedCore,
} from "@axyron/aee";
import { createPostgresAeeWorkerQueue, createSqliteAeeWorkerQueue } from "@axyron/db";
import { state, getPg } from "../lib/state.ts";

export const aeeContracts = new Hono<Authed>();
aeeContracts.use("*", requireAuth, requireAdmin);

async function consumeContractAuthorization(input: {
  requestId: string; actorId: string; nonce: string;
  engine: "atomic_core" | "memory" | "learning" | "research" | "optimization" | "training" | "experiment" | "evaluation" | "evolution" | "recovery";
  action: string; resource: { type: string; id: string }; payload?: Record<string, unknown>;
}) {
  const authorization = new AuthorizationService(await getGovernanceStore());
  const result = await authorization.consumeForAction(input);
  if (!result.consumed) throw new AuthorizationError("request_not_pending");
  return result;
}

async function withContractAuthorization<T>(
  input: Parameters<typeof consumeContractAuthorization>[0],
  run: () => Promise<T>,
): Promise<T> {
  await consumeContractAuthorization(input);
  try {
    return await run();
  } catch (error) {
    const authorization = new AuthorizationService(await getGovernanceStore());
    await authorization.releaseConsumed({
      requestId: input.requestId,
      actorId: input.actorId,
      reason: "contract_operation_rolled_back",
    }).catch(() => {});
    throw error;
  }
}


function unavailableResponse(c: any, error: unknown) {
  if (error instanceof AuthorizationError) {
    const status = error.code === "permission_denied" || error.code === "scope_denied" ? 403
      : error.code === "request_not_found" ? 404 : 409;
    return c.json({ ok: false, error: error.code }, status);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message === "aee_core_disabled") {
    return c.json({ ok: false, error: message, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  return c.json({ ok: false, error: "aee_contract_operation_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
}

// Mutating core configuration and coordinating actions require write permission,
// not merely the admin:read permission applied to the route group.
aeeContracts.post("/core/state", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = z.object({
    mode: z.enum(["disabled", "advisory", "guarded"]),
    policyProfile: z.string().min(3).max(80).optional(),
    authorizationRequestId: z.string().min(1).max(200),
    authorizationNonce: z.string().min(8).max(200),
  }).strict().safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);

  try {
    const authorizationPayload = {
      mode: parsed.data.mode,
      ...(parsed.data.policyProfile ? { policyProfile: parsed.data.policyProfile } : {}),
    };
    const core = await withContractAuthorization({
      requestId: parsed.data.authorizationRequestId, actorId: String(user.id), nonce: parsed.data.authorizationNonce,
      engine: "atomic_core", action: "set_mode", resource: { type: "aee_core", id: "core" }, payload: authorizationPayload,
    }, () => contractBackedCore.setCoreMode(
      getAeeUnitOfWorkFactory(),
      user.id,
      parsed.data.mode,
      parsed.data.policyProfile,
    ));
    return c.json({ ok: true, core });
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.post("/core/actions", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = z.object({
    engine: z.enum(["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"]),
    action: z.string().min(2).max(80).regex(/^[a-zA-Z0-9._:-]+$/),
    payload: z.record(z.unknown()).optional(),
    authorizationRequestId: z.string().min(1).max(200),
    authorizationNonce: z.string().min(8).max(200),
  }).strict().safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);

  try {
    const { authorizationRequestId, authorizationNonce, ...actionData } = parsed.data;
    const actionPayload = actionData.payload ?? {};
    const result = await withContractAuthorization({
      requestId: authorizationRequestId, actorId: String(user.id), nonce: authorizationNonce,
      engine: actionData.engine, action: actionData.action,
      resource: { type: actionData.engine === "atomic_core" ? "aee_core" : `aee_${actionData.engine}`, id: "core" },
      payload: actionPayload,
    }, () => contractBackedCore.coordinateAction(getAeeUnitOfWorkFactory(), {
      ...actionData,
      payload: actionPayload,
      requestedBy: user.id,
      dryRun: true,
    }));
    return c.json(result);
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.get("/summary", async (c) => {
  try {
    const user = c.get("user");
    const authorization = new AuthorizationService(await getGovernanceStore());
    const nonce = randomUUID();
    const request = await authorization.authorize({
      actorId: String(user.id), engine: "atomic_core", action: "summary",
      resource: { type: "aee_core", id: "core" }, nonce, idempotencyKey: randomUUID(),
    });
    if (!request.executionPermitted) throw new AuthorizationError("permission_denied");
    const summary = await withContractAuthorization({
      requestId: request.requestId, actorId: String(user.id), nonce: randomUUID(),
      engine: "atomic_core", action: "summary", resource: { type: "aee_core", id: "core" },
    }, () => contractBackedCore.getSummary(getAeeUnitOfWorkFactory()));
    return c.json(summary);
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.get("/engines", (c) => c.json({
  ok: true,
  count: AEE_ENGINES.length,
  engines: AEE_ENGINES,
}));

aeeContracts.get("/workers/catalog", (c) => {
  const teams = [...new Set(AEE_WORKERS.map((w) => w.team))].sort();
  return c.json({
    ok: true,
    count: AEE_WORKERS.length,
    teamCount: teams.length,
    teams,
    workers: AEE_WORKERS,
  });
});


function getWorkerQueue() {
  if (isPostgresRuntime()) return createPostgresAeeWorkerQueue(getPg());
  return createSqliteAeeWorkerQueue(state.sqlite);
}

function sanitizeTask(record: any) {
  return {
    id: record?.task?.id,
    type: record?.task?.type,
    status: record?.status,
    attempts: record?.attempts,
    maxAttempts: record?.maxAttempts,
    workerId: record?.assignment?.workerId ?? null,
    leaseExpiresAt: record?.assignment?.leaseExpiresAt ? new Date(record.assignment.leaseExpiresAt).toISOString() : null,
    fencingToken: record?.assignment?.fencingToken ?? null,
    lastError: record?.lastError ? "task_failed" : null,
    createdAt: record?.task?.createdAt ? new Date(record.task.createdAt).toISOString() : null,
    deadlineAt: record?.task?.deadlineAt ? new Date(record.task.deadlineAt).toISOString() : null,
  };
}

function sanitizeWorker(record: any) {
  return {
    id: record?.id,
    team: record?.team,
    status: record?.status,
    name: record?.definition?.name ?? null,
    specialty: record?.definition?.specialty ?? null,
    risk: record?.definition?.risk ?? null,
    capabilities: record?.definition?.capabilities ?? [],
    createdAt: record?.createdAt ? new Date(record.createdAt).toISOString() : null,
    updatedAt: record?.updatedAt ? new Date(record.updatedAt).toISOString() : null,
  };
}


aeeContracts.get("/workers/contracts", (c) => {
  const coverage = assertAeeWorkerContractCoverage();
  return c.json({
    ok: true,
    coverage,
    contracts: Object.values(AEE_WORKER_CONTRACTS),
  });
});

aeeContracts.get("/workers/contracts/:workerId", (c) => {
  const workerId = c.req.param("workerId");
  if (!workerId || workerId.length > 120) {
    return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const contract = AEE_WORKER_CONTRACTS[workerId];
  if (!contract) return c.json({ ok: false, error: "worker_contract_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  return c.json({ ok: true, contract });
});

aeeContracts.get("/workers", async (c) => {
  try {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 100 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const queue = getWorkerQueue();
    const workers = await Promise.resolve(queue.listWorkers(limit));
    return c.json({ ok: true, count: workers.length, workers: workers.map(sanitizeWorker) });
  } catch {
    return c.json({ ok: false, error: "aee_worker_state_unavailable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
});

aeeContracts.get("/workers/tasks", async (c) => {
  try {
    const status = c.req.query("status");
    const allowed = ["queued", "leased", "completed", "dead_letter"] as const;
    if (status !== undefined && !allowed.includes(status as any)) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 100 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const queue = getWorkerQueue();
    const tasks = await Promise.resolve(queue.listTasks(status as any, limit));
    return c.json({ ok: true, count: tasks.length, tasks: tasks.map(sanitizeTask) });
  } catch {
    return c.json({ ok: false, error: "aee_worker_state_unavailable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
});

aeeContracts.post("/workers/tasks", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = z.object({
    id: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
    type: z.string().min(1).max(120),
    requiredCapabilities: z.array(z.string().min(1).max(80)).max(50),
    risk: z.enum(["read_only", "proposal", "controlled_write"]),
    payload: z.record(z.unknown()).default({}),
    createdAt: z.string().datetime(),
    deadlineAt: z.string().datetime(),
    maxAttempts: z.number().int().min(1).max(100).optional(),
    authorizationRequestId: z.string().min(1).max(200),
    authorizationNonce: z.string().min(8).max(200),
  }).strict().safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const task = {
      id: parsed.data.id,
      type: parsed.data.type,
      requiredCapabilities: parsed.data.requiredCapabilities as any,
      risk: parsed.data.risk,
      payload: parsed.data.payload,
      createdAt: new Date(parsed.data.createdAt),
      deadlineAt: new Date(parsed.data.deadlineAt),
    };
    if (!Number.isFinite(task.createdAt.getTime()) || !Number.isFinite(task.deadlineAt.getTime()) || task.deadlineAt <= task.createdAt) {
      return c.json({ ok: false, error: "invalid_request" }, 400);
    }
    const result = await withContractAuthorization({
      requestId: parsed.data.authorizationRequestId,
      actorId: String(user.id),
      nonce: parsed.data.authorizationNonce,
      engine: "atomic_core",
      action: "worker_task_enqueue",
      resource: { type: "aee_worker", id: task.id },
      payload: { task, maxAttempts: parsed.data.maxAttempts ?? 3 },
    }, async () => {
      const queue = getWorkerQueue();
      return await Promise.resolve(queue.enqueue(task as any, parsed.data.maxAttempts ?? 3));
    });
    return c.json({ ok: true, task: sanitizeTask(result) }, 201);
  } catch (error) {
    return unavailableResponse(c, error);
  }
});

aeeContracts.post("/workers/tasks/:id/complete", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const taskId = c.req.param("id");
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(taskId)) {
    return c.json({ ok: false, error: "invalid_input" }, 400);
  }
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const parsed = z.object({
    assignment: z.object({
      taskId: z.string().min(1).max(128),
      workerId: z.string().min(1).max(128),
      assignedAt: z.string().datetime(),
      leaseExpiresAt: z.string().datetime(),
      fencingToken: z.number().int().min(1),
    }).strict(),
    result: z.record(z.unknown()).default({}),
    event: z.object({
      id: z.string().min(1).max(200),
      team: z.string().min(1).max(120),
      topic: z.string().min(1).max(200),
      payload: z.record(z.unknown()).default({}),
      maxAttempts: z.number().int().min(1).max(1000).optional(),
    }).strict(),
    authorizationRequestId: z.string().min(1).max(200),
    authorizationNonce: z.string().min(8).max(200),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.assignment.taskId !== taskId) return c.json({ ok: false, error: "invalid_request" }, 400);

  try {
    const pool = getPg();
    if (!isPostgresRuntime()) throw new Error("aee_worker_completion_requires_postgres");
    const authorization = new AuthorizationService(await getGovernanceStore());
    const { authorizationRequestId, authorizationNonce, ...completion } = parsed.data;
    await import("../lib/aee-worker-maintenance.ts").then(({ completeApiAeeWorkerTask }) =>
      completeApiAeeWorkerTask(pool, {
        authorization,
        requestId: authorizationRequestId,
        actorId: String(user.id),
        nonce: authorizationNonce,
        taskId,
        assignment: {
          taskId: completion.assignment.taskId,
          workerId: completion.assignment.workerId,
          assignedAt: new Date(completion.assignment.assignedAt),
          leaseExpiresAt: new Date(completion.assignment.leaseExpiresAt),
          fencingToken: completion.assignment.fencingToken,
        },
        result: completion.result,
        event: completion.event,
      }));
    return c.json({ ok: true, taskId, status: "completed" });
  } catch (error) {
    return unavailableResponse(c, error);
  }
});


aeeContracts.get("/workers/tasks/:id", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const queue = getWorkerQueue();
    const task = await Promise.resolve(queue.getTask(id));
    if (!task) return c.json({ ok: false, error: "task_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    return c.json({ ok: true, task: sanitizeTask(task) });
  } catch {
    return c.json({ ok: false, error: "aee_worker_state_unavailable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
});

export async function checkAeePersistence(
  factory: ReturnType<typeof getAeeUnitOfWorkFactory>,
  adapter: "postgres" | "sqlite",
) {
  try {
    // Execute a real read inside the adapter transaction. A configured URL or
    // an allocated pool alone is not proof that persistence is reachable.
    await factory.withTransaction(async (uow) => {
      await uow.coreState.get("__aee_persistence_healthcheck__");
    });
    return {
      ok: true,
      adapter,
      available: true,
      status: "healthy" as const,
      reason: `${adapter}_persistence_query_succeeded`,
    };
  } catch {
    // Never expose driver messages, connection strings, or infrastructure details.
    return {
      ok: false,
      adapter,
      available: false,
      status: "unavailable" as const,
      reason: "persistence_health_check_failed",
    };
  }
}

aeeContracts.get("/persistence", async (c) => {
  const configuredAdapter = isPostgresRuntime() ? "postgres" : "sqlite";
  try {
    const runtime = await initState();
    const status = await checkAeePersistence(getAeeUnitOfWorkFactory(), runtime.mode);
    return c.json(status, status.available ? 200 : 503);
  } catch {
    // Initialization/migration failures are also an unavailable persistence
    // state; do not report healthy merely because a driver is configured.
    return c.json({
      ok: false,
      adapter: configuredAdapter,
      available: false,
      status: "unavailable",
      reason: "persistence_initialization_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
});
