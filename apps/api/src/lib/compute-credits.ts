import { randomUUID } from "node:crypto";
import { getPg, isPostgresRuntime, state } from "./state.ts";

export const COMPUTE_CREDIT_MAX_REWARD = 1_000_000;
const MAX_REASON = 500;
const MAX_IDEMPOTENCY = 128;

export type ComputeCreditRewardStatus = "pending" | "credited" | "rejected" | "reversed";
export type ComputeCreditError =
  | "not_found"
  | "invalid_state"
  | "conflict"
  | "job_not_verified"
  | "job_not_assigned"
  | "insufficient_balance"
  | "unavailable";

export interface ComputeCreditRewardView {
  id: string;
  jobId: string;
  userId: string;
  nodeId: string;
  amount: number;
  status: ComputeCreditRewardStatus;
  reason: string;
  createdByUserId: string | null;
  reviewedByUserId: string | null;
  creditedAtMs: number | null;
  rejectedAtMs: number | null;
  reversedAtMs: number | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ComputeCreditLedgerView {
  id: string;
  entryType: "reward" | "reversal" | "spend" | "adjustment";
  amount: number;
  balanceAfter: number;
  rewardId: string | null;
  jobId: string | null;
  nodeId: string | null;
  reason: string | null;
  createdAtMs: number;
}

function number(value: unknown): number {
  return Number(value ?? 0);
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function mapRewardRow(row: any): ComputeCreditRewardView {
  return {
    id: String(row.id),
    jobId: String(row.job_id ?? row.jobId),
    userId: String(row.user_id ?? row.userId),
    nodeId: String(row.node_id ?? row.nodeId),
    amount: number(row.amount),
    status: String(row.status) as ComputeCreditRewardStatus,
    reason: String(row.reason),
    createdByUserId: row.created_by_user_id ?? row.createdByUserId ?? null,
    reviewedByUserId: row.reviewed_by_user_id ?? row.reviewedByUserId ?? null,
    creditedAtMs: nullableNumber(row.credited_at_ms ?? row.creditedAtMs),
    rejectedAtMs: nullableNumber(row.rejected_at_ms ?? row.rejectedAtMs),
    reversedAtMs: nullableNumber(row.reversed_at_ms ?? row.reversedAtMs),
    createdAtMs: number(row.created_at_ms ?? row.createdAtMs),
    updatedAtMs: number(row.updated_at_ms ?? row.updatedAtMs),
  };
}

function mapLedgerRow(row: any): ComputeCreditLedgerView {
  return {
    id: String(row.id),
    entryType: String(row.entry_type ?? row.entryType) as ComputeCreditLedgerView["entryType"],
    amount: number(row.amount),
    balanceAfter: number(row.balance_after ?? row.balanceAfter),
    rewardId: row.reward_id ?? row.rewardId ?? null,
    jobId: row.job_id ?? row.jobId ?? null,
    nodeId: row.node_id ?? row.nodeId ?? null,
    reason: row.reason ?? null,
    createdAtMs: number(row.created_at_ms ?? row.createdAtMs),
  };
}

function normalizeReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed.length <= MAX_REASON ? trimmed : null;
}

function normalizeIdempotency(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= MAX_IDEMPOTENCY ? trimmed : undefined;
}

async function getRewardByIdPg(id: string): Promise<any | undefined> {
  return (await getPg().query("SELECT * FROM compute_credit_rewards WHERE id=$1 LIMIT 1", [id])).rows[0];
}

function getRewardByIdSqlite(id: string): any | undefined {
  return state.sqlite.prepare("SELECT * FROM compute_credit_rewards WHERE id=? LIMIT 1").get(id) as any;
}

async function getRewardByJobPg(jobId: string): Promise<any | undefined> {
  return (await getPg().query("SELECT * FROM compute_credit_rewards WHERE job_id=$1 LIMIT 1", [jobId])).rows[0];
}

function getRewardByJobSqlite(jobId: string): any | undefined {
  return state.sqlite.prepare("SELECT * FROM compute_credit_rewards WHERE job_id=? LIMIT 1").get(jobId) as any;
}

async function getRewardByIdempotencyPg(key: string): Promise<any | undefined> {
  return (await getPg().query("SELECT * FROM compute_credit_rewards WHERE idempotency_key=$1 LIMIT 1", [key])).rows[0];
}

function getRewardByIdempotencySqlite(key: string): any | undefined {
  return state.sqlite.prepare("SELECT * FROM compute_credit_rewards WHERE idempotency_key=? LIMIT 1").get(key) as any;
}

function sameRewardPayload(row: any, input: { jobId: string; amount: number; reason: string }): boolean {
  return String(row.job_id) === input.jobId
    && Number(row.amount) === input.amount
    && String(row.reason) === input.reason;
}

/**
 * Creates a pending reward for a succeeded job. The rewarded user is always the
 * owner of the node that completed the job; callers cannot choose an arbitrary
 * recipient. Crediting is a separate administrative action.
 */
export async function createComputeCreditReward(input: {
  adminUserId: string;
  jobId: string;
  amount: number;
  reason: string;
  idempotencyKey?: string | null;
}): Promise<
  | { ok: true; reward: ComputeCreditRewardView; idempotent: boolean }
  | { ok: false; error: ComputeCreditError }
> {
  if (!Number.isSafeInteger(input.amount) || input.amount < 1 || input.amount > COMPUTE_CREDIT_MAX_REWARD) {
    return { ok: false, error: "conflict" };
  }
  const reason = normalizeReason(input.reason);
  if (!reason) return { ok: false, error: "conflict" };
  const idempotencyKey = normalizeIdempotency(input.idempotencyKey);
  if (idempotencyKey === undefined) return { ok: false, error: "conflict" };

  try {
    if (isPostgresRuntime()) {
      if (idempotencyKey) {
        const existing = await getRewardByIdempotencyPg(idempotencyKey);
        if (existing) {
          return sameRewardPayload(existing, { jobId: input.jobId, amount: input.amount, reason })
            ? { ok: true, reward: mapRewardRow(existing), idempotent: true }
            : { ok: false, error: "conflict" };
        }
      }
      const job = (await getPg().query(
        `SELECT j.id, j.status, j.assigned_node_id, n.owner_user_id
         FROM compute_jobs j
         LEFT JOIN compute_nodes n ON n.id = j.assigned_node_id
         WHERE j.id=$1 LIMIT 1`,
        [input.jobId],
      )).rows[0];
      if (!job) return { ok: false, error: "not_found" };
      if (String(job.status) !== "succeeded") return { ok: false, error: "job_not_verified" };
      if (!job.assigned_node_id || !job.owner_user_id) return { ok: false, error: "job_not_assigned" };

      const existingJobReward = await getRewardByJobPg(input.jobId);
      if (existingJobReward) {
        return sameRewardPayload(existingJobReward, { jobId: input.jobId, amount: input.amount, reason })
          ? { ok: true, reward: mapRewardRow(existingJobReward), idempotent: true }
          : { ok: false, error: "conflict" };
      }

      const id = randomUUID();
      const now = Date.now();
      const inserted = await getPg().query(
        `INSERT INTO compute_credit_rewards
         (id,job_id,user_id,node_id,amount,status,reason,idempotency_key,created_by_user_id,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9,$9)
         RETURNING *`,
        [id, input.jobId, job.owner_user_id, job.assigned_node_id, input.amount, reason, idempotencyKey, input.adminUserId, now],
      );
      return { ok: true, reward: mapRewardRow(inserted.rows[0]), idempotent: false };
    }

    return state.sqlite.transaction(() => {
      if (idempotencyKey) {
        const existing = getRewardByIdempotencySqlite(idempotencyKey);
        if (existing) {
          return sameRewardPayload(existing, { jobId: input.jobId, amount: input.amount, reason })
            ? { ok: true as const, reward: mapRewardRow(existing), idempotent: true }
            : { ok: false as const, error: "conflict" as const };
        }
      }
      const job = state.sqlite.prepare(
        `SELECT j.id, j.status, j.assigned_node_id, n.owner_user_id
         FROM compute_jobs j
         LEFT JOIN compute_nodes n ON n.id = j.assigned_node_id
         WHERE j.id=? LIMIT 1`,
      ).get(input.jobId) as any;
      if (!job) return { ok: false as const, error: "not_found" as const };
      if (String(job.status) !== "succeeded") return { ok: false as const, error: "job_not_verified" as const };
      if (!job.assigned_node_id || !job.owner_user_id) return { ok: false as const, error: "job_not_assigned" as const };

      const existingJobReward = getRewardByJobSqlite(input.jobId);
      if (existingJobReward) {
        return sameRewardPayload(existingJobReward, { jobId: input.jobId, amount: input.amount, reason })
          ? { ok: true as const, reward: mapRewardRow(existingJobReward), idempotent: true }
          : { ok: false as const, error: "conflict" as const };
      }

      const id = randomUUID();
      const now = Date.now();
      state.sqlite.prepare(
        `INSERT INTO compute_credit_rewards
         (id,job_id,user_id,node_id,amount,status,reason,idempotency_key,created_by_user_id,created_at_ms,updated_at_ms)
         VALUES(?,?,?,?,?,'pending',?,?,?,?,?)`,
      ).run(id, input.jobId, job.owner_user_id, job.assigned_node_id, input.amount, reason, idempotencyKey, input.adminUserId, now, now);
      return { ok: true as const, reward: mapRewardRow(getRewardByIdSqlite(id)), idempotent: false };
    }).immediate();
  } catch (error: any) {
    const message = String(error?.message ?? "");
    if (error?.code === "23514" || /CHECK constraint failed/.test(message)) {
      return { ok: false, error: "conflict" };
    }
    if (error?.code === "23505" || /UNIQUE constraint failed/.test(message)) {
      try {
        const existingByJob = isPostgresRuntime()
          ? await getRewardByJobPg(input.jobId)
          : getRewardByJobSqlite(input.jobId);
        const existingByIdempotency = idempotencyKey
          ? (isPostgresRuntime() ? await getRewardByIdempotencyPg(idempotencyKey) : getRewardByIdempotencySqlite(idempotencyKey))
          : undefined;
        for (const existing of [existingByJob, existingByIdempotency]) {
          if (!existing) continue;
          return sameRewardPayload(existing, { jobId: input.jobId, amount: input.amount, reason })
            ? { ok: true, reward: mapRewardRow(existing), idempotent: true }
            : { ok: false, error: "conflict" };
        }
      } catch {
        // fall through
      }
    }
    return { ok: false, error: "unavailable" };
  }
}

export async function getComputeCreditReward(
  id: string,
): Promise<{ ok: true; reward: ComputeCreditRewardView } | { ok: false; error: "not_found" | "unavailable" }> {
  try {
    const row = isPostgresRuntime() ? await getRewardByIdPg(id) : getRewardByIdSqlite(id);
    return row ? { ok: true, reward: mapRewardRow(row) } : { ok: false, error: "not_found" };
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function listComputeCreditRewards(input: {
  status?: ComputeCreditRewardStatus | null;
  userId?: string | null;
  jobId?: string | null;
  limit?: number;
}): Promise<ComputeCreditRewardView[]> {
  const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 100)));
  const conditions: string[] = [];
  const values: any[] = [];
  if (input.status) {
    conditions.push(isPostgresRuntime() ? `status=$${values.length + 1}` : "status=?");
    values.push(input.status);
  }
  if (input.userId) {
    conditions.push(isPostgresRuntime() ? `user_id=$${values.length + 1}` : "user_id=?");
    values.push(input.userId);
  }
  if (input.jobId) {
    conditions.push(isPostgresRuntime() ? `job_id=$${values.length + 1}` : "job_id=?");
    values.push(input.jobId);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const sql = `SELECT * FROM compute_credit_rewards ${where} ORDER BY created_at_ms DESC, id DESC LIMIT ${isPostgresRuntime() ? `$${values.length + 1}` : "?"}`;
  values.push(limit);
  const rows = isPostgresRuntime()
    ? (await getPg().query(sql, values)).rows
    : state.sqlite.prepare(sql).all(...values) as any[];
  return rows.map(mapRewardRow);
}

function validateReviewReason(reason: unknown): string | null {
  return normalizeReason(reason);
}

export async function creditComputeCreditReward(
  rewardId: string,
  adminUserId: string,
): Promise<{ ok: true; reward: ComputeCreditRewardView; idempotent: boolean } | { ok: false; error: ComputeCreditError }> {
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_credit_rewards WHERE id=$1 FOR UPDATE", [rewardId]);
        const reward = selected.rows[0];
        if (!reward) {
          await client.query("ROLLBACK");
          return { ok: false, error: "not_found" };
        }
        if (String(reward.status) === "credited") {
          await client.query("COMMIT");
          return { ok: true, reward: mapRewardRow(reward), idempotent: true };
        }
        if (String(reward.status) !== "pending") {
          await client.query("ROLLBACK");
          return { ok: false, error: "invalid_state" };
        }
        const now = Date.now();
        const account = await client.query(
          `INSERT INTO compute_credit_accounts(user_id,balance,updated_at_ms)
           VALUES($1,$2,$3)
           ON CONFLICT(user_id) DO UPDATE
             SET balance=compute_credit_accounts.balance + EXCLUDED.balance,
                 updated_at_ms=EXCLUDED.updated_at_ms
           RETURNING balance`,
          [reward.user_id, reward.amount, now],
        );
        const balance = Number(account.rows[0].balance);
        await client.query(
          `INSERT INTO compute_credit_ledger
           (id,user_id,entry_type,amount,balance_after,reward_id,job_id,node_id,idempotency_key,reason,metadata_json,created_by_user_id,created_at_ms)
           VALUES($1,$2,'reward',$3,$4,$5,$6,$7,$8,$9,'{}'::jsonb,$10,$11)`,
          [
            randomUUID(), reward.user_id, reward.amount, balance, reward.id,
            reward.job_id, reward.node_id, `reward:${reward.id}:credit`,
            reward.reason, adminUserId, now,
          ],
        );
        const updated = await client.query(
          `UPDATE compute_credit_rewards
           SET status='credited', credited_at_ms=$1, reviewed_by_user_id=$2, updated_at_ms=$1
           WHERE id=$3 RETURNING *`,
          [now, adminUserId, reward.id],
        );
        await client.query("COMMIT");
        return { ok: true, reward: mapRewardRow(updated.rows[0]), idempotent: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    return state.sqlite.transaction(() => {
      const reward = getRewardByIdSqlite(rewardId);
      if (!reward) return { ok: false as const, error: "not_found" as const };
      if (String(reward.status) === "credited") {
        return { ok: true as const, reward: mapRewardRow(reward), idempotent: true };
      }
      if (String(reward.status) !== "pending") return { ok: false as const, error: "invalid_state" as const };
      const now = Date.now();
      state.sqlite.prepare(
        `INSERT INTO compute_credit_accounts(user_id,balance,updated_at_ms)
         VALUES(?,?,?)
         ON CONFLICT(user_id) DO UPDATE
           SET balance=balance + excluded.balance, updated_at_ms=excluded.updated_at_ms`,
      ).run(reward.user_id, reward.amount, now);
      const balance = Number((state.sqlite.prepare(
        "SELECT balance FROM compute_credit_accounts WHERE user_id=?",
      ).get(reward.user_id) as any).balance);
      state.sqlite.prepare(
        `INSERT INTO compute_credit_ledger
         (id,user_id,entry_type,amount,balance_after,reward_id,job_id,node_id,idempotency_key,reason,metadata_json,created_by_user_id,created_at_ms)
         VALUES(?,?,'reward',?,?,?,?,?,?,?,'{}',?,?)`,
      ).run(
        randomUUID(), reward.user_id, reward.amount, balance, reward.id,
        reward.job_id, reward.node_id, `reward:${reward.id}:credit`,
        reward.reason, adminUserId, now,
      );
      state.sqlite.prepare(
        `UPDATE compute_credit_rewards
         SET status='credited', credited_at_ms=?, reviewed_by_user_id=?, updated_at_ms=?
         WHERE id=?`,
      ).run(now, adminUserId, now, reward.id);
      return { ok: true as const, reward: mapRewardRow(getRewardByIdSqlite(reward.id)), idempotent: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function rejectComputeCreditReward(
  rewardId: string,
  adminUserId: string,
  reason: unknown,
): Promise<{ ok: true; reward: ComputeCreditRewardView; idempotent: boolean } | { ok: false; error: ComputeCreditError }> {
  const reviewReason = validateReviewReason(reason);
  if (!reviewReason) return { ok: false, error: "conflict" };
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_credit_rewards WHERE id=$1 FOR UPDATE", [rewardId]);
        const reward = selected.rows[0];
        if (!reward) {
          await client.query("ROLLBACK");
          return { ok: false, error: "not_found" };
        }
        if (String(reward.status) === "rejected") {
          await client.query("COMMIT");
          return { ok: true, reward: mapRewardRow(reward), idempotent: true };
        }
        if (String(reward.status) !== "pending") {
          await client.query("ROLLBACK");
          return { ok: false, error: "invalid_state" };
        }
        const now = Date.now();
        const updated = await client.query(
          `UPDATE compute_credit_rewards
           SET status='rejected', rejected_at_ms=$1, reviewed_by_user_id=$2, updated_at_ms=$1
           WHERE id=$3 RETURNING *`,
          [now, adminUserId, reward.id],
        );
        await client.query("COMMIT");
        return { ok: true, reward: mapRewardRow(updated.rows[0]), idempotent: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    return state.sqlite.transaction(() => {
      const reward = getRewardByIdSqlite(rewardId);
      if (!reward) return { ok: false as const, error: "not_found" as const };
      if (String(reward.status) === "rejected") {
        return { ok: true as const, reward: mapRewardRow(reward), idempotent: true };
      }
      if (String(reward.status) !== "pending") return { ok: false as const, error: "invalid_state" as const };
      const now = Date.now();
      state.sqlite.prepare(
        `UPDATE compute_credit_rewards
         SET status='rejected', rejected_at_ms=?, reviewed_by_user_id=?, updated_at_ms=?
         WHERE id=?`,
      ).run(now, adminUserId, now, reward.id);
      return { ok: true as const, reward: mapRewardRow(getRewardByIdSqlite(reward.id)), idempotent: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function reverseComputeCreditReward(
  rewardId: string,
  adminUserId: string,
  reason: unknown,
): Promise<{ ok: true; reward: ComputeCreditRewardView; idempotent: boolean } | { ok: false; error: ComputeCreditError }> {
  const reviewReason = validateReviewReason(reason);
  if (!reviewReason) return { ok: false, error: "conflict" };
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_credit_rewards WHERE id=$1 FOR UPDATE", [rewardId]);
        const reward = selected.rows[0];
        if (!reward) {
          await client.query("ROLLBACK");
          return { ok: false, error: "not_found" };
        }
        if (String(reward.status) === "reversed") {
          await client.query("COMMIT");
          return { ok: true, reward: mapRewardRow(reward), idempotent: true };
        }
        if (String(reward.status) !== "credited") {
          await client.query("ROLLBACK");
          return { ok: false, error: "invalid_state" };
        }
        const now = Date.now();
        const account = await client.query(
          `UPDATE compute_credit_accounts
           SET balance=balance-$1, updated_at_ms=$2
           WHERE user_id=$3 AND balance >= $1
           RETURNING balance`,
          [reward.amount, now, reward.user_id],
        );
        if ((account.rowCount ?? 0) === 0) {
          await client.query("ROLLBACK");
          return { ok: false, error: "insufficient_balance" };
        }
        const balance = Number(account.rows[0].balance);
        await client.query(
          `INSERT INTO compute_credit_ledger
           (id,user_id,entry_type,amount,balance_after,reward_id,job_id,node_id,idempotency_key,reason,metadata_json,created_by_user_id,created_at_ms)
           VALUES($1,$2,'reversal',$3,$4,$5,$6,$7,$8,$9,'{}'::jsonb,$10,$11)`,
          [
            randomUUID(), reward.user_id, -Number(reward.amount), balance, reward.id,
            reward.job_id, reward.node_id, `reward:${reward.id}:reversal`,
            reviewReason, adminUserId, now,
          ],
        );
        const updated = await client.query(
          `UPDATE compute_credit_rewards
           SET status='reversed', reversed_at_ms=$1, reviewed_by_user_id=$2, updated_at_ms=$1
           WHERE id=$3 RETURNING *`,
          [now, adminUserId, reward.id],
        );
        await client.query("COMMIT");
        return { ok: true, reward: mapRewardRow(updated.rows[0]), idempotent: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    return state.sqlite.transaction(() => {
      const reward = getRewardByIdSqlite(rewardId);
      if (!reward) return { ok: false as const, error: "not_found" as const };
      if (String(reward.status) === "reversed") {
        return { ok: true as const, reward: mapRewardRow(reward), idempotent: true };
      }
      if (String(reward.status) !== "credited") return { ok: false as const, error: "invalid_state" as const };
      const now = Date.now();
      const changed = state.sqlite.prepare(
        `UPDATE compute_credit_accounts
         SET balance=balance-?, updated_at_ms=?
         WHERE user_id=? AND balance >= ?`,
      ).run(reward.amount, now, reward.user_id, reward.amount);
      if (Number(changed.changes) !== 1) return { ok: false as const, error: "insufficient_balance" as const };
      const balance = Number((state.sqlite.prepare(
        "SELECT balance FROM compute_credit_accounts WHERE user_id=?",
      ).get(reward.user_id) as any).balance);
      state.sqlite.prepare(
        `INSERT INTO compute_credit_ledger
         (id,user_id,entry_type,amount,balance_after,reward_id,job_id,node_id,idempotency_key,reason,metadata_json,created_by_user_id,created_at_ms)
         VALUES(?,?,'reversal',?,?,?,?,?,?,?,'{}',?,?)`,
      ).run(
        randomUUID(), reward.user_id, -Number(reward.amount), balance, reward.id,
        reward.job_id, reward.node_id, `reward:${reward.id}:reversal`,
        reviewReason, adminUserId, now,
      );
      state.sqlite.prepare(
        `UPDATE compute_credit_rewards
         SET status='reversed', reversed_at_ms=?, reviewed_by_user_id=?, updated_at_ms=?
         WHERE id=?`,
      ).run(now, adminUserId, now, reward.id);
      return { ok: true as const, reward: mapRewardRow(getRewardByIdSqlite(reward.id)), idempotent: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function getComputeCreditAccount(userId: string): Promise<{
  balance: number;
  updatedAtMs: number | null;
  ledger: ComputeCreditLedgerView[];
  rewards: ComputeCreditRewardView[];
}> {
  const account = isPostgresRuntime()
    ? (await getPg().query("SELECT balance,updated_at_ms FROM compute_credit_accounts WHERE user_id=$1 LIMIT 1", [userId])).rows[0]
    : state.sqlite.prepare("SELECT balance,updated_at_ms FROM compute_credit_accounts WHERE user_id=? LIMIT 1").get(userId) as any;
  const ledgerRows = isPostgresRuntime()
    ? (await getPg().query(
        `SELECT id,entry_type,amount,balance_after,reward_id,job_id,node_id,reason,created_at_ms
         FROM compute_credit_ledger WHERE user_id=$1 ORDER BY created_at_ms DESC, id DESC LIMIT 50`,
        [userId],
      )).rows
    : state.sqlite.prepare(
        `SELECT id,entry_type,amount,balance_after,reward_id,job_id,node_id,reason,created_at_ms
         FROM compute_credit_ledger WHERE user_id=? ORDER BY created_at_ms DESC, id DESC LIMIT 50`,
      ).all(userId) as any[];
  const rewardRows = isPostgresRuntime()
    ? (await getPg().query(
        `SELECT * FROM compute_credit_rewards WHERE user_id=$1 ORDER BY created_at_ms DESC, id DESC LIMIT 50`,
        [userId],
      )).rows
    : state.sqlite.prepare(
        `SELECT * FROM compute_credit_rewards WHERE user_id=? ORDER BY created_at_ms DESC, id DESC LIMIT 50`,
      ).all(userId) as any[];
  return {
    balance: account ? number(account.balance) : 0,
    updatedAtMs: account ? nullableNumber(account.updated_at_ms) : null,
    ledger: ledgerRows.map(mapLedgerRow),
    rewards: rewardRows.map(mapRewardRow),
  };
}

export async function getComputeCreditsSummary(): Promise<{
  accounts: { count: number; totalBalance: number };
  rewards: Record<string, { count: number; amount: number }>;
  ledger: Record<string, { count: number; amount: number }>;
}> {
  const rewardRows = isPostgresRuntime()
    ? (await getPg().query(
        "SELECT status, COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM compute_credit_rewards GROUP BY status",
      )).rows
    : state.sqlite.prepare(
        "SELECT status, COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM compute_credit_rewards GROUP BY status",
      ).all() as any[];
  const accountRow = isPostgresRuntime()
    ? (await getPg().query("SELECT COUNT(*) AS count, COALESCE(SUM(balance),0) AS total FROM compute_credit_accounts")).rows[0]
    : state.sqlite.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(balance),0) AS total FROM compute_credit_accounts").get() as any;
  const ledgerRows = isPostgresRuntime()
    ? (await getPg().query(
        "SELECT entry_type, COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM compute_credit_ledger GROUP BY entry_type",
      )).rows
    : state.sqlite.prepare(
        "SELECT entry_type, COUNT(*) AS count, COALESCE(SUM(amount),0) AS amount FROM compute_credit_ledger GROUP BY entry_type",
      ).all() as any[];

  const rewards: Record<string, { count: number; amount: number }> = {
    pending: { count: 0, amount: 0 },
    credited: { count: 0, amount: 0 },
    rejected: { count: 0, amount: 0 },
    reversed: { count: 0, amount: 0 },
  };
  for (const row of rewardRows as any[]) {
    rewards[String(row.status)] = { count: number(row.count), amount: number(row.amount) };
  }
  const ledger: Record<string, { count: number; amount: number }> = {
    reward: { count: 0, amount: 0 },
    reversal: { count: 0, amount: 0 },
    spend: { count: 0, amount: 0 },
    adjustment: { count: 0, amount: 0 },
  };
  for (const row of ledgerRows as any[]) {
    ledger[String(row.entry_type)] = { count: number(row.count), amount: number(row.amount) };
  }
  return {
    accounts: { count: number(accountRow?.count), totalBalance: number(accountRow?.total) },
    rewards,
    ledger,
  };
}