import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../packages/db/src/migrate-postgres.ts";
import { PostgresTransferSessionRepository } from "../../packages/gpu-bridge/src/storage/postgres-sessions.ts";
import type { TransferSession } from "../../packages/gpu-bridge/src/storage/transfers.ts";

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
    const t = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('users','credit_ledger','invoices','gpu_jobs','worker_sessions','protocol_idempotency','aee_core_state')");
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

test("postgres integration: durable GPU transfer sessions, concurrent part merge and ownership isolation", { skip: !enabled && "set TEST_DATABASE_URL to isolated postgres" }, async () => {
  await withPool(async (pool) => {
    await migratePostgresPool(pool, loadCorePgMigrations(path.resolve("packages/db/migrations/sql")));
    const repo = new PostgresTransferSessionRepository(pool);
    const id = randomUUID();
    const now = new Date().toISOString();
    const session: TransferSession = {
      id, workerId: "integration-worker", jobId: "integration-job",
      objectKey: `integration/${id}/artifact.bin`, uploadId: `upload-${id}`,
      totalBytes: 10, expectedSha256: "a".repeat(64), partSizeBytes: 5 * 1024 * 1024,
      parts: [], status: "uploading", createdAt: now, updatedAt: now,
      expiresAt: "2100-01-01T00:00:00.000Z",
    };
    await repo.create(session);
    assert.deepEqual(await repo.get(id), session);
    await Promise.all([
      repo.recordPart({ id, workerId: session.workerId, jobId: session.jobId,
        part: { partNumber: 2, sha256: "b".repeat(64), bytes: 5 }, updatedAt: now }),
      repo.recordPart({ id, workerId: session.workerId, jobId: session.jobId,
        part: { partNumber: 1, sha256: "c".repeat(64), bytes: 5 }, updatedAt: now }),
    ]);
    assert.deepEqual((await repo.get(id))?.parts.map(part => part.partNumber), [1, 2]);
    assert.equal((await repo.listExpired("2101-01-01T00:00:00.000Z", "another-worker", session.jobId, 10)).length, 0);
    assert.equal((await repo.listExpired("2101-01-01T00:00:00.000Z", session.workerId, session.jobId, 10)).length, 1);
    await repo.update({ ...session, parts: (await repo.get(id))!.parts, status: "completed", updatedAt: now });
    await assert.rejects(repo.update({ ...session, status: "uploading" }), /transfer_session_not_found/);
    assert.equal((await repo.get(id))?.status, "completed");
    await pool.query("DELETE FROM gpu_transfer_sessions WHERE id=$1", [id]);
  });
});
