import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  createIsolatedPgPool,
  loadCorePgMigrations,
  migratePostgresPool,
} from "../migrate-postgres.ts";
import { createPostgresAeeOrchestrationStore } from "./postgres/orchestration-store.ts";
import { createPostgresAeeWorkerQueue } from "./postgres/worker-queue.ts";
import { AeeOrchestrator } from "../../../aee/src/orchestration/orchestrator.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

test("PostgreSQL migration set includes durable orchestration tables after worker runtime migrations", () => {
  const migrations = loadCorePgMigrations();
  const ids = migrations.map((migration) => migration.id);
  assert.equal(new Set(ids).size, ids.length);
  const workerReceipts = ids.indexOf("0017_aee_worker_event_receipts");
  const orchestration = ids.indexOf("0020_aee_orchestration");
  const memoryCompatibility = ids.indexOf("0019_aee_worker_memory_team_compatibility");
  assert.ok(workerReceipts >= 0);
  assert.ok(orchestration > workerReceipts);
  assert.ok(memoryCompatibility > workerReceipts);
  const sql = migrations[orchestration]!.sql;
  assert.match(sql, /CREATE TABLE IF NOT EXISTS aee_objectives/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS aee_objective_tasks/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS aee_objective_events/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS aee_objective_decisions/);
});

async function withDatabase(fn: (pool: Pool) => Promise<void>) {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    await fn(pool);
  } finally {
    await pool.end();
  }
}

async function createUser(pool: Pool) {
  const id = randomUUID();
  const now = new Date();
  await pool.query(
    `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
     VALUES ($1,$2,'test-hash','admin','active',$3,$3,$3)`,
    [id, `${id}@orchestration.integration.test`, now],
  );
  return id;
}

function buildOrchestrator(pool: Pool) {
  return new AeeOrchestrator({
    store: createPostgresAeeOrchestrationStore(pool),
    queue: createPostgresAeeWorkerQueue(pool),
    maxParallel: 2,
    defaultMaxCycles: 12,
  });
}

async function enableWorkers(orchestrator: AeeOrchestrator, pool: Pool) {
  await orchestrator.installWorkerCatalog();
  await pool.query("UPDATE aee_workers SET status='enabled' WHERE status='registered'");
}

test("PostgreSQL orchestrator persists objectives, assignments, events and messages", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async (pool) => {
    const actorId = await createUser(pool);
    const orchestrator = buildOrchestrator(pool);
    await enableWorkers(orchestrator, pool);
    const planned = await orchestrator.submitObjective({
      actorId,
      title: "Analyze platform status",
      description: "Analyze objective and produce a verified plan.",
      kind: "generic",
      priority: 70,
      maxCycles: 12,
      metadata: { constraints: ["local_deterministic"] },
      idempotencyKey: `pg-objective-${randomUUID()}`,
    });
    const result = await orchestrator.runObjective({
      objectiveId: planned.objective.id,
      actorId,
      maxCycles: 12,
    });
    assert.equal(result.objective.status, "completed");
    assert.equal(result.snapshot.progress.percent, 100);
    const queueRows = await pool.query(
      "SELECT status, attempts FROM aee_worker_tasks WHERE id LIKE $1",
      [`${planned.objective.id}:%`],
    );
    assert.equal(queueRows.rowCount, 4);
    assert.ok(queueRows.rows.every((row) => row.status === "completed" && Number(row.attempts) === 1));
    const events = await pool.query(
      "SELECT kind, payload_json FROM aee_objective_events WHERE objective_id=$1 ORDER BY created_at_ms ASC",
      [planned.objective.id],
    );
    const assigned = events.rows.filter((row) => row.kind === "task.assigned");
    assert.equal(assigned.length, 4);
    assert.ok(assigned.every((row) => Number(row.payload_json.fencingToken) > 0));
    const message = await orchestrator.sendWorkerMessage({
      objectiveId: planned.objective.id,
      fromWorkerId: "worker-01",
      toWorkerId: "worker-02",
      kind: "result",
      idempotencyKey: `pg-message-${randomUUID()}`,
      payload: { result: "stored" },
    });
    const reopened = buildOrchestrator(pool);
    const messages = await reopened.listWorkerMessages(planned.objective.id);
    assert.equal(messages.length, 1);
    assert.equal(messages[0]?.messageId, message.messageId);
    const health = await reopened.health();
    assert.ok(health.tasksByStatus.completed >= 4);
    assert.ok(health.workers >= 30);
  });
});

test("PostgreSQL concurrent idempotent submissions converge on one objective", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async (pool) => {
    const actorId = await createUser(pool);
    const first = buildOrchestrator(pool);
    const second = buildOrchestrator(pool);
    const idempotencyKey = `pg-idempotent-race-${randomUUID()}`;
    const input = {
      actorId,
      title: "Concurrent idempotent objective",
      description: "Two submissions must converge on the same durable objective.",
      kind: "generic",
      priority: 70 as const,
      maxCycles: 12,
      metadata: { constraints: ["local_deterministic"] },
      idempotencyKey,
    };
    const [left, right] = await Promise.all([
      first.submitObjective(input),
      second.submitObjective(input),
    ]);
    assert.equal(left.objective.id, right.objective.id);
    const rows = await pool.query(
      "SELECT id, COUNT(*) OVER()::int AS total FROM aee_objectives WHERE actor_id=$1 AND idempotency_key=$2",
      [actorId, idempotencyKey],
    );
    assert.equal(rows.rowCount, 1);
    assert.equal(Number(rows.rows[0].total), 1);
  });
});

test("PostgreSQL orchestrators coordinate concurrently with fenced, non-duplicated execution", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async (pool) => {
    const actorId = await createUser(pool);
    const first = buildOrchestrator(pool);
    const second = buildOrchestrator(pool);
    await enableWorkers(first, pool);
    const planned = await first.submitObjective({
      actorId,
      title: "Analyze platform status",
      description: "Analyze objective and produce a verified plan.",
      kind: "generic",
      priority: 70,
      maxCycles: 12,
      metadata: { constraints: ["local_deterministic"] },
      idempotencyKey: `pg-concurrent-${randomUUID()}`,
    });
    const [left, right] = await Promise.all([
      first.runObjective({ objectiveId: planned.objective.id, actorId, maxCycles: 12 }),
      second.runObjective({ objectiveId: planned.objective.id, actorId, maxCycles: 12 }),
    ]);
    assert.ok([left.objective.status, right.objective.status].includes("completed"));
    const snapshot = await first.getSnapshot(planned.objective.id);
    assert.equal(snapshot.objective.status, "completed");
    assert.equal(snapshot.progress.completed, 4);
    const queueRows = await pool.query(
      "SELECT status, attempts, result_json FROM aee_worker_tasks WHERE id LIKE $1",
      [`${planned.objective.id}:%`],
    );
    assert.equal(queueRows.rowCount, 4);
    assert.ok(queueRows.rows.every((row) => row.status === "completed" && Number(row.attempts) === 1));
    const hashes = new Set(queueRows.rows.map((row) => row.result_json?.resultHash));
    assert.equal(hashes.size, 4);
    const events = await pool.query(
      "SELECT COUNT(*)::int AS count FROM aee_objective_events WHERE objective_id=$1 AND kind='task.assigned'",
      [planned.objective.id],
    );
    assert.equal(events.rows[0].count, 4);
  });
});
