import { randomUUID } from "node:crypto";
import { state } from "./state.ts";
import { isPg, pg, tx } from "./db.ts";

export interface ModelEngineQuotaLimits {
  requests: number;
  inputTokens: number;
  outputTokens: number;
}
export interface ModelEngineQuotaRequest {
  userId: string;
  providerId: string;
  modelId: string;
  idempotencyKey: string;
  inputTokens: number;
  outputTokens: number;
  windowStart?: number;
  windowEnd?: number;
  global: ModelEngineQuotaLimits;
  user: ModelEngineQuotaLimits;
  reservationTtlMs?: number;
}
export interface ModelEngineQuotaReservation {
  id: string;
  status: "reserved" | "settled" | "released" | "outcome_unknown";
  idempotentReplay: boolean;
}
export class ModelEngineQuotaError extends Error {
  constructor(public code: string) { super(code); this.name = "ModelEngineQuotaError"; }
}
function safeCount(value: number, allowZero = true): number {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) throw new ModelEngineQuotaError("invalid_quota_usage");
  return value;
}
function validateRequest(input: ModelEngineQuotaRequest) {
  if (!input.userId || !input.providerId || !input.modelId || !/^[A-Za-z0-9._:-]{8,200}$/.test(input.idempotencyKey)) {
    throw new ModelEngineQuotaError("invalid_quota_request");
  }
  safeCount(input.inputTokens);
  safeCount(input.outputTokens, false);
  for (const limits of [input.global, input.user]) {
    safeCount(limits.requests); safeCount(limits.inputTokens); safeCount(limits.outputTokens);
  }
  const now = Date.now();
  const start = input.windowStart ?? Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const end = input.windowEnd ?? start + 86_400_000;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || now < start || now >= end) {
    throw new ModelEngineQuotaError("invalid_quota_window");
  }
  return { start, end, now, expiresAt: now + Math.min(15 * 60_000, Math.max(30_000, input.reservationTtlMs ?? 5 * 60_000)) };
}
function mapReservation(row: any, replay = false): ModelEngineQuotaReservation {
  return { id: String(row.id), status: row.status, idempotentReplay: replay };
}
function ensureSameRequest(row: any, input: ModelEngineQuotaRequest) {
  if (row.provider_id !== input.providerId || row.model_id !== input.modelId ||
      Number(row.requested_input_tokens) !== input.inputTokens || Number(row.requested_output_tokens) !== input.outputTokens) {
    throw new ModelEngineQuotaError("idempotency_key_reused_with_different_request");
  }
  return mapReservation(row, true);
}
function quotaExceeded() { throw new ModelEngineQuotaError("free_quota_exceeded"); }

/** Atomically reserves both the per-user and global UTC-window budgets.
 * Limits are snapshotted when a bucket is first created; changing policy applies to the next window.
 */
export async function reserveModelEngineQuota(input: ModelEngineQuotaRequest): Promise<ModelEngineQuotaReservation> {
  const { start, end, now, expiresAt } = validateRequest(input);
  const reservationId = randomUUID();
  const scopes = [
    { type: "global", id: "global", limits: input.global },
    { type: "user", id: input.userId, limits: input.user },
  ] as const;
  if (isPg()) {
    return tx(async (client) => {
      for (const scope of scopes) {
        await client.query(
          `INSERT INTO model_engine_quota_buckets
           (id,scope_type,scope_id,provider_id,window_start,window_end,max_requests,max_input_tokens,max_output_tokens,updated_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT(scope_type,scope_id,provider_id,window_start) DO NOTHING`,
          [randomUUID(), scope.type, scope.id, input.providerId, start, end,
            scope.limits.requests, scope.limits.inputTokens, scope.limits.outputTokens, now],
        );
      }
      const locked = await client.query(
        `SELECT * FROM model_engine_quota_buckets
         WHERE provider_id=$1 AND window_start=$2
           AND ((scope_type='global' AND scope_id='global') OR (scope_type='user' AND scope_id=$3))
         ORDER BY scope_type,scope_id FOR UPDATE`,
        [input.providerId, start, input.userId],
      );
      if (locked.rows.length !== 2) throw new ModelEngineQuotaError("quota_bucket_unavailable");
      const existing = await client.query(
        "SELECT * FROM model_engine_quota_reservations WHERE user_id=$1 AND idempotency_key=$2",
        [input.userId, input.idempotencyKey],
      );
      if (existing.rows[0]) return ensureSameRequest(existing.rows[0], input);
      for (const bucket of locked.rows) {
        if (Number(bucket.used_requests) + Number(bucket.reserved_requests) + 1 > Number(bucket.max_requests) ||
            Number(bucket.used_input_tokens) + Number(bucket.reserved_input_tokens) + input.inputTokens > Number(bucket.max_input_tokens) ||
            Number(bucket.used_output_tokens) + Number(bucket.reserved_output_tokens) + input.outputTokens > Number(bucket.max_output_tokens)) quotaExceeded();
      }
      const inserted = await client.query(
        `INSERT INTO model_engine_quota_reservations
         (id,user_id,provider_id,model_id,idempotency_key,status,requested_input_tokens,requested_output_tokens,expires_at,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'reserved',$6,$7,$8,$9,$9)
         ON CONFLICT(user_id,idempotency_key) DO NOTHING RETURNING id`,
        [reservationId, input.userId, input.providerId, input.modelId, input.idempotencyKey,
          input.inputTokens, input.outputTokens, expiresAt, now],
      );
      if (inserted.rowCount !== 1) {
        const concurrent = await client.query(
          "SELECT * FROM model_engine_quota_reservations WHERE user_id=$1 AND idempotency_key=$2",
          [input.userId, input.idempotencyKey],
        );
        if (!concurrent.rows[0]) throw new ModelEngineQuotaError("quota_idempotency_conflict");
        return ensureSameRequest(concurrent.rows[0], input);
      }
      for (const bucket of locked.rows) {
        await client.query(
          `UPDATE model_engine_quota_buckets SET reserved_requests=reserved_requests+1,
           reserved_input_tokens=reserved_input_tokens+$1,reserved_output_tokens=reserved_output_tokens+$2,updated_at=$3 WHERE id=$4`,
          [input.inputTokens, input.outputTokens, now, bucket.id],
        );
        await client.query(
          `INSERT INTO model_engine_quota_reservation_buckets
           (reservation_id,bucket_id,reserved_requests,reserved_input_tokens,reserved_output_tokens)
           VALUES($1,$2,1,$3,$4)`,
          [reservationId, bucket.id, input.inputTokens, input.outputTokens],
        );
      }
      return { id: reservationId, status: "reserved", idempotentReplay: false };
    });
  }
  const db = state.sqlite;
  if (!db) throw new ModelEngineQuotaError("quota_database_unavailable");
  return db.transaction(() => {
    for (const scope of scopes) {
      db.prepare(
        `INSERT INTO model_engine_quota_buckets
         (id,scope_type,scope_id,provider_id,window_start,window_end,max_requests,max_input_tokens,max_output_tokens,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope_type,scope_id,provider_id,window_start) DO NOTHING`,
      ).run(randomUUID(), scope.type, scope.id, input.providerId, start, end,
        scope.limits.requests, scope.limits.inputTokens, scope.limits.outputTokens, now);
    }
    const buckets = db.prepare(
      `SELECT * FROM model_engine_quota_buckets WHERE provider_id=? AND window_start=?
       AND ((scope_type='global' AND scope_id='global') OR (scope_type='user' AND scope_id=?))
       ORDER BY scope_type,scope_id`,
    ).all(input.providerId, start, input.userId) as any[];
    if (buckets.length !== 2) throw new ModelEngineQuotaError("quota_bucket_unavailable");
    const existing = db.prepare("SELECT * FROM model_engine_quota_reservations WHERE user_id=? AND idempotency_key=?").get(input.userId, input.idempotencyKey) as any;
    if (existing) return ensureSameRequest(existing, input);
    for (const bucket of buckets) {
      if (bucket.used_requests + bucket.reserved_requests + 1 > bucket.max_requests ||
          bucket.used_input_tokens + bucket.reserved_input_tokens + input.inputTokens > bucket.max_input_tokens ||
          bucket.used_output_tokens + bucket.reserved_output_tokens + input.outputTokens > bucket.max_output_tokens) quotaExceeded();
    }
    db.prepare(
      `INSERT INTO model_engine_quota_reservations
       (id,user_id,provider_id,model_id,idempotency_key,status,requested_input_tokens,requested_output_tokens,expires_at,created_at,updated_at)
       VALUES(?,?,?,?,?,'reserved',?,?,?,?,?)`,
    ).run(reservationId, input.userId, input.providerId, input.modelId, input.idempotencyKey,
      input.inputTokens, input.outputTokens, expiresAt, now, now);
    for (const bucket of buckets) {
      db.prepare(`UPDATE model_engine_quota_buckets SET reserved_requests=reserved_requests+1,
        reserved_input_tokens=reserved_input_tokens+?,reserved_output_tokens=reserved_output_tokens+?,updated_at=? WHERE id=?`)
        .run(input.inputTokens, input.outputTokens, now, bucket.id);
      db.prepare(`INSERT INTO model_engine_quota_reservation_buckets
        (reservation_id,bucket_id,reserved_requests,reserved_input_tokens,reserved_output_tokens) VALUES(?,?,1,?,?)`)
        .run(reservationId, bucket.id, input.inputTokens, input.outputTokens);
    }
    return { id: reservationId, status: "reserved", idempotentReplay: false };
  }).immediate();
}

async function transitionReservation(
  reservationId: string, userId: string, action: "settle" | "release" | "unknown",
  actual?: { inputTokens: number; outputTokens: number },
) {
  if (!reservationId || !userId) throw new ModelEngineQuotaError("invalid_quota_reservation");
  if (action === "settle" && (!actual || !Number.isSafeInteger(actual.inputTokens) || actual.inputTokens < 0 ||
      !Number.isSafeInteger(actual.outputTokens) || actual.outputTokens < 0)) throw new ModelEngineQuotaError("invalid_actual_usage");
  const now = Date.now();
  const apply = async (query: (sql: string, params?: any[]) => Promise<any>) => {
    const r = await query("SELECT * FROM model_engine_quota_reservations WHERE id=$1 AND user_id=$2 FOR UPDATE", [reservationId, userId]);
    const row = r.rows[0];
    if (!row) throw new ModelEngineQuotaError("quota_reservation_not_found");
    if (row.status !== "reserved") {
      if ((action === "settle" && row.status === "settled") || (action === "release" && row.status === "released") ||
          (action === "unknown" && row.status === "outcome_unknown")) return row.status;
      throw new ModelEngineQuotaError("quota_reservation_already_final");
    }
    if (action === "settle" && (actual!.inputTokens > Number(row.requested_input_tokens) ||
        actual!.outputTokens > Number(row.requested_output_tokens))) {
      await query("UPDATE model_engine_quota_reservations SET status='outcome_unknown',updated_at=$1 WHERE id=$2", [now, reservationId]);
      return "outcome_unknown";
    }
    const links = await query("SELECT * FROM model_engine_quota_reservation_buckets WHERE reservation_id=$1 ORDER BY bucket_id", [reservationId]);
    for (const link of links.rows) {
      if (action === "settle") {
        await query(`UPDATE model_engine_quota_buckets SET
          reserved_requests=reserved_requests-$1,reserved_input_tokens=reserved_input_tokens-$2,reserved_output_tokens=reserved_output_tokens-$3,
          used_requests=used_requests+$1,used_input_tokens=used_input_tokens+$4,used_output_tokens=used_output_tokens+$5,updated_at=$6 WHERE id=$7`,
          [link.reserved_requests,link.reserved_input_tokens,link.reserved_output_tokens,actual!.inputTokens,actual!.outputTokens,now,link.bucket_id]);
      } else if (action === "release") {
        await query(`UPDATE model_engine_quota_buckets SET reserved_requests=reserved_requests-$1,
          reserved_input_tokens=reserved_input_tokens-$2,reserved_output_tokens=reserved_output_tokens-$3,updated_at=$4 WHERE id=$5`,
          [link.reserved_requests,link.reserved_input_tokens,link.reserved_output_tokens,now,link.bucket_id]);
      }
    }
    const status = action === "settle" ? "settled" : action === "release" ? "released" : "outcome_unknown";
    await query(
      `UPDATE model_engine_quota_reservations SET status=$1,actual_input_tokens=$2,actual_output_tokens=$3,updated_at=$4 WHERE id=$5`,
      [status, action === "settle" ? actual!.inputTokens : null, action === "settle" ? actual!.outputTokens : null, now, reservationId],
    );
    return status;
  };
  if (isPg()) {
    return tx(async client => apply(async (statement, params = []) => client.query(statement.replace(/\$1/g, "$1"), params)));
  }
  const db = state.sqlite;
  if (!db) throw new ModelEngineQuotaError("quota_database_unavailable");
  return db.transaction(() => {
    const row = db.prepare("SELECT * FROM model_engine_quota_reservations WHERE id=? AND user_id=?").get(reservationId,userId) as any;
    if (!row) throw new ModelEngineQuotaError("quota_reservation_not_found");
    if (row.status !== "reserved") {
      if ((action === "settle" && row.status === "settled") || (action === "release" && row.status === "released") ||
          (action === "unknown" && row.status === "outcome_unknown")) return row.status;
      throw new ModelEngineQuotaError("quota_reservation_already_final");
    }
    if (action === "settle" && (actual!.inputTokens > row.requested_input_tokens || actual!.outputTokens > row.requested_output_tokens)) {
      db.prepare("UPDATE model_engine_quota_reservations SET status='outcome_unknown',updated_at=? WHERE id=?").run(now,reservationId);
      return "outcome_unknown";
    }
    const links = db.prepare("SELECT * FROM model_engine_quota_reservation_buckets WHERE reservation_id=? ORDER BY bucket_id").all(reservationId) as any[];
    for (const link of links) {
      if (action === "settle") db.prepare(`UPDATE model_engine_quota_buckets SET reserved_requests=reserved_requests-?,
        reserved_input_tokens=reserved_input_tokens-?,reserved_output_tokens=reserved_output_tokens-?,
        used_requests=used_requests+?,used_input_tokens=used_input_tokens+?,used_output_tokens=used_output_tokens+?,updated_at=? WHERE id=?`)
        .run(link.reserved_requests,link.reserved_input_tokens,link.reserved_output_tokens,link.reserved_requests,actual!.inputTokens,actual!.outputTokens,now,link.bucket_id);
      else if (action === "release") db.prepare(`UPDATE model_engine_quota_buckets SET reserved_requests=reserved_requests-?,
        reserved_input_tokens=reserved_input_tokens-?,reserved_output_tokens=reserved_output_tokens-?,updated_at=? WHERE id=?`)
        .run(link.reserved_requests,link.reserved_input_tokens,link.reserved_output_tokens,now,link.bucket_id);
    }
    const status = action === "settle" ? "settled" : action === "release" ? "released" : "outcome_unknown";
    db.prepare("UPDATE model_engine_quota_reservations SET status=?,actual_input_tokens=?,actual_output_tokens=?,updated_at=? WHERE id=?")
      .run(status,action === "settle" ? actual!.inputTokens : null,action === "settle" ? actual!.outputTokens : null,now,reservationId);
    return status;
  }).immediate();
}
export async function settleModelEngineQuota(reservationId: string, userId: string, actual: { inputTokens: number; outputTokens: number }) {
  return transitionReservation(reservationId,userId,"settle",actual);
}
export async function releaseModelEngineQuota(reservationId: string, userId: string) {
  return transitionReservation(reservationId,userId,"release");
}
export async function markModelEngineQuotaOutcomeUnknown(reservationId: string, userId: string) {
  return transitionReservation(reservationId,userId,"unknown");
}
