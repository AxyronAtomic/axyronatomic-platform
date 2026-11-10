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
