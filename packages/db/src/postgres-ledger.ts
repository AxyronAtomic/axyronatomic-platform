import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

export type PgLedgerType = "grant_subscription" | "grant_purchase" | "reserve" | "consume" | "release" | "refund" | "adjust_admin" | "purchase_plan";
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

function assertAmount(amount: number, allowZero = true, allowNegative = false) {
  if (!Number.isSafeInteger(amount) || (allowNegative ? amount === 0 : amount < (allowZero ? 0 : 1))) {
    throw new Error("invalid_ledger_amount");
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
      WHEN type IN ('reserve','purchase_plan') THEN -amount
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
  assertAmount(input.amount, true, input.type === "adjust_admin");
  if (input.idempotencyKey) {
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; source: PgLedgerSource; amount: number; ref_type: string | null; ref_id: string | null }>(
      "SELECT id, user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.user_id !== input.userId || row.type !== input.type || row.source !== input.source
        || Number(row.amount) !== input.amount || row.ref_type !== (input.refType ?? null)
        || row.ref_id !== (input.refId ?? null)) {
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
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; source: PgLedgerSource; amount: number; ref_type: string | null; ref_id: string | null }>(
      "SELECT id, user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key = $1",
      [input.idempotencyKey],
    );
    const row = existing.rows[0];
    if (!row) throw new Error("ledger_insert_conflict");
    if (row.user_id !== input.userId || row.type !== input.type || row.source !== input.source
      || Number(row.amount) !== input.amount || row.ref_type !== (input.refType ?? null)
      || row.ref_id !== (input.refId ?? null)) {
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
  if (input.type === "reserve" || input.type === "consume" || input.type === "release") throw new Error("use_postgres_reservation_lifecycle");
  if (input.type === "purchase_plan") throw new Error("use_atomic_wallet_plan_checkout");
  // Refunds must be tied to an original settled purchase and bounded cumulatively.
  // No such workflow is exposed yet, so the generic ledger writer must not mint them.
  if (input.type === "refund") throw new Error("use_validated_refund_workflow");
  return inTransaction(pool, async client => {
    await lockUser(client, input.userId);
    return addLedgerLocked(client, input);
  });
}

export async function getPostgresBalance(pool: Pool, userId: string): Promise<number> {
  const result = await pool.query<{ balance: string | number | null }>(
    `SELECT COALESCE(SUM(CASE
      WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
      WHEN type IN ('reserve','purchase_plan') THEN -amount
      ELSE 0
    END), 0)::bigint AS balance
    FROM credit_ledger WHERE user_id = $1`,
    [userId],
  );
  const balance = Number(result.rows[0]?.balance ?? 0);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("ledger_balance_invariant_failed");
  return balance;
}


/** Settles one existing reservation exactly once; unused credits are returned atomically. */
export async function settlePostgresReservation(
  pool: Pool,
  userId: string,
  refId: string,
  consumedAmount: number,
): Promise<{ consumed: number; released: number; balance: number; deduped: boolean }> {
  assertAmount(consumedAmount);
  if (!refId.trim()) throw new Error("ref_id_required");
  return inTransaction(pool, async client => {
    await lockUser(client, userId);
    const reserveKey = `reserve:${refId}`;
    const reserve = await client.query<{
      id: string;
      user_id: string;
      type: PgLedgerType;
      source: PgLedgerSource;
      amount: number;
      ref_type: string | null;
      ref_id: string | null;
    }>(
      "SELECT id, user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key = $1",
      [reserveKey],
    );
    const reservation = reserve.rows[0];
    if (!reservation || reservation.user_id !== userId || reservation.type !== "reserve"
      || reservation.source !== "system" || reservation.ref_type !== "gpu_job" || reservation.ref_id !== refId) {
      throw new Error("reservation_not_found");
    }
    const reservedAmount = Number(reservation.amount);
    if (!Number.isSafeInteger(reservedAmount) || reservedAmount <= 0 || consumedAmount > reservedAmount) {
      throw new Error("invalid_reservation_settlement");
    }
    const releasedAmount = reservedAmount - consumedAmount;
    const consumeKey = `consume:${refId}`;
    const releaseKey = `release:${refId}`;
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; source: PgLedgerSource; amount: number; ref_type: string | null; ref_id: string | null; idempotency_key: string }>(
      "SELECT id, user_id, type, source, amount, ref_type, ref_id, idempotency_key FROM credit_ledger WHERE idempotency_key = ANY($1::text[])",
      [[consumeKey, releaseKey]],
    );
    if (existing.rows.length) {
      const consumedRow = existing.rows.find(row => row.idempotency_key === consumeKey);
      const releasedRow = existing.rows.find(row => row.idempotency_key === releaseKey);
      const matches = (!consumedAmount && !consumedRow || !!consumedRow && consumedRow.user_id === userId
        && consumedRow.type === "consume" && consumedRow.source === "system"
        && Number(consumedRow.amount) === consumedAmount && consumedRow.ref_type === "gpu_job" && consumedRow.ref_id === refId)
        && (!releasedAmount && !releasedRow || !!releasedRow && releasedRow.user_id === userId
        && releasedRow.type === "release" && releasedRow.source === "system"
        && Number(releasedRow.amount) === releasedAmount && releasedRow.ref_type === "gpu_job" && releasedRow.ref_id === refId);
      if (!matches || existing.rows.length !== Number(consumedAmount > 0) + Number(releasedAmount > 0)) {
        throw new Error("reservation_settlement_conflict");
      }
      return { consumed: consumedAmount, released: releasedAmount, balance: await readBalance(client, userId), deduped: true };
    }
    if (consumedAmount > 0) {
      await addLedgerLocked(client, {
        userId, type: "consume", source: "system", amount: consumedAmount,
        refType: "gpu_job", refId, idempotencyKey: consumeKey,
      });
    }
    if (releasedAmount > 0) {
      await addLedgerLocked(client, {
        userId, type: "release", source: "system", amount: releasedAmount,
        refType: "gpu_job", refId, idempotencyKey: releaseKey,
      });
    }
    return { consumed: consumedAmount, released: releasedAmount, balance: await readBalance(client, userId), deduped: false };
  });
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
    const existing = await client.query<{ id: string; user_id: string; type: PgLedgerType; source: PgLedgerSource; amount: number; ref_type: string | null; ref_id: string | null }>(
      "SELECT id, user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key = $1",
      [idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      if (row.user_id !== userId || row.type !== "reserve" || row.source !== "system"
        || Number(row.amount) !== amount || row.ref_type !== "gpu_job" || row.ref_id !== refId) {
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

export type PgInferenceJobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";
const TERMINAL_JOB_STATUSES = new Set<PgInferenceJobStatus>(["succeeded", "failed", "canceled"]);

const JOB_TRANSITIONS = new Map<PgInferenceJobStatus, Set<PgInferenceJobStatus>>([
  ["reserved", new Set(["queued", "failed", "canceled"])],
  ["queued", new Set(["running", "succeeded", "failed", "canceled"])],
  ["running", new Set(["succeeded", "failed", "canceled"])],
  ["succeeded", new Set()],
  ["failed", new Set()],
  ["canceled", new Set()],
]);

function assertJobTransition(from: PgInferenceJobStatus, to: PgInferenceJobStatus) {
  if (from === to) return;
  if (!JOB_TRANSITIONS.get(from)?.has(to)) throw new Error(`invalid_job_transition:${from}->${to}`);
}

interface PgJobRow {
  id: string;
  user_id: string;
  status: PgInferenceJobStatus;
  reserved_credits: string | number;
  consumed_credits: string | number | null;
  result_json: unknown;
  last_provider_status: string | null;
  worker_session_id?: string | null;
  worker_claim_token?: string | null;
}

async function lockJob(client: PoolClient, jobId: string, userId: string): Promise<PgJobRow> {
  const result = await client.query<PgJobRow>(
    "SELECT id, user_id, status, reserved_credits, consumed_credits, result_json, last_provider_status, worker_session_id, worker_claim_token FROM gpu_jobs WHERE id = $1 AND user_id = $2 FOR UPDATE",
    [jobId, userId],
  );
  const job = result.rows[0];
  if (!job) throw new Error("job_not_found");
  return job;
}

async function assertJobReservation(client: PoolClient, job: PgJobRow, userId: string, jobId: string, requestedReserved: number) {
  const reservation = await client.query<{
    user_id: string; type: PgLedgerType; source: PgLedgerSource;
    amount: string | number; ref_type: string | null; ref_id: string | null;
  }>(
    "SELECT user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key = $1 FOR UPDATE",
    [`reserve:${jobId}`],
  );
  const row = reservation.rows[0];
  const jobReserved = Number(job.reserved_credits);
  if (!row || row.user_id !== userId || row.type !== "reserve" || row.source !== "system"
    || row.ref_type !== "gpu_job" || row.ref_id !== jobId
    || !Number.isSafeInteger(jobReserved) || Number(row.amount) !== jobReserved
    || requestedReserved !== jobReserved) {
    throw new Error("ledger_reservation_invariant_failed");
  }
}

function sanitizeProviderBilling(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const b = value as Record<string, unknown>;
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const out: Record<string, unknown> = {};
  if (typeof b.provider === "string" && b.provider) out.provider = b.provider;
  if (typeof b.source === "string" && b.source) out.source = b.source;
  out.measured = b.measured === true;
  for (const key of ["generationCostUsd", "warmupCostUsd", "totalCostUsd"] as const) {
    const n = num(b[key]);
    if (n != null) out[key] = n;
  }
  for (const key of ["runId", "warmupRunId", "instanceId", "warmupInstanceId"] as const) {
    const v = b[key];
    if (typeof v === "string" && v) out[key] = v.slice(0, 128);
  }
  return Object.keys(out).length ? out : null;
}

function extractBillingMeta(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  const providerBilling = sanitizeProviderBilling(r.providerBilling ?? r.provider_billing);
  const providerCostUsd = Number(r.providerCostUsd ?? r.costUsd);
  const axyronChargeUsd = Number(r.axyronChargeUsd);
  const out: Record<string, unknown> = {};
  if (providerBilling) {
    out.providerBilling = providerBilling;
    if (providerBilling.measured === true && typeof providerBilling.totalCostUsd === "number") {
      out.providerCostUsd = providerBilling.totalCostUsd;
    }
  }
  if (Number.isFinite(providerCostUsd) && providerCostUsd >= 0) out.providerCostUsd = providerCostUsd;
  if (Number.isFinite(axyronChargeUsd) && axyronChargeUsd >= 0) out.axyronChargeUsd = axyronChargeUsd;
  if (typeof r.provider === "string" && r.provider) out.provider = r.provider;
  if (typeof r.modelRef === "string" && r.modelRef) out.modelRef = r.modelRef;
  return Object.keys(out).length ? out : null;
}

/** Settles an inference job exactly once, after a confirmed real provider result. */
export async function settlePostgresInference(
  pool: Pool,
  userId: string,
  jobId: string,
  consumed: number,
  reserved: number,
  opts: { result?: unknown; providerStatus?: string; expectedWorkerClaim?: { workerSessionId: string; claimToken: string } } = {},
): Promise<{ consumed: number; released: number; balance: number; deduped: boolean }> {
  assertAmount(consumed);
  if (!Number.isSafeInteger(reserved) || reserved < 0) throw new Error("reserved_must_be_non_negative_safe_integer");
  return inTransaction(pool, async client => {
    await lockUser(client, userId);
    const job = await lockJob(client, jobId, userId);
    if (opts.expectedWorkerClaim && (job.worker_session_id !== opts.expectedWorkerClaim.workerSessionId || job.worker_claim_token !== opts.expectedWorkerClaim.claimToken)) throw new Error("worker_claim_fence_mismatch");
    await assertJobReservation(client, job, userId, jobId, reserved);
    const reservedAmount = Number(job.reserved_credits ?? reserved);
    if (!Number.isSafeInteger(reservedAmount) || reservedAmount < 0) throw new Error("ledger_reservation_invariant_failed");
    if (job.status === "succeeded") {
      const consumedAmount = Number(job.consumed_credits ?? 0);
      const releasedAmount = reservedAmount - consumedAmount;
      if (!Number.isSafeInteger(consumedAmount) || consumedAmount < 0 || consumedAmount > reservedAmount) {
        throw new Error("ledger_reservation_invariant_failed");
      }
      const entries = await client.query<{
        user_id: string; type: PgLedgerType; source: PgLedgerSource; amount: number;
        ref_type: string | null; ref_id: string | null; idempotency_key: string;
      }>(
        "SELECT user_id,type,source,amount,ref_type,ref_id,idempotency_key FROM credit_ledger WHERE idempotency_key = ANY($1::text[])",
        [[`consume:${jobId}`, `release:${jobId}`]],
      );
      const consumeRow = entries.rows.find(row => row.idempotency_key === `consume:${jobId}`);
      const releaseRow = entries.rows.find(row => row.idempotency_key === `release:${jobId}`);
      const matchesConsume = consumedAmount === 0 ? !consumeRow : !!consumeRow
        && consumeRow.user_id === userId && consumeRow.type === "consume" && consumeRow.source === "system"
        && Number(consumeRow.amount) === consumedAmount && consumeRow.ref_type === "gpu_job" && consumeRow.ref_id === jobId;
      const matchesRelease = releasedAmount === 0 ? !releaseRow : !!releaseRow
        && releaseRow.user_id === userId && releaseRow.type === "release" && releaseRow.source === "system"
        && Number(releaseRow.amount) === releasedAmount && releaseRow.ref_type === "gpu_job" && releaseRow.ref_id === jobId;
      if (!matchesConsume || !matchesRelease || entries.rows.length !== Number(consumedAmount > 0) + Number(releasedAmount > 0)) {
        throw new Error("terminal_job_settlement_ledger_invariant_failed");
      }
      return { consumed: consumedAmount, released: releasedAmount, balance: await readBalance(client, userId), deduped: true };
    }
    if (TERMINAL_JOB_STATUSES.has(job.status)) throw new Error(`job_terminal:${job.status}`);
    assertJobTransition(job.status, "succeeded");
    const consumedAmount = Math.max(0, Math.min(Math.trunc(consumed), Math.trunc(reserved), reservedAmount));
    const releasedAmount = reservedAmount - consumedAmount;
    if (consumedAmount > 0) {
      await addLedgerLocked(client, {
        userId, type: "consume", source: "system", amount: consumedAmount,
        refType: "gpu_job", refId: jobId, idempotencyKey: `consume:${jobId}`,
        meta: opts.result == null ? undefined : { billing: extractBillingMeta(opts.result) },
      });
    }
    if (releasedAmount > 0) {
      await addLedgerLocked(client, {
        userId, type: "release", source: "system", amount: releasedAmount,
        refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}`,
        meta: opts.result == null ? undefined : { billing: extractBillingMeta(opts.result), reason: "unused_reservation" },
      });
    }
    const now = new Date();
    const updated = await client.query(
      `UPDATE gpu_jobs
          SET consumed_credits = $1, status = 'succeeded',
              result_json = COALESCE($2::jsonb, result_json),
              last_provider_status = $3, settled_at = COALESCE(settled_at, $4),
              updated_at = $4, error = NULL
        WHERE id = $5 AND user_id = $6 AND status = $7`,
      [consumedAmount, opts.result == null ? null : JSON.stringify(opts.result), opts.providerStatus ?? job.last_provider_status, now, jobId, userId, job.status],
    );
    if (updated.rowCount !== 1) {
      const after = await lockJob(client, jobId, userId);
      if (after.status === "succeeded") {
        const afterConsumed = Number(after.consumed_credits ?? consumedAmount);
        return { consumed: afterConsumed, released: Math.max(0, reservedAmount - afterConsumed), balance: await readBalance(client, userId), deduped: true };
      }
      throw new Error("job_state_conflict");
    }
    return { consumed: consumedAmount, released: releasedAmount, balance: await readBalance(client, userId), deduped: false };
  });
}

/** Releases the full reservation of a failed/canceled job exactly once. */
export async function releasePostgresInferenceInTransaction(
  client: PoolClient,
  userId: string,
  jobId: string,
  reserved: number,
  status: "failed" | "canceled",
  error?: string,
  expectedWorkerClaim?: { workerSessionId: string; claimToken: string },
): Promise<{ released: number; balance: number; deduped: boolean; ignored?: string }> {
  if (status !== "failed" && status !== "canceled") throw new Error("invalid_terminal_status");
  if (!Number.isSafeInteger(reserved) || reserved < 0) throw new Error("reserved_must_be_non_negative_safe_integer");
  await lockUser(client, userId);
  const job = await lockJob(client, jobId, userId);
  if (expectedWorkerClaim && (job.worker_session_id !== expectedWorkerClaim.workerSessionId || job.worker_claim_token !== expectedWorkerClaim.claimToken)) throw new Error("worker_claim_fence_mismatch");
  await assertJobReservation(client, job, userId, jobId, reserved);
  const reservedAmount = Number(job.reserved_credits ?? reserved);
  if (!Number.isSafeInteger(reservedAmount) || reservedAmount < 0) throw new Error("ledger_reservation_invariant_failed");
  if (job.status === status) {
    if (reservedAmount > 0) {
      const priorRelease = await client.query<{
        user_id: string; type: PgLedgerType; source: PgLedgerSource; amount: number;
        ref_type: string | null; ref_id: string | null;
      }>(
        "SELECT user_id, type, source, amount, ref_type, ref_id FROM credit_ledger WHERE idempotency_key = $1",
        [`release:${jobId}`],
      );
      const row = priorRelease.rows[0];
      if (!row || row.user_id !== userId || row.type !== "release" || row.source !== "system"
        || Number(row.amount) !== reservedAmount || row.ref_type !== "gpu_job" || row.ref_id !== jobId) {
        throw new Error("terminal_job_release_ledger_invariant_failed");
      }
    }
    return { released: reservedAmount, balance: await readBalance(client, userId), deduped: true };
  }
  if (job.status === "succeeded") return { released: 0, balance: await readBalance(client, userId), deduped: true, ignored: "already_succeeded" };
  if (TERMINAL_JOB_STATUSES.has(job.status)) return { released: 0, balance: await readBalance(client, userId), deduped: true, ignored: `already_${job.status}` };
  assertJobTransition(job.status, status);
  if (reservedAmount > 0) {
    await addLedgerLocked(client, {
      userId, type: "release", source: "system", amount: reservedAmount,
      refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}`,
    });
  }
  const now = new Date();
  const updated = await client.query(
    `UPDATE gpu_jobs
        SET status = $1, error = $2, updated_at = $3, consumed_credits = 0,
            canceled_at = CASE WHEN $1 = 'canceled' THEN COALESCE(canceled_at, $3) ELSE canceled_at END,
            settled_at = COALESCE(settled_at, $3)
      WHERE id = $4 AND user_id = $5 AND status = $6`,
    [status, error?.slice(0, 500) ?? null, now, jobId, userId, job.status],
  );
  if (updated.rowCount !== 1) {
    const after = await lockJob(client, jobId, userId);
    if (after.status === status) return { released: reservedAmount, balance: await readBalance(client, userId), deduped: true };
    if (after.status === "succeeded") return { released: 0, balance: await readBalance(client, userId), deduped: true, ignored: "already_succeeded" };
    throw new Error("job_state_conflict");
  }
  return { released: reservedAmount, balance: await readBalance(client, userId), deduped: false };
}

export async function releasePostgresInference(
  pool: Pool,
  userId: string,
  jobId: string,
  reserved: number,
  status: "failed" | "canceled",
  error?: string,
  expectedWorkerClaim?: { workerSessionId: string; claimToken: string },
): Promise<{ released: number; balance: number; deduped: boolean; ignored?: string }> {
  return inTransaction(pool, client =>
    releasePostgresInferenceInTransaction(client, userId, jobId, reserved, status, error, expectedWorkerClaim)
  );
}

export interface PgStaleReservation {
  userId: string;
  refId: string;
  amount: number;
  createdAt: Date;
}

/**
 * Reservations older than the cutoff that never got a consume/release row.
 * Used to recover crashed/incomplete reservation lifecycles idempotently.
 */
export async function listStalePostgresReservations(
  pool: Pool,
  olderThan: Date,
  limit = 100,
): Promise<PgStaleReservation[]> {
  const cappedLimit = Math.min(Math.max(Math.trunc(limit), 1), 1000);
  const result = await pool.query<{ user_id: string; ref_id: string; amount: string | number; created_at: Date }>(
    `SELECT r.user_id, r.ref_id, r.amount, r.created_at
       FROM credit_ledger r
      WHERE r.type = 'reserve'
        AND r.source = 'system'
        AND r.ref_type = 'gpu_job'
        AND r.ref_id IS NOT NULL
        AND r.created_at < $1
        AND NOT EXISTS (
          SELECT 1 FROM credit_ledger x
           WHERE x.user_id = r.user_id
             AND x.source = 'system'
             AND x.ref_type = 'gpu_job'
             AND x.ref_id = r.ref_id
             AND x.type IN ('consume', 'release')
        )
      ORDER BY r.created_at ASC
      LIMIT $2`,
    [olderThan, cappedLimit],
  );
  return result.rows.map(row => ({
    userId: row.user_id,
    refId: row.ref_id,
    amount: Number(row.amount),
    createdAt: row.created_at,
  }));
}


export interface CreateReservedInferenceJobInput {
  jobId: string;
  userId: string;
  provider: string;
  estimatedCredits: number;
  requestJson: string;
  idempotencyKey?: string | null;
  requestHash?: string | null;
}

/**
 * Atomically creates an inference job and its credit reservation.
 *
 * The job row and reserve ledger entry are committed by the same PostgreSQL
 * transaction. A concurrent request for the same user/idempotency key is
 * serialized on the user row and returns the already committed job instead of
 * creating a second reservation.
 */
export async function createReservedInferenceJob(
  pool: Pool,
  input: CreateReservedInferenceJobInput,
): Promise<{ jobId: string; deduped: boolean; balance: number }> {
  if (!input.jobId.trim() || !input.userId.trim()) throw new Error("job_identity_required");
  if (!input.provider.trim()) throw new Error("job_provider_required");
  if (!input.requestJson.trim()) throw new Error("job_request_required");
  assertAmount(input.estimatedCredits, false);

  return inTransaction(pool, async client => {
    await lockUser(client, input.userId);

    if (input.idempotencyKey) {
      const existing = await client.query<{
        id: string;
        user_id: string;
        request_hash: string | null;
        provider: string | null;
        reserved_credits: string | number;
        status: PgInferenceJobStatus;
      }>(
        `SELECT id,user_id,request_hash,provider,reserved_credits,status
           FROM gpu_jobs
          WHERE user_id=$1 AND idempotency_key=$2
          LIMIT 1
          FOR UPDATE`,
        [input.userId, input.idempotencyKey],
      );
      const row = existing.rows[0];
      if (row) {
        if (row.user_id !== input.userId
          || (input.requestHash ?? null) !== (row.request_hash ?? null)
          || row.provider !== input.provider
          || Number(row.reserved_credits) !== input.estimatedCredits) {
          throw new Error("idempotency_key_conflict");
        }
        const reservation = await client.query<{
          id: string;
          user_id: string;
          type: PgLedgerType;
          source: PgLedgerSource;
          amount: string | number;
          ref_type: string | null;
          ref_id: string | null;
        }>(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1 FOR UPDATE",
          [`reserve:${row.id}`],
        );
        const r = reservation.rows[0];
        if (!r || r.user_id !== input.userId || r.type !== "reserve" || r.source !== "system"
          || Number(r.amount) !== input.estimatedCredits || r.ref_type !== "gpu_job" || r.ref_id !== row.id) {
          throw new Error("job_reservation_invariant_failed");
        }
        return { jobId: row.id, deduped: true, balance: await readBalance(client, input.userId) };
      }
    }

    await client.query(
      `INSERT INTO gpu_jobs(
         id,user_id,status,provider,estimated_cost_credits,reserved_credits,
         request_json,idempotency_key,request_hash,created_at,updated_at
       ) VALUES($1,$2,'reserved',$3,$4,$4,$5::jsonb,$6,$7,NOW(),NOW())`,
      [
        input.jobId,
        input.userId,
        input.provider,
        input.estimatedCredits,
        input.requestJson,
        input.idempotencyKey ?? null,
        input.requestHash ?? null,
      ],
    );

    const balance = await readBalance(client, input.userId);
    if (balance < input.estimatedCredits) throw new Error("insufficient_credits");

    await addLedgerLocked(client, {
      userId: input.userId,
      type: "reserve",
      source: "system",
      amount: input.estimatedCredits,
      refType: "gpu_job",
      refId: input.jobId,
      idempotencyKey: `reserve:${input.jobId}`,
    });

    return {
      jobId: input.jobId,
      deduped: false,
      balance: await readBalance(client, input.userId),
    };
  });
}

export const postgresLedgerInternals = { inTransaction, readBalance, lockUser, lockJob, CREDIT_TYPES };
