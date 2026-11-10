import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "@axyron/db";
import {
  claimPgIdempotentRequest, completePgIdempotentRequest, consumePgProtocolNonce,
} from "./postgres-idempotency.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

async function withDatabase(fn: (pool: Awaited<ReturnType<typeof createIsolatedPgPool>>) => Promise<void>) {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const workerId = randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO worker_sessions(id,provider,label,status,readiness,created_at,updated_at)
       VALUES($1,'local','integration worker','active','prepared',$2,$2)`,
      [workerId, now],
    );
    await fn(pool);
  } finally {
    await pool.end();
  }
}

function input(workerSessionId: string, requestId: string, nonce: string) {
  return { workerSessionId, requestId, nonce, type: "job.report", payload: { step: 10 }, idempotencyKey: requestId };
}

test("PostgreSQL GPU Bridge idempotency atomically admits one concurrent owner and replays terminal response", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const worker = (await pool.query("SELECT id FROM worker_sessions WHERE label='integration worker' ORDER BY created_at DESC LIMIT 1")).rows[0].id as string;
    const requestId = randomUUID();
    const nonce = randomUUID();
    const attempts = await Promise.all(Array.from({ length: 8 }, () =>
      claimPgIdempotentRequest(pool, input(worker, requestId, nonce), { leaseMs: 5_000 }),
    ));
    const fresh = attempts.filter(x => x.kind === "fresh");
    assert.equal(fresh.length, 1);
    assert.equal(attempts.filter(x => x.kind === "processing").length, 7);
    const owner = fresh[0];
    assert.equal(owner.kind, "fresh");
    if (owner.kind !== "fresh") throw new Error("expected_fresh_owner");
    assert.equal(await completePgIdempotentRequest(pool, worker, requestId, owner.ownerToken, 200, { ok: true }), true);
    const replay = await claimPgIdempotentRequest(pool, input(worker, requestId, nonce));
    assert.deepEqual(replay, { kind: "replay", status: 200, body: { ok: true } });
  });
});

test("PostgreSQL GPU Bridge replay nonce rejects reuse by another request across connections", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withDatabase(async pool => {
    const worker = (await pool.query("SELECT id FROM worker_sessions WHERE label='integration worker' ORDER BY created_at DESC LIMIT 1")).rows[0].id as string;
    const nonce = randomUUID();
    const outcomes = await Promise.all([
      consumePgProtocolNonce(pool, worker, nonce, randomUUID()),
      consumePgProtocolNonce(pool, worker, nonce, randomUUID()),
    ]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    assert.equal(outcomes.filter(x => !x).length, 1);
  });
});
