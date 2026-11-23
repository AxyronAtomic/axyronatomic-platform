import test from "node:test";
import assert from "node:assert/strict";
import type { Pool } from "pg";
import { addPostgresLedger, reservePostgresCredits, settlePostgresInference, releasePostgresInference } from "./postgres-ledger.ts";

function fakePool(options: { balance?: number; userExists?: boolean; failInsert?: boolean } = {}) {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const state = { balance: options.balance ?? 20, committed: false, rolledBack: false, released: false };
  const client = {
    async query(sql: string, values?: unknown[]) {
      calls.push({ sql, values });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        if (sql === "COMMIT") state.committed = true;
        if (sql === "ROLLBACK") state.rolledBack = true;
        return { rows: [], rowCount: null };
      }
      if (sql.includes("SELECT id FROM users")) {
        return { rows: options.userExists === false ? [] : [{ id: values?.[0] }], rowCount: options.userExists === false ? 0 : 1 };
      }
      if (sql.includes("SELECT id, user_id, type, amount FROM credit_ledger")) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("COALESCE(SUM(CASE")) {
        return { rows: [{ balance: state.balance }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO credit_ledger")) {
        if (options.failInsert) throw new Error("insert_failed");
        if (values?.[2] === "reserve") state.balance -= Number(values[4]);
        else if (["grant_subscription", "grant_purchase", "release", "refund", "adjust_admin"].includes(String(values?.[2]))) state.balance += Number(values?.[4]);
        return { rows: [{ id: values?.[0] }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() { state.released = true; },
  };
  const pool = {
    connect: async () => client,
    query: client.query,
  } as unknown as Pool;
  return { pool, calls, state };
}

test("PostgreSQL ledger serializes a user before inserting a credit entry", async () => {
  const fake = fakePool({ balance: 20 });
  const result = await addPostgresLedger(fake.pool, {
    userId: "user-1", type: "grant_purchase", source: "purchase", amount: 5, idempotencyKey: "invoice-1",
  });
  const lockIndex = fake.calls.findIndex(c => c.sql.includes("FOR UPDATE"));
  const insertIndex = fake.calls.findIndex(c => c.sql.includes("INSERT INTO credit_ledger"));
  assert.ok(lockIndex >= 0 && lockIndex < insertIndex);
  assert.equal(result.balance, 25);
  assert.equal(fake.state.committed, true);
  assert.equal(fake.state.rolledBack, false);
  assert.equal(fake.state.released, true);
});

test("PostgreSQL reservation rejects insufficient credits and rolls back", async () => {
  const fake = fakePool({ balance: 3 });
  await assert.rejects(
    reservePostgresCredits(fake.pool, "user-1", 5, "job-1"),
    /insufficient_credits/,
  );
  assert.equal(fake.state.committed, false);
  assert.equal(fake.state.rolledBack, true);
  assert.equal(fake.calls.some(c => c.sql.includes("INSERT INTO credit_ledger")), false);
});

test("PostgreSQL reservation records a debit atomically", async () => {
  const fake = fakePool({ balance: 20 });
  const result = await reservePostgresCredits(fake.pool, "user-1", 7, "job-2");
  assert.equal(result.balance, 13);
  assert.equal(result.deduped, false);
  assert.equal(fake.state.committed, true);
});

test("PostgreSQL ledger rejects a missing user and releases its client", async () => {
  const fake = fakePool({ userExists: false });
  await assert.rejects(
    addPostgresLedger(fake.pool, { userId: "missing", type: "grant_purchase", source: "purchase", amount: 1 }),
    /user_not_found/,
  );
  assert.equal(fake.state.rolledBack, true);
  assert.equal(fake.state.released, true);
});

test("PostgreSQL ledger rejects unsafe amounts before opening a transaction", async () => {
  const fake = fakePool();
  await assert.rejects(
    addPostgresLedger(fake.pool, { userId: "user-1", type: "grant_purchase", source: "purchase", amount: 1.5 }),
    /amount_must_be_non_negative_safe_integer/,
  );
  assert.equal(fake.calls.length, 0);
});

test("generic PostgreSQL ledger API cannot bypass the guarded reserve operation", async () => {
  const fake = fakePool({ balance: 20 });
  await assert.rejects(
    addPostgresLedger(fake.pool, { userId: "user-1", type: "reserve", source: "system", amount: 5 }),
    /use_postgres_reservation_lifecycle/,
  );
  assert.equal(fake.calls.length, 0);
});

test("PostgreSQL ledger rolls back when the insert fails", async () => {
  const fake = fakePool({ failInsert: true });
  await assert.rejects(
    addPostgresLedger(fake.pool, {
      userId: "user-1", type: "grant_purchase", source: "purchase", amount: 2,
    }),
    /insert_failed/,
  );
  assert.equal(fake.state.committed, false);
  assert.equal(fake.state.rolledBack, true);
  assert.equal(fake.state.released, true);
});

test("generic PostgreSQL ledger API cannot bypass reservation settlement", async () => {
  const fake = fakePool({ balance: 20 });
  await assert.rejects(
    addPostgresLedger(fake.pool, { userId: "user-1", type: "release", source: "system", amount: 5 }),
    /use_postgres_reservation_lifecycle/,
  );
  await assert.rejects(
    addPostgresLedger(fake.pool, { userId: "user-1", type: "consume", source: "system", amount: 5 }),
    /use_postgres_reservation_lifecycle/,
  );
  assert.equal(fake.calls.length, 0);
});


test("PostgreSQL settlement fences a stale claim under the locked job row before ledger writes", async () => {
  const calls: string[] = [];
  const state = { rolledBack: false, released: false };
  const client = {
    async query(sql: string) {
      calls.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: null };
      if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [], rowCount: null }; }
      if (sql.includes("SELECT id FROM users")) return { rows: [{ id: "user-1" }], rowCount: 1 };
      if (sql.includes("FROM gpu_jobs") && sql.includes("FOR UPDATE")) {
        return { rows: [{
          id: "job-1", user_id: "user-1", status: "running",
          reserved_credits: 3, consumed_credits: 0, result_json: null,
          last_provider_status: "worker_running",
          worker_session_id: "worker-new", worker_claim_token: "claim-new",
        }], rowCount: 1 };
      }
      throw new Error("unexpected_query_after_claim_fence");
    },
    release() { state.released = true; },
  };
  const pool = { async connect() { return client; } } as unknown as Pool;

  await assert.rejects(
    settlePostgresInference(pool, "user-1", "job-1", 2, 3, {
      expectedWorkerClaim: { workerSessionId: "worker-old", claimToken: "claim-old" },
    }),
    /worker_claim_fence_mismatch/,
  );

  const lockedJobQuery = calls.find(sql => sql.includes("FROM gpu_jobs")) ?? "";
  assert.match(lockedJobQuery, /worker_session_id, worker_claim_token/);
  assert.match(lockedJobQuery, /FOR UPDATE/);
  assert.equal(calls.some(sql => sql.includes("credit_ledger")), false);
  assert.equal(state.rolledBack, true);
  assert.equal(state.released, true);
});

test("PostgreSQL release fences a stale claim under the locked job row before ledger writes", async () => {
  const calls: string[] = [];
  const state = { rolledBack: false, released: false };
  const client = {
    async query(sql: string) {
      calls.push(sql);
      if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: null };
      if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [], rowCount: null }; }
      if (sql.includes("SELECT id FROM users")) return { rows: [{ id: "user-1" }], rowCount: 1 };
      if (sql.includes("FROM gpu_jobs") && sql.includes("FOR UPDATE")) {
        return { rows: [{
          id: "job-2", user_id: "user-1", status: "running",
          reserved_credits: 3, consumed_credits: 0, result_json: null,
          last_provider_status: "worker_running",
          worker_session_id: "worker-new", worker_claim_token: "claim-new",
        }], rowCount: 1 };
      }
      throw new Error("unexpected_query_after_claim_fence");
    },
    release() { state.released = true; },
  };
  const pool = { async connect() { return client; } } as unknown as Pool;

  await assert.rejects(
    releasePostgresInference(pool, "user-1", "job-2", 3, "canceled", "stale cancel", {
      workerSessionId: "worker-old", claimToken: "claim-old",
    }),
    /worker_claim_fence_mismatch/,
  );

  const lockedJobQuery = calls.find(sql => sql.includes("FROM gpu_jobs")) ?? "";
  assert.match(lockedJobQuery, /worker_session_id, worker_claim_token/);
  assert.match(lockedJobQuery, /FOR UPDATE/);
  assert.equal(calls.some(sql => sql.includes("credit_ledger")), false);
  assert.equal(state.rolledBack, true);
  assert.equal(state.released, true);
});
