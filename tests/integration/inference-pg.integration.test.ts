import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { ledgerApi } from "@axyron/db";
import type { ProviderAdapter } from "@axyron/gpu-orchestrator";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../packages/db/src/migrate-postgres.ts";
import { syncInferenceJobPg, cancelInferenceJobPg, recoverInferenceJobsPg } from "../../apps/api/src/lib/inference-jobs-pg.ts";

// Real isolated PostgreSQL only. Provider responses are simulated by an in-test
// adapter: this validates the lifecycle/ledger, not a paid GPU provider.
const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

async function withDatabase(fn: (pool: pg.Pool) => Promise<void>) {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    await fn(pool);
  } finally {
    await pool.end();
  }
}

async function createUser(pool: pg.Pool) {
  const id = randomUUID();
  const now = new Date();
  await pool.query(
    `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
     VALUES ($1,$2,'test-hash','user','active',$3,$3,$3)`,
    [id, `${id}@inference.integration.test`, now],
  );
  return id;
}

async function createConversation(pool: pg.Pool, userId: string) {
  const id = randomUUID();
  await pool.query(`INSERT INTO conversations(id,user_id,title,created_at) VALUES($1,$2,'test',$3)`, [id, userId, new Date()]);
  return id;
}

async function createJob(pool: pg.Pool, input: { userId: string; conversationId: string; status?: string; reserved?: number; providerJobId?: string | null; ageMinutes?: number }) {
  const id = randomUUID();
  const reserved = input.reserved ?? 5;
  const now = new Date();
  await pool.query(
    `INSERT INTO gpu_jobs(id,user_id,status,provider,provider_job_id,estimated_cost_credits,reserved_credits,request_json,created_at,updated_at)
     VALUES($1,$2,$3,'other',$4,$5,$5,$6::jsonb,$7,$7)`,
    [id, input.userId, input.status ?? "queued", input.providerJobId ?? null, reserved, JSON.stringify({ conversationId: input.conversationId, req: { prompt: "hola" } }), now],
  );
  if (input.ageMinutes) await pool.query(`UPDATE gpu_jobs SET updated_at = now() - ($2::int * interval '1 minute') WHERE id=$1`, [id, input.ageMinutes]);
  return id;
}

function fakeAdapter(status: string, output?: unknown, error?: string): ProviderAdapter {
  return {
    name: "other",
    async quote() { return { provider: "other", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; },
    async start() { return { providerJobId: "provider-job" }; },
    async cancel() { /* simulated provider cancel */ },
    async getStatus() { return { status, output, error }; },
  };
}

function orchestrator(adapter: ProviderAdapter) {
  return { getAdapter: () => adapter };
}

async function readJob(pool: pg.Pool, jobId: string) {
  return (await pool.query(`SELECT status, consumed_credits, reserved_credits, result_json, settled_at FROM gpu_jobs WHERE id=$1`, [jobId])).rows[0];
}

async function countRows(pool: pg.Pool, sql: string, params: unknown[]) {
  return Number((await pool.query(sql, params)).rows[0].n);
}

test("PG inference sync settles only a confirmed result and is idempotent", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const conversationId = await createConversation(pool, userId);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `inf-grant:${userId}` });
    const jobId = await createJob(pool, { userId, conversationId, providerJobId: "p1" });
    await L.reserveCredits(userId, 5, jobId);

    const first = await syncInferenceJobPg(pool, orchestrator(fakeAdapter("completed", { text: "resultado real" })), jobId, userId);
    assert.equal(first.status, 200);
    assert.equal((first.body as any).terminal, true);
    assert.equal((first.body as any).settled.consumed, 5);
    assert.equal(await L.getBalance(userId), 5);
    const job = await readJob(pool, jobId);
    assert.equal(job.status, "succeeded");
    assert.ok(job.settled_at);
    assert.equal(await countRows(pool, `SELECT count(*)::int AS n FROM messages WHERE id=$1 AND content=$2`, [`assistant:${jobId}`, "resultado real"]), 1);
    assert.equal(await countRows(pool, `SELECT count(*)::int AS n FROM audit_log WHERE id=$1`, [`audit:settle:${jobId}`]), 1);

    const replay = await syncInferenceJobPg(pool, orchestrator(fakeAdapter("completed", { text: "resultado real" })), jobId, userId);
    assert.equal(replay.status, 200);
    assert.equal((replay.body as any).terminal, true);
    assert.equal(await L.getBalance(userId), 5);
    assert.equal(await countRows(pool, `SELECT count(*)::int AS n FROM messages WHERE id=$1`, [`assistant:${jobId}`]), 1);
    assert.equal(await countRows(pool, `SELECT count(*)::int AS n FROM audit_log WHERE id=$1`, [`audit:settle:${jobId}`]), 1);
  });
});

test("PG inference sync never settles when the confirmed result is not extractable", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const conversationId = await createConversation(pool, userId);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `inf-notext-grant:${userId}` });
    const jobId = await createJob(pool, { userId, conversationId, providerJobId: "p2" });
    await L.reserveCredits(userId, 5, jobId);

    const result = await syncInferenceJobPg(pool, orchestrator(fakeAdapter("completed", {})), jobId, userId);
    assert.equal(result.status, 200);
    assert.equal((result.body as any).sync, "succeeded_no_extractable_result");
    const job = await readJob(pool, jobId);
    assert.equal(job.status, "queued");
    assert.equal(await L.getBalance(userId), 5, "reserved credits must stay reserved without a real result");
  });
});

test("PG inference sync releases the reservation on provider failure", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const conversationId = await createConversation(pool, userId);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `inf-fail-grant:${userId}` });
    const jobId = await createJob(pool, { userId, conversationId, providerJobId: "p3" });
    await L.reserveCredits(userId, 5, jobId);

    const result = await syncInferenceJobPg(pool, orchestrator(fakeAdapter("failed", undefined, "provider_boom")), jobId, userId);
    assert.equal(result.status, 200);
    assert.equal((result.body as any).terminal, true);
    assert.equal((result.body as any).released.released, 5);
    assert.equal(await L.getBalance(userId), 10);
    assert.equal((await readJob(pool, jobId)).status, "failed");
  });
});

test("PG inference cancel releases the reservation only after provider confirms terminal state", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const conversationId = await createConversation(pool, userId);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `inf-cancel-grant:${userId}` });
    const jobId = await createJob(pool, { userId, conversationId, providerJobId: "p4" });
    await L.reserveCredits(userId, 5, jobId);

    const pending = await cancelInferenceJobPg(pool, orchestrator(fakeAdapter("running")), jobId, userId);
    assert.equal(pending.status, 409);
    assert.equal((pending.body as any).error, "provider_cancellation_pending");
    assert.equal(await L.getBalance(userId), 5, "reservation must remain until provider confirms terminal state");

    const confirmed = await syncInferenceJobPg(pool, orchestrator(fakeAdapter("canceled")), jobId, userId);
    assert.equal(confirmed.status, 200);
    assert.equal((confirmed.body as any).terminal, true);
    assert.equal((confirmed.body as any).released.released, 5);
    assert.equal(await L.getBalance(userId), 10);
    assert.equal((await readJob(pool, jobId)).status, "canceled");

    const replay = await cancelInferenceJobPg(pool, orchestrator(fakeAdapter("canceled")), jobId, userId);
    assert.equal(replay.status, 200);
    assert.equal((replay.body as any).deduped, true);
    assert.equal(await L.getBalance(userId), 10);
  });
});

test("PG inference recovery settles stale provider jobs and releases stale reservations", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const conversationId = await createConversation(pool, userId);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 20, idempotencyKey: `inf-recover-grant:${userId}` });

    const settleJob = await createJob(pool, { userId, conversationId, providerJobId: "p5", ageMinutes: 120 });
    await L.reserveCredits(userId, 5, settleJob);
    const releaseJob = await createJob(pool, { userId, conversationId, status: "reserved", providerJobId: null, ageMinutes: 120 });
    await L.reserveCredits(userId, 5, releaseJob);
    const recentJob = await createJob(pool, { userId, conversationId, providerJobId: "p6", ageMinutes: 0 });
    await L.reserveCredits(userId, 5, recentJob);

    const summary = await recoverInferenceJobsPg(pool, orchestrator(fakeAdapter("completed", { text: "recovered" })), { olderThanMinutes: 30, limit: 10 });
    assert.equal(summary.scanned, 2);
    assert.equal(summary.settled, 1);
    assert.equal(summary.released, 1);
    assert.equal(summary.errors.length, 0);
    assert.equal((await readJob(pool, settleJob)).status, "succeeded");
    assert.equal((await readJob(pool, releaseJob)).status, "failed");
    assert.equal((await readJob(pool, recentJob)).status, "queued");
    assert.equal(await L.getBalance(userId), 10, "consumed 5 + one reservation still held");
  });
});

test("PG inference concurrent sync settles exactly once", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const conversationId = await createConversation(pool, userId);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `inf-race-grant:${userId}` });
    const jobId = await createJob(pool, { userId, conversationId, providerJobId: "p7" });
    await L.reserveCredits(userId, 5, jobId);

    const results = await Promise.all(
      Array.from({ length: 6 }, () => syncInferenceJobPg(pool, orchestrator(fakeAdapter("completed", { text: "race" })), jobId, userId)),
    );
    assert.ok(results.every(r => r.status === 200));
    const nonDeduped = results.filter(r => (r.body as any).settled && (r.body as any).settled.deduped === false).length;
    assert.equal(nonDeduped, 1);
    assert.equal(await L.getBalance(userId), 5);
    assert.equal(await countRows(pool, `SELECT count(*)::int AS n FROM messages WHERE id=$1`, [`assistant:${jobId}`]), 1);
    assert.equal(await countRows(pool, `SELECT count(*)::int AS n FROM audit_log WHERE id=$1`, [`audit:settle:${jobId}`]), 1);
  });
});
