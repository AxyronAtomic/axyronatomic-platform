import test from "node:test";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb } from "./client.ts";
import { migrateSchema } from "./migrator.ts";
import { gpuJobs, users, workerSessions } from "./schema.ts";
import { ledgerApi } from "./runtime-select.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "./migrate-postgres.ts";

type ContractLedger = ReturnType<typeof ledgerApi>;
type JobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";
interface ContractContext {
  userId: string;
  createJob: (jobId: string, reserved: number, status: JobStatus) => Promise<void>;
}

async function runLedgerContract(L: ContractLedger, ctx: ContractContext) {
  const suffix = randomUUID();
  const grantKey = `contract-grant:${suffix}`;
  const grant = await L.addLedger({ userId: ctx.userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: grantKey });
  assert.equal(grant.balance, 10);
  const grantReplay = await L.addLedger({ userId: ctx.userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: grantKey });
  assert.equal(grantReplay.deduped, true);
  assert.equal(grantReplay.balance, 10);
  await assert.rejects(
    L.addLedger({ userId: ctx.userId, type: "grant_purchase", source: "purchase", amount: 11, idempotencyKey: grantKey }),
    /idempotency_key_conflict/,
  );
  await assert.rejects(
    L.addLedger({ userId: ctx.userId, type: "grant_purchase", source: "purchase", amount: Number.MAX_SAFE_INTEGER + 1 }),
    /amount_must_be_non_negative_safe_integer/,
  );
  for (const type of ["reserve", "consume", "release"] as const) {
    await assert.rejects(
      L.addLedger({ userId: ctx.userId, type, source: "system", amount: 1 }),
      /use_.*reservation_lifecycle/,
    );
  }
  assert.equal(await L.getBalance(ctx.userId), 10);

  const jobA = `contract-a:${suffix}`;
  await ctx.createJob(jobA, 4, "queued");
  const reserveA = await L.reserveCredits(ctx.userId, 4, jobA);
  assert.equal(reserveA.deduped, false);
  assert.equal(await L.getBalance(ctx.userId), 6);
  const reserveReplay = await L.reserveCredits(ctx.userId, 4, jobA);
  assert.equal(reserveReplay.deduped, true);
  assert.equal(reserveReplay.id, reserveA.id);
  assert.equal(await L.getBalance(ctx.userId), 6);
  await assert.rejects(L.reserveCredits(ctx.userId, 7, `contract-over:${suffix}`), /insufficient_credits/);

  const settled = await L.settleInference(ctx.userId, jobA, 3, 4, { result: { text: "confirmed" }, providerStatus: "succeeded" });
  assert.equal(settled.consumed, 3);
  assert.equal(settled.released, 1);
  assert.equal(settled.balance, 7);
  assert.equal(settled.deduped, false);
  const settledReplay = await L.settleInference(ctx.userId, jobA, 3, 4);
  assert.equal(settledReplay.deduped, true);
  assert.equal(settledReplay.balance, 7);

  const jobB = `contract-b:${suffix}`;
  await ctx.createJob(jobB, 5, "queued");
  await L.reserveCredits(ctx.userId, 5, jobB);
  assert.equal(await L.getBalance(ctx.userId), 2);
  const released = await L.releaseInference(ctx.userId, jobB, 5, "failed", "contract");
  assert.equal(released.released, 5);
  assert.equal(released.balance, 7);
  assert.equal(released.deduped, false);
  const releasedReplay = await L.releaseInference(ctx.userId, jobB, 5, "failed", "contract");
  assert.equal(releasedReplay.deduped, true);
  assert.equal(releasedReplay.balance, 7);

  const lateRelease = await L.releaseInference(ctx.userId, jobA, 4, "failed", "late");
  assert.equal(lateRelease.ignored, "already_succeeded");
  assert.equal(await L.getBalance(ctx.userId), 7);

  // Race two terminal paths against one reservation; only one may win.
  const jobRace = "contract-race:" + suffix;
  await ctx.createJob(jobRace, 2, "queued");
  await L.reserveCredits(ctx.userId, 2, jobRace);
  const race = await Promise.allSettled([
    L.settleInference(ctx.userId, jobRace, 1, 2, { result: { text: "race winner" } }),
    L.releaseInference(ctx.userId, jobRace, 2, "failed", "concurrent failure"),
  ]);
  const fulfilled = race.filter(item => item.status === "fulfilled");
  const rejected = race.filter(item => item.status === "rejected");
  assert.ok(fulfilled.length >= 1 && fulfilled.length <= 2);
  assert.ok(rejected.length <= 1);
  if (rejected.length) assert.match(String((rejected[0] as PromiseRejectedResult).reason), /job_terminal:failed|job_state_conflict/);
  const finalBalance = await L.getBalance(ctx.userId);
  assert.ok(finalBalance === 6 || finalBalance === 7);
}

function setupSqlite() {
  const dbPath = path.join("/tmp/opencode", `axyron-contract-${randomUUID()}.sqlite`);
  try { fs.unlinkSync(dbPath); } catch {}
  const { db, sqlite } = createDb(dbPath);
  migrateSchema(sqlite);
  const userId = randomUUID();
  const now = new Date();
  db.insert(users).values({ id: userId, email: `${userId}@contract.test`, passwordHash: "x", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return {
    db, sqlite, userId, dbPath,
    createJob: async (jobId: string, reserved: number, status: JobStatus) => {
      const at = new Date();
      db.insert(gpuJobs).values({ id: jobId, userId, status, provider: "dry-run", estimatedCostCredits: reserved, reservedCredits: reserved, consumedCredits: null, requestJson: "{}", createdAt: at, updatedAt: at }).run();
    },
  };
}

test("ledger contract: SQLite adapter matches the shared reservation semantics", async () => {
  const ctx = setupSqlite();
  try {
    await runLedgerContract(ledgerApi(ctx.db), { userId: ctx.userId, createJob: ctx.createJob });
  } finally {
    ctx.sqlite.close();
    try { fs.unlinkSync(ctx.dbPath); } catch {}
  }
});

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

test("ledger contract: PostgreSQL adapter matches the shared reservation semantics", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const userId = randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
       VALUES ($1,$2,'test-hash','user','active',$3,$3,$3)`,
      [userId, `${userId}@contract.integration.test`, now],
    );
    const createJob = async (jobId: string, reserved: number, status: JobStatus) => {
      await pool.query(
        `INSERT INTO gpu_jobs(id,user_id,status,estimated_cost_credits,reserved_credits,request_json,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$4,$5::jsonb,$6,$6)`,
        [jobId, userId, status, reserved, JSON.stringify({ contract: true }), now],
      );
    };
    await runLedgerContract(ledgerApi(pool), { userId, createJob });
  } finally {
    await pool.end();
  }
});


test("SQLite settlement and release reject a recovered worker claim before changing the ledger", async () => {
  const ctx = setupSqlite();
  try {
    const L = ledgerApi(ctx.db);
    const jobId = `stale-claim:${randomUUID()}`;
    await L.addLedger({
      userId: ctx.userId, type: "grant_purchase", source: "purchase",
      amount: 10, idempotencyKey: `stale-grant:${jobId}`,
    });
    await ctx.createJob(jobId, 3, "queued");
    await L.reserveCredits(ctx.userId, 3, jobId);
    const claimTime = new Date();
    ctx.db.insert(workerSessions).values({
      id: "worker-new", provider: "onlinegpu", label: "worker-new", status: "active",
      createdAt: claimTime, updatedAt: claimTime,
    }).run();
    ctx.db.update(gpuJobs).set({
      workerSessionId: "worker-new",
      workerClaimToken: "claim-new",
    }).where(eq(gpuJobs.id, jobId)).run();

    await assert.rejects(
      L.settleInference(ctx.userId, jobId, 2, 3, {
        expectedWorkerClaim: { workerSessionId: "worker-old", claimToken: "claim-old" },
      }),
      /worker_claim_fence_mismatch/,
    );
    await assert.rejects(
      L.releaseInference(ctx.userId, jobId, 3, "canceled", "stale cancellation", {
        workerSessionId: "worker-old", claimToken: "claim-old",
      }),
      /worker_claim_fence_mismatch/,
    );

    assert.equal(await L.getBalance(ctx.userId), 7);
    const job = ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    assert.equal(job?.status, "queued");
    assert.equal(job?.workerSessionId, "worker-new");
    assert.equal(job?.workerClaimToken, "claim-new");
  } finally {
    ctx.sqlite.close();
    try { fs.unlinkSync(ctx.dbPath); } catch {}
  }
});
