import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { migrateSchema, createSqliteAeeWorkerQueue } from "@axyron/db";
import { AeeRuleBasedPlanner } from "./planner.ts";
import { InMemoryAeeOrchestrationStore } from "./memory-store.ts";
import { AeeOrchestrator } from "./orchestrator.ts";
import type { AeeObjectiveRecord, AeeOrchestrationStore } from "@axyron/aee-contracts";

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-orch-"));
  const file = path.join(dir, "aee.sqlite");
  const sqlite = new Database(file);
  migrateSchema(sqlite);
  const queue = createSqliteAeeWorkerQueue(sqlite);
  const store = new InMemoryAeeOrchestrationStore();
  let tick = Date.parse("2030-01-01T00:00:00.000Z");
  let seq = 0;
  const orchestrator = new AeeOrchestrator({
    store,
    queue,
    now: () => new Date(tick),
    nextId: () => `id-${++seq}`,
    maxParallel: 4,
    defaultMaxCycles: 12,
  });
  return {
    orchestrator, queue, store, sqlite, dir,
    now: () => new Date(tick),
    advance(ms = 1000) { tick += ms; },
    close() { sqlite.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

function baseObjective(overrides: Partial<AeeObjectiveRecord["metadata"]> = {}) {
  return {
    actorId: "admin-1",
    title: "Analyze platform status",
    description: "Analyze objective and produce a verified plan.",
    kind: "generic",
    priority: 70,
    maxCycles: 12,
    metadata: { constraints: ["local_deterministic", "no_real_side_effects"], ...overrides },
    idempotencyKey: "objective-generic-1",
  };
}

test("supervision preserves pending planning tasks without durable queue records", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({ constraints: ["traceable"] }));
    const before = f.store.listTasks(snapshot.objective.id, 500);
    assert.ok(before.length > 0);
    assert.ok(before.every((task) => task.status === "pending"));
    assert.equal(f.queue.listTasks().length, 0);

    const summary = await f.orchestrator.supervise({ actorId: "admin-1" });
    assert.equal(summary.staleTasks, 0);
    const after = f.store.listTasks(snapshot.objective.id, 500);
    assert.equal(after.length, before.length);
    assert.ok(after.every((task) => task.status === "pending"));
    assert.ok(after.every((task) => task.error === null));
  } finally { f.close(); }
});

test("submits, decomposes and runs a generic objective to completion", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    const workers = f.queue.listWorkers(100);
    for (const worker of workers) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }
    const snapshot = await f.orchestrator.submitObjective(baseObjective());
    assert.equal(snapshot.objective.status, "planned");
    assert.equal(snapshot.progress.total, 4);
    const result = await f.orchestrator.runObjective({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      maxCycles: 12,
    });
    assert.equal(result.objective.status, "completed");
    assert.equal(result.snapshot.progress.completed, 4);
    assert.equal(result.snapshot.progress.percent, 100);
    assert.ok(result.snapshot.tasks.every((task) => task.status === "completed"));
    assert.ok(result.snapshot.tasks.every((task) => typeof task.resultHash === "string"));
    assert.ok(result.snapshot.decisions.some((decision) => decision.kind === "objective_completed"));
  } finally { f.close(); }
});

test("submits explicit dependent steps and preserves DAG ordering", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    const workers = f.queue.listWorkers(100);
    for (const worker of workers) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }
    const snapshot = await f.orchestrator.submitObjective({
      actorId: "admin-1",
      title: "Research with explicit plan",
      description: "Use explicit decomposition and verify outputs.",
      kind: "research",
      priority: 80,
      maxCycles: 12,
      metadata: {
        constraints: ["traceable"],
        steps: [
          { key: "collect", type: "source_research", title: "Collect", requiredCapabilities: ["aee:read", "aee:research"], risk: "read_only", payload: { sources: ["https://example.com/a"] } },
          { key: "analyze", type: "technical_analysis", title: "Analyze", requiredCapabilities: ["aee:read", "aee:research", "aee:analyze"], risk: "read_only", dependsOn: ["collect"] },
        ],
        independentReview: true,
      },
      idempotencyKey: "objective-explicit-1",
    });
    const collect = snapshot.tasks.find((task) => task.key === "collect");
    const analyze = snapshot.tasks.find((task) => task.key === "analyze");
    const verify = snapshot.tasks.find((task) => task.key === "verify");
    assert.ok(collect && analyze && verify);
    assert.deepEqual([...analyze.dependsOn], [collect.id]);
    assert.ok(verify.dependsOn.includes(analyze.id));
    const result = await f.orchestrator.runObjective({ objectiveId: snapshot.objective.id, actorId: "admin-1", maxCycles: 12 });
    assert.equal(result.objective.status, "completed");
  } finally { f.close(); }
});

test("blocks when no eligible enabled worker exists and resumes after enablement", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    const snapshot = await f.orchestrator.submitObjective(baseObjective({ constraints: ["traceable"] }));
    const first = await f.orchestrator.runObjective({ objectiveId: snapshot.objective.id, actorId: "admin-1", maxCycles: 2 });
    assert.equal(first.objective.status, "blocked");
    const workers = f.queue.listWorkers(100);
    for (const worker of workers) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:01.000Z"));
    }
    const resumed = await f.orchestrator.runObjective({ objectiveId: snapshot.objective.id, actorId: "admin-1", maxCycles: 12 });
    assert.equal(resumed.objective.status, "completed");
  } finally { f.close(); }
});

test("pause and cancel interrupt objective coordination without deleting audit records", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    const snapshot = await f.orchestrator.submitObjective(baseObjective({ constraints: ["traceable"] }));
    await f.orchestrator.pause({ objectiveId: snapshot.objective.id, actorId: "admin-1", reason: "operator_pause" });
    const paused = await f.orchestrator.runObjective({ objectiveId: snapshot.objective.id, actorId: "admin-1", maxCycles: 1 });
    assert.equal(paused.stoppedBy, "paused");
    await f.orchestrator.resume({ objectiveId: snapshot.objective.id, actorId: "admin-1", reason: "operator_resume" });
    await f.orchestrator.cancel({ objectiveId: snapshot.objective.id, actorId: "admin-1", reason: "operator_cancel" });
    const canceled = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(canceled.objective.status, "canceled");
    assert.ok(canceled.tasks.every((task) => task.status === "canceled" || task.status === "completed"));
    assert.ok(canceled.decisions.length >= 3);
  } finally { f.close(); }
});

test("rejects cyclic explicit plans", async () => {
  const f = fixture();
  try {
    await assert.rejects(() => f.orchestrator.submitObjective({
      actorId: "admin-1",
      title: "Cyclic",
      description: "Invalid dependency cycle.",
      kind: "generic",
      metadata: {
        steps: [
          { key: "a", type: "objective_analysis", title: "A", requiredCapabilities: ["aee:read", "aee:analyze"], risk: "read_only", dependsOn: ["b"] },
          { key: "b", type: "objective_analysis", title: "B", requiredCapabilities: ["aee:read", "aee:analyze"], risk: "read_only", dependsOn: ["a"] },
        ],
      },
      idempotencyKey: "objective-cycle-1",
    }), /dependency_cycle/);
  } finally { f.close(); }
});

test("resume and concurrent ticks consume exactly one cycle", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    for (const worker of f.queue.listWorkers(100)) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }

    const snapshot = await f.orchestrator.submitObjective(baseObjective({ constraints: ["traceable"] }));
    await f.orchestrator.pause({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "prepare_resume_race",
    });

    const second = new AeeOrchestrator({
      store: f.store,
      queue: f.queue,
      now: () => new Date("2030-01-01T00:00:00.000Z"),
      nextId: (() => { let seq = 0; return () => "resume-second-" + (++seq); })(),
      maxParallel: 4,
      defaultMaxCycles: 12,
    });

    const resumed = await f.orchestrator.resume({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "operator_resume",
    });
    assert.equal(resumed.status, "planned");

    const [first, secondTick] = await Promise.all([
      f.orchestrator.tick(snapshot.objective.id, "admin-1"),
      second.tick(snapshot.objective.id, "admin-2"),
    ]);

    assert.equal(first.objective.id, snapshot.objective.id);
    assert.equal(secondTick.objective.id, snapshot.objective.id);
    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.cyclesExecuted, 1);
    assert.equal(final.objective.status, "running");
    assert.equal(final.progress.completed, 1);
  } finally { f.close(); }
});

test("fences concurrent resume and cancel so terminal cancellation cannot be overwritten", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({
      constraints: ["traceable"],
    }));
    await f.orchestrator.pause({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "prepare_terminal_race",
    });

    const second = new AeeOrchestrator({
      store: f.store,
      queue: f.queue,
      now: () => new Date("2030-01-01T00:00:00.000Z"),
      nextId: (() => { let seq = 0; return () => "terminal-race-" + (++seq); })(),
      maxParallel: 4,
      defaultMaxCycles: 12,
    });

    const outcomes = await Promise.allSettled([
      f.orchestrator.resume({
        objectiveId: snapshot.objective.id,
        actorId: "admin-1",
        reason: "resume_race",
      }),
      second.cancel({
        objectiveId: snapshot.objective.id,
        actorId: "admin-2",
        reason: "cancel_race",
      }),
    ]);

    assert.equal(outcomes[1]?.status, "fulfilled");
    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.status, "canceled");

    await assert.rejects(
      () => f.orchestrator.resume({
        objectiveId: snapshot.objective.id,
        actorId: "admin-1",
        reason: "stale_resume_after_cancel",
      }),
      /objective_not_paused|objective_terminal/,
    );
  } finally { f.close(); }
});

test("autonomous scheduler revalidates stale runnable snapshots after pause", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({
      constraints: ["traceable"],
    }));
    const originalList = f.store.listObjectives.bind(f.store);
    let paused = false;
    (f.store as AeeOrchestrationStore).listObjectives = async (limit) => {
      const rows = await originalList(limit);
      if (!paused) {
        paused = true;
        await f.orchestrator.pause({
          objectiveId: snapshot.objective.id,
          actorId: "admin-2",
          reason: "pause_during_scheduler_snapshot",
        });
      }
      return rows;
    };

    const results = await f.orchestrator.runAutonomousCycles({
      actorId: "admin-1",
      maxObjectives: 1,
      maxCyclesPerObjective: 2,
    });

    assert.equal(results.length, 0);
    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.status, "paused");
    assert.equal(final.objective.cyclesExecuted, 0);
  } finally { f.close(); }
});

test("fences concurrent orchestration ticks with a single objective version", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    for (const worker of f.queue.listWorkers(100)) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }

    const second = new AeeOrchestrator({
      store: f.store,
      queue: f.queue,
      now: () => new Date("2030-01-01T00:00:00.000Z"),
      nextId: (() => { let seq = 0; return () => "second-" + (++seq); })(),
      maxParallel: 4,
      defaultMaxCycles: 12,
    });

    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const handler = async () => {
      started += 1;
      await gate;
      return {
        ok: true,
        mode: "deterministic_local",
        summary: "concurrent tick test",
        checks: {},
        findings: [],
        metrics: {},
        proposals: [],
        producedAt: new Date().toISOString(),
      };
    };
    f.orchestrator.executionEngine.registerHandler("objective_analysis", handler);
    second.executionEngine.registerHandler("objective_analysis", handler);

    const snapshot = await f.orchestrator.submitObjective({
      ...baseObjective(),
      metadata: {
        constraints: ["traceable"],
        steps: [{
          key: "analyze",
          type: "objective_analysis",
          title: "Analyze",
          requiredCapabilities: ["aee:read", "aee:analyze"],
          risk: "read_only",
        }],
      },
      idempotencyKey: "objective-concurrent-tick-1",
    });

    const firstTick = f.orchestrator.tick(snapshot.objective.id, "admin-1");
    const secondTick = second.tick(snapshot.objective.id, "admin-2");

    for (let i = 0; i < 20 && started === 0; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(started, 1);

    release();
    const [first, secondResult] = await Promise.all([firstTick, secondTick]);
    assert.equal(first.objective.id, snapshot.objective.id);
    assert.equal(secondResult.objective.id, snapshot.objective.id);

    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.cyclesExecuted, 1);
    assert.equal(final.objective.status, "completed");
    assert.equal(final.progress.completed, 1);
    assert.equal(started, 1);
  } finally { f.close(); }
});

test("pause wins against a stale tick outcome and remains paused", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    for (const worker of f.queue.listWorkers(100)) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }

    let handlerStarted = false;
    let releaseHandler!: () => void;
    const handlerGate = new Promise<void>((resolve) => { releaseHandler = resolve; });
    f.orchestrator.executionEngine.registerHandler("objective_analysis", async () => {
      handlerStarted = true;
      await handlerGate;
      return {
        ok: true,
        mode: "deterministic_local",
        summary: "completed after pause race",
        checks: {},
        findings: [],
        metrics: {},
        proposals: [],
        producedAt: new Date().toISOString(),
      };
    });

    const snapshot = await f.orchestrator.submitObjective({
      ...baseObjective(),
      metadata: {
        constraints: ["traceable"],
        steps: [{
          key: "analyze",
          type: "objective_analysis",
          title: "Analyze",
          requiredCapabilities: ["aee:read", "aee:analyze"],
          risk: "read_only",
        }],
      },
      idempotencyKey: "objective-pause-race-1",
    });

    const runPromise = f.orchestrator.runObjective({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      maxCycles: 1,
    });

    for (let i = 0; i < 20 && !handlerStarted; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(handlerStarted, true);

    await f.orchestrator.pause({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "operator_pause_during_execution",
    });
    releaseHandler();

    await runPromise;
    const paused = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(paused.objective.status, "paused");
    assert.equal(paused.tasks[0]?.status, "completed");
    assert.equal(paused.events.some((event) => event.kind === "objective_paused"), true);
    assert.equal(paused.events.some((event) => event.kind === "objective_completed"), false);
  } finally { f.close(); }
});

test("discards a stale worker result when cancellation wins the orchestration race", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    for (const worker of f.queue.listWorkers(100)) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }

    let handlerStarted = false;
    let releaseHandler!: () => void;
    const handlerGate = new Promise<void>((resolve) => { releaseHandler = resolve; });
    f.orchestrator.executionEngine.registerHandler("objective_analysis", async () => {
      handlerStarted = true;
      await handlerGate;
      return {
        ok: true,
        mode: "deterministic_local",
        summary: "completed after cancellation race",
        checks: {
          hasTitle: true,
          hasDescription: true,
          hasActor: true,
          withinPriorityRange: true,
          declaresConstraints: true,
        },
        findings: [],
        metrics: {},
        proposals: [],
        producedAt: new Date().toISOString(),
      };
    });

    const snapshot = await f.orchestrator.submitObjective({
      ...baseObjective(),
      metadata: {
        constraints: ["traceable"],
        steps: [{
          key: "analyze",
          type: "objective_analysis",
          title: "Analyze",
          requiredCapabilities: ["aee:read", "aee:analyze"],
          risk: "read_only",
        }],
      },
      idempotencyKey: "objective-cancel-race-1",
    });

    const runPromise = f.orchestrator.runObjective({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      maxCycles: 1,
    });

    for (let i = 0; i < 20 && !handlerStarted; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(handlerStarted, true);

    await f.orchestrator.cancel({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "operator_cancel_during_execution",
    });
    releaseHandler();

    await runPromise;
    const canceled = await f.orchestrator.getSnapshot(snapshot.objective.id);
    const task = canceled.tasks[0]!;
    assert.equal(canceled.objective.status, "canceled");
    assert.equal(task.status, "canceled");
    assert.equal(canceled.events.some((event) => event.kind === "task.execution_discarded"), true);
    assert.equal(canceled.events.some((event) => event.kind === "task.completed"), false);

    const queueTask = f.queue.getTask(task.id) as any;
    assert.equal(queueTask?.status, "completed");
  } finally { f.close(); }
});

test("resume cannot reactivate a paused objective after its deadline expires", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective({
      ...baseObjective(),
      deadlineAt: new Date("2030-01-01T00:00:05.000Z"),
      idempotencyKey: "objective-resume-expired-1",
    });

    await f.orchestrator.pause({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "operator_pause",
    });

    f.advance(10_000);

    const resumed = await f.orchestrator.resume({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "operator_resume_after_delay",
    });

    assert.equal(resumed.status, "failed");
    assert.equal(resumed.updatedAt.getTime(), f.now().getTime());
    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.status, "failed");
    assert.equal(final.events.some((event) =>
      event.kind === "objective_failed" && event.payload.reason === "objective_deadline_exceeded"), true);
    assert.equal(final.events.some((event) => event.kind === "objective_resumed"), false);
  } finally { f.close(); }
});

test("late worker outcome cannot complete an objective after its deadline expires", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    for (const worker of f.queue.listWorkers(100)) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }

    let releaseHandler!: () => void;
    let handlerStarted = false;
    const handlerGate = new Promise<void>((resolve) => { releaseHandler = resolve; });
    f.orchestrator.executionEngine.registerHandler("objective_analysis", async () => {
      handlerStarted = true;
      await handlerGate;
      return {
        ok: true,
        mode: "deterministic_local",
        summary: "late result after objective deadline",
        checks: {},
        findings: [],
        metrics: {},
        proposals: [],
        producedAt: new Date().toISOString(),
      };
    });

    const snapshot = await f.orchestrator.submitObjective({
      ...baseObjective(),
      deadlineAt: new Date("2030-01-01T00:00:05.000Z"),
      metadata: {
        constraints: ["traceable"],
        steps: [{
          key: "analyze",
          type: "objective_analysis",
          title: "Analyze",
          requiredCapabilities: ["aee:read", "aee:analyze"],
          risk: "read_only",
        }],
      },
      idempotencyKey: "objective-deadline-late-worker-1",
    });

    const runPromise = f.orchestrator.runObjective({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      maxCycles: 1,
    });
    for (let i = 0; i < 20 && !handlerStarted; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(handlerStarted, true);

    f.advance(10_000);
    releaseHandler();
    await runPromise;

    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.status, "failed");
    assert.equal(final.tasks[0]?.status, "failed");
    assert.equal(final.tasks[0]?.error, "objective_deadline_exceeded");
    assert.equal(final.events.some((event) =>
      event.kind === "objective_failed" && event.payload.reason === "objective_deadline_exceeded"), true);
    assert.equal(final.events.some((event) => event.kind === "task.completed"), false);
  } finally { f.close(); }
});

test("objective outcome recomputes progress from durable tasks after a stale snapshot", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({
      constraints: ["traceable"],
    }));
    const originalListTasks = f.store.listTasks.bind(f.store);
    let listTasksCalls = 0;
    let staleInjected = false;
    (f.store as AeeOrchestrationStore).listTasks = async (objectiveId, limit) => {
      listTasksCalls += 1;
      const rows = await originalListTasks(objectiveId, limit);
      // The fifth read is the durable snapshot inside updateObjectiveOutcome().
      // Earlier reads belong to queue reconciliation/dispatch and must remain
      // untouched so this regression actually targets the intended stale-snapshot
      // race at the terminal objective decision boundary.
      if (!staleInjected && listTasksCalls === 5) {
        staleInjected = true;
        const task = rows[0]!;
        assert.equal(f.store.updateTask(task.id, task.version, {
          status: "failed",
          error: "concurrent_failure",
          updatedAt: new Date("2030-01-01T00:00:01.000Z"),
        }), true);
      }
      return rows;
    };

    await f.orchestrator.runObjective({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      maxCycles: 1,
    });

    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(listTasksCalls >= 5, true);
    assert.equal(staleInjected, true);
    assert.notEqual(final.objective.status, "completed");
    assert.equal(final.tasks[0]?.status, "failed");
  } finally { f.close(); }
});

test("objective cancellation retries a task CAS conflict and seals the task", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({
      constraints: ["traceable"],
    }));
    const task = snapshot.tasks[0]!;
    const originalUpdateTask = f.store.updateTask.bind(f.store);
    let injectedConflict = false;
    f.store.updateTask = (id, expectedVersion, patch) => {
      if (!injectedConflict && id === task.id && patch.status === "canceled") {
        injectedConflict = true;
        return false;
      }
      return originalUpdateTask(id, expectedVersion, patch);
    };

    await f.orchestrator.cancel({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "retry_task_cancel_cas",
    });

    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(injectedConflict, true);
    assert.equal(final.objective.status, "canceled");
    assert.equal(final.tasks[0]?.status, "canceled");
    assert.equal(final.tasks[0]?.error, "objective_canceled");
  } finally { f.close(); }
});

test("objective cancellation fences a stale worker even when task cancellation loses its CAS race", async () => {
  const f = fixture();
  try {
    await f.orchestrator.installWorkerCatalog();
    for (const worker of f.queue.listWorkers(100)) {
      f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    }

    let releaseHandler!: () => void;
    let handlerStarted = false;
    const handlerGate = new Promise<void>((resolve) => { releaseHandler = resolve; });
    f.orchestrator.executionEngine.registerHandler("objective_analysis", async () => {
      handlerStarted = true;
      await handlerGate;
      return {
        ok: true,
        mode: "deterministic_local",
        summary: "late result after objective cancellation",
        checks: {},
        findings: [],
        metrics: {},
        proposals: [],
        producedAt: new Date().toISOString(),
      };
    });

    const snapshot = await f.orchestrator.submitObjective({
      ...baseObjective(),
      metadata: {
        constraints: ["traceable"],
        steps: [{
          key: "analyze",
          type: "objective_analysis",
          title: "Analyze",
          requiredCapabilities: ["aee:read", "aee:analyze"],
          risk: "read_only",
        }],
      },
      idempotencyKey: "objective-cancel-task-cas-race-1",
    });

    const runPromise = f.orchestrator.runObjective({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      maxCycles: 1,
    });
    for (let i = 0; i < 20 && !handlerStarted; i += 1) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(handlerStarted, true);

    await f.orchestrator.cancel({
      objectiveId: snapshot.objective.id,
      actorId: "admin-1",
      reason: "operator_cancel_before_task_cas",
    });

    const task = f.store.getTask(snapshot.tasks[0]!.id)!;
    // Simulate another writer winning the task CAS after objective cancellation.
    assert.equal(f.store.updateTask(task.id, task.version, {
      status: "running",
      updatedAt: new Date("2030-01-01T00:00:00.000Z"),
    }), true);

    releaseHandler();
    await runPromise;

    const final = await f.orchestrator.getSnapshot(snapshot.objective.id);
    assert.equal(final.objective.status, "canceled");
    assert.equal(final.tasks[0]?.status, "canceled");
    assert.equal(final.events.some((event) => event.kind === "task.completed"), false);
  } finally { f.close(); }
});

test("supervision does not automatically reset dead-letter retry budget", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({ constraints: ["traceable"] }));
    const task = snapshot.tasks[0]!;
    f.queue.enqueue({
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: { ...task.payload },
      createdAt: new Date("2030-01-01T00:00:00.000Z"),
      deadlineAt: new Date("2030-01-01T00:01:00.000Z"),
    }, 1);
    const worker = "worker-08";
    f.queue.registerWorker({
      id: worker, name: "worker", team: "research", specialty: "test",
      capabilities: [...task.requiredCapabilities], risk: "read_only",
      prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
    }, "registered", new Date("2030-01-01T00:00:00.000Z"));
    f.queue.transitionWorkerStatus(worker, "registered", "enabled", new Date("2030-01-01T00:00:00.000Z"));
    const assignment = f.queue.claimTask(task.id, worker, new Date("2030-01-01T00:00:00.000Z"), 30_000) as any;
    assert.ok(assignment);
    f.queue.fail(task.id, assignment, "terminal_failure", new Date("2030-01-01T00:00:00.001Z"));
    assert.equal((f.queue.getTask(task.id) as any).status, "dead_letter");
    const before = f.queue.getTask(task.id) as any;
    const summary = await f.orchestrator.supervise({ actorId: "admin-1" });
    assert.equal(summary.deadLetteredTasks >= 1, true);
    const after = f.queue.getTask(task.id) as any;
    assert.equal(after.status, "dead_letter");
    assert.equal(after.attempts, before.attempts);
  } finally { f.close(); }
});

test("dead-letter execution mirrors the consumed queue attempt exactly once", async () => {
  const f = fixture();
  try {
    const snapshot = await f.orchestrator.submitObjective(baseObjective({ constraints: ["traceable"] }));
    const task = snapshot.tasks[0]!;
    f.queue.enqueue({
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: { ...task.payload },
      createdAt: task.createdAt,
      deadlineAt: new Date("2030-01-01T00:01:00.000Z"),
    }, 1);
    const worker = "worker-08";
    f.queue.registerWorker({
      id: worker, name: "worker", team: "research", specialty: "test",
      capabilities: [...task.requiredCapabilities], risk: "read_only",
      prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
    }, "registered", task.createdAt);
    f.queue.transitionWorkerStatus(worker, "registered", "enabled", task.createdAt);
    const assignment = f.queue.claimTask(task.id, worker, task.createdAt, 30_000) as any;
    assert.ok(assignment);
    f.queue.fail(task.id, assignment, "terminal_failure", new Date(task.createdAt.getTime() + 1));
    assert.equal((f.queue.getTask(task.id) as any).status, "dead_letter");

    const engine = f.orchestrator.executionEngine;
    const outcome = await engine.execute(task, snapshot.objective, {});
    assert.equal(outcome.kind, "dead_letter");

    // Reconcile through the orchestrator's supervision path.
    await f.orchestrator.supervise({ actorId: "admin-1" });
    const final = f.queue.getTask(task.id) as any;
    const orchestrationTask = f.store.getTask(task.id) as any;
    assert.equal(final.status, "dead_letter");
    assert.equal(orchestrationTask.status, "failed");
    assert.equal(orchestrationTask.attempts, final.attempts);
  } finally { f.close(); }
});

test("idempotent submit returns the same objective for identical request", async () => {
  const f = fixture();
  try {
    const a = await f.orchestrator.submitObjective(baseObjective());
    const b = await f.orchestrator.submitObjective(baseObjective());
    assert.equal(a.objective.id, b.objective.id);
    assert.equal(a.tasks.length, b.tasks.length);
  } finally { f.close(); }
});


test("in-memory objective bundle validation leaves no partial state", () => {
  const store = new InMemoryAeeOrchestrationStore();
  const at = new Date("2030-01-01T00:00:00.000Z");
  const objective: AeeObjectiveRecord = {
    id: "atomic-objective",
    correlationId: "atomic-correlation",
    idempotencyKey: "atomic-idempotency",
    actorId: "admin-1",
    title: "Atomic bundle",
    description: "Validate all records before committing an in-memory objective bundle.",
    kind: "test",
    priority: 50,
    status: "planned",
    maxCycles: 1,
    cyclesExecuted: 0,
    deadlineAt: null,
    metadata: {},
    version: 1,
    createdAt: at,
    updatedAt: at,
  };
  const task = {
    id: "atomic-task",
    objectiveId: "different-objective",
    key: "task",
    type: "objective_analysis",
    title: "Invalid task",
    requiredCapabilities: [],
    risk: "read_only" as const,
    priority: 1,
    dependsOn: [],
    payload: {},
    verification: { required: false, independentReview: false, requiredResultFields: [], maxRetries: 0 },
    preferredWorkerId: null,
    status: "pending" as const,
    attempts: 0,
    workerId: null,
    result: null,
    resultHash: null,
    error: null,
    queueTaskId: null,
    version: 1,
    createdAt: at,
    updatedAt: at,
  };

  assert.throws(() => store.createObjectiveBundle({
    objective,
    tasks: [task],
    events: [],
    decisions: [],
  }), /task_objective_mismatch/);
  assert.equal(store.getObjective(objective.id), null);
  assert.equal(store.findObjectiveByIdempotency(objective.actorId, objective.idempotencyKey), null);
  assert.equal(store.getTask(task.id), null);

  assert.throws(() => store.createObjectiveBundle({
    objective,
    tasks: [{ ...task, objectiveId: objective.id }, { ...task, objectiveId: objective.id }],
    events: [],
    decisions: [],
  }), /task_already_exists/);
  assert.equal(store.getObjective(objective.id), null);
  assert.equal(store.getTask(task.id), null);
});
