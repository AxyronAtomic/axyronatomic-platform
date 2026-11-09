import { randomUUID } from "node:crypto";
import pg from "pg";
import { tx } from "./pg.ts";

export type LedgerType = "grant_subscription" | "grant_purchase" | "reserve" | "consume" | "release" | "refund" | "adjust_admin";
export type LedgerSource = "subscription" | "purchase" | "admin" | "system";
export type InferenceJobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";
export interface LedgerInput { userId: string; type: LedgerType; source: LedgerSource; amount: number; balanceAfter?: number; refType?: string; refId?: string; idempotencyKey?: string; meta?: unknown }
export interface LedgerResult { id: string | null; deduped: boolean; balance: number }

const CREDIT_TYPES = new Set<LedgerType>(["grant_subscription", "grant_purchase", "release", "refund", "adjust_admin"]);
const TERMINAL_JOB_STATUSES = new Set<InferenceJobStatus>(["succeeded", "failed", "canceled"]);
function assertAmount(amount: number) { if (!Number.isInteger(amount) || amount < 0) throw new Error("amount_must_be_non_negative_integer"); }

async function readBalance(c: pg.PoolClient, userId: string): Promise<number> {
  const { rows } = await c.query(`SELECT type, amount::int AS amount FROM credit_ledger WHERE user_id=$1 FOR UPDATE`, [userId]);
  let bal = 0;
  for (const r of rows) {
    if (CREDIT_TYPES.has(r.type as LedgerType)) bal += r.amount;
    if (r.type === "reserve") bal -= r.amount;
  }
  return bal;
}
export async function getBalancePg(pool: pg.Pool, userId: string): Promise<number> {
  return tx(pool, async c => readBalance(c, userId));
}

async function insertLedger(c: pg.PoolClient, input: LedgerInput): Promise<LedgerResult> {
  assertAmount(input.amount);
  if (input.idempotencyKey) {
    const ex = await c.query(`SELECT id, amount::int, type, user_id FROM credit_ledger WHERE idempotency_key=$1 FOR UPDATE`, [input.idempotencyKey]);
    if (ex.rowCount) {
      const r = ex.rows[0];
      if (r.user_id !== input.userId || r.type !== input.type || r.amount !== input.amount) throw new Error("idempotency_key_conflict");
      return { id: r.id, deduped: true, balance: await readBalance(c, input.userId) };
    }
  }
  const now = new Date();
  const id = randomUUID();
  const delta = CREDIT_TYPES.has(input.type) ? input.amount : input.type === "reserve" ? -input.amount : 0;
  const balanceAfter = input.balanceAfter ?? (await readBalance(c, input.userId)) + delta;
  try {
    await c.query(
      `INSERT INTO credit_ledger(id,user_id,type,source,amount,balance_after,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,
      [id, input.userId, input.type, input.source, input.amount, balanceAfter, input.refType ?? null, input.refId ?? null, input.idempotencyKey ?? null, input.meta == null ? null : JSON.stringify(input.meta), now]
    );
  } catch (e: any) {
    if (input.idempotencyKey && /unique|duplicate|23505/i.test(String(e?.message || e))) {
      const ex = await c.query(`SELECT id, amount::int, type, user_id FROM credit_ledger WHERE idempotency_key=$1`, [input.idempotencyKey]);
      if (ex.rowCount) {
        const r = ex.rows[0];
        if (r.user_id !== input.userId || r.type !== input.type || r.amount !== input.amount) throw new Error("idempotency_key_conflict");
        return { id: r.id, deduped: true, balance: await readBalance(c, input.userId) };
      }
    }
    throw e;
  }
  return { id, deduped: false, balance: await readBalance(c, input.userId) };
}

export async function addLedgerPg(pool: pg.Pool, input: LedgerInput): Promise<LedgerResult> { return tx(pool, c => insertLedger(c, input)); }

export async function reserveCreditsPg(pool: pg.Pool, userId: string, amount: number, refId: string): Promise<LedgerResult & { balance: number }> {
  if (!Number.isInteger(amount) || amount <= 0) throw new Error("invalid_amount");
  return tx(pool, async c => {
    const idem = `reserve:${refId}`;
    const ex = await c.query(`SELECT id, amount::int, type, user_id FROM credit_ledger WHERE idempotency_key=$1 FOR UPDATE`, [idem]);
    if (ex.rowCount) {
      const r = ex.rows[0];
      if (r.user_id !== userId || r.type !== "reserve" || r.amount !== amount) throw new Error("idempotency_key_conflict");
      return { id: r.id, deduped: true, balance: await readBalance(c, userId) };
    }
    // lock user balance rows and check
    const bal = await readBalance(c, userId);
    if (bal < amount) throw new Error("insufficient_credits");
    const out = await insertLedger(c, { userId, type: "reserve", source: "system", amount, refType: "gpu_job", refId, idempotencyKey: idem });
    const after = await readBalance(c, userId);
    if (after < 0) throw new Error("negative_balance_guard");
    return { ...out, balance: after };
  });
}

function assertTransition(from: InferenceJobStatus, to: InferenceJobStatus) {
  if (from === to) return;
  const ok = new Map<InferenceJobStatus, Set<InferenceJobStatus>>([
    ["reserved", new Set(["queued", "failed", "canceled"])], ["queued", new Set(["running", "succeeded", "failed", "canceled"])],
    ["running", new Set(["succeeded", "failed", "canceled"])], ["succeeded", new Set()], ["failed", new Set()], ["canceled", new Set()],
  ]);
  if (!ok.get(from)?.has(to)) throw new Error(`invalid_job_transition:${from}->${to}`);
}

async function getJob(c: pg.PoolClient, jobId: string, userId?: string, lock = false) {
  const q = `SELECT * FROM gpu_jobs WHERE id=$1 ${userId ? "AND user_id=$2" : ""} ${lock ? "FOR UPDATE" : ""}`;
  const r = await c.query(q, userId ? [jobId, userId] : [jobId]);
  return r.rows[0] ?? null;
}

export async function settleInferencePg(pool: pg.Pool, userId: string, jobId: string, consumed: number, reserved: number, opts: { result?: unknown; providerStatus?: string } = {}) {
  return tx(pool, async c => {
    const job = await getJob(c, jobId, userId, true);
    if (!job) throw new Error("job_not_found");
    if (job.status === "succeeded") return { consumed: Number(job.consumed_credits ?? 0), released: Math.max(0, Number(job.reserved_credits ?? reserved) - Number(job.consumed_credits ?? 0)), balance: await readBalance(c, userId), deduped: true };
    if (TERMINAL_JOB_STATUSES.has(job.status as InferenceJobStatus)) throw new Error(`job_terminal:${job.status}`);
    assertTransition(job.status as InferenceJobStatus, "succeeded");
    const cAmt = Math.max(0, Math.min(Math.trunc(consumed), Math.trunc(reserved), Math.trunc(Number(job.reserved_credits ?? reserved))));
    const release = Math.max(0, Math.trunc(Number(job.reserved_credits ?? reserved)) - cAmt);
    if (cAmt > 0) await insertLedger(c, { userId, type: "consume", source: "system", amount: cAmt, refType: "gpu_job", refId: jobId, idempotencyKey: `consume:${jobId}` });
    if (release > 0) await insertLedger(c, { userId, type: "release", source: "system", amount: release, refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}` });
    const now = new Date();
    const upd = await c.query(
      `UPDATE gpu_jobs SET consumed_credits=$1,status='succeeded',result_json=$2::jsonb,last_provider_status=$3,settled_at=COALESCE(settled_at,$4),updated_at=$4,error=NULL WHERE id=$5 AND user_id=$6 AND status=$7`,
      [cAmt, opts.result == null ? job.result_json : JSON.stringify(opts.result), opts.providerStatus ?? job.last_provider_status, now, jobId, userId, job.status]
    );
    if (!upd.rowCount) {
      const after = await getJob(c, jobId, userId);
      if (after?.status === "succeeded") return { consumed: Number(after.consumed_credits ?? cAmt), released: Math.max(0, Number(after.reserved_credits ?? reserved) - Number(after.consumed_credits ?? cAmt)), balance: await readBalance(c, userId), deduped: true };
      throw new Error("job_state_conflict");
    }
    return { consumed: cAmt, released: release, balance: await readBalance(c, userId), deduped: false };
  });
}

export async function releaseInferencePg(pool: pg.Pool, userId: string, jobId: string, reserved: number, status: "failed" | "canceled", error?: string) {
  return tx(pool, async c => {
    const job = await getJob(c, jobId, userId, true);
    if (!job) throw new Error("job_not_found");
    const amt = Math.max(0, Math.trunc(Number(job.reserved_credits ?? reserved)));
    if (job.status === status) return { released: amt, balance: await readBalance(c, userId), deduped: true };
    if (job.status === "succeeded") return { released: 0, balance: await readBalance(c, userId), deduped: true, ignored: "already_succeeded" };
    if (TERMINAL_JOB_STATUSES.has(job.status as InferenceJobStatus) && job.status !== status) return { released: 0, balance: await readBalance(c, userId), deduped: true, ignored: `already_${job.status}` };
    assertTransition(job.status as InferenceJobStatus, status);
    if (amt > 0) await insertLedger(c, { userId, type: "release", source: "system", amount: amt, refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}` });
    const now = new Date();
    const upd = await c.query(
      `UPDATE gpu_jobs SET status=$1,error=$2,updated_at=$3,consumed_credits=0,canceled_at=CASE WHEN $1='canceled' THEN COALESCE(canceled_at,$3) ELSE canceled_at END,settled_at=COALESCE(settled_at,$3) WHERE id=$4 AND user_id=$5 AND status=$6`,
      [status, error?.slice(0, 500) ?? null, now, jobId, userId, job.status]
    );
    if (!upd.rowCount) {
      const after = await getJob(c, jobId, userId);
      if (after?.status === status) return { released: amt, balance: await readBalance(c, userId), deduped: true };
      if (after?.status === "succeeded") return { released: 0, balance: await readBalance(c, userId), deduped: true, ignored: "already_succeeded" };
      throw new Error("job_state_conflict");
    }
    return { released: amt, balance: await readBalance(c, userId), deduped: false };
  });
}
