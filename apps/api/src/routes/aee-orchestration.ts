import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod/v3";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth, requirePermission } from "../middleware/auth.ts";
import { AuthorizationError, AuthorizationService, AeeOrchestrator } from "@axyron/aee";
import {
  createPostgresAeeOrchestrationStore,
  createPostgresAeeWorkerQueue,
  createSqliteAeeOrchestrationStore,
  createSqliteAeeWorkerQueue,
} from "@axyron/db";
import { getGovernanceStore, initState, isPostgresRuntime, state } from "../lib/state.ts";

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
  };
  if (known[message]) return c.json({ ok: false, error: message }, known[message]);
  return c.json({ ok: false, error: "aee_orchestration_operation_failed" }, 503);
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

async function getOrchestrator() {
  await initState();
  if (isPostgresRuntime()) {
    const pg = state.pg;
    return new AeeOrchestrator({
      store: createPostgresAeeOrchestrationStore(pg),
      queue: createPostgresAeeWorkerQueue(pg),
    });
  }
  return new AeeOrchestrator({
    store: createSqliteAeeOrchestrationStore(state.sqlite),
    queue: createSqliteAeeWorkerQueue(state.sqlite),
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

aeeOrchestration.get("/objectives", async (c) => {
  try {
    const limitRaw = c.req.query("limit");
    const limit = limitRaw === undefined ? 50 : Number(limitRaw);
    const orchestrator = await getOrchestrator();
    const objectives = await orchestrator.listObjectives(Number.isSafeInteger(limit) ? limit : 50);
    return c.json({ ok: true, count: objectives.length, objectives: objectives.map(serializeObjective) });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.post("/objectives", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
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
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues }, 400);
  try {
    const deadlineAt = parsed.data.deadlineAt ? new Date(parsed.data.deadlineAt) : null;
    const payload = {
      title: parsed.data.title,
      description: parsed.data.description,
      kind: parsed.data.kind ?? "generic",
      priority: parsed.data.priority ?? 50,
      idempotencyKey: parsed.data.idempotencyKey,
    };
    await consume({
      requestId: parsed.data.authorizationRequestId,
      actorId: String(user.id),
      nonce: parsed.data.authorizationNonce,
      action: "objective_submit",
      resource: { type: "aee_objective", id: parsed.data.idempotencyKey },
      payload,
    });
    const orchestrator = await getOrchestrator();
    const snapshot = await orchestrator.submitObjective({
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
    });
    return c.json({ ok: true, snapshot: serializeSnapshot(snapshot) }, 201);
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.get("/objectives/:id", async (c) => {
  try {
    const orchestrator = await getOrchestrator();
    const snapshot = await orchestrator.getSnapshot(c.req.param("id"));
    return c.json({ ok: true, snapshot: serializeSnapshot(snapshot) });
  } catch (error) { return unavailable(c, error); }
});

aeeOrchestration.post("/objectives/:id/run", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ maxCycles: z.number().int().min(1).max(1000).optional() }).merge(authZ).strict().safeParse(body ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues }, 400);
  try {
    const objectiveId = c.req.param("id");
    await consume({
      requestId: parsed.data.authorizationRequestId,
      actorId: String(user.id),
      nonce: parsed.data.authorizationNonce,
      action: "objective_run",
      resource: { type: "aee_objective", id: objectiveId },
      payload: { objectiveId, maxCycles: parsed.data.maxCycles ?? 8 },
    });
    const orchestrator = await getOrchestrator();
    await orchestrator.installWorkerCatalog();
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
    const user = c.get("user");
    const body = await c.req.json().catch(() => null);
    const parsed = interruptZ.safeParse(body);
    if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues }, 400);
    try {
      const objectiveId = c.req.param("id");
      await consume({
        requestId: parsed.data.authorizationRequestId,
        actorId: String(user.id),
        nonce: parsed.data.authorizationNonce,
        action: `objective_${action}`,
        resource: { type: "aee_objective", id: objectiveId },
        payload: { objectiveId, reason: parsed.data.reason },
      });
      const orchestrator = await getOrchestrator();
      const objective = await orchestrator[action]({ objectiveId, actorId: String(user.id), reason: parsed.data.reason });
      return c.json({ ok: true, objective: serializeObjective(objective) });
    } catch (error) { return unavailable(c, error); }
  });
}

aeeOrchestration.post("/cycles/run", requirePermission("admin:write"), async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({
    objectiveIds: z.array(z.string().min(1).max(200)).max(200).optional(),
    maxObjectives: z.number().int().min(1).max(200).optional(),
    maxCyclesPerObjective: z.number().int().min(1).max(100).optional(),
  }).merge(authZ).strict().safeParse(body ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_request", issues: parsed.error.issues }, 400);
  try {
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
    const orchestrator = await getOrchestrator();
    await orchestrator.installWorkerCatalog();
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
