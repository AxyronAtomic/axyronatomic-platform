import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod/v3";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth, requirePermission } from "../middleware/auth.ts";
import {
  AuthorizationError,
  AuthorizationService,
  AeeOrchestrator,
  AeeWorkerOrganization,
  createAeeEngineInvoker,
  createWorkerTaskHandlers,
} from "@axyron/aee";
import {
  createPostgresAeeOrchestrationOps,
  createPostgresAeeOrchestrationStore,
  createPostgresAeeWorkerQueue,
  createPostgresGovernanceTransaction,
  createSqliteAeeOrchestrationStore,
  createSqliteAeeWorkerQueue,
} from "@axyron/db";
import { getGovernanceStore, initState, isPostgresRuntime, state } from "../lib/state.ts";
import type { GovernanceTransaction } from "@axyron/aee-contracts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";

export const aeeOrchestration = new Hono<Authed>();
aeeOrchestration.use("*", requireAuth, requireAdmin);

function unavailable(c: any, error: unknown) {
  if (error instanceof AuthorizationError) {
    const status = error.code === "permission_denied" || error.code === "scope_denied" ? 403
      : error.code === "request_not_found" ? 404 : 409;
    return c.json({ ok: false, error: error.code }, status);
  }
  const message = error instanceof Error ? error.message : String(error);
  const known: Record<string, number> = {
    invalid_request: 400,
    objective_not_found: 404,
    objective_terminal: 409,
    objective_not_paused: 409,
    objective_idempotency_conflict: 409,
    objective_concurrency_conflict: 409,
    aee_task_graph_dependency_cycle: 400,
    aee_task_graph_unknown_dependency: 400,
    aee_planner_invalid_steps: 400,
    unknown_worker: 400,
    invalid_message_kind: 400,
    invalid_message_recipient: 400,
    invalid_message_payload: 400,
    invalid_limit: 400,
    worker_collaboration_denied: 403,
  };
  if (known[message]) return c.json({ ok: false, error: message }, known[message]);
  return c.json({ ok: false, error: "aee_orchestration_operation_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
}

async function consume(input: {
  requestId: string; actorId: string; nonce: string;
  action: string; resource: { type: string; id: string }; payload?: Record<string, unknown>;
}) {
  const authorization = new AuthorizationService(await getGovernanceStore());
  const result = await authorization.consumeForAction({ engine: "atomic_core", ...input });
  if (!result.consumed) throw new AuthorizationError("request_not_pending");
  return result;
}

async function withAuthorizedMutation<T>(input: {
  actorId: string;
  requestId: string;
  nonce: string;
  action: string;
  resource: { type: string; id: string };
  payload?: Record<string, unknown>;
  run: (orchestrator: AeeOrchestrator) => Promise<T>;
}): Promise<T> {
  const runtime = await initState();
  const organization = new AeeWorkerOrganization({
    invoker: createAeeEngineInvoker({ db: runtime.db, actorId: input.actorId }),
  });
  const handlers = createWorkerTaskHandlers(organization);
  const authorization = new AuthorizationService(await getGovernanceStore());

  if (runtime.mode === "postgres") {
    if (!runtime.pg) throw new Error("postgres_pool_not_initialized");
    const client = await runtime.pg.connect();
    try {
      await client.query("BEGIN");
      const tx = createPostgresGovernanceTransaction(client);
      const consumed = await authorization.consumeForActionInTransaction(tx, {
        engine: "atomic_core",
        requestId: input.requestId,
        actorId: input.actorId,
        nonce: input.nonce,
        action: input.action,
        resource: input.resource,
        payload: input.payload,
      });
      if (!consumed.consumed) throw new AuthorizationError("request_not_pending");
      const orchestrator = new AeeOrchestrator({
        store: createPostgresAeeOrchestrationOps(client),
        queue: createPostgresAeeWorkerQueue(runtime.pg),
        handlers,
      });
      const result = await input.run(orchestrator);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  if (!runtime.sqlite) throw new Error("sqlite_runtime_not_initialized");
  const governanceStore = await getGovernanceStore();
  return governanceStore.transaction(async (tx) => {
    const consumed = await authorization.consumeForActionInTransaction(tx, {
      engine: "atomic_core",
      requestId: input.requestId,
      actorId: input.actorId,
      nonce: input.nonce,
      action: input.action,
      resource: input.resource,
      payload: input.payload,
    });
    if (!consumed.consumed) throw new AuthorizationError("request_not_pending");
    const orchestrator = new AeeOrchestrator({
      store: createSqliteAeeOrchestrationStore(runtime.sqlite!),
      queue: createSqliteAeeWorkerQueue(runtime.sqlite!),
      handlers,
    });
    return input.run(orchestrator);
  });
}

async function getOrchestrator(actorId: string) {
  const runtime = await initState();
  const organization = new AeeWorkerOrganization({
    invoker: createAeeEngineInvoker({ db: runtime.db, actorId }),
  });
  const handlers = createWorkerTaskHandlers(organization);
  if (runtime.mode === "postgres") {
    if (!runtime.pg) throw new Error("postgres_pool_not_initialized");
    return new AeeOrchestrator({
      store: createPostgresAeeOrchestrationStore(runtime.pg),
      queue: createPostgresAeeWorkerQueue(runtime.pg),
      handlers,
    });
  }
  if (!runtime.sqlite) throw new Error("sqlite_runtime_not_initialized");
  return new AeeOrchestrator({
    store: createSqliteAeeOrchestrationStore(runtime.sqlite),
    queue: createSqliteAeeWorkerQueue(runtime.sqlite),
    handlers,
  });
}

const authZ = z.object({
  authorizationRequestId: z.string().min(1).max(200),
  authorizationNonce: z.string().min(8).max(200),
});

function serializeSnapshot(snapshot: Awaited<ReturnType<AeeOrchestrator["getSnapshot"]>>) {
  return {
    ...snapshot,
    objective: {
      ...snapshot.objective,
      deadlineAt: snapshot.objective.deadlineAt ? snapshot.objective.deadlineAt.toISOString() : null,
      createdAt: snapshot.objective.createdAt.toISOString(),
      updatedAt: snapshot.objective.updatedAt.toISOString(),
    },
    tasks: snapshot.tasks.map((task) => ({
      ...task,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    })),
    events: snapshot.events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
    decisions: snapshot.decisions.map((decision) => ({ ...decision, createdAt: decision.createdAt.toISOString() })),
  };
}

function serializeObjective(objective: Awaited<ReturnType<AeeOrchestrator["listObjectives"]>>[number]) {
  return {
    ...objective,
    deadlineAt: objective.deadlineAt ? objective.deadlineAt.toISOString() : null,
    createdAt: objective.createdAt.toISOString(),
    updatedAt: objective.updatedAt.toISOString(),
  };
}

function serializeMessage(message: Awaited<ReturnType<AeeOrchestrator["listWorkerMessages"]>>[number]) {
  return { ...message, createdAt: message.createdAt.toISOString() };
}

function serializeMetrics<T extends { generatedAt: Date }>(metrics: T): T {
  return { ...metrics, generatedAt: metrics.generatedAt.toISOString() } as T;
}

aeeOrchestration.get("/health", async (c) => {
  const user = c.get("user");
  try {
    const orchestrator = await getOrchestrator(String(user.id));
    return c.json({ ok: true, health: serializeMetrics(await orchestrator.health()) });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.get("/metrics", async (c) => {
  const user = c.get("user");
  try {
    const orchestrator = await getOrchestrator(String(user.id));
    return c.json({ ok: true, metrics: serializeMetrics(await orchestrator.metrics()) });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.get("/workers", async (c) => {
  const user = c.get("user");
  try {
    const runtime = await initState();
    const queue = runtime.mode === "postgres"
      ? (!runtime.pg ? (() => { throw new Error("postgres_pool_not_initialized"); })() : createPostgresAeeWorkerQueue(runtime.pg))
      : (!runtime.sqlite ? (() => { throw new Error("sqlite_runtime_not_initialized"); })() : createSqliteAeeWorkerQueue(runtime.sqlite));
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 100 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const workers = await (queue as any).listWorkers(limit);
    return c.json({ ok: true, count: workers.length, workers });
  } catch (error) { return unavailable(c, error); }
});

const workerTransitionZ = z.object({
  expected: z.enum(["registered", "enabled", "suspended"]),
  next: z.enum(["enabled", "suspended", "retired"]),
}).merge(authZ).strict();

aeeOrchestration.post("/workers/:workerId/transition", requirePermission("admin:write"), async (c) => {
  const workerId = c.req.param('workerId');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(workerId)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = workerTransitionZ.safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const workerId = c.req.param("workerId");
    const actionByNext = { enabled: "worker_enable", suspended: "worker_suspend", retired: "worker_retire" } as const;
    const authzInput = {
      requestId: parsed.data.authorizationRequestId,
      actorId: String(user.id),
      nonce: parsed.data.authorizationNonce,
      engine: "atomic_core" as const,
      action: actionByNext[parsed.data.next],
      resource: { type: "aee_worker", id: workerId },
      payload: { workerId, expected: parsed.data.expected, next: parsed.data.next },
      allowConsumedReplay: true,
    };
    const runtime = await initState();
    const now = new Date();
    if (runtime.mode === "postgres") {
      if (!runtime.pg) throw new Error("postgres_pool_not_initialized");
      const { transitionPostgresAeeWorkerStatusInTransaction, createPostgresGovernanceTransaction } = await import("@axyron/db");
      const authorization = new AuthorizationService(await getGovernanceStore());
      const client = await runtime.pg.connect();
      try {
        await client.query("BEGIN");
        const tx = createPostgresGovernanceTransaction(client);
        const consumed = await authorization.consumeForActionInTransaction(tx, authzInput);
        if (!consumed.consumed) throw new AuthorizationError("request_not_pending");
        await transitionPostgresAeeWorkerStatusInTransaction(client, { workerId, expected: parsed.data.expected, next: parsed.data.next, now });
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } else {
      if (!runtime.sqlite) throw new Error("sqlite_runtime_not_initialized");
      const authorization = new AuthorizationService(await getGovernanceStore());
      await (await getGovernanceStore()).transaction(async (tx) => {
        const consumed = await authorization.consumeForActionInTransaction(tx, authzInput);
        if (!consumed.consumed) throw new AuthorizationError("request_not_pending");
        const allowed: Record<string, readonly string[]> = {
          registered: ["enabled", "retired"], enabled: ["suspended"], suspended: ["enabled", "retired"], retired: [],
        };
        if (!allowed[parsed.data.expected]?.includes(parsed.data.next)) throw new Error("invalid_worker_status_transition");
        const current = runtime.sqlite!.prepare("SELECT status FROM aee_workers WHERE id=?").get(workerId) as any;
        if (!current) throw new Error("worker_not_found");
        if (String(current.status) !== parsed.data.expected) throw new Error("worker_status_conflict");
        if (parsed.data.next === "retired") {
          const active = runtime.sqlite!.prepare("SELECT 1 FROM aee_worker_tasks WHERE worker_id=? AND status='leased' LIMIT 1").get(workerId);
          if (active) throw new Error("worker_has_active_leases");
        }
        const changed = runtime.sqlite!.prepare("UPDATE aee_workers SET status=?,updated_at_ms=? WHERE id=? AND status=?")
          .run(parsed.data.next, now.getTime(), workerId, parsed.data.expected);
        if (changed.changes !== 1) throw new Error("worker_status_conflict");
      });
    }
    return c.json({ ok: true, workerId, status: parsed.data.next });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.post("/supervise", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = authZ.strict().safeParse(body ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const summary = await withAuthorizedMutation({
      actorId: String(user.id),
      requestId: parsed.data.authorizationRequestId,
      nonce: parsed.data.authorizationNonce,
      action: "objective_supervise",
      resource: { type: "aee_orchestration", id: "supervisor" },
      payload: {},
      run: (orchestrator) => orchestrator.supervise({ actorId: String(user.id) }),
    });
    return c.json({ ok: true, summary });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.get("/objectives/:id/messages", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  try {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 100 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const orchestrator = await getOrchestrator(String(user.id));
    const messages = await orchestrator.listWorkerMessages(c.req.param("id"), limit);
    return c.json({ ok: true, count: messages.length, messages: messages.map(serializeMessage) });
  } catch (error) { return unavailable(c, error); }
});

const messageZ = z.object({
  fromWorkerId: z.string().min(1).max(200),
  toWorkerId: z.string().min(1).max(200).optional(),
  toTeam: z.string().min(1).max(80).optional(),
  kind: z.enum(["task", "delegation", "result", "error", "status", "review_request"]).optional(),
  taskId: z.string().min(1).max(200).nullable().optional(),
  idempotencyKey: z.string().min(8).max(200),
  payload: z.record(z.unknown()).optional(),
}).merge(authZ).strict();

aeeOrchestration.post("/objectives/:id/messages", requirePermission("admin:write"), async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = messageZ.safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const objectiveId = c.req.param("id");
    const message = await withAuthorizedMutation({
      actorId: String(user.id),
      requestId: parsed.data.authorizationRequestId,
      nonce: parsed.data.authorizationNonce,
      action: "worker_message_send",
      resource: { type: "aee_objective", id: objectiveId },
      payload: {
        fromWorkerId: parsed.data.fromWorkerId,
        toWorkerId: parsed.data.toWorkerId ?? null,
        toTeam: parsed.data.toTeam ?? null,
        kind: parsed.data.kind ?? "status",
      },
      run: (orchestrator) => orchestrator.sendWorkerMessage({
        objectiveId,
        fromWorkerId: parsed.data.fromWorkerId,
        toWorkerId: parsed.data.toWorkerId ?? null,
        toTeam: parsed.data.toTeam ? parsed.data.toTeam as any : null,
        kind: parsed.data.kind,
        taskId: parsed.data.taskId ?? null,
        idempotencyKey: parsed.data.idempotencyKey,
        payload: parsed.data.payload as Record<string, unknown> | undefined,
      }),
    });
    return c.json({ ok: true, message: serializeMessage(message), ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.get("/objectives", async (c) => {
  const user = c.get("user");
  try {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 50 : Number(limitRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    }
    const orchestrator = await getOrchestrator(String(user.id));
    const objectives = await orchestrator.listObjectives(limit);
    return c.json({ ok: true, count: objectives.length, objectives: objectives.map(serializeObjective) });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.post("/objectives", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = z.object({
    title: z.string().min(3).max(200),
    description: z.string().min(3).max(8000),
    kind: z.string().min(1).max(80).optional(),
    priority: z.number().int().min(0).max(100).optional(),
    maxCycles: z.number().int().min(1).max(1000).optional(),
    deadlineAt: z.string().datetime().optional(),
    metadata: z.record(z.unknown()).optional(),
    idempotencyKey: z.string().min(8).max(200),
    correlationId: z.string().min(8).max(200).optional(),
  }).merge(authZ).strict().safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const deadlineAt = parsed.data.deadlineAt ? new Date(parsed.data.deadlineAt) : null;
    const payload = {
      title: parsed.data.title,
      description: parsed.data.description,
      kind: parsed.data.kind ?? "generic",
      priority: parsed.data.priority ?? 50,
      idempotencyKey: parsed.data.idempotencyKey,
    };
    const snapshot = await withAuthorizedMutation({
      actorId: String(user.id),
      requestId: parsed.data.authorizationRequestId,
      nonce: parsed.data.authorizationNonce,
      action: "objective_submit",
      resource: { type: "aee_objective", id: parsed.data.idempotencyKey },
      payload,
      run: (orchestrator) => orchestrator.submitObjective({
        actorId: String(user.id),
        title: parsed.data.title,
        description: parsed.data.description,
        kind: parsed.data.kind,
        priority: parsed.data.priority,
        maxCycles: parsed.data.maxCycles,
        deadlineAt,
        metadata: parsed.data.metadata as Record<string, unknown> | undefined,
        idempotencyKey: parsed.data.idempotencyKey,
        correlationId: parsed.data.correlationId,
      }),
    });
    return c.json({ ok: true, snapshot: serializeSnapshot(snapshot), ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.get("/objectives/:id", async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  try {
    const orchestrator = await getOrchestrator(String(user.id));
    const snapshot = await orchestrator.getSnapshot(c.req.param("id"));
    return c.json({ ok: true, snapshot: serializeSnapshot(snapshot) });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.post("/objectives/:id/run", requirePermission("admin:write"), async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = z.object({ maxCycles: z.number().int().min(1).max(1000).optional() }).merge(authZ).strict().safeParse(body ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const objectiveId = c.req.param("id");
    const orchestrator = await getOrchestrator(String(user.id));
    await orchestrator.installWorkerCatalog();
    const current = await orchestrator.getSnapshot(objectiveId);
    if (["completed", "failed", "canceled"].includes(current.objective.status)) {
      throw new Error("objective_terminal");
    }
    await consume({
      requestId: parsed.data.authorizationRequestId,
      actorId: String(user.id),
      nonce: parsed.data.authorizationNonce,
      action: "objective_run",
      resource: { type: "aee_objective", id: objectiveId },
      payload: { objectiveId, maxCycles: parsed.data.maxCycles ?? 8 },
    });
    const result = await orchestrator.runObjective({ objectiveId, actorId: String(user.id), maxCycles: parsed.data.maxCycles });
    return c.json({
      ok: true,
      cyclesRun: result.cyclesRun,
      stoppedBy: result.stoppedBy,
      objective: serializeObjective(result.objective),
      snapshot: serializeSnapshot(result.snapshot),
    });
  } catch (error) { return unavailable(c, error); }
});

const interruptZ = z.object({ reason: z.string().min(3).max(500) }).merge(authZ).strict();
for (const action of ["pause", "resume", "cancel"] as const) {
  aeeOrchestration.post(`/objectives/:id/${action}`, requirePermission("admin:write"), async (c) => {
  const id = c.req.param('id');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return c.json({ ok: false, error: 'invalid_input', ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    const user = c.get("user");
    const bodyRes = await readJsonBodySafe(c);
    if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
    const body = bodyRes.data;
    const parsed = interruptZ.safeParse(body);
    if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    try {
      const objectiveId = c.req.param("id");
      const objective = await withAuthorizedMutation({
        actorId: String(user.id),
        requestId: parsed.data.authorizationRequestId,
        nonce: parsed.data.authorizationNonce,
        action: `objective_${action}`,
        resource: { type: "aee_objective", id: objectiveId },
        payload: { objectiveId, reason: parsed.data.reason },
        run: (orchestrator) => orchestrator[action]({ objectiveId, actorId: String(user.id), reason: parsed.data.reason }),
      });
      return c.json({ ok: true, objective: serializeObjective(objective) });
    } catch (error) { return unavailable(c, error); }
  });
}

aeeOrchestration.post("/cycles/run", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = bodyRes.data;
  const parsed = z.object({
    objectiveIds: z.array(z.string().min(1).max(200)).max(200).optional(),
    maxObjectives: z.number().int().min(1).max(200).optional(),
    maxCyclesPerObjective: z.number().int().min(1).max(100).optional(),
  }).merge(authZ).strict().safeParse(body ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  try {
    const orchestrator = await getOrchestrator(String(user.id));
    await orchestrator.installWorkerCatalog();
    if (parsed.data.objectiveIds) {
      const known = new Set((await orchestrator.listObjectives(500)).map((objective) => objective.id));
      for (const objectiveId of parsed.data.objectiveIds) {
        if (!known.has(objectiveId)) throw new Error("objective_not_found");
      }
    }
    await consume({
      requestId: parsed.data.authorizationRequestId,
      actorId: String(user.id),
      nonce: parsed.data.authorizationNonce,
      action: "autonomous_cycles_run",
      resource: { type: "aee_orchestration", id: "core" },
      payload: {
        maxObjectives: parsed.data.maxObjectives ?? 20,
        maxCyclesPerObjective: parsed.data.maxCyclesPerObjective ?? 3,
        objectiveCount: parsed.data.objectiveIds?.length ?? null,
      },
    });
    const results = await orchestrator.runAutonomousCycles({
      actorId: String(user.id),
      objectiveIds: parsed.data.objectiveIds,
      maxObjectives: parsed.data.maxObjectives,
      maxCyclesPerObjective: parsed.data.maxCyclesPerObjective,
    });
    return c.json({
      ok: true,
      count: results.length,
      results: results.map((result) => ({
        cyclesRun: result.cyclesRun,
        stoppedBy: result.stoppedBy,
        objective: serializeObjective(result.objective),
      })),
    });
  } catch (error) { return unavailable(c, error); }
});
