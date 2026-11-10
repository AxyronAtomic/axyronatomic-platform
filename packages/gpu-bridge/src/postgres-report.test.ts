import test from "node:test";
import assert from "node:assert/strict";
import { processPgWorkerReport } from "./persistence/postgres-report.ts";

test("PostgreSQL worker report rejects missing idempotency key before database access", async () => {
  let connections = 0;
  const pool = { connect: async () => { connections += 1; throw new Error("unexpected_database_access"); } } as any;
  const result = await processPgWorkerReport(pool, {
    workerSessionId: "worker-session-123",
    requestId: "request-12345678",
    nonce: "nonce-12345678",
    type: "job.report",
    jobId: "job-123",
    payload: { step: 10 },
  }, undefined);
  assert.deepEqual(result, { kind: "conflict", reason: "idempotency_key_required" });
  assert.equal(connections, 0);
});

test("PostgreSQL worker report rejects an idempotency key that differs from requestId", async () => {
  let connections = 0;
  const pool = { connect: async () => { connections += 1; throw new Error("unexpected_database_access"); } } as any;
  const result = await processPgWorkerReport(pool, {
    workerSessionId: "worker-session-123",
    requestId: "request-12345678",
    nonce: "nonce-12345678",
    type: "job.report",
    jobId: "job-123",
    payload: { step: 10 },
  }, "different-request-id");
  assert.deepEqual(result, { kind: "conflict", reason: "idempotency_key_mismatch" });
  assert.equal(connections, 0);
});


test("PostgreSQL worker report commits the job effect with the idempotent response and replays without repeating it", async () => {
  let idem: any = null;
  let nonceSeen = false;
  let jobEffects = 0;
  const statements: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: any[] = []) {
          const q = sql.trim();
          statements.push(q.split(/\\s+/).slice(0, 5).join(" "));
          if (q === "BEGIN" || q === "COMMIT" || q === "ROLLBACK") return { rowCount: null, rows: [] };
          if (q.startsWith("DELETE FROM protocol_idempotency")) return { rowCount: 0, rows: [] };
          if (q.startsWith("SELECT * FROM protocol_idempotency")) return { rowCount: idem ? 1 : 0, rows: idem ? [idem] : [] };
          if (q.startsWith("INSERT INTO protocol_idempotency")) {
            idem = { worker_session_id: values[1], request_id: values[2], nonce: values[3], message_type: values[4], payload_hash: values[5], status: "processing", owner_token: values[7], lease_expires_at: new Date(Date.now()+60_000), response_status: 202, response_json: { status: "processing" } };
            return { rowCount: 1, rows: [] };
          }
          if (q.startsWith("DELETE FROM protocol_replay_nonces")) return { rowCount: 0, rows: [] };
          if (q.startsWith("INSERT INTO protocol_replay_nonces")) {
            if (nonceSeen) return { rowCount: 0, rows: [] };
            nonceSeen = true;
            return { rowCount: 1, rows: [] };
          }
          if (q.startsWith("SELECT status, owner_token, lease_expires_at")) return { rowCount: 1, rows: [{ status: idem.status, owner_token: idem.owner_token, lease_expires_at: idem.lease_expires_at }] };
          if (q.startsWith("SELECT id FROM worker_sessions")) return { rowCount: 1, rows: [{ id: "worker-session-123" }] };
          if (q.startsWith("SELECT id, actions_json FROM job_authorizations")) return { rowCount: 1, rows: [{ id: "auth-1", actions_json: ["report"] }] };
          if (q.startsWith("SELECT id, status, worker_session_id FROM training_jobs")) return { rowCount: 1, rows: [{ id: "job-123", status: "assigned", worker_session_id: "worker-session-123" }] };
          if (q.startsWith("UPDATE training_jobs")) { jobEffects += 1; return { rowCount: 1, rows: [] }; }
          if (q.startsWith("UPDATE protocol_idempotency")) {
            idem.status = "completed";
            idem.response_status = Number(values[4]);
            idem.response_json = JSON.parse(values[5]);
            idem.owner_token = null;
            idem.lease_expires_at = null;
            return { rowCount: 1, rows: [] };
          }
          throw new Error("unexpected_sql:" + q);
        },
        release() { statements.push("RELEASE"); },
      };
    },
  } as any;
  const env = {
    workerSessionId: "worker-session-123",
    requestId: "request-report-123456",
    nonce: "nonce-report-123456",
    type: "job.report",
    jobId: "job-123",
    payload: { step: 10 },
  };
  const first = await processPgWorkerReport(pool, env, env.requestId);
  assert.equal(first.kind, "response");
  if (first.kind !== "response") throw new Error("expected first response");
  assert.equal(first.status, 200);
  assert.equal(jobEffects, 1);
  assert.ok(statements.includes("COMMIT"));
  const replay = await processPgWorkerReport(pool, env, env.requestId);
  assert.deepEqual(replay, first);
  assert.equal(jobEffects, 1, "a replay must not repeat the job write");
});


const pgUrl = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const pgEnabled = !!pgUrl && /^postgres(ql)?:\\/\\//i.test(pgUrl);

test("PostgreSQL worker report persists a job transition once in an isolated database", { skip: !pgEnabled && "isolated PostgreSQL is not configured" }, async () => {
  const { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } = await import("@axyron/db");
  const pool = await createIsolatedPgPool(pgUrl);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const workerId = (await import("node:crypto")).randomUUID();
    const experimentId = (await import("node:crypto")).randomUUID();
    const jobId = (await import("node:crypto")).randomUUID();
    const authId = (await import("node:crypto")).randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO worker_sessions(id,provider,label,status,readiness,token_hash,token_expires_at,created_at,updated_at)
       VALUES($1,'local','report integration worker','active','connected','test-token-hash',$2,$3,$3)`,
      [workerId, new Date(now.getTime()+60_000), now],
    );
    await pool.query(
      `INSERT INTO training_experiments(id,name,status,model_config_json,created_at,updated_at)
       VALUES($1,'report integration','active','{}'::jsonb,$2,$2)`,
      [experimentId, now],
    );
    await pool.query(
      `INSERT INTO training_jobs(id,experiment_id,worker_session_id,status,config_json,metrics_json,created_at,updated_at)
       VALUES($1,$2,$3,'assigned','{}'::jsonb,'{}'::jsonb,$4,$4)`,
      [jobId, experimentId, workerId, now],
    );
    await pool.query(
      `INSERT INTO job_authorizations(id,job_id,worker_session_id,actions_json,expires_at,created_at)
       VALUES($1,$2,$3,'["report"]'::jsonb,$4,$5)`,
      [authId, jobId, workerId, new Date(now.getTime()+60_000), now],
    );
    const env = {
      workerSessionId: workerId, requestId: (await import("node:crypto")).randomUUID(),
      nonce: (await import("node:crypto")).randomUUID(), type: "job.report", jobId,
      payload: { step: 42, metric: 0.91 },
    };
    const first = await processPgWorkerReport(pool, env, env.requestId);
    assert.equal(first.kind, "response");
    if (first.kind !== "response") throw new Error("expected PostgreSQL report response");
    assert.equal(first.status, 200);
    const afterFirst = await pool.query("SELECT status, updated_at FROM training_jobs WHERE id=$1", [jobId]);
    assert.equal(afterFirst.rows[0].status, "running");
    const replay = await processPgWorkerReport(pool, env, env.requestId);
    assert.deepEqual(replay, first);
    const afterReplay = await pool.query("SELECT status, updated_at FROM training_jobs WHERE id=$1", [jobId]);
    assert.equal(afterReplay.rows[0].status, "running");
    assert.equal(new Date(afterReplay.rows[0].updated_at).getTime(), new Date(afterFirst.rows[0].updated_at).getTime());

    // Even if the response/idempotency row is removed, the retained nonce must not
    // authorize a fresh execution merely because the requestId is identical.
    await pool.query("DELETE FROM protocol_idempotency WHERE worker_session_id=$1 AND request_id=$2", [workerId, env.requestId]);
    const afterRecordDeletion = await processPgWorkerReport(pool, env, env.requestId);
    assert.equal(afterRecordDeletion.kind, "response");
    if (afterRecordDeletion.kind !== "response") throw new Error("expected replay rejection response");
    assert.equal(afterRecordDeletion.status, 409);
    assert.equal((afterRecordDeletion.body as any).error, "replay_detected");
    const afterRejectedReplay = await pool.query("SELECT status, updated_at FROM training_jobs WHERE id=$1", [jobId]);
    assert.equal(new Date(afterRejectedReplay.rows[0].updated_at).getTime(), new Date(afterFirst.rows[0].updated_at).getTime());
  } finally {
    await pool.end();
  }
});
