import test from "node:test";
import assert from "node:assert/strict";
import { createPgWorker, registerPgWorkerSession } from "./persistence/postgres-admin.ts";
import { heartbeatPgWorker } from "./persistence/postgres-workers.ts";

test("PostgreSQL worker creation commits session and audit event together", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          calls.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
          if (sql.trim() === "BEGIN" || sql.trim() === "COMMIT" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("INSERT INTO worker_sessions")) {
            assert.equal(values[1], "onlinegpu");
            assert.equal(values[2], "worker-a");
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes("INSERT INTO audit_log")) return { rowCount: 1, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const result = await createPgWorker(pool, "admin-1", { provider: "onlinegpu", label: "worker-a", capabilities: ["cuda"] });
  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(calls, [
    "BEGIN",
    "INSERT INTO worker_sessions",
    "INSERT INTO audit_log",
    "COMMIT",
    "RELEASE",
  ]);
});

test("PostgreSQL worker creation rolls back if audit persistence fails", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql.trim());
          if (sql.trim() === "BEGIN" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("INSERT INTO worker_sessions")) return { rowCount: 1, rows: [] };
          if (sql.includes("INSERT INTO audit_log")) throw new Error("audit_unavailable");
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  await assert.rejects(() => createPgWorker(pool, "admin-1", { provider: "onlinegpu", label: "worker-a" }), /audit_unavailable/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(calls.includes("RELEASE"));
});

test("PostgreSQL worker registration stores only a SHA-256 token hash and rejects missing workers", async () => {
  let params: unknown[] = [];
  const pool = {
    async connect() {
      return {
        async query(_sql: string, values: unknown[] = []) {
          params = values;
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
  } as any;
  const hash = "a".repeat(64);
  const result = await registerPgWorkerSession(pool, "worker-1", { gpu: "T4" }, hash);
  assert.ok(result.expiresAt instanceof Date);
  assert.equal(params[2], hash);
  assert.notEqual(params[2], "raw-token");
  const missingPool = { async connect() { return { async query() { return { rowCount: 0, rows: [] }; }, release() {} }; } } as any;
  await assert.rejects(() => registerPgWorkerSession(missingPool, "missing", {}, hash), /worker_not_found_or_revoked/);
});


test("PostgreSQL worker revocation invalidates sessions and authorizations in one transaction", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          const normalized = sql.trim().replace(/\s+/g, " ");
          calls.push(normalized);
          if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") return { rowCount: null, rows: [] };
          if (normalized.startsWith("SELECT id FROM worker_sessions")) return { rowCount: 1, rows: [{ id: "worker-1" }] };
          if (normalized.startsWith("UPDATE worker_sessions") || normalized.startsWith("UPDATE job_authorizations") || normalized.startsWith("INSERT INTO audit_log")) return { rowCount: 1, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const { revokePgWorkerSession } = await import("./persistence/postgres-admin.ts");
  await revokePgWorkerSession(pool, "admin-1", "worker-1");
  assert.equal(calls[0], "BEGIN");
  assert.ok(calls.some((sql) => sql.startsWith("UPDATE worker_sessions SET status='revoked'")));
  assert.ok(calls.some((sql) => sql.startsWith("UPDATE job_authorizations SET revoked_at=")));
  assert.ok(calls.some((sql) => sql.startsWith("INSERT INTO audit_log")));
  assert.equal(calls[calls.length - 2], "COMMIT");
});

test("PostgreSQL worker revocation rolls back when worker does not exist", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql.trim());
          if (sql.trim() === "BEGIN" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("SELECT id FROM worker_sessions")) return { rowCount: 0, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const { revokePgWorkerSession } = await import("./persistence/postgres-admin.ts");
  await assert.rejects(() => revokePgWorkerSession(pool, "admin-1", "missing"), /worker_not_found/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.includes("UPDATE job_authorizations")));
});

test("PostgreSQL token rotation rolls back for revoked workers and never returns a stored hash", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql.trim().replace(/\s+/g, " "));
          if (sql.trim() === "BEGIN" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("SELECT id, status, token_revoked_at")) return { rowCount: 1, rows: [{ id: "worker-1", status: "revoked", token_revoked_at: new Date() }] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const { rotatePgWorkerSessionToken } = await import("./persistence/postgres-admin.ts");
  await assert.rejects(() => rotatePgWorkerSessionToken(pool, "admin-1", "worker-1"), /worker_not_authorized/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.startsWith("UPDATE worker_sessions")));
});


test("PostgreSQL heartbeat only activates a non-revoked, unexpired worker", async () => {
  let queryText = "";
  let params: unknown[] = [];
  const pool = {
    async query(sql: string, values: unknown[] = []) {
      queryText = sql;
      params = values;
      return { rowCount: 1, rows: [] };
    },
  } as any;
  const { heartbeatPgWorker } = await import("./persistence/postgres-workers.ts");
  await heartbeatPgWorker(pool, "worker-1", { utilization: 0.5 });
  assert.match(queryText, /token_revoked_at IS NULL/);
  assert.match(queryText, /token_expires_at IS NULL OR token_expires_at >/);
  assert.match(queryText, /status IN \('registered','active','stale','disconnected'\)/);
  assert.equal(params[0], "worker-1");
  assert.equal(params[2], JSON.stringify({ utilization: 0.5 }));
});

test("PostgreSQL heartbeat rejects revoked or expired workers", async () => {
  const pool = {
    async query() { return { rowCount: 0, rows: [] }; },
  } as any;
  const { heartbeatPgWorker } = await import("./persistence/postgres-workers.ts");
  await assert.rejects(() => heartbeatPgWorker(pool, "worker-1"), /worker_not_authorized/);
});


test("PostgreSQL job creation uses the stored experiment config and audits atomically", async () => {
  const calls: string[] = [];
  const config = { model: "axyron-test", training: { steps: 10 } };
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          const normalized = sql.trim().replace(/\s+/g, " ");
          calls.push(normalized);
          if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") return { rowCount: null, rows: [] };
          if (normalized.startsWith("SELECT id, model_config_json")) return { rowCount: 1, rows: [{ id: "exp-1", model_config_json: config }] };
          if (normalized.startsWith("INSERT INTO training_jobs")) {
            assert.equal(values[1], "exp-1");
            assert.equal(values[2], JSON.stringify(config));
            return { rowCount: 1, rows: [] };
          }
          if (normalized.startsWith("INSERT INTO audit_log")) return { rowCount: 1, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const { createPgTrainingJob } = await import("./persistence/postgres-admin.ts");
  const result = await createPgTrainingJob(pool, "admin-1", "exp-1");
  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.ok(calls.includes("COMMIT"));
  assert.ok(calls.some((sql) => sql.startsWith("INSERT INTO audit_log")));
});

test("PostgreSQL job creation rolls back if the experiment does not exist", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql.trim());
          if (sql.trim() === "BEGIN" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("SELECT id, model_config_json")) return { rowCount: 0, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() {},
      };
    },
  } as any;
  const { createPgTrainingJob } = await import("./persistence/postgres-admin.ts");
  await assert.rejects(() => createPgTrainingJob(pool, "admin-1", "missing"), /experiment_not_found/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.includes("INSERT INTO training_jobs")));
});


test("PostgreSQL job authorization locks and claims the job before creating scoped authorization", async () => {
  const calls: string[] = [];
  const paramsSeen: unknown[][] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          const normalized = sql.trim().replace(/\s+/g, " ");
          calls.push(normalized);
          paramsSeen.push(values);
          if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") return { rowCount: null, rows: [] };
          if (normalized.startsWith("SELECT id,status,token_hash")) return { rowCount: 1, rows: [{ id: "worker-123", status: "active", token_hash: "hash", token_expires_at: null, token_revoked_at: null }] };
          if (normalized.startsWith("SELECT id,status,worker_session_id")) return { rowCount: 1, rows: [{ id: "job-123", status: "queued", worker_session_id: null }] };
          if (normalized.startsWith("UPDATE training_jobs")) return { rowCount: 1, rows: [] };
          if (normalized.startsWith("SELECT id FROM job_authorizations")) return { rowCount: 0, rows: [] };
          if (normalized.startsWith("INSERT INTO job_authorizations")) return { rowCount: 1, rows: [] };
          if (normalized.startsWith("INSERT INTO audit_log")) return { rowCount: 1, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const { authorizePgJobForWorker } = await import("./persistence/postgres-admin.ts");
  const result = await authorizePgJobForWorker(pool, "admin-123", "job-123", "worker-123", 60, ["poll", "report"]);
  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.ok(calls.some((sql) => sql.startsWith("UPDATE training_jobs SET worker_session_id=")));
  assert.ok(calls.some((sql) => sql.startsWith("INSERT INTO job_authorizations")));
  assert.ok(calls.some((sql) => sql.startsWith("INSERT INTO audit_log")));
  const authParams = paramsSeen.find((p, i) => calls[i]?.startsWith("INSERT INTO job_authorizations"));
  assert.equal(authParams?.[3], JSON.stringify(["poll", "report"]));
  assert.ok(calls.includes("COMMIT"));
});

test("PostgreSQL job authorization rejects unsafe actions before opening a transaction", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql.trim());
          if (sql.trim() === "BEGIN" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("SELECT id,status,token_hash")) return { rowCount: 1, rows: [{ id: "worker-123", status: "active", token_hash: "hash", token_expires_at: null, token_revoked_at: null }] };
          if (sql.includes("SELECT id,status,worker_session_id")) return { rowCount: 1, rows: [{ id: "job-123", status: "queued", worker_session_id: null }] };
          throw new Error("unexpected_sql");
        },
        release() {},
      };
    },
  } as any;
  const { authorizePgJobForWorker } = await import("./persistence/postgres-admin.ts");
  await assert.rejects(() => authorizePgJobForWorker(pool, "admin-123", "job-123", "worker-123", 60, ["shell"]), /unknown_or_unsafe_action/);
  assert.ok(!calls.includes("BEGIN"));
  assert.ok(!calls.some((sql) => sql.includes("UPDATE training_jobs")));
});

test("PostgreSQL admin job status enforces transition rules", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          const normalized = sql.trim().replace(/\s+/g, " ");
          calls.push(normalized);
          if (normalized === "BEGIN" || normalized === "ROLLBACK") return { rowCount: null, rows: [] };
          if (normalized.startsWith("SELECT id,status FROM training_jobs")) return { rowCount: 1, rows: [{ id: "job-123", status: "queued" }] };
          throw new Error("unexpected_sql");
        },
        release() {},
      };
    },
  } as any;
  const { updatePgJobStatus } = await import("./persistence/postgres-admin.ts");
  await assert.rejects(() => updatePgJobStatus(pool, "job-123", "completed"), /invalid_job_transition/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.startsWith("UPDATE training_jobs")));
});


test("PostgreSQL checkpoint requires active worker authorization and atomically updates the job", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          const normalized = sql.trim().replace(/\s+/g, " ");
          calls.push(normalized);
          if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") return { rowCount: null, rows: [] };
          if (normalized.startsWith("SELECT id,status,token_hash")) return { rowCount: 1, rows: [{ id: "worker-123", status: "active", token_hash: "hash", token_expires_at: null, token_revoked_at: null }] };
          if (normalized.startsWith("SELECT id,status,worker_session_id")) return { rowCount: 1, rows: [{ id: "job-123", status: "running", worker_session_id: "worker-123" }] };
          if (normalized.startsWith("SELECT actions_json FROM job_authorizations")) return { rowCount: 1, rows: [{ actions_json: ["checkpoint"] }] };
          if (normalized.startsWith("INSERT INTO training_checkpoints")) {
            assert.equal(values[1], "job-123");
            assert.equal(values[2], 100);
            return { rowCount: 1, rows: [] };
          }
          if (normalized.startsWith("UPDATE training_jobs")) return { rowCount: 1, rows: [] };
          if (normalized.startsWith("INSERT INTO audit_log")) return { rowCount: 1, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const { recordPgCheckpoint } = await import("./persistence/postgres-admin.ts");
  const result = await recordPgCheckpoint(pool, "admin-123", { jobId: "job-123", workerSessionId: "worker-123", step: 100, sha256: "a".repeat(64), bytes: 4096 });
  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.ok(calls.some((sql) => sql.startsWith("INSERT INTO training_checkpoints")));
  assert.ok(calls.some((sql) => sql.startsWith("UPDATE training_jobs SET status='checkpointing'")));
  assert.ok(calls.some((sql) => sql.startsWith("INSERT INTO audit_log")));
  assert.ok(calls.includes("COMMIT"));
});

test("PostgreSQL checkpoint rolls back when checkpoint action is not authorized", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          const normalized = sql.trim().replace(/\s+/g, " ");
          calls.push(normalized);
          if (normalized === "BEGIN" || normalized === "ROLLBACK") return { rowCount: null, rows: [] };
          if (normalized.startsWith("SELECT id,status,token_hash")) return { rowCount: 1, rows: [{ id: "worker-123", status: "active", token_hash: "hash", token_expires_at: null, token_revoked_at: null }] };
          if (normalized.startsWith("SELECT id,status,worker_session_id")) return { rowCount: 1, rows: [{ id: "job-123", status: "running", worker_session_id: "worker-123" }] };
          if (normalized.startsWith("SELECT actions_json FROM job_authorizations")) return { rowCount: 1, rows: [{ actions_json: ["poll"] }] };
          throw new Error("unexpected_sql");
        },
        release() {},
      };
    },
  } as any;
  const { recordPgCheckpoint } = await import("./persistence/postgres-admin.ts");
  await assert.rejects(() => recordPgCheckpoint(pool, "admin-123", { jobId: "job-123", workerSessionId: "worker-123" }), /action_not_authorized/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((sql) => sql.startsWith("INSERT INTO training_checkpoints")));
});

test("PostgreSQL heartbeat preserves previously stored metrics when metrics are omitted", async () => {
  let query = "";
  let values: unknown[] = [];
  const pool = {
    async query(sql: string, params: unknown[] = []) {
      query = sql;
      values = params;
      return { rowCount: 1, rows: [] };
    },
  } as any;
  await heartbeatPgWorker(pool, "worker-a");
  assert.match(query, /last_metrics_json=CASE WHEN \$3::jsonb IS NULL THEN last_metrics_json ELSE \$3::jsonb END/);
  assert.equal(values[0], "worker-a");
  assert.equal(values[2], null);
});


const pgUrl = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const pgEnabled = !!pgUrl && /^postgres(ql)?:\/\//i.test(pgUrl);

test("PostgreSQL worker revocation is terminal across registration and heartbeat", { skip: !pgEnabled && "isolated PostgreSQL is not configured" }, async () => {
  const { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } = await import("@axyron/db");
  const pool = await createIsolatedPgPool(pgUrl);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const workerId = (await import("node:crypto")).randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO worker_sessions(id,provider,label,status,readiness,token_hash,token_expires_at,created_at,updated_at)
       VALUES($1,'gpu.ai','revocation integration worker','active','connected',$2,$3,$4,$4)`,
      [workerId, "a".repeat(64), new Date(now.getTime() + 60_000), now],
    );

    const { revokePgWorkerSession } = await import("./persistence/postgres-admin.ts");
    await revokePgWorkerSession(pool, "admin-integration", workerId);

    const row = await pool.query("SELECT status, token_revoked_at FROM worker_sessions WHERE id=$1", [workerId]);
    assert.equal(row.rows[0].status, "revoked");
    assert.ok(row.rows[0].token_revoked_at);

    await assert.rejects(
      () => registerPgWorkerSession(pool, workerId, {}, "b".repeat(64)),
      /worker_not_found_or_revoked/,
    );

    const afterRegister = await pool.query("SELECT status, token_revoked_at FROM worker_sessions WHERE id=$1", [workerId]);
    assert.equal(afterRegister.rows[0].status, "revoked");
    assert.ok(afterRegister.rows[0].token_revoked_at);

    const { heartbeatPgWorker } = await import("./persistence/postgres-workers.ts");
    await assert.rejects(() => heartbeatPgWorker(pool, workerId), /worker_not_authorized/);
  } finally {
    await pool.end();
  }
});
