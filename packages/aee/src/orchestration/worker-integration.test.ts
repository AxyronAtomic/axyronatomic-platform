import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDb,
  createSqliteAeeOrchestrationStore,
  createSqliteAeeWorkerQueue,
  migrateSchema,
  users,
} from "@axyron/db";
import { AeeOrchestrator } from "./orchestrator.ts";
import { AeeResultVerifier } from "./verification.ts";
import { createWorkerTaskHandlers } from "./worker-handlers.ts";
import { AeeWorkerOrganization } from "../workers/organization.ts";
import { createAeeEngineInvoker } from "../workers/engine-adapter.ts";
import type { AeeWorkerTask } from "@axyron/aee-contracts";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-worker-int-"));
  const file = path.join(dir, "aee.sqlite");
  const created = createDb(file);
  created.sqlite.pragma("busy_timeout = 10000");
  migrateSchema(created.sqlite);
  created.db.insert(users).values({
    id: "admin-int",
    email: `admin-int-${Date.now()}@test.local`,
    passwordHash: "not-used",
    role: "admin",
    status: "active",
    emailVerifiedAt: new Date(),
    termsAcceptedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  }).run();
  const queue = createSqliteAeeWorkerQueue(created.sqlite);
  const store = createSqliteAeeOrchestrationStore(created.sqlite);
  let tick = Date.parse("2030-01-01T00:00:00.000Z");
  const now = () => new Date(tick);
  const makeOrchestrator = () => {
    const organization = new AeeWorkerOrganization({
      invoker: createAeeEngineInvoker({ db: created.db, actorId: "admin-int" }),
      clock: now,
    });
    return new AeeOrchestrator({
      store,
      queue,
      handlers: createWorkerTaskHandlers(organization, { now }),
      now,
      maxParallel: 4,
    });
  };
  let orchestrator = makeOrchestrator();
  return {
    file,
    sqlite: created.sqlite,
    database: created.db,
    queue,
    store,
    get orchestrator() { return orchestrator; },
    advance(ms = 1_000) { tick += ms; },
    restart() { orchestrator = makeOrchestrator(); return orchestrator; },
    close() {
      created.sqlite.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function enableWorkers(f: ReturnType<typeof fixture>) {
  await f.orchestrator.installWorkerCatalog();
  for (const worker of f.queue.listWorkers(100) as any[]) {
    f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
  }
}

function genericObjective(key: string) {
  return {
    actorId: "admin-int",
    title: "Analyze platform status",
    description: "Analyze objective and produce a verified plan.",
    kind: "generic",
    priority: 70,
    maxCycles: 12,
    metadata: { constraints: ["local_deterministic", "no_real_side_effects"] },
    idempotencyKey: key,
  };
}

test("central orchestrator executes every planned task through a real worker contract", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective(genericObjective("worker-integration-1"));
    assert.deepEqual(
      planned.tasks.map((task) => task.preferredWorkerId),
      ["worker-08", "worker-21", "worker-01", "worker-30"],
    );
    const result = await f.orchestrator.runObjective({
      objectiveId: planned.objective.id,
      actorId: "admin-int",
      maxCycles: 12,
    });
    assert.equal(result.objective.status, "completed");
    assert.equal(result.snapshot.progress.percent, 100);
    assert.ok(result.snapshot.tasks.every((task) => task.status === "completed"));
    assert.deepEqual(
      result.snapshot.tasks.map((task) => task.workerId),
      ["worker-08", "worker-21", "worker-01", "worker-30"],
    );
    const queueTasks = f.queue.listTasks() as any[];
    assert.equal(queueTasks.length, 4);
    assert.ok(queueTasks.every((task) => task.status === "completed" && task.attempts === 1));
    const assigned = result.snapshot.events.filter((event) => event.kind === "task.assigned");
    assert.equal(assigned.length, 4);
    assert.ok(assigned.every((event) => typeof event.payload.fencingToken === "number"));
    const metrics = await f.orchestrator.health();
    assert.equal(metrics.status, "ok");
    assert.equal(metrics.deadLetters, 0);
    assert.equal(metrics.tasksByStatus.completed, 4);
  } finally { f.close(); }
});

test("coordination messages survive restart, are idempotent and enforce team ACLs", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective(genericObjective("worker-message-1"));
    const first = await f.orchestrator.sendWorkerMessage({
      objectiveId: planned.objective.id,
      fromWorkerId: "worker-01",
      toWorkerId: "worker-02",
      kind: "delegation",
      idempotencyKey: "message-idem-1",
      payload: { note: "plan ready" },
    });
    const duplicate = await f.orchestrator.sendWorkerMessage({
      objectiveId: planned.objective.id,
      fromWorkerId: "worker-01",
      toWorkerId: "worker-02",
      kind: "delegation",
      idempotencyKey: "message-idem-1",
      payload: { note: "plan ready" },
    });
    assert.equal(duplicate.messageId, first.messageId);
    const restarted = f.restart();
    const messages = await restarted.listWorkerMessages(planned.objective.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.payload.note, "plan ready");
    await assert.rejects(
      restarted.sendWorkerMessage({
        objectiveId: planned.objective.id,
        fromWorkerId: "worker-07",
        toWorkerId: "worker-14",
        idempotencyKey: "message-idem-denied",
      }),
      /worker_collaboration_denied/,
    );
  } finally { f.close(); }
});

test("supervisor revalidates objective snapshots after a concurrent pause", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective(genericObjective("worker-supervisor-pause-snapshot-1"));
    const originalList = f.store.listObjectives.bind(f.store);
    let paused = false;
    f.store.listObjectives = async (limit: number) => {
      const rows = await originalList(limit);
      if (!paused) {
        paused = true;
        await f.orchestrator.pause({
          objectiveId: planned.objective.id,
          actorId: "admin-int",
          reason: "pause_after_supervisor_snapshot",
        });
      }
      return rows;
    };

    const summary = await f.orchestrator.supervise({ actorId: "admin-int" });
    assert.equal(summary.reconciledTasks, 0);
    const final = await f.orchestrator.getSnapshot(planned.objective.id);
    assert.equal(final.objective.status, "paused");
    assert.equal(final.objective.cyclesExecuted, 0);
    assert.ok(final.tasks.every((task) => task.status === "pending"));
  } finally { f.close(); }
});

test("supervisor reconciles queue completion after process death before orchestration ACK", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective(genericObjective("worker-ack-recovery-1"));
    const task = planned.tasks[0]!;
    const at = new Date("2030-01-01T00:00:00.000Z");
    const queued: AeeWorkerTask = {
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: { ...task.payload },
      createdAt: at,
      deadlineAt: new Date(at.getTime() + 60_000),
    };
    f.queue.enqueue(queued, 3);
    const assignment = f.queue.claimTask(task.id, "worker-08", at, 10_000) as any;
    assert.ok(assignment);
    const result = {
      taskId: task.id,
      workerId: "worker-08",
      objectiveId: planned.objective.id,
      summary: "durable completion before orchestration acknowledgement",
      ok: true,
      mode: "deterministic_local",
      checks: { durableRecovery: true },
    };
    f.queue.complete(task.id, assignment, result, at);
    const before = f.store.getTask(task.id) as any;
    assert.equal(before.status, "pending");
    const summary = await f.orchestrator.supervise({ actorId: "admin-int" });
    assert.ok(summary.recoveredTasks >= 1);
    const after = f.store.getTask(task.id) as any;
    assert.equal(after.status, "completed");
    assert.equal(after.resultHash, AeeResultVerifier.hashResult(result));
    assert.equal((f.queue.getTask(task.id) as any).status, "completed");
  } finally { f.close(); }
});

test("supervisor expires an objective before reconciling late queue completion", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective({
      ...genericObjective("worker-supervisor-objective-deadline-1"),
      deadlineAt: new Date("2030-01-01T00:00:10.000Z"),
    });
    const task = planned.tasks[0]!;
    const at = new Date("2030-01-01T00:00:00.000Z");
    const queued: AeeWorkerTask = {
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: { ...task.payload },
      createdAt: at,
      deadlineAt: new Date("2030-01-01T00:01:00.000Z"),
    };
    f.queue.enqueue(queued, 3);
    const assignment = f.queue.claimTask(task.id, "worker-08", at, 10_000) as any;
    assert.ok(assignment);
    const result = {
      taskId: task.id,
      workerId: "worker-08",
      objectiveId: planned.objective.id,
      summary: "late queue completion after objective deadline",
    };
    f.queue.complete(task.id, assignment, result, at);

    f.advance(20_000);
    const summary = await f.orchestrator.supervise({ actorId: "admin-int" });

    assert.equal(summary.terminalObjectives, 1);
    const final = await f.orchestrator.getSnapshot(planned.objective.id);
    assert.equal(final.objective.status, "failed");
    assert.equal(final.objective.version, 2);
    assert.equal(final.tasks[0]?.status, "pending");
    assert.equal(final.events.some((event) =>
      event.kind === "objective_failed" && event.payload.reason === "objective_deadline_exceeded"), true);
  } finally { f.close(); }
});

test("concurrent supervisors recover a completed queue task exactly once", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective(genericObjective("worker-supervisor-concurrent-1"));
    const task = planned.tasks[0]!;
    const at = new Date("2030-01-01T00:00:00.000Z");
    const queued: AeeWorkerTask = {
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: { ...task.payload },
      createdAt: at,
      deadlineAt: new Date(at.getTime() + 60_000),
    };
    f.queue.enqueue(queued, 3);
    const assignment = f.queue.claimTask(task.id, "worker-08", at, 10_000) as any;
    assert.ok(assignment);
    const result = {
      taskId: task.id,
      workerId: "worker-08",
      objectiveId: planned.objective.id,
      summary: "concurrent supervisor recovery",
      ok: true,
      mode: "deterministic_local",
      checks: { durableRecovery: true },
    };
    f.queue.complete(task.id, assignment, result, at);

    const [first, second] = await Promise.all([
      f.orchestrator.supervise({ actorId: "admin-int" }),
      f.orchestrator.supervise({ actorId: "admin-int" }),
    ]);
    assert.equal(first.recoveredTasks + second.recoveredTasks, 1);

    const after = f.store.getTask(task.id) as any;
    assert.equal(after.status, "completed");
    assert.equal(after.resultHash, AeeResultVerifier.hashResult(result));
    const events = (await f.store.listEvents(planned.objective.id, 200))
      .filter((event) => event.taskId === task.id && event.kind === "task.completed");
    assert.equal(events.length, 1);
  } finally { f.close(); }
});

test("supervisor reaps expired leases and repairs durable task state", async () => {
  const f = fixture();
  try {
    await enableWorkers(f);
    const planned = await f.orchestrator.submitObjective(genericObjective("worker-supervisor-1"));
    const task = planned.tasks[0]!;
    const at = new Date("2030-01-01T00:00:00.000Z");
    const queued: AeeWorkerTask = {
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: { ...task.payload },
      createdAt: at,
      deadlineAt: new Date(at.getTime() + 60_000),
    };
    f.queue.enqueue(queued, 3);
    const assignment = f.queue.claimTask(task.id, "worker-08", at, 10) as any;
    assert.ok(assignment);
    const current = f.store.getTask(task.id) as any;
    assert.equal(f.store.updateTask(task.id, current.version, {
      status: "running",
      workerId: "worker-08",
      queueTaskId: task.id,
      updatedAt: at,
    }), true);
    f.advance(5_000);
    const summary = await f.orchestrator.supervise({ actorId: "admin-int" });
    assert.ok(summary.leasesReaped >= 1);
    assert.ok(summary.reconciledTasks >= 1);
    const queueTask = f.queue.getTask(task.id) as any;
    assert.equal(queueTask.status, "queued");
    const stored = f.store.getTask(task.id) as any;
    assert.equal(stored.status, "queued");
    const health = await f.orchestrator.health();
    assert.equal(health.staleLeases, 0);
  } finally { f.close(); }
});
