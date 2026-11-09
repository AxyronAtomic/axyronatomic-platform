import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addPostgresLedger, getPostgresBalance, reservePostgresCredits, settlePostgresReservation } from "./postgres-ledger.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "./migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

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
