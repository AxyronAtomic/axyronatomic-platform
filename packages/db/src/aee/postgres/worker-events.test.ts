import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AeeWorkerDefinition, AeeWorkerTask } from "@axyron/aee-contracts";
import { createPostgresAeeWorkerQueue } from "./worker-queue.ts";
import { createPostgresAeeOutbox } from "./outbox.ts";
import { createPostgresAeeWorkerEventCoordinator } from "./worker-events.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

const worker: AeeWorkerDefinition = {
  id: "worker-pg-event-test", name: "Worker event test", team: "security",
  specialty: "transaction integration", capabilities: ["aee:read", "aee:security_audit"],
  risk: "read_only", prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
};
const now = new Date("2031-01-01T00:00:00.000Z");
function task(id: string): AeeWorkerTask {
  return { id, type: "security_scan", requiredCapabilities: ["aee:security_audit"],
    risk: "read_only", payload: { target: "fixture" }, createdAt: now,
    deadlineAt: new Date(now.getTime() + 60_000) };
}

test("worker completion input validation rejects malformed assignment and event before database access", async () => {
  let connected = false;
  const coordinator = createPostgresAeeWorkerEventCoordinator({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const base = {
    taskId: "task-1",
    assignment: {
      taskId: "task-1", workerId: "worker-1", fencingToken: 1,
      leaseExpiresAt: new Date(now.getTime() + 30_000), assignedAt: now,
    },
    result: { ok: true },
    event: { id: "event-1", team: "security", topic: "worker.task.completed", payload: { ok: true } },
    now,
  };
  for (const input of [
    { ...base, taskId: null as never },
    { ...base, assignment: { ...base.assignment, workerId: null as never } },
    { ...base, assignment: { ...base.assignment, leaseExpiresAt: "invalid" as never } },
    { ...base, event: { ...base.event, topic: null as never } },
    { ...base, event: { ...base.event, id: "e".repeat(201) } },
    { ...base, event: { ...base.event, team: "t".repeat(121) } },
    { ...base, event: { ...base.event, topic: "t".repeat(201) } },
  ]) {
    await assert.rejects(coordinator.completeAndPublish(input), /invalid_worker_completion_event/);
  }
  await assert.rejects(
    coordinator.completeAndPublish({ ...base, event: { ...base.event, maxAttempts: 1001 } }),
    /invalid_outbox_max_attempts/,
  );
  assert.equal(connected, false);
});

test("worker completion serialization rejects executable properties before database access", async () => {
  let connected = false;
  const coordinator = createPostgresAeeWorkerEventCoordinator({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const assignment = {
    taskId: "task-1", workerId: "worker-1", fencingToken: 1,
    leaseExpiresAt: new Date(now.getTime() + 30_000), assignedAt: now,
  };
  let getterInvoked = false;
  const result = Object.defineProperty({}, "value", {
    enumerable: true, get() { getterInvoked = true; return "unsafe"; },
  });
  await assert.rejects(coordinator.completeAndPublish({
    taskId: "task-1", assignment, result,
    event: { id: "event-1", team: "security", topic: "worker.task.completed", payload: { ok: true } },
    now,
  }), /invalid_worker_completion_payload/);
  assert.equal(getterInvoked, false);
  assert.equal(connected, false);
});

test("task completion and outbox event commit atomically", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const outbox = createPostgresAeeOutbox(pool);
    const coordinator = createPostgresAeeWorkerEventCoordinator(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    const taskId = randomUUID();
    await queue.enqueue(task(taskId));
    const lease = await queue.claim(worker.id, now, 30_000);
    assert.ok(lease);
    const eventId = randomUUID();
    await coordinator.completeAndPublish({
      taskId, assignment: lease, result: { ok: true },
      event: { id: eventId, team: "research_evaluation", topic: "worker.task.completed",
        payload: { taskId, workerId: worker.id } },
      now: new Date(now.getTime() + 1),
    });
    assert.equal((await queue.getTask(taskId))?.status, "completed");
    const events = await outbox.list("pending");
    assert.ok(events.some(event => event.id === eventId && event.topic === "worker.task.completed"));
  } finally { await pool.end(); }
});

test("outbox insert failure rolls back the task completion", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const coordinator = createPostgresAeeWorkerEventCoordinator(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    const taskId = randomUUID();
    await queue.enqueue(task(taskId));
    const lease = await queue.claim(worker.id, now, 30_000);
    assert.ok(lease);
    const duplicateEventId = randomUUID();
    const outbox = createPostgresAeeOutbox(pool);
    await outbox.publish({ id: duplicateEventId, team: "security", topic: "existing", payload: {}, now });
    await assert.rejects(coordinator.completeAndPublish({
      taskId, assignment: lease, result: { ok: true },
      event: { id: duplicateEventId, team: "security", topic: "duplicate", payload: {} },
      now: new Date(now.getTime() + 1),
    }));
    assert.equal((await queue.getTask(taskId))?.status, "leased");
  } finally { await pool.end(); }
});
