import { randomUUID } from "node:crypto";
import { getPg, isPostgresRuntime, state } from "./state.ts";

export const COMPUTE_FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";
const DAY_MS = 86_400_000;
const RESERVATION_TTL_MS = 7 * DAY_MS;

export type ComputeQuotaWindowKind = "daily" | "monthly";
export type ComputePlan = "free" | "paid" | "none";

export interface ComputeFreeQuotaPolicy {
  dailyJobs: number;
  monthlyJobs: number;
}

export interface ComputeFreeQuotaStatusWindow {
  kind: ComputeQuotaWindowKind;
  startMs: number;
  endMs: number;
  limit: number | null;
  used: number;
  reserved: number;
  remaining: number | null;
}

export interface ComputeFreeQuotaStatus {
  daily: ComputeFreeQuotaStatusWindow;
  monthly: ComputeFreeQuotaStatusWindow;
  exhausted: boolean;
  exhaustedWindow: ComputeQuotaWindowKind | null;
}

export type ComputeFreeQuotaErrorCode =
  | "free_quota_exceeded"
  | "quota_unavailable"
  | "quota_policy_unavailable";

export class ComputeFreeQuotaError extends Error {
  constructor(
    public code: ComputeFreeQuotaErrorCode,
    public window: ComputeQuotaWindowKind | null = null,
  ) {
    super(code);
    this.name = "ComputeFreeQuotaError";
  }
}

function positiveInteger(value: string | undefined): number | null {
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const parsed = Number(value.trim());
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/** Limits are policy, never defaults. Missing or invalid values fail closed. */
export function computeFreeQuotaPolicy(env: NodeJS.ProcessEnv = process.env): ComputeFreeQuotaPolicy | null {
  const dailyJobs = positiveInteger(env.AXYRON_COMPUTE_FREE_DAILY_JOBS);
  const monthlyJobs = positiveInteger(env.AXYRON_COMPUTE_FREE_MONTHLY_JOBS);
  if (dailyJobs === null || monthlyJobs === null) return null;
  return { dailyJobs, monthlyJobs };
}

export function computeQuotaWindow(kind: ComputeQuotaWindowKind, now = Date.now()): { startMs: number; endMs: number } {
  const date = new Date(now);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (kind === "daily") {
    const startMs = Date.UTC(year, month, date.getUTCDate());
    return { startMs, endMs: startMs + DAY_MS };
  }
  const startMs = Date.UTC(year, month, 1);
  return { startMs, endMs: Date.UTC(year, month + 1, 1) };
}

function periodEndMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value);
  return NaN;
}

/**
 * Resolves the user's current commercial plan from the existing subscriptions
 * table. Compute does not create a second subscription model.
 */
export async function resolveComputePlan(userId: string, now = Date.now()): Promise<ComputePlan> {
  if (isPostgresRuntime()) {
    const result = await getPg().query(
      `SELECT plan_id, current_period_end
       FROM subscriptions
       WHERE user_id=$1 AND status IN ('active','past_due')
       ORDER BY current_period_end DESC LIMIT 5`,
      [userId],
    );
    for (const row of result.rows) {
      if (periodEndMs(row.current_period_end) > now) {
        return String(row.plan_id) === COMPUTE_FREE_PLAN_ID ? "free" : "paid";
      }
    }
    return "none";
  }
  const rows = state.sqlite.prepare(
    `SELECT plan_id, current_period_end
     FROM subscriptions
     WHERE user_id=? AND status IN ('active','past_due')
     ORDER BY current_period_end DESC LIMIT 5`,
  ).all(userId) as any[];
  for (const row of rows) {
    if (periodEndMs(row.current_period_end) > now) {
      return String(row.plan_id) === COMPUTE_FREE_PLAN_ID ? "free" : "paid";
    }
  }
  return "none";
}

function emptyWindow(kind: ComputeQuotaWindowKind, bounds: { startMs: number; endMs: number }): ComputeFreeQuotaStatusWindow {
  return {
    kind,
    startMs: bounds.startMs,
    endMs: bounds.endMs,
    limit: null,
    used: 0,
    reserved: 0,
    remaining: null,
  };
}

function windowFromRow(
  kind: ComputeQuotaWindowKind,
  bounds: { startMs: number; endMs: number },
  row: any | undefined,
  policyLimit: number | null,
): ComputeFreeQuotaStatusWindow {
  if (!row) {
    return {
      kind,
      startMs: bounds.startMs,
      endMs: bounds.endMs,
      limit: policyLimit,
      used: 0,
      reserved: 0,
      remaining: policyLimit === null ? null : policyLimit,
    };
  }
  const limit = Number(row.max_jobs);
  const used = Number(row.used_jobs);
  const reserved = Number(row.reserved_jobs);
  return {
    kind,
    startMs: bounds.startMs,
    endMs: bounds.endMs,
    limit,
    used,
    reserved,
    remaining: Math.max(0, limit - used - reserved),
  };
}

function finishStatus(
  daily: ComputeFreeQuotaStatusWindow,
  monthly: ComputeFreeQuotaStatusWindow,
): ComputeFreeQuotaStatus {
  const dailyExhausted = daily.remaining !== null && daily.remaining <= 0;
  const monthlyExhausted = monthly.remaining !== null && monthly.remaining <= 0;
  return {
    daily,
    monthly,
    exhausted: dailyExhausted || monthlyExhausted,
    exhaustedWindow: dailyExhausted ? "daily" : monthlyExhausted ? "monthly" : null,
  };
}

/**
 * Read-only quota status. The effective limit comes from the bucket snapshot
 * when one exists, so changing policy does not rewrite an in-flight window.
 */
export async function getComputeFreeQuotaStatus(
  userId: string,
  policy: ComputeFreeQuotaPolicy | null,
  now = Date.now(),
): Promise<ComputeFreeQuotaStatus> {
  const dailyBounds = computeQuotaWindow("daily", now);
  const monthlyBounds = computeQuotaWindow("monthly", now);
  if (policy === null) {
    return finishStatus(emptyWindow("daily", dailyBounds), emptyWindow("monthly", monthlyBounds));
  }
  const rows = isPostgresRuntime()
    ? (await getPg().query(
        `SELECT * FROM compute_free_quota_buckets
         WHERE user_id=$1
           AND ((window_kind='daily' AND window_start_ms=$2) OR (window_kind='monthly' AND window_start_ms=$3))`,
        [userId, dailyBounds.startMs, monthlyBounds.startMs],
      )).rows
    : state.sqlite.prepare(
        `SELECT * FROM compute_free_quota_buckets
         WHERE user_id=?
           AND ((window_kind='daily' AND window_start_ms=?) OR (window_kind='monthly' AND window_start_ms=?))`,
      ).all(userId, dailyBounds.startMs, monthlyBounds.startMs) as any[];
  const dailyRow = (rows as any[]).find((row) => String(row.window_kind) === "daily");
  const monthlyRow = (rows as any[]).find((row) => String(row.window_kind) === "monthly");
  return finishStatus(
    windowFromRow("daily", dailyBounds, dailyRow, policy.dailyJobs),
    windowFromRow("monthly", monthlyBounds, monthlyRow, policy.monthlyJobs),
  );
}

interface ReserveInput {
  userId: string;
  jobId: string;
  idempotencyKey: string | null;
  policy: ComputeFreeQuotaPolicy;
  now: number;
}

/**
 * Reserves both windows atomically. The caller must already be inside the
 * same transaction that inserts the compute job; a quota failure rolls back
 * the job, so a rejected request cannot leave an assigned job behind.
 */
export async function reserveComputeFreeQuotaPg(client: import("pg").PoolClient, input: ReserveInput): Promise<string> {
  const specs: Array<{ kind: ComputeQuotaWindowKind; bounds: { startMs: number; endMs: number }; limit: number }> = [
    { kind: "daily", bounds: computeQuotaWindow("daily", input.now), limit: input.policy.dailyJobs },
    { kind: "monthly", bounds: computeQuotaWindow("monthly", input.now), limit: input.policy.monthlyJobs },
  ];
  const buckets: any[] = [];
  for (const spec of specs) {
    await client.query(
      `INSERT INTO compute_free_quota_buckets
       (id,user_id,window_kind,window_start_ms,window_end_ms,max_jobs,used_jobs,reserved_jobs,created_at_ms,updated_at_ms)
       VALUES($1,$2,$3,$4,$5,$6,0,0,$7,$7)
       ON CONFLICT(user_id,window_kind,window_start_ms) DO NOTHING`,
      [randomUUID(), input.userId, spec.kind, spec.bounds.startMs, spec.bounds.endMs, spec.limit, input.now],
    );
    const locked = await client.query(
      `SELECT * FROM compute_free_quota_buckets
       WHERE user_id=$1 AND window_kind=$2 AND window_start_ms=$3 FOR UPDATE`,
      [input.userId, spec.kind, spec.bounds.startMs],
    );
    const bucket = locked.rows[0];
    if (!bucket) throw new ComputeFreeQuotaError("quota_unavailable");
    if (Number(bucket.used_jobs) + Number(bucket.reserved_jobs) + 1 > Number(bucket.max_jobs)) {
      throw new ComputeFreeQuotaError("free_quota_exceeded", spec.kind);
    }
    buckets.push(bucket);
  }

  const reservationId = randomUUID();
  await client.query(
    `INSERT INTO compute_free_quota_reservations
     (id,user_id,job_id,idempotency_key,status,expires_at_ms,created_at_ms,updated_at_ms)
     VALUES($1,$2,$3,$4,'reserved',$5,$6,$6)`,
    [reservationId, input.userId, input.jobId, input.idempotencyKey, input.now + RESERVATION_TTL_MS, input.now],
  );
  for (const bucket of buckets) {
    await client.query(
      `UPDATE compute_free_quota_buckets
       SET reserved_jobs=reserved_jobs+1, updated_at_ms=$1 WHERE id=$2`,
      [input.now, bucket.id],
    );
    await client.query(
      `INSERT INTO compute_free_quota_reservation_buckets(reservation_id,bucket_id)
       VALUES($1,$2)`,
      [reservationId, bucket.id],
    );
  }
  return reservationId;
}

export function reserveComputeFreeQuotaSqlite(db: any, input: ReserveInput): string {
  const specs: Array<{ kind: ComputeQuotaWindowKind; bounds: { startMs: number; endMs: number }; limit: number }> = [
    { kind: "daily", bounds: computeQuotaWindow("daily", input.now), limit: input.policy.dailyJobs },
    { kind: "monthly", bounds: computeQuotaWindow("monthly", input.now), limit: input.policy.monthlyJobs },
  ];
  const buckets: any[] = [];
  for (const spec of specs) {
    db.prepare(
      `INSERT INTO compute_free_quota_buckets
       (id,user_id,window_kind,window_start_ms,window_end_ms,max_jobs,used_jobs,reserved_jobs,created_at_ms,updated_at_ms)
       VALUES(?,?,?,?,?,?,0,0,?,?)
       ON CONFLICT(user_id,window_kind,window_start_ms) DO NOTHING`,
    ).run(randomUUID(), input.userId, spec.kind, spec.bounds.startMs, spec.bounds.endMs, spec.limit, input.now, input.now);
    const bucket = db.prepare(
      `SELECT * FROM compute_free_quota_buckets
       WHERE user_id=? AND window_kind=? AND window_start_ms=?`,
    ).get(input.userId, spec.kind, spec.bounds.startMs) as any;
    if (!bucket) throw new ComputeFreeQuotaError("quota_unavailable");
    if (Number(bucket.used_jobs) + Number(bucket.reserved_jobs) + 1 > Number(bucket.max_jobs)) {
      throw new ComputeFreeQuotaError("free_quota_exceeded", spec.kind);
    }
    buckets.push(bucket);
  }

  const reservationId = randomUUID();
  db.prepare(
    `INSERT INTO compute_free_quota_reservations
     (id,user_id,job_id,idempotency_key,status,expires_at_ms,created_at_ms,updated_at_ms)
     VALUES(?,?,?,?,'reserved',?,?,?)`,
  ).run(reservationId, input.userId, input.jobId, input.idempotencyKey, input.now + RESERVATION_TTL_MS, input.now, input.now);
  for (const bucket of buckets) {
    db.prepare(
      `UPDATE compute_free_quota_buckets
       SET reserved_jobs=reserved_jobs+1, updated_at_ms=? WHERE id=?`,
    ).run(input.now, bucket.id);
    db.prepare(
      `INSERT INTO compute_free_quota_reservation_buckets(reservation_id,bucket_id)
       VALUES(?,?)`,
    ).run(reservationId, bucket.id);
  }
  return reservationId;
}

async function transitionForJobPg(
  client: import("pg").PoolClient,
  jobId: string,
  action: "settle" | "release",
  now: number,
): Promise<boolean> {
  const selected = await client.query(
    "SELECT * FROM compute_free_quota_reservations WHERE job_id=$1 FOR UPDATE",
    [jobId],
  );
  const reservation = selected.rows[0];
  if (!reservation || reservation.status !== "reserved") return false;
  const links = await client.query(
    "SELECT bucket_id FROM compute_free_quota_reservation_buckets WHERE reservation_id=$1",
    [reservation.id],
  );
  for (const link of links.rows) {
    if (action === "settle") {
      await client.query(
        `UPDATE compute_free_quota_buckets
         SET reserved_jobs=reserved_jobs-1, used_jobs=used_jobs+1, updated_at_ms=$1
         WHERE id=$2 AND reserved_jobs > 0`,
        [now, link.bucket_id],
      );
    } else {
      await client.query(
        `UPDATE compute_free_quota_buckets
         SET reserved_jobs=reserved_jobs-1, updated_at_ms=$1
         WHERE id=$2 AND reserved_jobs > 0`,
        [now, link.bucket_id],
      );
    }
  }
  await client.query(
    "UPDATE compute_free_quota_reservations SET status=$1, updated_at_ms=$2 WHERE id=$3",
    [action === "settle" ? "settled" : "released", now, reservation.id],
  );
  return true;
}

function transitionForJobSqlite(
  db: any,
  jobId: string,
  action: "settle" | "release",
  now: number,
): boolean {
  const reservation = db.prepare(
    "SELECT * FROM compute_free_quota_reservations WHERE job_id=?",
  ).get(jobId) as any;
  if (!reservation || reservation.status !== "reserved") return false;
  const links = db.prepare(
    "SELECT bucket_id FROM compute_free_quota_reservation_buckets WHERE reservation_id=?",
  ).all(reservation.id) as any[];
  for (const link of links) {
    if (action === "settle") {
      db.prepare(
        `UPDATE compute_free_quota_buckets
         SET reserved_jobs=reserved_jobs-1, used_jobs=used_jobs+1, updated_at_ms=?
         WHERE id=? AND reserved_jobs > 0`,
      ).run(now, link.bucket_id);
    } else {
      db.prepare(
        `UPDATE compute_free_quota_buckets
         SET reserved_jobs=reserved_jobs-1, updated_at_ms=?
         WHERE id=? AND reserved_jobs > 0`,
      ).run(now, link.bucket_id);
    }
  }
  db.prepare(
    "UPDATE compute_free_quota_reservations SET status=?, updated_at_ms=? WHERE id=?",
  ).run(action === "settle" ? "settled" : "released", now, reservation.id);
  return true;
}

export async function settleComputeFreeQuotaForJobPg(client: import("pg").PoolClient, jobId: string, now = Date.now()): Promise<boolean> {
  return transitionForJobPg(client, jobId, "settle", now);
}

export function settleComputeFreeQuotaForJobSqlite(db: any, jobId: string, now = Date.now()): boolean {
  return transitionForJobSqlite(db, jobId, "settle", now);
}

export async function releaseComputeFreeQuotaForJobPg(client: import("pg").PoolClient, jobId: string, now = Date.now()): Promise<boolean> {
  return transitionForJobPg(client, jobId, "release", now);
}

export function releaseComputeFreeQuotaForJobSqlite(db: any, jobId: string, now = Date.now()): boolean {
  return transitionForJobSqlite(db, jobId, "release", now);
}
