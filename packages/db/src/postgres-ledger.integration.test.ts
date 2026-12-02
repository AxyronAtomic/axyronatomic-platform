import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  addPostgresLedger,
  createReservedInferenceJob,
  getPostgresBalance,
  reservePostgresCredits,
  settlePostgresReservation,
  listStalePostgresReservations,
} from "./postgres-ledger.ts";
import { ledgerApi } from "./runtime-select.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "./migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

test("PostgreSQL migration set preserves object storage and orders GPU replay nonces afterward", () => {
  const migrations = loadCorePgMigrations();
  const ids = migrations.map(m => m.id);
  assert.equal(new Set(ids).size, ids.length, "migration identifiers must be unique");
  const objectStorage = ids.indexOf("0005_object_storage_transfers");
  const replayNonces = ids.indexOf("0006_gpu_bridge_replay_nonces");
  assert.ok(objectStorage >= 0, "object storage migration must be present");
  assert.ok(replayNonces > objectStorage, "replay nonce migration must follow object storage");
  assert.match(migrations[objectStorage].sql, /CREATE TABLE IF NOT EXISTS gpu_transfer_sessions/);
  assert.match(migrations[replayNonces].sql, /CREATE TABLE IF NOT EXISTS protocol_replay_nonces/);
});


async function withDatabase(fn: (pool: import("pg").Pool) => Promise<void>) {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    await fn(pool);
  } finally {
    await pool.end();
  }
}

async function createUser(pool: import("pg").Pool) {
  const id = randomUUID();
  const now = new Date();
  await pool.query(
    `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
     VALUES ($1,$2,'test-hash','user','active',$3,$3,$3)`,
    [id, `${id}@ledger.integration.test`, now],
  );
  return id;
}

test("PostgreSQL ledger grants and reserves credits idempotently", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const grant = await addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `grant:${userId}`,
    });
    assert.equal(grant.balance, 10);
    const reservation = await reservePostgresCredits(pool, userId, 5, `job:${userId}`);
    const replay = await reservePostgresCredits(pool, userId, 5, `job:${userId}`);
    assert.equal(reservation.deduped, false);
    assert.equal(replay.deduped, true);
    assert.equal(replay.id, reservation.id);
    assert.equal(await getPostgresBalance(pool, userId), 5);
    await assert.rejects(reservePostgresCredits(pool, userId, 6, `overdraw:${userId}`), /insufficient_credits/);
  });
});

test("PostgreSQL ledger serializes concurrent reservations and prevents overspending", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    await addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `concurrent-grant:${userId}`,
    });
    const attempts = await Promise.allSettled([
      reservePostgresCredits(pool, userId, 6, `concurrent-a:${userId}`),
      reservePostgresCredits(pool, userId, 6, `concurrent-b:${userId}`),
      reservePostgresCredits(pool, userId, 6, `concurrent-c:${userId}`),
    ]);
    assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
    assert.equal(attempts.filter(x => x.status === "rejected").length, 2);
    assert.equal(await getPostgresBalance(pool, userId), 4);
  });
});

test("PostgreSQL reservation settlement releases unused credits exactly once", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    await addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 20, idempotencyKey: `settlement-grant:${userId}`,
    });
    await reservePostgresCredits(pool, userId, 12, `settlement-job:${userId}`);
    const result = await settlePostgresReservation(pool, userId, `settlement-job:${userId}`, 7);
    assert.deepEqual(
      { consumed: result.consumed, released: result.released, balance: result.balance, deduped: result.deduped },
      { consumed: 7, released: 5, balance: 13, deduped: false },
    );
    const replay = await settlePostgresReservation(pool, userId, `settlement-job:${userId}`, 7);
    assert.equal(replay.deduped, true);
    assert.equal(replay.balance, 13);
    await assert.rejects(settlePostgresReservation(pool, userId, `settlement-job:${userId}`, 8), /reservation_settlement_conflict/);
  });
});

async function createJob(pool: import("pg").Pool, userId: string, reserved: number, status = "reserved") {
  const id = randomUUID();
  const now = new Date();
  await pool.query(
    `INSERT INTO gpu_jobs(id,user_id,status,estimated_cost_credits,reserved_credits,request_json,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$4,$5::jsonb,$6,$6)`,
    [id, userId, status, reserved, JSON.stringify({ test: true }), now],
  );
  return id;
}

async function readJob(pool: import("pg").Pool, jobId: string) {
  const r = await pool.query(`SELECT status, consumed_credits, reserved_credits, settled_at FROM gpu_jobs WHERE id=$1`, [jobId]);
  return r.rows[0];
}

test("runtime PostgreSQL adapter blocks ledger lifecycle bypass and never returns a negative balance", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const L = ledgerApi(pool);
    await assert.rejects(
      L.addLedger({ userId, type: "reserve", source: "system", amount: 5 }),
      /use_postgres_reservation_lifecycle/,
    );
    await assert.rejects(
      L.addLedger({ userId, type: "consume", source: "system", amount: 5 }),
      /use_postgres_reservation_lifecycle/,
    );
    await assert.rejects(
      L.addLedger({ userId, type: "release", source: "system", amount: 5 }),
      /use_postgres_reservation_lifecycle/,
    );
    assert.equal(await L.getBalance(userId), 0);
  });
});

test("runtime PostgreSQL adapter serializes concurrent reservations", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `runtime-grant:${userId}` });
    const attempts = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => L.reserveCredits(userId, 6, `runtime-${i}:${userId}`)),
    );
    assert.equal(attempts.filter(x => x.status === "fulfilled").length, 1);
    assert.equal(attempts.filter(x => x.status === "rejected").length, 7);
    assert.equal(await L.getBalance(userId), 4);
  });
});

test("runtime PostgreSQL adapter settles and releases a job reservation exactly once", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const jobId = await createJob(pool, userId, 12, "queued");
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 20, idempotencyKey: `runtime-settle-grant:${userId}` });
    await L.reserveCredits(userId, 12, jobId);

    const settled = await L.settleInference(userId, jobId, 7, 12, { result: { text: "confirmed" }, providerStatus: "succeeded" });
    assert.deepEqual(
      { consumed: settled.consumed, released: settled.released, balance: settled.balance, deduped: settled.deduped },
      { consumed: 7, released: 5, balance: 13, deduped: false },
    );
    const replay = await L.settleInference(userId, jobId, 7, 12);
    assert.equal(replay.deduped, true);
    assert.equal(replay.balance, 13);
    const afterRelease = await L.releaseInference(userId, jobId, 12, "failed", "late_failure");
    assert.equal(afterRelease.ignored, "already_succeeded");
    assert.equal(await L.getBalance(userId), 13);
    const job = await readJob(pool, jobId);
    assert.equal(job.status, "succeeded");
    assert.equal(Number(job.consumed_credits), 7);
  });
});

test("runtime PostgreSQL adapter releases failed jobs and recovers stale reservations", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const jobId = await createJob(pool, userId, 10);
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `runtime-release-grant:${userId}` });
    await L.reserveCredits(userId, 10, jobId);

    const staleBefore = await listStalePostgresReservations(pool, new Date(Date.now() + 60_000));
    assert.ok(staleBefore.some(r => r.refId === jobId && r.userId === userId && r.amount === 10));

    const released = await L.releaseInference(userId, jobId, 10, "failed", "worker_lost");
    assert.equal(released.released, 10);
    assert.equal(released.deduped, false);
    assert.equal(await L.getBalance(userId), 10);
    const replay = await L.releaseInference(userId, jobId, 10, "failed", "worker_lost");
    assert.equal(replay.deduped, true);
    assert.equal(await L.getBalance(userId), 10);

    const staleAfter = await listStalePostgresReservations(pool, new Date(Date.now() + 60_000));
    assert.equal(staleAfter.some(r => r.refId === jobId), false);
    const job = await readJob(pool, jobId);
    assert.equal(job.status, "failed");
    assert.ok(job.settled_at);
  });
});

test("runtime PostgreSQL adapter never double-settles or double-releases under concurrency", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    const jobId = await createJob(pool, userId, 10, "queued");
    const L = ledgerApi(pool);
    await L.addLedger({ userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `runtime-race-grant:${userId}` });
    await L.reserveCredits(userId, 10, jobId);

    const results = await Promise.allSettled([
      L.settleInference(userId, jobId, 10, 10, { result: { text: "confirmed" } }),
      L.releaseInference(userId, jobId, 10, "failed", "race"),
    ]);
    const job = await readJob(pool, jobId);
    const balance = await L.getBalance(userId);
    if (job.status === "succeeded") {
      assert.equal(balance, 0);
      assert.equal(results[0].status, "fulfilled");
    } else {
      assert.equal(job.status, "failed");
      assert.equal(balance, 10);
      assert.equal(results[1].status, "fulfilled");
    }
    const stale = await listStalePostgresReservations(pool, new Date(Date.now() + 60_000));
    assert.equal(stale.some(r => r.refId === jobId), false);
  });
});

test("PostgreSQL inference job creation and credit reservation are one atomic transaction", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    await addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 5, idempotencyKey: `atomic-grant:${userId}`,
    });

    await assert.rejects(
      createReservedInferenceJob(pool, {
        jobId: randomUUID(),
        userId,
        provider: "gpu.ai",
        estimatedCredits: 6,
        requestJson: JSON.stringify({ prompt: "should rollback" }),
        idempotencyKey: `atomic-insufficient:${userId}`,
        requestHash: "hash-insufficient",
      }),
      /insufficient_credits/,
    );
    assert.equal(await getPostgresBalance(pool, userId), 5);
    assert.equal(
      Number((await pool.query("SELECT count(*)::int AS n FROM gpu_jobs WHERE user_id=$1", [userId])).rows[0].n),
      0,
      "failed reservation must not leave an orphaned job",
    );
  });
});

test("PostgreSQL atomic inference creation deduplicates concurrent submissions", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    await addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 5, idempotencyKey: `atomic-race-grant:${userId}`,
    });

    const key = `atomic-race:${userId}`;
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => createReservedInferenceJob(pool, {
        jobId: randomUUID(),
        userId,
        provider: "gpu.ai",
        estimatedCredits: 5,
        requestJson: JSON.stringify({ prompt: "same request" }),
        idempotencyKey: key,
        requestHash: "same-hash",
      })),
    );
    assert.equal(results.filter(r => !r.deduped).length, 1);
    assert.equal(results.filter(r => r.deduped).length, 5);
    assert.equal(new Set(results.map(r => r.jobId)).size, 1);
    assert.equal(await getPostgresBalance(pool, userId), 0);
    assert.equal(
      Number((await pool.query("SELECT count(*)::int AS n FROM gpu_jobs WHERE user_id=$1", [userId])).rows[0].n),
      1,
    );
    assert.equal(
      Number((await pool.query("SELECT count(*)::int AS n FROM credit_ledger WHERE user_id=$1 AND type='reserve'", [userId])).rows[0].n),
      1,
    );
  });
});

test("PostgreSQL ledger idempotency keys reject conflicting payloads", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const userId = await createUser(pool);
    await addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `conflict:${userId}`,
    });
    await assert.rejects(addPostgresLedger(pool, {
      userId, type: "grant_purchase", source: "purchase", amount: 11, idempotencyKey: `conflict:${userId}`,
    }), /idempotency_key_conflict/);
    assert.equal(await getPostgresBalance(pool, userId), 10);
  });
});
