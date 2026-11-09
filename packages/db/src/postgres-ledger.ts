import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export type PgLedgerType = "grant_subscription" | "grant_purchase" | "reserve" | "consume" | "release" | "refund" | "adjust_admin";
export type PgLedgerSource = "subscription" | "purchase" | "admin" | "system";
export interface PgLedgerInput {
  userId: string;
  type: PgLedgerType;
  source: PgLedgerSource;
  amount: number;
  refType?: string;
  refId?: string;
  idempotencyKey?: string;
  meta?: unknown;
}
export interface PgLedgerResult { id: string | null; deduped: boolean; balance: number }

const CREDIT_TYPES = new Set<PgLedgerType>([
  "grant_subscription", "grant_purchase", "release", "refund", "adjust_admin",
]);

function assertAmount(amount: number, allowZero = true) {
  if (!Number.isSafeInteger(amount) || amount < (allowZero ? 0 : 1)) {
    throw new Error("amount_must_be_non_negative_safe_integer");
  }
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
    throw error;
  } finally {
    client.release();
  }
}

/** Serializes balance-changing operations per user. The users row is the lock anchor. */
async function lockUser(client: PoolClient, userId: string) {
  const result = await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
  if (result.rowCount !== 1) throw new Error("user_not_found");
}

async function readBalance(client: PoolClient, userId: string): Promise<number> {
  const result = await client.query<{ balance: string | number | null }>(
    `SELECT COALESCE(SUM(CASE
      WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
      WHEN type = 'reserve' THEN -amount
      ELSE 0
    END), 0)::bigint AS balance
    FROM credit_ledger WHERE user_id = $1`,
    [userId],
  );
  const balance = Number(result.rows[0]?.balance ?? 0);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("ledger_balance_invariant_failed");
  return balance;
}

async function addLedgerLocked(client: PoolClient, input: PgLedgerInput): Promise<PgLedgerResult> {
  assertAmount(input.amount);
  if (input.idempotencyKey) {
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; amount: number }>(
      "SELECT id, user_id, type, amount FROM credit_ledger WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.user_id !== input.userId || row.type !== input.type || Number(row.amount) !== input.amount) {
        throw new Error("idempotency_key_conflict");
      }
      return { id: row.id, deduped: true, balance: await readBalance(client, input.userId) };
    }
  }

  const id = randomUUID();
  const result = await client.query(
    `INSERT INTO credit_ledger
      (id, user_id, type, source, amount, balance_after, ref_type, ref_id, idempotency_key, meta_json, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,now())
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [id, input.userId, input.type, input.source, input.amount, null, input.refType ?? null,
      input.refId ?? null, input.idempotencyKey ?? null, input.meta == null ? null : JSON.stringify(input.meta)],
  );
  if (result.rowCount !== 1) {
    if (!input.idempotencyKey) throw new Error("ledger_insert_conflict");
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; amount: number }>(
      "SELECT id, user_id, type, amount FROM credit_ledger WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    const row = existing.rows[0];
    if (!row) throw new Error("ledger_insert_conflict");
    if (row.user_id !== input.userId || row.type !== input.type || Number(row.amount) !== input.amount) {
      throw new Error("idempotency_key_conflict");
    }
    return { id: row.id, deduped: true, balance: await readBalance(client, input.userId) };
  }

  const balance = await readBalance(client, input.userId);
  await client.query("UPDATE credit_ledger SET balance_after = $2 WHERE id = $1", [id, balance]);
  return { id, deduped: false, balance };
}

/** PostgreSQL ledger write with a real ACID transaction and per-user serialization. */
export async function addPostgresLedger(pool: Pool, input: PgLedgerInput): Promise<PgLedgerResult> {
  assertAmount(input.amount);
  if (input.type === "reserve") throw new Error("use_reserve_postgres_credits");
  return inTransaction(pool, async client => {
    await lockUser(client, input.userId);
    return addLedgerLocked(client, input);
  });
}

export async function getPostgresBalance(pool: Pool, userId: string): Promise<number> {
  const result = await pool.query<{ balance: string | number | null }>(
    `SELECT COALESCE(SUM(CASE
      WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
      WHEN type = 'reserve' THEN -amount
      ELSE 0
    END), 0)::bigint AS balance
    FROM credit_ledger WHERE user_id = $1`,
    [userId],
  );
  const balance = Number(result.rows[0]?.balance ?? 0);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("ledger_balance_invariant_failed");
  return balance;
}

/** Atomically checks available credits and records one reservation. */
export async function reservePostgresCredits(
  pool: Pool,
  userId: string,
  amount: number,
  refId: string,
): Promise<PgLedgerResult> {
  assertAmount(amount, false);
  if (!refId.trim()) throw new Error("ref_id_required");
  return inTransaction(pool, async client => {
    await lockUser(client, userId);
    const idempotencyKey = `reserve:${refId}`;
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; amount: number }>(
      "SELECT id, user_id, type, amount FROM credit_ledger WHERE idempotency_key = $1",
      [idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.user_id !== userId || row.type !== "reserve" || Number(row.amount) !== amount) {
        throw new Error("idempotency_key_conflict");
      }
      return { id: row.id, deduped: true, balance: await readBalance(client, userId) };
    }
    const balance = await readBalance(client, userId);
    if (balance < amount) throw new Error("insufficient_credits");
    const result = await addLedgerLocked(client, {
      userId, type: "reserve", source: "system", amount,
      refType: "gpu_job", refId, idempotencyKey,
    });
    if (result.balance < 0) throw new Error("negative_balance_guard");
    return result;
  });
}

export const postgresLedgerInternals = { inTransaction, readBalance, lockUser, CREDIT_TYPES };
