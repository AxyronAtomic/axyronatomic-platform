import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users, workerSessions, gpuJobs } from "@axyron/db";
import {
  claimInferenceJobPg,
  claimInferenceJobSqlite,
  completeInferenceJobSqlite,
  completeInferenceJobPg,
  failInferenceJobSqlite,
  failInferenceJobPg,
  recoverStaleInferenceJobsSqlite,
  recoverStaleInferenceJobsPg,
} from "./persistence/inference-workers.ts";

function setupSqliteInferenceClaim() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axyron-inference-claim-"));
  const dbPath = path.join(dir, "inference.sqlite");
  const { db, sqlite } = createDb(dbPath);
  migrateSchema(sqlite);
  const now = new Date();
  const userId = randomUUID();
  const workerId = randomUUID();
  const jobId = randomUUID();
  db.insert(users).values({
    id: userId, email: `${userId}@test.local`, passwordHash: "x", role: "user",
    termsAcceptedAt: now, createdAt: now, updatedAt: now,
  }).run();
  db.insert(workerSessions).values({
    id: workerId, provider: "onlinegpu", label: "inference-test", status: "active",
    readiness: "validated_real_session", tokenHash: "test-token-hash",
    createdAt: now, updatedAt: now, lastHeartbeatAt: now,
  }).run();
  db.insert(gpuJobs).values({
    id: jobId, userId, status: "queued", provider: "onlinegpu",
    estimatedCostCredits: 4, reservedCredits: 4,
    requestJson: JSON.stringify({ req: {
      modelRef: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
      modelRevision: "immutable-revision",
      modelSha256: "a".repeat(64),
      prompt: "hello", maxTokens: 32, temperature: 0.2,
    } }),
    createdAt: now, updatedAt: now,
  }).run();
  return { db, sqlite, dir, workerId, jobId };
}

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
  // Claim eligibility and ownership are enforced in the same atomic statement.
  assert.match(sql, /WITH candidate AS \(/);
  assert.match(sql, /w\.status='active'/);
  assert.match(sql, /w\.token_hash IS NOT NULL/);
  assert.match(sql, /w\.token_revoked_at IS NULL/);
  assert.match(sql, /w\.token_expires_at IS NULL OR w\.token_expires_at > NOW\(\)/);
  assert.match(sql, /g\.status='queued'/);
  assert.match(sql, /g\.provider='onlinegpu'/);
  assert.match(sql, /g\.worker_session_id=\$1 OR g\.worker_session_id IS NULL/);
  assert.match(sql, /FOR SHARE OF w FOR UPDATE OF g SKIP LOCKED/);
  assert.match(sql, /UPDATE gpu_jobs g SET status='running'/);
  assert.match(sql, /RETURNING g\.id,g\.user_id,g\.request_json,g\.reserved_credits,g\.worker_claim_token/);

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
          worker_session_id: "worker-1",
          worker_claim_token: "token-3",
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
  const pool = {
    async query(text: string) {
      queries.push(text);
      if (/SELECT id,user_id,status,worker_session_id,worker_claim_token,worker_attempts,reserved_credits FROM gpu_jobs/.test(text)) {
        return { rowCount: 1, rows: [{
          id: "job-dead-letter", user_id: "user-1", status: "running",
          worker_session_id: "worker-1", worker_claim_token: "token-3",
          worker_attempts: 3, reserved_credits: 3,
        }] };
      }
      return { rowCount: 0, rows: [] };
    },
    async connect() { return client; },
  };

  const result = await failInferenceJobPg(
    pool,
    "worker-1",
    "job-dead-letter",
    "token-3",
    "heartbeat expired",
    false,
    true,
  );

  assert.ok("released" in result);
  assert.equal(result.released, 3);
  assert.equal(result.deduped, false);
  assert.equal(queries.some(q => /worker_retry_queued/.test(q)), false);
  assert.equal(queries.some(q => /UPDATE gpu_jobs/.test(q)), true);
});


test("PostgreSQL stale recovery locks worker then job and rechecks heartbeat before requeue", async () => {
  const poolSql: string[] = [];
  const txSql: string[] = [];
  const client = {
    async query(text: string, params?: unknown[]) {
      txSql.push(text);
      if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") return { rowCount: null, rows: [] };
      if (/FROM worker_sessions WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "worker-old", status: "active", last_heartbeat_at: new Date(Date.now() - 10 * 60_000), is_stale: true }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1$/.test(text)) {
        return { rowCount: 1, rows: [{ id: "job-stale", user_id: "user-1", status: "running", worker_session_id: "worker-old", worker_claim_token: "claim-old", worker_attempts: 1, reserved_credits: 0 }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "job-stale", user_id: "user-1", status: "running", worker_session_id: "worker-old", worker_claim_token: "claim-old", worker_attempts: 1 }] };
      }
      if (/UPDATE gpu_jobs SET status='queued'/.test(text)) return { rowCount: 1, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const pool = {
    async query(text: string) {
      poolSql.push(text);
      return { rowCount: 1, rows: [{ id: "job-stale", worker_session_id: "worker-old", worker_claim_token: "claim-old" }] };
    },
    async connect() { return client; },
  };
  const result = await recoverStaleInferenceJobsPg(pool, { heartbeatTimeoutMinutes: 5, limit: 1 });
  assert.equal(result.requeued, 1);
  const workerLockIndex = txSql.findIndex(q => /worker_sessions.*FOR UPDATE/.test(q));
  const jobLockIndex = txSql.findIndex(q => /FROM gpu_jobs.*FOR UPDATE/.test(q));
  assert.ok(workerLockIndex >= 0 && workerLockIndex < jobLockIndex);
  const update = txSql.find(q => /UPDATE gpu_jobs SET status='queued'/.test(q)) ?? "";
  assert.match(update, /worker_session_id=\$2 AND worker_claim_token=\$3/);
  assert.doesNotMatch(update, /worker_attempts/);
});

test("PostgreSQL stale recovery releases dead-letter credits in the same locked transaction", async () => {
  const statements: string[] = [];
  const client = {
    async query(text: string, values?: unknown[]) {
      statements.push(text);
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text)) return { rowCount: null, rows: [] };
      if (/FROM worker_sessions WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "worker-dead", status: "inactive", last_heartbeat_at: null, is_stale: true }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1$/.test(text)) {
        return { rowCount: 1, rows: [{
          id: "job-dead", user_id: "user-dead", status: "running",
          worker_session_id: "worker-dead", worker_claim_token: "claim-dead",
          worker_attempts: 3, reserved_credits: 4, consumed_credits: 0,
          result_json: null, last_provider_status: "worker_running",
        }] };
      }
      if (/SELECT id FROM users WHERE id = \$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "user-dead" }] };
      }
      if (/FROM gpu_jobs/.test(text) && /FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{
          id: "job-dead", user_id: "user-dead", status: "running",
          worker_session_id: "worker-dead", worker_claim_token: "claim-dead",
          reserved_credits: 4, consumed_credits: 0, result_json: null,
          last_provider_status: "worker_running",
        }] };
      }
      if (/SELECT user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key/.test(text)) {
        return { rowCount: 1, rows: [{
          user_id: "user-dead", type: "reserve", source: "system",
          amount: 4, ref_type: "gpu_job", ref_id: "job-dead",
        }] };
      }
      if (/SELECT id, user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key/.test(text)) return { rowCount: 0, rows: [] };
      if (/INSERT INTO credit_ledger/.test(text)) return { rowCount: 1, rows: [{ id: "release-entry" }] };
      if (/UPDATE credit_ledger SET balance_after/.test(text)) return { rowCount: 1, rows: [] };
      if (/UPDATE gpu_jobs/.test(text)) return { rowCount: 1, rows: [] };
      if (/SELECT COALESCE\(SUM/.test(text)) return { rowCount: 1, rows: [{ balance: 4 }] };
      throw new Error("unexpected_query:" + text);
    },
    release() {},
  };
  let poolQueries = 0;
  const pool = {
    async query() {
      poolQueries += 1;
      return { rowCount: 1, rows: [{ id: "job-dead", worker_session_id: "worker-dead", worker_claim_token: "claim-dead" }] };
    },
    async connect() { return client; },
  };

  const result = await recoverStaleInferenceJobsPg(pool, { heartbeatTimeoutMinutes: 5, limit: 1 });
  assert.equal(result.errors.length, 0);
  assert.equal(result.requeued, 0);
  assert.equal(result.skipped, 0);
  assert.equal(poolQueries, 1);
  const workerLock = statements.findIndex(q => /worker_sessions.*FOR UPDATE/.test(q));
  const userLock = statements.findIndex(q => /FROM users.*FOR UPDATE/.test(q));
  const jobLock = statements.findIndex(q => /FROM gpu_jobs.*FOR UPDATE/.test(q));
  const releaseInsert = statements.findIndex(q => /INSERT INTO credit_ledger/.test(q));
  const terminalUpdate = statements.findIndex(q => /UPDATE gpu_jobs/.test(q));
  assert.ok(workerLock >= 0 && workerLock < userLock && userLock < jobLock);
  assert.ok(jobLock < releaseInsert && releaseInsert < terminalUpdate);
  assert.equal(statements.filter(q => q === "BEGIN").length, 1);
  assert.equal(statements.filter(q => q === "COMMIT").length, 1);
});

test("PostgreSQL stale recovery skips a heartbeat refreshed before its locked recheck", async () => {
  const client = {
    async query(text: string) {
      if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") return { rowCount: null, rows: [] };
      if (/FROM worker_sessions WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "worker-fresh", status: "active", last_heartbeat_at: new Date(), is_stale: false }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1$/.test(text)) {
        return { rowCount: 1, rows: [{ id: "job-fresh", user_id: "user-1", status: "running", worker_session_id: "worker-fresh", worker_claim_token: "claim-fresh", worker_attempts: 1, reserved_credits: 0 }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "job-fresh", status: "running", worker_session_id: "worker-fresh", worker_claim_token: "claim-fresh", worker_attempts: 1 }] };
      }
      throw new Error("recovery_must_not_update_fresh_worker_job");
    },
    release() {},
  };
  const pool = {
    async query() { return { rowCount: 1, rows: [{ id: "job-fresh", worker_session_id: "worker-fresh", worker_claim_token: "claim-fresh" }] }; },
    async connect() { return client; },
  };
  const result = await recoverStaleInferenceJobsPg(pool, { heartbeatTimeoutMinutes: 5, limit: 1 });
  assert.deepEqual(result, { scanned: 1, requeued: 0, skipped: 1, errors: [] });
});

test("PostgreSQL claim query places LIMIT before FOR UPDATE SKIP LOCKED", async () => {
  let sql = "";
  const pool = {
    async query(text: string) {
      sql = text;
      return { rowCount: 0, rows: [] };
    },
  };
  const result = await claimInferenceJobPg(pool, "worker-lock");
  assert.equal(result, null);
  assert.match(sql, /ORDER BY g\.created_at ASC LIMIT 1 FOR SHARE OF w FOR UPDATE OF g SKIP LOCKED/);
  assert.doesNotMatch(sql, /ORDER BY g\.created_at ASC FOR UPDATE SKIP LOCKED LIMIT 1/);
});

test("a worker from before recovery cannot cancel a job after another worker reclaimed it", async () => {
  let queryCount = 0;
  let connectCount = 0;
  const pool = {
    async query(text: string) {
      queryCount += 1;
      assert.match(text, /worker_claim_token/);
      return {
        rowCount: 1,
        rows: [{
          id: "job-reclaimed",
          user_id: "user-1",
          status: "running",
          worker_session_id: "worker-new",
          worker_claim_token: "claim-new",
          worker_attempts: 2,
          reserved_credits: 3,
        }],
      };
    },
    async connect() {
      connectCount += 1;
      throw new Error("ledger_must_not_be_reached");
    },
  };

  await assert.rejects(
    failInferenceJobPg(pool, "worker-old", "job-reclaimed", "claim-old", "late cancel", true),
    /worker_job_mismatch/,
  );
  assert.equal(queryCount, 1);
  assert.equal(connectCount, 0);
});

test("a worker from before recovery cannot complete after a new claim is installed", async () => {
  let queryCount = 0;
  const pool = {
    async query(text: string) {
      queryCount += 1;
      assert.match(text, /FOR UPDATE/);
      return {
        rowCount: 1,
        rows: [{
          id: "job-reclaimed-complete",
          user_id: "user-1",
          status: "running",
          worker_session_id: "worker-new",
          worker_claim_token: "claim-new",
          reserved_credits: 3,
          request_json: JSON.stringify({ req: { modelRef: "authorized" } }),
        }],
      };
    },
  };

  await assert.rejects(
    completeInferenceJobPg(pool, "worker-old", "job-reclaimed-complete", "claim-old", { text: "stale result" }),
    /worker_job_mismatch/,
  );
  assert.equal(queryCount, 1);
});


test("PostgreSQL stale recovery loses safely when completion wins the claim-token CAS", async () => {
  const txSql: string[] = [];
  const client = {
    async query(text: string) {
      txSql.push(text);
      if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") return { rowCount: null, rows: [] };
      if (/FROM worker_sessions WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "worker-old", status: "inactive", last_heartbeat_at: null, is_stale: true }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1$/.test(text)) {
        return { rowCount: 1, rows: [{ id: "job-completion-wins", user_id: "user-1", status: "running", worker_session_id: "worker-old", worker_claim_token: "claim-old", worker_attempts: 1, reserved_credits: 0 }] };
      }
      if (/FROM gpu_jobs WHERE id=\$1 FOR UPDATE/.test(text)) {
        return { rowCount: 1, rows: [{ id: "job-completion-wins", user_id: "user-1", status: "running", worker_session_id: "worker-old", worker_claim_token: "claim-old", worker_attempts: 1 }] };
      }
      if (/UPDATE gpu_jobs SET status='queued'/.test(text)) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const pool = {
    async query() {
      return { rowCount: 1, rows: [{ id: "job-completion-wins", worker_session_id: "worker-old", worker_claim_token: "claim-old" }] };
    },
    async connect() { return client; },
  };
  const result = await recoverStaleInferenceJobsPg(pool, { heartbeatTimeoutMinutes: 5, limit: 1 });
  assert.deepEqual(result, { scanned: 1, requeued: 0, skipped: 1, errors: [] });
  const update = txSql.find(q => /UPDATE gpu_jobs SET status='queued'/.test(q)) ?? "";
  assert.match(update, /worker_session_id=\$2 AND worker_claim_token=\$3/);
});

test("SQLite claim validates the worker and atomically persists one durable claim", async () => {
  const { db, sqlite, dir, workerId, jobId } = setupSqliteInferenceClaim();
  try {
    const first = await claimInferenceJobSqlite(db, workerId);
    assert.equal(first?.id, jobId);
    assert.equal(first?.prompt, "hello");
    assert.ok(first?.claimToken && first.claimToken.length > 20);

    const persisted = db.select().from(gpuJobs).where((await import("drizzle-orm")).eq(gpuJobs.id, jobId)).get();
    assert.equal(persisted?.status, "running");
    assert.equal(persisted?.workerSessionId, workerId);
    assert.equal(persisted?.workerClaimToken, first?.claimToken);
    assert.equal(persisted?.workerAttempts, 1);

    const second = await claimInferenceJobSqlite(db, workerId);
    assert.equal(second, null);
  } finally {
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite claim fails closed for revoked and expired worker credentials", async () => {
  const { db, sqlite, dir, workerId, jobId } = setupSqliteInferenceClaim();
  try {
    const { eq } = await import("drizzle-orm");
    db.update(workerSessions).set({ status: "revoked", tokenRevokedAt: new Date() }).where(eq(workerSessions.id, workerId)).run();
    await assert.rejects(claimInferenceJobSqlite(db, workerId), /worker_not_active/);
    const untouched = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    assert.equal(untouched?.status, "queued");
    assert.equal(untouched?.workerClaimToken, null);

    db.update(workerSessions).set({
      status: "active",
      tokenRevokedAt: null,
      tokenExpiresAt: new Date(Date.now() - 1),
    }).where(eq(workerSessions.id, workerId)).run();
    await assert.rejects(claimInferenceJobSqlite(db, workerId), /worker_not_active/);
    const stillQueued = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    assert.equal(stillQueued?.status, "queued");
  } finally {
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("SQLite stale worker cannot complete or cancel after a replacement claim", async () => {
  const { db, sqlite, dir, workerId, jobId } = setupSqliteInferenceClaim();
  try {
    const { eq } = await import("drizzle-orm");
    db.update(gpuJobs).set({
      status: "running",
      workerSessionId: workerId,
      workerClaimToken: "replacement-claim-token",
      workerAttempts: 2,
    }).where(eq(gpuJobs.id, jobId)).run();

    await assert.rejects(
      completeInferenceJobSqlite(db, workerId, jobId, "stale-claim-token", { text: "late result" }),
      /worker_claim_fence_mismatch/,
    );
    await assert.rejects(
      failInferenceJobSqlite(db, workerId, jobId, "stale-claim-token", "late cancel", true),
      /worker_claim_fence_mismatch/,
    );

    const unchanged = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    assert.equal(unchanged?.status, "running");
    assert.equal(unchanged?.workerClaimToken, "replacement-claim-token");
  } finally {
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test("SQLite stale recovery requeues with the captured worker claim without consuming an attempt", async () => {
  const { db, sqlite, dir, workerId, jobId } = setupSqliteInferenceClaim();
  try {
    const { eq } = await import("drizzle-orm");
    const staleAt = new Date(Date.now() - 10 * 60_000);
    db.update(workerSessions).set({
      status: "stale",
      lastHeartbeatAt: staleAt,
      updatedAt: staleAt,
    }).where(eq(workerSessions.id, workerId)).run();
    db.update(gpuJobs).set({
      status: "running",
      workerSessionId: workerId,
      workerClaimToken: "stale-claim-token",
      workerAttempts: 1,
      runningAt: staleAt,
      updatedAt: staleAt,
    }).where(eq(gpuJobs.id, jobId)).run();

    const summary = await recoverStaleInferenceJobsSqlite(db, { heartbeatTimeoutMinutes: 5, limit: 10 });
    assert.deepEqual(summary, { scanned: 1, requeued: 1, skipped: 0, errors: [] });

    const recovered = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    assert.equal(recovered?.status, "queued");
    assert.equal(recovered?.workerSessionId, null);
    assert.equal(recovered?.workerClaimToken, null);
    assert.equal(recovered?.workerAttempts, 1);
  } finally {
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite stale recovery leaves a job alone when its worker heartbeat is fresh", async () => {
  const { db, sqlite, dir, workerId, jobId } = setupSqliteInferenceClaim();
  try {
    const { eq } = await import("drizzle-orm");
    const staleAt = new Date(Date.now() - 10 * 60_000);
    db.update(gpuJobs).set({
      status: "running",
      workerSessionId: workerId,
      workerClaimToken: "fresh-worker-claim",
      workerAttempts: 1,
      runningAt: staleAt,
      updatedAt: staleAt,
    }).where(eq(gpuJobs.id, jobId)).run();

    const summary = await recoverStaleInferenceJobsSqlite(db, { heartbeatTimeoutMinutes: 5, limit: 10 });
    assert.deepEqual(summary, { scanned: 1, requeued: 0, skipped: 1, errors: [] });

    const unchanged = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    assert.equal(unchanged?.status, "running");
    assert.equal(unchanged?.workerClaimToken, "fresh-worker-claim");
  } finally {
    sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
