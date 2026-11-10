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
