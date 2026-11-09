import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../packages/db/src/migrate-postgres.ts";
import { addPostgresLedger, getPostgresBalance, reservePostgresCredits, settlePostgresReservation } from "../../packages/db/src/postgres-ledger.ts";

// Isolated PostgreSQL only. CI sets TEST_DATABASE_URL to a disposable postgres service.
// No production DB. Tests fail if URL configured but DB unreachable/migrations invalid.
// In CI, missing TEST_DATABASE_URL is a failure (never a silent skip).
const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

async function withPool(fn: (pool: any) => Promise<void>) {
  const pool = await createIsolatedPgPool(url);
  try { await fn(pool); } finally { await pool.end(); }
}

test("postgres integration: migrations apply from empty-compatible state and rerun idempotently", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    const migrations = loadCorePgMigrations(path.resolve("packages/db/migrations/sql"));
    assert.ok(migrations.length >= 3, "expected core/gpu-bridge/aee migration files");
    await migratePostgresPool(pool, migrations);
    await migratePostgresPool(pool, migrations); // idempotent rerun
    const applied = await pool.query("SELECT id FROM schema_migrations ORDER BY id");
    assert.ok(applied.rows.some((r: any) => /0001_core/.test(r.id)));
    const t = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('users','credit_ledger','invoices','gpu_jobs','worker_sessions','protocol_idempotency','aee_core_state')");
    const names = new Set(t.rows.map((r: any) => r.table_name));
    for (const n of ["users","credit_ledger","invoices","gpu_jobs","worker_sessions","protocol_idempotency","aee_core_state"]) assert.ok(names.has(n), `missing table ${n}`);
  });
});

test("postgres integration: constraints, transaction rollback, FK behavior", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const uid = randomUUID(); const now = new Date().toISOString();
    await pool.query(`INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at) VALUES ($1,$2,'x','user','active',$3,$3,$3)`, [uid, `${uid}@test.local`, now]);
    await assert.rejects(pool.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,created_at) VALUES($1,$2,'grant_purchase','purchase',-1,$3)`, [randomUUID(), uid, now]), /amount|check|constraint/i);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,idempotency_key,created_at) VALUES($1,$2,'grant_purchase','purchase',10,$3,$4)`, [randomUUID(), uid, `rb:${uid}`, now]);
      await c.query("ROLLBACK");
    } finally { c.release(); }
    const n = await pool.query(`SELECT count(*)::int AS n FROM credit_ledger WHERE idempotency_key=$1`, [`rb:${uid}`]);
    assert.equal(n.rows[0].n, 0);
  });
});

test("postgres integration: idempotent ledger/invoice keys and concurrent reserve-like claims", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const uid = randomUUID(); const now = new Date().toISOString();
    await pool.query(`INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at) VALUES ($1,$2,'x','user','active',$3,$3,$3)`, [uid, `${uid}@test.local`, now]);
    const idem = `idem:${uid}`;
    await pool.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,idempotency_key,created_at) VALUES($1,$2,'grant_purchase','purchase',50,$3,$4)`, [randomUUID(), uid, idem, now]);
    await pool.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,idempotency_key,created_at) VALUES($1,$2,'grant_purchase','purchase',50,$3,$4) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`, [randomUUID(), uid, idem, now]);
    const rows = await pool.query(`SELECT count(*)::int AS n, coalesce(sum(amount),0)::int AS s FROM credit_ledger WHERE user_id=$1`, [uid]);
    assert.equal(rows.rows[0].n, 1); assert.equal(rows.rows[0].s, 50);
    // Concurrent reserve claims: unique idempotency key ensures exactly one row.
    const ref = `job:${randomUUID()}`;
    await Promise.all(Array.from({ length: 8 }, async () => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'reserve','system',10,'gpu_job',$3,$4,$5) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`, [randomUUID(), uid, ref, `reserve:${ref}`, now]);
        await c.query("COMMIT");
      } catch (e) { try { await c.query("ROLLBACK"); } catch {} } finally { c.release(); }
    }));
    const reserves = await pool.query(`SELECT count(*)::int AS n FROM credit_ledger WHERE idempotency_key=$1`, [`reserve:${ref}`]);
    assert.equal(reserves.rows[0].n, 1);
  });
});

test("postgres integration: webhook/invoice provider-event dedupe keys", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const uid = randomUUID(); const now = new Date().toISOString();
    await pool.query(`INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at) VALUES ($1,$2,'x','user','active',$3,$3,$3)`, [uid, `${uid}@test.local`, now]);
    const inv = randomUUID(); const idem = `intent:${inv}`;
    await pool.query(`INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,provider_invoice_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'credits',1000,'USD','pending','qvapay',$3,$4,$5::jsonb,$6)`, [inv, uid, `tx:${inv}`, idem, JSON.stringify({ expectedCredits: 10 }), now]);
    await assert.rejects(pool.query(`INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,idempotency_key,created_at) VALUES($1,$2,'credits',1000,'USD','pending','qvapay',$3,$4)`, [randomUUID(), uid, idem, now]), /unique|duplicate|constraint/i);
  });
});


test("postgres integration: transactional ledger grants, reserves, deduplicates and prevents overspending", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const uid = randomUUID();
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
       VALUES ($1,$2,'x','user','active',$3,$3,$3)`,
      [uid, `${uid}@ledger.test`, now],
    );

    const grant = await addPostgresLedger(pool, {
      userId: uid, type: "grant_purchase", source: "purchase", amount: 10,
      idempotencyKey: `grant:${uid}`,
    });
    assert.equal(grant.deduped, false);
    assert.equal(grant.balance, 10);

    const first = await reservePostgresCredits(pool, uid, 5, `job-a:${uid}`);
    const replay = await reservePostgresCredits(pool, uid, 5, `job-a:${uid}`);
    assert.equal(first.deduped, false);
    assert.equal(replay.deduped, true);
    assert.equal(replay.id, first.id);
    assert.equal(await getPostgresBalance(pool, uid), 5);

    await assert.rejects(
      reservePostgresCredits(pool, uid, 6, `job-b:${uid}`),
      /insufficient_credits/,
    );

    const attempts = await Promise.allSettled([
      reservePostgresCredits(pool, uid, 3, `job-c:${uid}`),
      reservePostgresCredits(pool, uid, 3, `job-d:${uid}`),
      reservePostgresCredits(pool, uid, 3, `job-e:${uid}`),
    ]);
    const fulfilled = attempts.filter(x => x.status === "fulfilled");
    const rejected = attempts.filter(x => x.status === "rejected");
    assert.equal(fulfilled.length, 1, "only one concurrent reservation may spend the remaining five credits");
    assert.equal(rejected.length, 2);
    assert.equal(await getPostgresBalance(pool, uid), 2);
  });
});

test("postgres integration: ledger idempotency keys reject payload conflicts", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const uid = randomUUID();
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
       VALUES ($1,$2,'x','user','active',$3,$3,$3)`,
      [uid, `${uid}@ledger-conflict.test`, now],
    );
    await addPostgresLedger(pool, {
      userId: uid, type: "grant_purchase", source: "purchase", amount: 10,
      idempotencyKey: `conflict:${uid}`,
    });
    await assert.rejects(
      addPostgresLedger(pool, {
        userId: uid, type: "grant_purchase", source: "purchase", amount: 11,
        idempotencyKey: `conflict:${uid}`,
      }),
      /idempotency_key_conflict/,
    );
    assert.equal(await getPostgresBalance(pool, uid), 10);
  });
});


test("postgres integration: reservation settlement returns unused credits exactly once", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const uid = randomUUID();
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
       VALUES ($1,$2,'x','user','active',$3,$3,$3)`,
      [uid, `${uid}@settlement.test`, now],
    );
    await addPostgresLedger(pool, {
      userId: uid, type: "grant_purchase", source: "purchase", amount: 20,
      idempotencyKey: `settlement-grant:${uid}`,
    });
    await reservePostgresCredits(pool, uid, 12, `settlement-job:${uid}`);
    assert.equal(await getPostgresBalance(pool, uid), 8);
    const settled = await settlePostgresReservation(pool, uid, `settlement-job:${uid}`, 7);
    assert.deepEqual(
      { consumed: settled.consumed, released: settled.released, balance: settled.balance, deduped: settled.deduped },
      { consumed: 7, released: 5, balance: 13, deduped: false },
    );
    const replay = await settlePostgresReservation(pool, uid, `settlement-job:${uid}`, 7);
    assert.equal(replay.deduped, true);
    assert.equal(replay.balance, 13);
    await assert.rejects(
      settlePostgresReservation(pool, uid, `settlement-job:${uid}`, 8),
      /reservation_settlement_conflict/,
    );
  });
});
