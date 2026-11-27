import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../packages/db/src/migrate-postgres.ts";
import { applyQvaPayInvoiceEventPg, type PgTransactionRunner } from "../../apps/api/src/lib/qvapay-events.ts";

// Real isolated PostgreSQL only. This validates the same event-application path
// used by the HTTP webhook and the reconciliation script.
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

const runnerFor = (pool: pg.Pool): PgTransactionRunner => async (fn) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

async function createUser(pool: pg.Pool) {
  const id = randomUUID();
  const now = new Date();
  await pool.query(
    `INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at)
     VALUES ($1,$2,'test-hash','user','active',$3,$3,$3)`,
    [id, `${id}@billing.integration.test`, now],
  );
  return id;
}

async function balance(pool: pg.Pool, userId: string) {
  const r = await pool.query(
    `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS b FROM credit_ledger WHERE user_id=$1`,
    [userId],
  );
  return Number(r.rows[0].b);
}

test("PG: paid webhook binds a lost createInvoice response by remote_id exactly once", { skip: !enabled }, async () => {
  await withDatabase(async (pool) => {
    const userId = await createUser(pool);
    const invoiceId = randomUUID();
    const providerId = `tx-bind-${randomUUID()}`;
    await pool.query(
      `INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,provider_invoice_id,idempotency_key,meta_json,created_at)
       VALUES($1,$2,'credits',500,'USD','pending','qvapay',NULL,$3,$4::jsonb,$5)`,
      [invoiceId, userId, `bind:${invoiceId}`, JSON.stringify({ credits: 7, providerStatus: "provider_error_ambiguous" }), new Date()],
    );
    const run = runnerFor(pool);
    const first = await applyQvaPayInvoiceEventPg({ providerInvoiceId: providerId, remoteId: invoiceId, status: "paid", amount: 5 }, run);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const inv = (await pool.query(`SELECT status, provider_invoice_id FROM invoices WHERE id=$1`, [invoiceId])).rows[0];
    assert.equal(inv.status, "paid");
    assert.equal(inv.provider_invoice_id, providerId);
    assert.equal(await balance(pool, userId), 7);
    const second = await applyQvaPayInvoiceEventPg({ providerInvoiceId: providerId, remoteId: invoiceId, status: "paid", amount: 5 }, run);
    assert.equal(second.status, 200);
    assert.equal(second.body.idempotent, true);
    assert.equal(await balance(pool, userId), 7);
    const audit = await pool.query(`SELECT action FROM audit_log WHERE target_id=$1`, [invoiceId]);
    assert.ok(audit.rows.some((r) => r.action === "webhook.qvapay.bound_by_remote_id"));
  });
});

test("PG: paid webhook on a canceled invoice returns 409 and records paid_unfulfilled", { skip: !enabled }, async () => {
  await withDatabase(async (pool) => {
    const userId = await createUser(pool);
    const invoiceId = randomUUID();
    const providerId = `tx-canceled-${randomUUID()}`;
    await pool.query(
      `INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,provider_invoice_id,idempotency_key,meta_json,created_at)
       VALUES($1,$2,'credits',500,'USD','canceled','qvapay',$3,$4,$5::jsonb,$6)`,
      [invoiceId, userId, providerId, `canceled:${invoiceId}`, JSON.stringify({ credits: 4 }), new Date()],
    );
    const result = await applyQvaPayInvoiceEventPg({ providerInvoiceId: providerId, remoteId: invoiceId, status: "paid", amount: 5 }, runnerFor(pool));
    assert.equal(result.status, 409);
    assert.equal(result.body.error, "invoice_not_payable");
    assert.equal(await balance(pool, userId), 0);
    const audit = await pool.query(`SELECT action FROM audit_log WHERE target_id=$1`, [invoiceId]);
    assert.ok(audit.rows.some((r) => r.action === "billing.paid_unfulfilled"));
  });
});

test("PG: webhook refuses to rebind a remote_id that already has another provider invoice", { skip: !enabled }, async () => {
  await withDatabase(async (pool) => {
    const userId = await createUser(pool);
    const invoiceId = randomUUID();
    await pool.query(
      `INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,provider_invoice_id,idempotency_key,meta_json,created_at)
       VALUES($1,$2,'credits',500,'USD','pending','qvapay',$3,$4,$5::jsonb,$6)`,
      [invoiceId, userId, `tx-existing-${invoiceId}`, `mismatch:${invoiceId}`, JSON.stringify({ credits: 9 }), new Date()],
    );
    const result = await applyQvaPayInvoiceEventPg({ providerInvoiceId: `tx-other-${randomUUID()}`, remoteId: invoiceId, status: "paid", amount: 5 }, runnerFor(pool));
    assert.equal(result.status, 409);
    assert.equal(result.body.error, "invoice_correlation_mismatch");
    assert.equal(await balance(pool, userId), 0);
  });
});
