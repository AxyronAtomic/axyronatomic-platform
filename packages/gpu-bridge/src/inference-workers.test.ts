import test from "node:test";
import assert from "node:assert/strict";
import {
  claimInferenceJobPg,
  completeInferenceJobPg,
  failInferenceJobPg,
  recoverStaleInferenceJobsPg,
} from "./persistence/inference-workers.ts";

test("claimInferenceJobPg persists and returns the durable claim token", async () => {
  let sql = "";
  let values: unknown[] = [];
  const pool = {
    async query(text: string, params?: unknown[]) {
      sql = text;
      values = params ?? [];
      return {
        rowCount: 1,
        rows: [{
          id: "job-1",
          user_id: "user-1",
          request_json: JSON.stringify({ req: {
            modelRef: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
            modelRevision: "abc123",
            modelSha256: "a".repeat(64),
            prompt: "hello",
            maxTokens: 32,
            temperature: 0.2,
          }}),
          reserved_credits: 3,
          worker_claim_token: "durable-token-1",
        }],
      };
    },
  };

  const job = await claimInferenceJobPg(pool, "worker-1");

  assert.equal(job?.claimToken, "durable-token-1");
  assert.match(sql, /worker_claim_token=\$2/);
  assert.equal(values[0], "worker-1");
  assert.equal(typeof values[1], "string");
  assert.ok((values[1] as string).length > 20);
});

test("terminal successful completion is idempotently deduped before fencing checks", async () => {
  const pool = {
    async query() {
      return {
        rowCount: 1,
        rows: [{
          id: "job-2",
          user_id: "user-1",
          status: "succeeded",
          worker_session_id: null,
          worker_claim_token: null,
          reserved_credits: 3,
          request_json: JSON.stringify({ req: { modelRef: "authorized" } }),
        }],
      };
    },
  };

  const result = await completeInferenceJobPg(pool, "old-worker", "job-2", "old-token", { text: "replay" });
  assert.deepEqual(result, { deduped: true });
});

test("terminal failed completion is idempotently deduped before fencing checks", async () => {
  const pool = {
    async query() {
      return {
        rowCount: 1,
        rows: [{
          id: "job-3",
          user_id: "user-1",
          status: "failed",
          worker_session_id: null,
          worker_claim_token: null,
          worker_attempts: 3,
          reserved_credits: 3,
        }],
      };
    },
  };

  const result = await failInferenceJobPg(pool, "old-worker", "job-3", "old-token", "late failure");
  assert.deepEqual(result, { deduped: true });
});


test("active PostgreSQL completion enforces the durable claim token", async () => {
  const pool = {
    async query(text: string) {
      assert.match(text, /worker_claim_token/);
      return {
        rowCount: 1,
        rows: [{
          id: "job-active",
          user_id: "user-1",
          status: "running",
          worker_session_id: "worker-1",
          worker_claim_token: "new-token",
          reserved_credits: 3,
          request_json: JSON.stringify({ req: { modelRef: "authorized" } }),
        }],
      };
    },
  };
  await assert.rejects(
    completeInferenceJobPg(pool, "worker-1", "job-active", "old-token", { text: "late" }),
    /worker_claim_fence_mismatch/,
  );
});

test("active PostgreSQL failure enforces the durable claim token", async () => {
  const pool = {
    async query(text: string) {
      assert.match(text, /worker_claim_token/);
      return {
        rowCount: 1,
        rows: [{
          id: "job-active-fail",
          user_id: "user-1",
          status: "running",
          worker_session_id: "worker-1",
          worker_claim_token: "new-token",
          worker_attempts: 1,
          reserved_credits: 3,
        }],
      };
    },
  };
  await assert.rejects(
    failInferenceJobPg(pool, "worker-1", "job-active-fail", "old-token", "late"),
    /worker_claim_fence_mismatch/,
  );
});


test("PostgreSQL failure at retry limit is terminal and does not requeue", async () => {
  const queries: string[] = [];
  const client = {
    async query(text: string) {
      queries.push(text);
      if (text === "BEGIN" || text === "COMMIT") return { rowCount: null, rows: [] };
      if (/SELECT id FROM users/.test(text)) return { rowCount: 1, rows: [{ id: "user-1" }] };
      if (/SELECT id, user_id, status, reserved_credits/.test(text)) {
        return { rowCount: 1, rows: [{
          id: "job-dead-letter",
          user_id: "user-1",
          status: "running",
          reserved_credits: 3,
          consumed_credits: 0,
          result_json: null,
          last_provider_status: "worker_running",
        }] };
      }
      if (/SELECT user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key/.test(text)) {
        if (queries.filter(q => /SELECT user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key/.test(q)).length === 1) {
          return { rowCount: 1, rows: [{ user_id: "user-1", type: "reserve", source: "system", amount: 3, ref_type: "gpu_job", ref_id: "job-dead-letter" }] };
        }
        return { rowCount: 0, rows: [] };
      }
      if (/INSERT INTO credit_ledger/.test(text)) return { rowCount: 1, rows: [{ id: "release-ledger-1" }] };
      if (/UPDATE gpu_jobs/.test(text)) return { rowCount: 1, rows: [] };
      if (/SELECT COALESCE\(SUM/.test(text)) return { rowCount: 1, rows: [{ balance: 3 }] };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const pool = { async connect() { return client; } };

  const result = await failInferenceJobPg(
    pool,
    "worker-1",
    "job-dead-letter",
    "token-3",
    "heartbeat expired",
    false,
    true,
  );

  assert.equal(result.released, 3);
  assert.equal(result.deduped, false);
  assert.equal(queries.some(q => /worker_retry_queued/.test(q)), false);
  assert.equal(queries.some(q => /UPDATE gpu_jobs/.test(q)), true);
});


test("PostgreSQL stale recovery fences requeue with the captured claim token", async () => {
  const sql: string[] = [];
  const pool = {
    async query(text: string, params?: unknown[]) {
      sql.push(text);
      if (/SELECT g\.id,g\.worker_session_id,g\.worker_claim_token/.test(text)) {
        return {
          rowCount: 1,
          rows: [{
            id: "job-stale",
            worker_session_id: "worker-old",
            worker_claim_token: "claim-old",
            worker_attempts: 1,
            user_id: "user-1",
            reserved_credits: 3,
            worker_status: "inactive",
            last_heartbeat_at: null,
          }],
        };
      }
      return { rowCount: 1, rows: [] };
    },
  };
  const result = await recoverStaleInferenceJobsPg(pool, { heartbeatTimeoutMinutes: 5, limit: 1 });
  assert.equal(result.requeued, 1);
  const update = sql.find(q => /UPDATE gpu_jobs SET status='queued'/.test(q)) ?? "";
  assert.match(update, /worker_claim_token=\$4/);
});
