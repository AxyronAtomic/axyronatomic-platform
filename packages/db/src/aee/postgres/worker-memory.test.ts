import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AeeWorkerDefinition } from "@axyron/aee-contracts";
import { createPostgresAeeWorkerQueue } from "./worker-queue.ts";
import { createPostgresAeeWorkerMemory } from "./worker-memory.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");
const now = new Date("2032-01-01T00:00:00.000Z");
const worker: AeeWorkerDefinition = {
  id: "worker-memory-test", name: "Memory test worker", team: "security",
  specialty: "memory isolation", capabilities: ["aee:read", "aee:memory:read", "aee:memory:write"],
  risk: "proposal", prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
};

test("worker memory team compatibility migration is loaded exactly once", () => {
  const ids = loadCorePgMigrations().map((migration) => migration.id);
  assert.equal(ids.filter((id) => id === "0019_aee_worker_memory_team_compatibility").length, 1);
});

test("worker memory versions records, verifies hashes and isolates teams", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const memory = createPostgresAeeWorkerMemory(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    const namespace = `security/incident-${randomUUID()}`;
    const first = await memory.put({ workerId: worker.id, namespace, key: "case", content: { status: "open" }, now });
    const second = await memory.put({ workerId: worker.id, namespace, key: "case", content: { status: "closed" }, now: new Date(now.getTime() + 1) });
    assert.equal(first.version, 1);
    assert.equal(second.version, 2);
    assert.equal(second.parentId, first.id);
    assert.deepEqual((await memory.get({ workerId: worker.id, namespace, key: "case" }))?.content, { status: "closed" });
    await assert.rejects(memory.get({ workerId: worker.id, namespace: "reasoning/private", key: "case" }), /namespace_denied/);
  } finally { await pool.end(); }
});

test("worker memory rejects workers without the required capability", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const memory = createPostgresAeeWorkerMemory(pool);
    const restricted = { ...worker, id: "worker-memory-readonly", capabilities: ["aee:read"] as const };
    await queue.registerWorker(restricted, "registered", now);
    await queue.transitionWorkerStatus(restricted.id, "registered", "enabled", now);
    await memory.assertWorkerCapability(restricted.id, "security", "aee:read");
    await assert.rejects(
      memory.assertWorkerCapability(restricted.id, "security", "aee:security_audit"),
      /capability_denied/,
    );
    await assert.rejects(memory.put({
      workerId: restricted.id, namespace: "security/private", key: "x", content: {},
    }), /capability_denied/);
  } finally { await pool.end(); }
});

test("worker memory rejects unsafe JSON values before opening a write transaction", async () => {
  let connections = 0;
  const pool = {
    async query() {
      return { rows: [{
        team: "security", status: "enabled",
        definition_json: JSON.stringify({ capabilities: ["aee:memory:write"] }),
      }], rowCount: 1 };
    },
    async connect() { connections += 1; throw new Error("database_write_must_not_start"); },
  };
  const memory = createPostgresAeeWorkerMemory(pool as never);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const accessor = Object.defineProperty({}, "secret", {
    enumerable: true,
    get() { throw new Error("getter_must_not_run"); },
  });
  const sparse = new Array(2);
  const invalidValues = [
    cyclic, accessor, sparse, { value: Number.NaN },
    { value: Number.POSITIVE_INFINITY }, { value: undefined },
    Object.assign(Object.create({ inherited: true }), { own: true }),
    { constructor: "shadowed" },
  ];
  for (const content of invalidValues) {
    await assert.rejects(
      memory.put({
        workerId: worker.id, namespace: "security/private", key: "unsafe",
        content, now,
      }),
      /invalid_worker_memory_content/,
    );
  }
  assert.equal(connections, 0);
});
