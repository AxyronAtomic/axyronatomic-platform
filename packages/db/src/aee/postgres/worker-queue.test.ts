import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AeeWorkerDefinition, AeeWorkerTask } from "@axyron/aee-contracts";
import { createPostgresAeeWorkerQueue, enqueuePostgresAeeWorkerTaskInTransaction, transitionPostgresAeeWorkerStatusInTransaction } from "./worker-queue.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

const worker: AeeWorkerDefinition = {
  id: "worker-pg-test-security", name: "PostgreSQL queue test worker", team: "security",
  specialty: "integration fixture", capabilities: ["aee:read", "aee:security_audit"],
  risk: "read_only", prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
};
const now = new Date("2030-01-01T00:00:00.000Z");
function makeTask(id: string): AeeWorkerTask {
  return {
    id, type: "security_scan", requiredCapabilities: ["aee:security_audit"],
    risk: "read_only", payload: { target: "integration-fixture" },
    createdAt: now, deadlineAt: new Date(now.getTime() + 60_000),
  };
}
async function withQueue(fn: (pool: import("pg").Pool, queue: ReturnType<typeof createPostgresAeeWorkerQueue>) => Promise<void>) {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    await fn(pool, queue);
  } finally { await pool.end(); }
}

test("PostgreSQL lease mutations reject malformed task identifiers before lease lookup", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(queue.complete(null as never, {} as never, {}, now), /stale_or_invalid_worker_lease/);
  assert.deepEqual(statements, ["BEGIN", "ROLLBACK"]);
});

test("PostgreSQL setWorkerStatus rejects malformed requests before querying", async () => {
  let queries = 0;
  const pool = { async query() { queries += 1; return { rows: [], rowCount: 0 }; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(queue.setWorkerStatus(null as never, "enabled"), /invalid_worker_status_request/);
  await assert.rejects(queue.setWorkerStatus(worker.id, "unknown" as never), /invalid_worker_status_request/);
  assert.equal(queries, 0);
});

test("PostgreSQL worker transition rejects malformed identifiers and states before querying", async () => {
  let queries = 0;
  const client = { async query() { queries += 1; return { rows: [], rowCount: 0 }; } };
  await assert.rejects(transitionPostgresAeeWorkerStatusInTransaction(client as never, {
    workerId: null as never, expected: "registered", next: "enabled", now,
  }), /invalid_worker_status_transition/);
  await assert.rejects(transitionPostgresAeeWorkerStatusInTransaction(client as never, {
    workerId: worker.id, expected: "unknown" as never, next: "enabled", now,
  }), /invalid_worker_status_transition/);
  await assert.rejects(transitionPostgresAeeWorkerStatusInTransaction(client as never, {
    workerId: worker.id, expected: "registered", next: "unknown" as never, now,
  }), /invalid_worker_status_transition/);
  assert.equal(queries, 0);
});

test("caller-owned worker transition does not control transaction boundaries", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("SELECT status FROM aee_workers")) {
        return { rows: [{ status: "registered" }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE aee_workers")) return { rows: [], rowCount: 1 };
      throw new Error("unexpected_query");
    },
  };
  await transitionPostgresAeeWorkerStatusInTransaction(client as never, {
    workerId: worker.id,
    expected: "registered",
    next: "enabled",
    now,
  });
  assert.equal(statements.length, 2);
  assert.ok(statements.every((sql) => !/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(sql)));
  assert.match(statements[0], /FOR UPDATE/);
  assert.match(statements[1], /WHERE id=\$3 AND status=\$4/);
});

test("caller-owned task enqueue preserves the outer transaction boundary and exact task identity", async () => {
  const statements: string[] = [];
  const task = makeTask("task-transactional-enqueue");
  const client = {
    async query(sql: string, values?: unknown[]) {
      statements.push(sql);
      if (sql.startsWith("SELECT * FROM aee_worker_tasks")) {
        return {
          rows: [{
            task_json: JSON.stringify(task),
            status: "queued",
            attempts: 0,
            max_attempts: Number(values ? 3 : 3),
            worker_id: null,
            assigned_at_ms: null,
            lease_expires_at_ms: null,
            fencing_token: null,
            result_json: null,
            last_error: null,
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    },
  };
  const result = await enqueuePostgresAeeWorkerTaskInTransaction(client as never, task, 3);
  assert.equal(result.task.id, task.id);
  assert.equal(result.status, "queued");
  assert.equal(statements.length, 2);
  assert.match(statements[0], /ON CONFLICT\(id\) DO NOTHING/);
  assert.match(statements[1], /FOR UPDATE/);
  assert.ok(statements.every((sql) => !/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(sql)));
});

test("PostgreSQL queue rejects invalid worker IDs before opening a claim transaction", async () => {
  let connections = 0;
  const pool = {
    async connect() { connections += 1; throw new Error("database_must_not_be_touched"); },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(queue.claim("" as never, now), /invalid_worker_id/);
  await assert.rejects(queue.claim(null as never, now), /invalid_worker_id/);
  assert.equal(connections, 0);
});

test("PostgreSQL worker queue migration is present and ordered after AEE governance", () => {
  const migrations = loadCorePgMigrations();
  const ids = migrations.map(m => m.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.indexOf("0014_aee_workers_queue") > ids.indexOf("0012_aee_evidence_provenance"));
  assert.match(migrations[ids.indexOf("0014_aee_workers_queue")].sql, /aee_worker_runtime_sequence/);
});

test("PostgreSQL worker claims fail closed when the runtime fencing sequence is missing or exhausted", async () => {
  for (const claimTask of [false, true]) {
    const statements: string[] = [];
    const task = makeTask("sequence-exhaustion-task");
    const client = {
      async query(sql: string) {
        statements.push(sql);
        if (sql.startsWith("SELECT definition_json,status FROM aee_workers")) {
          return { rows: [{ definition_json: JSON.stringify(worker), status: "enabled" }], rowCount: 1 };
        }
        if (sql.startsWith("SELECT * FROM aee_worker_tasks")) {
          return { rows: [{
            id: task.id, task_json: JSON.stringify(task), status: "queued",
            attempts: 0, max_attempts: 3,
          }], rowCount: 1 };
        }
        if (sql.startsWith("UPDATE aee_worker_runtime_sequence")) return { rows: [], rowCount: 0 };
        return { rows: [], rowCount: 1 };
      },
      release() {},
    };
    const queue = createPostgresAeeWorkerQueue({ async connect() { return client; } } as never);
    await assert.rejects(
      claimTask
        ? queue.claimTask(task.id, worker.id, now)
        : queue.claim(worker.id, now),
      /worker_runtime_fencing_sequence_exhausted_or_missing/,
    );
    assert.match(statements.find(sql => sql.startsWith("UPDATE aee_worker_runtime_sequence")) ?? "", /fencing_token < 9007199254740991/);
    assert.equal(statements.some(sql => sql.startsWith("UPDATE aee_worker_tasks SET status='leased'")), false);
    assert.equal(statements.at(-1), "ROLLBACK");
  }
});

test("PostgreSQL queue persists tasks, fences expired claims and rejects stale completion", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const first = await queue.claim(worker.id, now, 100);
    assert.ok(first);
    assert.equal((await queue.claim(worker.id, now, 100)), null);
    const expiredAt = new Date(now.getTime() + 101);
    assert.equal(await queue.reapExpired(expiredAt), 1);
    assert.equal(await queue.reapExpired(expiredAt), 0, "recovery is idempotent");
    const second = await queue.claim(worker.id, expiredAt, 100);
    assert.ok(second);
    assert.ok(second.fencingToken > first.fencingToken);
    await assert.rejects(queue.complete(id, first, { ok: true }, expiredAt), /stale_or_invalid_worker_lease/);
    await queue.complete(id, second, { ok: true }, new Date(expiredAt.getTime() + 1));
    assert.equal((await queue.getTask(id))?.status, "completed");
  });
});

test("PostgreSQL queue recovery commits both reaper passes atomically", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("UPDATE aee_worker_tasks")) {
        return { rows: [], rowCount: 2 };
      }
      return { rows: [], rowCount: null };
    },
    release() { statements.push("RELEASE"); },
  };
  const pool = { async connect() { return client; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  assert.equal(await queue.reapExpired(now), 4);
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.filter(sql => sql.startsWith("UPDATE aee_worker_tasks")).length, 2);
  assert.equal(statements.at(-2), "COMMIT");
  assert.equal(statements.at(-1), "RELEASE");
});

test("PostgreSQL queue rejects non-string worker failure reasons before opening a transaction", async () => {
  let connections = 0;
  const pool = { async connect() { connections += 1; throw new Error("database_must_not_be_touched"); } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(queue.fail("task", {} as never, null as never, now), /invalid_worker_error/);
  assert.equal(connections, 0);
});

test("PostgreSQL queue recovery rolls back both reaper passes when the second update fails", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes("task_deadline_expired")) throw new Error("simulated_deadline_reaper_failure");
      return { rows: [], rowCount: 1 };
    },
    release() { statements.push("RELEASE"); },
  };
  const pool = { async connect() { return client; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(queue.reapExpired(now), /simulated_deadline_reaper_failure/);
  assert.equal(statements[0], "BEGIN");
  assert.equal(statements.at(-2), "ROLLBACK");
  assert.equal(statements.at(-1), "RELEASE");
  assert.ok(!statements.includes("COMMIT"));
});

test("PostgreSQL queue respects worker suspension and retry dead-letter limits", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.setWorkerStatus(worker.id, "suspended", now);
    await queue.enqueue(makeTask(id), 2);
    assert.equal(await queue.claim(worker.id, now, 100), null);
    await queue.setWorkerStatus(worker.id, "enabled", now);
    const first = await queue.claim(worker.id, now, 100);
    assert.ok(first);
    await queue.fail(id, first, "temporary failure", new Date(now.getTime() + 1));
    assert.equal((await queue.getTask(id))?.status, "queued");
    const second = await queue.claim(worker.id, new Date(now.getTime() + 2), 100);
    assert.ok(second);
    await queue.fail(id, second, "permanent failure", new Date(now.getTime() + 3));
    assert.equal((await queue.getTask(id))?.status, "dead_letter");
  });
});

test("PostgreSQL concurrent claims never lease the same task twice", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const claims = await Promise.all([
      queue.claim(worker.id, now, 10_000),
      queue.claim(worker.id, now, 10_000),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal((await queue.getTask(id))?.status, "leased");
  });
});

test("PostgreSQL enqueue rejects malformed task identifiers before database access", async () => {
  let queries = 0;
  const pool = { async query() { queries += 1; return { rows: [], rowCount: 0 }; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(queue.enqueue(null as never), /invalid_task/);
  await assert.rejects(queue.enqueue({ ...makeTask("x"), id: null } as never), /invalid_task/);
  await assert.rejects(queue.enqueue({ ...makeTask("x"), type: 7 } as never), /invalid_task/);
  assert.equal(queries, 0);
});

test("PostgreSQL worker registration rejects self-approval before database writes", async () => {
  const statements: string[] = [];
  const pool = {
    async query(sql: string) { statements.push(sql); return { rowCount: 1, rows: [] }; },
    async connect() { throw new Error("database_connection_must_not_be_opened"); },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  const selfApproving = {
    ...worker,
    id: "worker-pg-self-approving",
    capabilities: [...worker.capabilities, "aee:governance:approve"],
  };
  await assert.rejects(
    queue.registerWorker(selfApproving as never, "registered", now),
    /invalid_worker_definition/,
  );
  await assert.rejects(
    queue.registerWorkers([worker, selfApproving as never], "registered", now),
    /invalid_worker_definition/,
  );
  assert.deepEqual(statements, []);
});

test("worker catalog bulk registration is atomic and never overwrites enabled definitions", async () => {
  const statements: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) { statements.push(sql); return { rowCount: 1, rows: [] }; },
        release() {},
      };
    },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await queue.registerWorkers([worker], "registered", now);
  assert.equal(statements[0], "BEGIN");
  assert.match(statements[1], /INSERT INTO aee_workers/);
  assert.match(statements[1], /WHERE aee_workers.status IN \('registered','suspended'\)/);
  assert.equal(statements.at(-1), "COMMIT");
});

test("worker catalog bulk registration rolls back the whole batch on failure", async () => {
  const statements: string[] = [];
  let inserts = 0;
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          statements.push(sql);
          if (sql.startsWith("INSERT INTO aee_workers") && ++inserts === 2) {
            throw new Error("simulated_catalog_write_failure");
          }
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(() => queue.registerWorkers([
    worker,
    { ...worker, id: "worker-pg-test-security-2" },
  ], "registered", now), /simulated_catalog_write_failure/);
  assert.equal(statements.at(-1), "ROLLBACK");
});

test("worker lifecycle transitions are compare-and-set and follow the allowed state graph", async () => {
  const statements: string[] = [];
  let status = "registered";
  const pool = {
    async connect() {
      return {
        async query(sql: string, values?: unknown[]) {
          statements.push(sql);
          if (sql.startsWith("SELECT status FROM aee_workers")) return { rowCount: 1, rows: [{ status }] };
          if (sql.startsWith("UPDATE aee_workers")) {
            if (values?.[3] !== status) return { rowCount: 0, rows: [] };
            status = String(values[0]);
            return { rowCount: 1, rows: [] };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
  assert.equal(status, "enabled");
  await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
  assert.equal(statements.filter((sql) => sql.startsWith("UPDATE aee_workers")).length, 1);
  await assert.rejects(
    queue.transitionWorkerStatus(worker.id, "suspended", "retired", now),
    /worker_status_conflict/,
  );
  await assert.rejects(
    queue.transitionWorkerStatus(worker.id, "enabled", "retired", now),
    /invalid_worker_status_transition/,
  );
  assert.equal(statements.filter((sql) => sql === "COMMIT").length, 2);
  assert.ok(statements.includes("ROLLBACK"));
});

test("worker retirement refuses to proceed while the worker has active leases", async () => {
  const statements: string[] = [];
  let status = "suspended";
  const pool = {
    async connect() {
      return {
        async query(sql: string, values?: unknown[]) {
          statements.push(sql);
          if (sql.startsWith("SELECT status FROM aee_workers")) return { rowCount: 1, rows: [{ status }] };
          if (sql.startsWith("SELECT 1 FROM aee_worker_tasks")) return { rowCount: 1, rows: [{ "?column?": 1 }] };
          if (sql.startsWith("UPDATE aee_workers")) { status = String(values?.[0]); return { rowCount: 1, rows: [] }; }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(
    queue.transitionWorkerStatus(worker.id, "suspended", "retired", now),
    /worker_has_active_leases/,
  );
  assert.equal(status, "suspended");
  assert.equal(statements.at(-1), "ROLLBACK");
});


test("worker registration cannot create an enabled worker directly", async () => {
  const pool = { async query() { return { rowCount: 1, rows: [] }; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await assert.rejects(
    queue.registerWorker(worker, "enabled", now),
    /worker_registration_must_start_registered/,
  );
  await assert.rejects(
    queue.registerWorkers([worker], "enabled", now),
    /worker_registration_must_start_registered/,
  );
});

test("legacy setWorkerStatus delegates to the guarded transition graph", async () => {
  const statements: string[] = [];
  let status = "registered";
  const pool = {
    async query(sql: string) {
      statements.push(sql);
      return { rowCount: 1, rows: [{ status }] };
    },
    async connect() {
      return {
        async query(sql: string, values?: unknown[]) {
          statements.push(sql);
          if (sql.startsWith("SELECT status FROM aee_workers")) return { rowCount: 1, rows: [{ status }] };
          if (sql.startsWith("UPDATE aee_workers")) {
            if (values?.[3] !== status) return { rowCount: 0, rows: [] };
            status = String(values[0]);
            return { rowCount: 1, rows: [] };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  await queue.setWorkerStatus(worker.id, "enabled", now);
  assert.equal(status, "enabled");
  await assert.rejects(queue.setWorkerStatus(worker.id, "retired", now), /invalid_worker_status_transition/);
});


test("PostgreSQL task enqueue is idempotent only for the exact immutable payload", async () => {
  let persisted: Record<string, unknown> | null = null;
  const pool = {
    async query(sql: string, values?: unknown[]) {
      if (sql.startsWith("INSERT INTO aee_worker_tasks")) {
        if (!persisted) {
          persisted = {
            id: values?.[0], task_type: values?.[1], status: "queued",
            task_json: values?.[2], attempts: 0, max_attempts: values?.[3],
            created_at_ms: values?.[4], updated_at_ms: values?.[4],
            worker_id: null, result_json: null, last_error: null,
          };
        }
        return { rowCount: persisted ? 1 : 0, rows: [] };
      }
      if (sql.startsWith("SELECT * FROM aee_worker_tasks WHERE id=$1")) {
        return { rowCount: persisted ? 1 : 0, rows: persisted ? [persisted] : [] };
      }
      throw new Error("unexpected_test_query");
    },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  const task = makeTask("enqueue-idempotency-fixture");
  const first = await queue.enqueue(task, 3);
  const replay = await queue.enqueue(task, 3);
  assert.equal(first.task.id, replay.task.id);
  await assert.rejects(
    queue.enqueue({ ...task, payload: { target: "different-target" } }, 3),
    /worker_task_idempotency_conflict/,
  );
  await assert.rejects(queue.enqueue(task, 4), /worker_task_idempotency_conflict/);
});

test("PostgreSQL dead-letter requeue resets retry budget but never revives expired tasks", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const liveId = randomUUID();
    await queue.enqueue(makeTask(liveId), 1);
    const lease = await queue.claim(worker.id, now, 100);
    assert.ok(lease);
    await queue.fail(liveId, lease, "retry budget exhausted", new Date(now.getTime() + 1));
    const dead = await queue.getTask(liveId);
    assert.equal(dead?.status, "dead_letter");
    assert.equal(await queue.requeue(liveId, new Date(now.getTime() + 2)), true);
    const queued = await queue.getTask(liveId);
    assert.equal(queued?.status, "queued");
    assert.equal(queued?.attempts, 0);

    const expiredId = randomUUID();
    const expiredTask = { ...makeTask(expiredId), deadlineAt: new Date(now.getTime() + 10) };
    await queue.enqueue(expiredTask, 1);
    const expiredLease = await queue.claim(worker.id, now, 30_000);
    assert.ok(expiredLease);
    await queue.reapExpired(new Date(now.getTime() + 10));
    assert.equal((await queue.getTask(expiredId))?.status, "dead_letter");
    assert.equal(await queue.requeue(expiredId, new Date(now.getTime() + 10)), false);
    assert.equal((await queue.getTask(expiredId))?.status, "dead_letter");
  });
});

test("PostgreSQL expired leased tasks are dead-lettered instead of being retried", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    const expired = { ...makeTask(id), deadlineAt: new Date(now.getTime() + 10) };
    await queue.enqueue(expired, 3);
    const assignment = await queue.claim(worker.id, now, 30_000);
    assert.ok(assignment);
    assert.equal(await queue.reapExpired(new Date(now.getTime() + 10)), 1);
    const record = await queue.getTask(id);
    assert.equal(record?.status, "dead_letter");
    assert.equal(record?.lastError, "task_deadline_expired");
    assert.equal(record?.assignment, null);
    assert.equal(await queue.reapExpired(new Date(now.getTime() + 10)), 0);
  });
});

test("PostgreSQL completion rejects non-object results before state mutation", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const assignment = await queue.claim(worker.id, now, 10_000);
    assert.ok(assignment);
    await assert.rejects(queue.complete(id, assignment, [] as never, now), /invalid_worker_result/);
    assert.equal((await queue.getTask(id))?.status, "leased");
    assert.equal((await queue.getTask(id))?.result, null);
  });
});

test("PostgreSQL queue dead-letters queued tasks whose deadline has elapsed", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    const expired = { ...makeTask(id), deadlineAt: new Date(now.getTime() + 10) };
    await queue.enqueue(expired);
    assert.equal(await queue.reapExpired(new Date(now.getTime() + 10)), 1);
    const record = await queue.getTask(id);
    assert.equal(record?.status, "dead_letter");
    assert.equal(record?.lastError, "task_deadline_expired");
    assert.equal(record?.assignment, null);
  });
});

test("failed tasks past their deadline are rejected and then reaped", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    const task = makeTask(id);
    await queue.enqueue(task, 3);
    const assignment = await queue.claim(worker.id, now, 120_000);
    assert.ok(assignment);
    const afterDeadline = new Date(task.deadlineAt.getTime() + 1);
    // An expired lease must not be able to mutate protected task state.
    await assert.rejects(
      queue.fail(id, assignment, "handler_timeout", afterDeadline),
      /stale_or_invalid_worker_lease/,
    );
    assert.equal((await queue.getTask(id))?.status, "leased");
    assert.equal(await queue.reapExpired(afterDeadline), 1);
    const record = await queue.getTask(id);
    assert.equal(record?.status, "dead_letter");
    assert.equal(record?.lastError, "task_deadline_expired");
    assert.equal(record?.assignment, null);
  });
});


test("PostgreSQL queue rejects hostile lease shapes before querying task state", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) { statements.push(sql); return { rows: [], rowCount: 0 }; },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  const malformed = [
    null,
    { taskId: "lease-shape-task", workerId: "", fencingToken: 1, leaseExpiresAt: now },
    { taskId: "lease-shape-task", workerId: worker.id, fencingToken: Number.MAX_SAFE_INTEGER + 1, leaseExpiresAt: now },
    { taskId: "lease-shape-task", workerId: worker.id, fencingToken: 1, leaseExpiresAt: undefined },
  ];
  for (const assignment of malformed) {
    await assert.rejects(
      queue.complete("lease-shape-task", assignment as never, { ok: true }, now),
      /stale_or_invalid_worker_lease/,
    );
  }
  assert.equal(statements.filter(sql => sql.startsWith("SELECT status,worker_id")).length, 0);
  assert.equal(statements.filter(sql => sql === "ROLLBACK").length, malformed.length);
});

test("PostgreSQL queue date validation ignores overridden Date methods", async () => {
  const pool = {
    async connect() { throw new Error("database_should_not_be_touched"); },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  const hostileNow = new Date(now);
  Object.defineProperty(hostileNow, "getTime", {
    value: () => { throw new Error("untrusted_method_executed"); },
  });
  await assert.rejects(queue.claim(worker.id, hostileNow, 1_000), /database_should_not_be_touched/);
});

test("PostgreSQL queue rejects lease timestamp overflow before opening a transaction", async () => {
  let connections = 0;
  const pool = {
    async connect() { connections++; throw new Error("database_should_not_be_touched"); },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  const nearLimit = new Date(8_640_000_000_000_000);
  await assert.rejects(queue.claim(worker.id, nearLimit, 2_000_000), /invalid_lease_ms/);
  assert.equal(connections, 0);
});


test("PostgreSQL persistence boundary rejects coercible non-string risk without invoking it", async () => {
  let databaseTouched = false;
  const pool = {
    async query() { databaseTouched = true; return { rows: [], rowCount: 1 }; },
    async connect() { databaseTouched = true; throw new Error("database_should_not_be_touched"); },
  };
  const queue = createPostgresAeeWorkerQueue(pool as never);
  let invoked = false;
  const hostileRisk = { toString() { invoked = true; return "read_only"; } };
  await assert.rejects(
    queue.registerWorker({ ...worker, id: "hostile-risk-worker", risk: hostileRisk } as never, "registered", now),
    /invalid_worker_definition/,
  );
  assert.equal(invoked, false);
  assert.equal(databaseTouched, false);
});


test("PostgreSQL lease renewal preserves fencing and rejects stale or malformed assignments", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const first = await queue.claim(worker.id, now, 100);
    assert.ok(first);
    const renewed = await queue.renewLease(id, first, new Date(now.getTime() + 10), 200);
    assert.equal(renewed.fencingToken, first.fencingToken);
    assert.equal(renewed.leaseExpiresAt.getTime(), now.getTime() + 210);
    await assert.rejects(
      queue.renewLease(id, { ...first, fencingToken: first.fencingToken - 1 }, new Date(now.getTime() + 20), 100),
      /stale_or_invalid_worker_lease/,
    );
    await assert.rejects(
      queue.renewLease(id, null as never, new Date(now.getTime() + 20), 100),
      /stale_or_invalid_worker_lease/,
    );
    await assert.rejects(
      queue.renewLease(id, renewed, new Date(now.getTime() + 211), 100),
      /stale_or_invalid_worker_lease/,
    );
  });
});

test("PostgreSQL fail retryable:false dead-letters immediately with cleared lease", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const a = await queue.claim(worker.id, now, 30_000);
    assert.ok(a);
    await queue.fail(id, a, "permanent", new Date(now.getTime() + 1), { retryable: false });
    const r = await queue.getTask(id);
    assert.equal(r?.status, "dead_letter");
    assert.equal(r?.attempts, 1);
    assert.equal(r?.assignment, null);
    assert.equal(r?.lastError, "permanent");
  });
});

test("PostgreSQL fail notBeforeMs defers claim until available", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const a = await queue.claim(worker.id, now, 30_000);
    assert.ok(a);
    const notBefore = now.getTime() + 5_000;
    await queue.fail(id, a, "transient", new Date(now.getTime() + 1), { notBeforeMs: notBefore });
    assert.equal((await queue.getTask(id))?.status, "queued");
    assert.equal(await queue.claim(worker.id, new Date(notBefore - 1), 30_000), null);
    const a2 = await queue.claim(worker.id, new Date(notBefore), 30_000);
    assert.equal(a2?.taskId, id);
  });
});

test("PostgreSQL claim paginates past ineligible queued tasks (F2)", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    for (let i = 0; i < 150; i++) {
      await queue.enqueue({ ...makeTask(randomUUID()), requiredCapabilities: ["aee:governance:approve"] as never });
    }
    const target = randomUUID();
    await queue.enqueue(makeTask(target));
    const a = await queue.claim(worker.id, now, 30_000);
    assert.equal(a?.taskId, target);
  });
});

test("PostgreSQL requeue preserves total_attempts and clears lease state", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id), 1);
    const a = await queue.claim(worker.id, now, 30_000);
    assert.ok(a);
    await queue.fail(id, a, "boom", new Date(now.getTime() + 1));
    assert.equal((await queue.getTask(id))?.status, "dead_letter");
    const before = await pool.query("SELECT total_attempts, attempts FROM aee_worker_tasks WHERE id=$1", [id]);
    assert.equal(Number(before.rows[0].attempts), 1);
    assert.equal(Number(before.rows[0].total_attempts), 1);
    assert.equal(await queue.requeue(id, new Date(now.getTime() + 2)), true);
    const after = await pool.query("SELECT total_attempts, attempts, status, available_at_ms, last_error, worker_id, fencing_token FROM aee_worker_tasks WHERE id=$1", [id]);
    const row = after.rows[0];
    assert.equal(row.status, "queued");
    assert.equal(Number(row.attempts), 0);
    assert.equal(Number(row.total_attempts), 1);
    assert.equal(Number(row.available_at_ms), 0);
    assert.equal(row.last_error, "requeued_by_operator");
    assert.equal(row.worker_id, null);
    assert.equal(row.fencing_token, null);
  });
});

test("PostgreSQL duplicate fail with same assignment is stale and does not change state", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withQueue(async (_pool, queue) => {
    const id = randomUUID();
    await queue.enqueue(makeTask(id));
    const a = await queue.claim(worker.id, now, 30_000);
    assert.ok(a);
    await queue.fail(id, a, "first", new Date(now.getTime() + 1), { retryable: false });
    await assert.rejects(queue.fail(id, a, "second", new Date(now.getTime() + 2)), /stale_or_invalid_worker_lease/);
    const r = await queue.getTask(id);
    assert.equal(r?.status, "dead_letter");
    assert.equal(r?.lastError, "first");
  });
});
