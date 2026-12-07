import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getPg, isPostgresRuntime, state } from "./state.ts";
import { computeArtifactsEnabled, computeHeartbeatOnlineWindowMs, computeLeaseTtlMs } from "./compute-flags.ts";
import { parseJson } from "./compute-models.ts";
import {
  ComputeFreeQuotaError,
  releaseComputeFreeQuotaForJobPg,
  releaseComputeFreeQuotaForJobSqlite,
  reserveComputeFreeQuotaPg,
  reserveComputeFreeQuotaSqlite,
  settleComputeFreeQuotaForJobPg,
  settleComputeFreeQuotaForJobSqlite,
  type ComputeFreeQuotaPolicy,
  type ComputeQuotaWindowKind,
} from "./compute-free-quotas.ts";

export const COMPUTE_JOB_STATUSES = new Set([
  "queued",
  "leased",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
  "outcome_unknown",
]);

export const COMPUTE_JOB_TERMINAL_STATUSES = new Set([
  "succeeded",
  "failed",
  "cancelled",
  "expired",
  "outcome_unknown",
]);

export const COMPUTE_LEASE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const COMPUTE_JOB_MAX_REQUEST_BYTES = 65_536;
export const COMPUTE_JOB_MAX_RESULT_BYTES = 1_048_576;
const MAX_METRICS_BYTES = 8_192;

export type ComputeJobError =
  | "not_found"
  | "not_active"
  | "lease_invalid"
  | "lease_expired"
  | "terminal"
  | "model_not_found"
  | "model_not_approved"
  | "model_runtime_unavailable"
  | "invalid_request"
  | "conflict"
  | "quota_exceeded"
  | "quota_unavailable"
  | "unavailable";

function nowMs(): number {
  return Date.now();
}

export function hashComputeLeaseToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function makeLeaseToken(): string {
  return randomBytes(32).toString("base64url");
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface ComputeJobView {
  id: string;
  userId: string;
  modelId: string;
  modelName: string | null;
  modelVersion: string | null;
  modelRuntime: string | null;
  modelMinVramMb: number | null;
  status: string;
  priority: number;
  requestBytes: number;
  assignedNodeId: string | null;
  assignedCredentialId: string | null;
  fencingToken: number;
  leaseExpiresAtMs: number | null;
  attempts: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  resultBytes: number | null;
  createdAtMs: number;
  updatedAtMs: number;
  leasedAtMs: number | null;
  startedAtMs: number | null;
  completedAtMs: number | null;
}

export function mapComputeJobRow(row: any): ComputeJobView {
  return {
    id: String(row.id),
    userId: String(row.user_id ?? row.userId),
    modelId: String(row.model_id ?? row.modelId),
    modelName: row.model_name ?? row.modelName ?? null,
    modelVersion: row.model_version ?? row.modelVersion ?? null,
    modelRuntime: row.model_runtime ?? row.modelRuntime ?? null,
    modelMinVramMb: numberOrNull(row.model_min_vram_mb ?? row.modelMinVramMb),
    status: String(row.status),
    priority: Number(row.priority),
    requestBytes: Number(row.request_bytes ?? row.requestBytes),
    assignedNodeId: row.assigned_node_id ?? row.assignedNodeId ?? null,
    assignedCredentialId: row.assigned_credential_id ?? row.assignedCredentialId ?? null,
    fencingToken: Number(row.fencing_token ?? row.fencingToken ?? 0),
    leaseExpiresAtMs: numberOrNull(row.lease_expires_at_ms ?? row.leaseExpiresAtMs),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts ?? row.maxAttempts),
    errorCode: row.error_code ?? row.errorCode ?? null,
    errorMessage: row.error_message ?? row.errorMessage ?? null,
    resultBytes: numberOrNull(row.result_bytes ?? row.resultBytes),
    createdAtMs: Number(row.created_at_ms ?? row.createdAtMs),
    updatedAtMs: Number(row.updated_at_ms ?? row.updatedAtMs),
    leasedAtMs: numberOrNull(row.leased_at_ms ?? row.leasedAtMs),
    startedAtMs: numberOrNull(row.started_at_ms ?? row.startedAtMs),
    completedAtMs: numberOrNull(row.completed_at_ms ?? row.completedAtMs),
  };
}

export function workerComputeJob(row: any) {
  return {
    id: String(row.id),
    status: String(row.status),
    modelId: String(row.model_id ?? row.modelId),
    model: {
      id: String(row.model_id ?? row.modelId),
      name: row.model_name ?? row.modelName ?? null,
      version: row.model_version ?? row.modelVersion ?? null,
      runtime: row.model_runtime ?? row.modelRuntime ?? null,
      minVramMb: numberOrNull(row.model_min_vram_mb ?? row.modelMinVramMb),
    },
    request: parseJson<Record<string, unknown>>(row.request_json ?? row.requestJson, {}),
    fencingToken: Number(row.fencing_token ?? row.fencingToken ?? 0),
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts ?? row.maxAttempts),
    leaseExpiresAtMs: numberOrNull(row.lease_expires_at_ms ?? row.leaseExpiresAtMs),
    createdAtMs: Number(row.created_at_ms ?? row.createdAtMs),
    artifact: row.artifact_id
      ? {
          id: String(row.artifact_id),
          sha256: String(row.artifact_sha256),
          sizeBytes: Number(row.artifact_size_bytes),
          storageKey: String(row.artifact_storage_key),
        }
      : null,
  };
}

const JOB_SELECT = `SELECT j.*,
  m.name AS model_name, m.version AS model_version, m.runtime AS model_runtime,
  m.min_vram_mb AS model_min_vram_mb,
  a.id AS artifact_id, a.artifact_sha256 AS artifact_sha256,
  a.size_bytes AS artifact_size_bytes, a.storage_key AS artifact_storage_key
FROM compute_jobs j
JOIN compute_models m ON m.id = j.model_id
LEFT JOIN compute_artifacts a ON a.model_id = m.id
  AND a.status = 'verified' AND a.artifact_sha256 = m.artifact_sha256`;

interface JobEventInput {
  jobId: string;
  actorUserId: string | null;
  nodeId: string | null;
  eventType: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  now: number;
}

async function insertJobEventPg(client: import("pg").PoolClient, input: JobEventInput): Promise<void> {
  await client.query(
    "INSERT INTO compute_job_events(id,job_id,actor_user_id,node_id,event_type,reason,metadata_json,created_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)",
    [randomUUID(), input.jobId, input.actorUserId, input.nodeId, input.eventType, input.reason, JSON.stringify(input.metadata), input.now],
  );
}

function insertJobEventSqlite(input: JobEventInput): void {
  state.sqlite.prepare(
    "INSERT INTO compute_job_events(id,job_id,actor_user_id,node_id,event_type,reason,metadata_json,created_at_ms) VALUES(?,?,?,?,?,?,?,?)",
  ).run(randomUUID(), input.jobId, input.actorUserId, input.nodeId, input.eventType, input.reason, JSON.stringify(input.metadata), input.now);
}

async function loadJobRow(jobId: string): Promise<any | null> {
  return isPostgresRuntime()
    ? (await getPg().query(`${JOB_SELECT} WHERE j.id=$1 LIMIT 1`, [jobId])).rows[0] ?? null
    : state.sqlite.prepare(`${JOB_SELECT} WHERE j.id=? LIMIT 1`).get(jobId) ?? null;
}

async function findJobIdByIdempotency(userId: string, key: string): Promise<string | null> {
  const row = isPostgresRuntime()
    ? (await getPg().query("SELECT id FROM compute_jobs WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, key])).rows[0]
    : state.sqlite.prepare("SELECT id FROM compute_jobs WHERE user_id=? AND idempotency_key=? LIMIT 1").get(userId, key) as any;
  return row ? String(row.id) : null;
}

export async function getComputeJob(jobId: string): Promise<ComputeJobView | null> {
  const row = await loadJobRow(jobId);
  return row ? mapComputeJobRow(row) : null;
}

export async function listComputeJobs(input: { status?: string | null; limit: number }): Promise<ComputeJobView[]> {
  const limit = Math.min(200, Math.max(1, Math.floor(input.limit)));
  if (isPostgresRuntime()) {
    const params: unknown[] = [];
    let where = "";
    if (input.status) {
      params.push(input.status);
      where = `WHERE j.status = $${params.length}`;
    }
    params.push(limit);
    const rows = await getPg().query(`${JOB_SELECT} ${where} ORDER BY j.created_at_ms DESC LIMIT $${params.length}`, params);
    return rows.rows.map(mapComputeJobRow);
  }
  const rows = input.status
    ? state.sqlite.prepare(`${JOB_SELECT} WHERE j.status = ? ORDER BY j.created_at_ms DESC LIMIT ?`).all(input.status, limit)
    : state.sqlite.prepare(`${JOB_SELECT} ORDER BY j.created_at_ms DESC LIMIT ?`).all(limit);
  return (rows as any[]).map(mapComputeJobRow);
}

export async function listComputeJobEvents(jobId: string, limit = 50): Promise<any[]> {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const rows = isPostgresRuntime()
    ? (await getPg().query(
        `SELECT id, job_id, actor_user_id, node_id, event_type, reason, metadata_json, created_at_ms
         FROM compute_job_events WHERE job_id=$1 ORDER BY created_at_ms DESC LIMIT $2`,
        [jobId, safeLimit],
      )).rows
    : state.sqlite.prepare(
        `SELECT id, job_id, actor_user_id, node_id, event_type, reason, metadata_json, created_at_ms
         FROM compute_job_events WHERE job_id=? ORDER BY created_at_ms DESC LIMIT ?`,
      ).all(jobId, safeLimit);
  return (rows as any[]).map((row) => ({
    id: String(row.id),
    jobId: String(row.job_id ?? row.jobId),
    actorUserId: row.actor_user_id ?? row.actorUserId ?? null,
    nodeId: row.node_id ?? row.nodeId ?? null,
    eventType: String(row.event_type ?? row.eventType),
    reason: row.reason ?? null,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json ?? row.metadataJson, {}),
    createdAtMs: Number(row.created_at_ms ?? row.createdAtMs),
  }));
}

export async function createComputeJob(input: {
  userId: string;
  modelId: string;
  request: Record<string, unknown>;
  idempotencyKey?: string | null;
  priority?: number;
  maxAttempts?: number;
  /** When present, the Free quota is reserved in the same transaction as the job. */
  freeQuota?: ComputeFreeQuotaPolicy | null;
}): Promise<
  | { ok: true; job: ComputeJobView; idempotent: boolean }
  | { ok: false; error: ComputeJobError; window?: ComputeQuotaWindowKind }
> {
  const requestJson = JSON.stringify(input.request);
  const requestBytes = Buffer.byteLength(requestJson, "utf8");
  if (requestBytes <= 0 || requestBytes > COMPUTE_JOB_MAX_REQUEST_BYTES) {
    return { ok: false, error: "invalid_request" };
  }

  try {
    const model = isPostgresRuntime()
      ? (await getPg().query("SELECT id,status,license_verified,runtime FROM compute_models WHERE id=$1 LIMIT 1", [input.modelId])).rows[0]
      : state.sqlite.prepare("SELECT id,status,license_verified,runtime FROM compute_models WHERE id=? LIMIT 1").get(input.modelId) as any;
    if (!model) return { ok: false, error: "model_not_found" };
    if (model.status !== "approved" || Number(model.license_verified) !== 1) return { ok: false, error: "model_not_approved" };
    if (!model.runtime) return { ok: false, error: "model_runtime_unavailable" };
  } catch {
    return { ok: false, error: "unavailable" };
  }

  const idempotencyKey = input.idempotencyKey?.trim() || null;
  if (idempotencyKey) {
    const existingId = await findJobIdByIdempotency(input.userId, idempotencyKey).catch(() => null);
    if (existingId) {
      const existing = await loadJobRow(existingId);
      return existing
        ? { ok: true, job: mapComputeJobRow(existing), idempotent: true }
        : { ok: false, error: "unavailable" };
    }
  }

  const id = randomUUID();
  const priority = Math.min(100, Math.max(-100, Math.floor(input.priority ?? 0)));
  const maxAttempts = Math.min(10, Math.max(1, Math.floor(input.maxAttempts ?? 1)));
  const now = nowMs();
  const event: JobEventInput = {
    jobId: id,
    actorUserId: input.userId,
    nodeId: null,
    eventType: "queued",
    reason: null,
    metadata: { priority, maxAttempts, requestBytes },
    now,
  };
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          `INSERT INTO compute_jobs(id,user_id,model_id,status,priority,request_json,request_bytes,idempotency_key,max_attempts,created_at_ms,updated_at_ms)
           VALUES($1,$2,$3,'queued',$4,$5::jsonb,$6,$7,$8,$9,$9)
           ON CONFLICT DO NOTHING RETURNING id`,
          [id, input.userId, input.modelId, priority, requestJson, requestBytes, idempotencyKey, maxAttempts, now],
        );
        if (inserted.rowCount === 0) {
          await client.query("COMMIT");
          if (idempotencyKey) {
            const existingId = await findJobIdByIdempotency(input.userId, idempotencyKey);
            if (existingId) {
              const existing = await loadJobRow(existingId);
              if (existing) return { ok: true, job: mapComputeJobRow(existing), idempotent: true };
            }
          }
          return { ok: false, error: "conflict" };
        }
        if (input.freeQuota) {
          await reserveComputeFreeQuotaPg(client, {
            userId: input.userId,
            jobId: id,
            idempotencyKey,
            policy: input.freeQuota,
            now,
          });
        }
        await insertJobEventPg(client, event);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    } else {
      state.sqlite.transaction(() => {
        state.sqlite.prepare(
          `INSERT INTO compute_jobs(id,user_id,model_id,status,priority,request_json,request_bytes,idempotency_key,max_attempts,created_at_ms,updated_at_ms)
           VALUES(?,?,?,'queued',?,?,?,?,?,?,?)`,
        ).run(id, input.userId, input.modelId, priority, requestJson, requestBytes, idempotencyKey, maxAttempts, now, now);
        if (input.freeQuota) {
          reserveComputeFreeQuotaSqlite(state.sqlite, {
            userId: input.userId,
            jobId: id,
            idempotencyKey,
            policy: input.freeQuota,
            now,
          });
        }
        insertJobEventSqlite(event);
      }).immediate();
    }
  } catch (error: any) {
    if (error instanceof ComputeFreeQuotaError) {
      return error.code === "free_quota_exceeded"
        ? { ok: false, error: "quota_exceeded", window: error.window ?? undefined }
        : { ok: false, error: "quota_unavailable" };
    }
    if (idempotencyKey && (error?.code === "23505" || /UNIQUE constraint failed/.test(String(error?.message)))) {
      const existingId = await findJobIdByIdempotency(input.userId, idempotencyKey).catch(() => null);
      if (existingId) {
        const existing = await loadJobRow(existingId);
        if (existing) return { ok: true, job: mapComputeJobRow(existing), idempotent: true };
      }
    }
    return { ok: false, error: "unavailable" };
  }

  const created = await loadJobRow(id);
  return created
    ? { ok: true, job: mapComputeJobRow(created), idempotent: false }
    : { ok: false, error: "unavailable" };
}

/**
 * Requeue or expire jobs whose lease elapsed without a result. This is safe to
 * call on every poll: each row is locked before mutation and the conditional
 * updates prevent two workers from requeueing the same lease twice.
 */
export async function reapExpiredComputeJobs(now = nowMs()): Promise<number> {
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const rows = await client.query(
          "SELECT id,status,attempts,max_attempts FROM compute_jobs WHERE status IN ('leased','running') AND lease_expires_at_ms < $1 FOR UPDATE SKIP LOCKED",
          [now],
        );
        for (const row of rows.rows) {
          const attempts = Number(row.attempts);
          const maxAttempts = Number(row.max_attempts);
          if (attempts < maxAttempts) {
            await client.query(
              `UPDATE compute_jobs SET status='queued',assigned_node_id=NULL,assigned_credential_id=NULL,
                 lease_token_hash=NULL,lease_expires_at_ms=NULL,started_at_ms=NULL,
                 error_code='lease_expired',error_message='worker lease expired; job requeued',
                 updated_at_ms=$1 WHERE id=$2`,
              [now, row.id],
            );
            await insertJobEventPg(client, { jobId: row.id, actorUserId: null, nodeId: null, eventType: "expired", reason: "lease_expired", metadata: { requeued: true, previousStatus: row.status, attempts }, now });
            await insertJobEventPg(client, { jobId: row.id, actorUserId: null, nodeId: null, eventType: "requeued", reason: "lease_expired", metadata: { attempts }, now });
          } else {
            await client.query(
              `UPDATE compute_jobs SET status='expired',completed_at_ms=$1,updated_at_ms=$1,
                 lease_token_hash=NULL,lease_expires_at_ms=NULL,
                 error_code='lease_expired',error_message='worker lease expired; retry budget exhausted'
               WHERE id=$2`,
              [now, row.id],
            );
            await insertJobEventPg(client, { jobId: row.id, actorUserId: null, nodeId: null, eventType: "expired", reason: "lease_expired", metadata: { requeued: false, previousStatus: row.status, attempts }, now });
            await releaseComputeFreeQuotaForJobPg(client, row.id, now);
          }
        }
        await client.query("COMMIT");
        return rows.rowCount ?? 0;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const rows = state.sqlite.prepare(
        "SELECT id,status,attempts,max_attempts FROM compute_jobs WHERE status IN ('leased','running') AND lease_expires_at_ms < ?",
      ).all(now) as any[];
      for (const row of rows) {
        const attempts = Number(row.attempts);
        const maxAttempts = Number(row.max_attempts);
        if (attempts < maxAttempts) {
          state.sqlite.prepare(
            `UPDATE compute_jobs SET status='queued',assigned_node_id=NULL,assigned_credential_id=NULL,
               lease_token_hash=NULL,lease_expires_at_ms=NULL,started_at_ms=NULL,
               error_code='lease_expired',error_message='worker lease expired; job requeued',
               updated_at_ms=? WHERE id=?`,
          ).run(now, row.id);
          insertJobEventSqlite({ jobId: row.id, actorUserId: null, nodeId: null, eventType: "expired", reason: "lease_expired", metadata: { requeued: true, previousStatus: row.status, attempts }, now });
          insertJobEventSqlite({ jobId: row.id, actorUserId: null, nodeId: null, eventType: "requeued", reason: "lease_expired", metadata: { attempts }, now });
        } else {
          state.sqlite.prepare(
            `UPDATE compute_jobs SET status='expired',completed_at_ms=?,updated_at_ms=?,
               lease_token_hash=NULL,lease_expires_at_ms=NULL,
               error_code='lease_expired',error_message='worker lease expired; retry budget exhausted'
             WHERE id=?`,
          ).run(now, now, row.id);
          insertJobEventSqlite({ jobId: row.id, actorUserId: null, nodeId: null, eventType: "expired", reason: "lease_expired", metadata: { requeued: false, previousStatus: row.status, attempts }, now });
          releaseComputeFreeQuotaForJobSqlite(state.sqlite, row.id, now);
        }
      }
      return rows.length;
    }).immediate();
  } catch {
    return 0;
  }
}

export type PollJobResult =
  | { ok: true; job: ReturnType<typeof workerComputeJob>; leaseToken: string; fencingToken: number; leaseExpiresAtMs: number }
  | { ok: true; job: null }
  | { ok: false; error: ComputeJobError };

export async function pollComputeJobForNode(input: { nodeId: string; credentialId: string }): Promise<PollJobResult> {
  await reapExpiredComputeJobs(nowMs()).catch(() => 0);
  if (!computeArtifactsEnabled()) return { ok: true, job: null };
  const now = nowMs();
  const onlineSince = now - computeHeartbeatOnlineWindowMs();
  const ttl = computeLeaseTtlMs();
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const nodeResult = await client.query(
          `SELECT n.last_heartbeat_at_ms, c.runtimes_json, c.vram_total_mb
           FROM compute_nodes n
           LEFT JOIN compute_node_capabilities c ON c.node_id = n.id
           WHERE n.id=$1 AND n.status='approved' FOR UPDATE`,
          [input.nodeId],
        );
        const node = nodeResult.rows[0];
        if (!node || !node.runtimes_json || Number(node.last_heartbeat_at_ms || 0) < onlineSince) {
          await client.query("COMMIT");
          return { ok: true, job: null };
        }
        const active = await client.query(
          "SELECT 1 FROM compute_jobs WHERE assigned_node_id=$1 AND status IN ('leased','running') LIMIT 1",
          [input.nodeId],
        );
        if (active.rowCount) {
          await client.query("COMMIT");
          return { ok: true, job: null };
        }
        const runtimes = parseJson<string[]>(node.runtimes_json, []);
        const vram = Number(node.vram_total_mb || 0);
        const candidates = await client.query(
          `${JOB_SELECT}
           WHERE j.status='queued' AND m.status='approved' AND m.license_verified=1 AND m.runtime IS NOT NULL
             AND a.id IS NOT NULL
           ORDER BY j.priority DESC, j.created_at_ms ASC
           LIMIT 25 FOR UPDATE OF j SKIP LOCKED`,
        );
        for (const row of candidates.rows) {
          if (!row.model_runtime || !runtimes.includes(row.model_runtime)) continue;
          if (Number(row.model_min_vram_mb || 0) > vram) continue;
          const leaseToken = makeLeaseToken();
          const leaseHash = hashComputeLeaseToken(leaseToken);
          const leaseExpiresAtMs = now + ttl;
          const updated = await client.query(
            `UPDATE compute_jobs SET status='leased',assigned_node_id=$1,assigned_credential_id=$2,
               lease_token_hash=$3,lease_expires_at_ms=$4,fencing_token=fencing_token+1,attempts=attempts+1,
               leased_at_ms=$5,started_at_ms=NULL,error_code=NULL,error_message=NULL,updated_at_ms=$5
             WHERE id=$6 AND status='queued' RETURNING *`,
            [input.nodeId, input.credentialId, leaseHash, leaseExpiresAtMs, now, row.id],
          );
          const claimed = updated.rows[0];
          if (!claimed) continue;
          const fencingToken = Number(claimed.fencing_token);
          await insertJobEventPg(client, { jobId: claimed.id, actorUserId: null, nodeId: input.nodeId, eventType: "leased", reason: null, metadata: { fencingToken, leaseExpiresAtMs, attempt: Number(claimed.attempts), modelRuntime: row.model_runtime }, now });
          const full = await client.query(`${JOB_SELECT} WHERE j.id=$1 LIMIT 1`, [claimed.id]);
          await client.query("COMMIT");
          return { ok: true, job: workerComputeJob(full.rows[0]), leaseToken, fencingToken, leaseExpiresAtMs };
        }
        await client.query("COMMIT");
        return { ok: true, job: null };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    const result = state.sqlite.transaction(() => {
      const node = state.sqlite.prepare(
        `SELECT n.last_heartbeat_at_ms, c.runtimes_json, c.vram_total_mb
         FROM compute_nodes n
         LEFT JOIN compute_node_capabilities c ON c.node_id = n.id
         WHERE n.id=? AND n.status='approved'`,
      ).get(input.nodeId) as any;
      if (!node || !node.runtimes_json || Number(node.last_heartbeat_at_ms || 0) < onlineSince) return null;
      const active = state.sqlite.prepare(
        "SELECT 1 FROM compute_jobs WHERE assigned_node_id=? AND status IN ('leased','running') LIMIT 1",
      ).get(input.nodeId);
      if (active) return null;
      const runtimes = parseJson<string[]>(node.runtimes_json, []);
      const vram = Number(node.vram_total_mb || 0);
      const candidates = state.sqlite.prepare(
        `${JOB_SELECT}
         WHERE j.status='queued' AND m.status='approved' AND m.license_verified=1 AND m.runtime IS NOT NULL
           AND a.id IS NOT NULL
         ORDER BY j.priority DESC, j.created_at_ms ASC
         LIMIT 25`,
      ).all() as any[];
      for (const row of candidates) {
        if (!row.model_runtime || !runtimes.includes(row.model_runtime)) continue;
        if (Number(row.model_min_vram_mb || 0) > vram) continue;
        const leaseToken = makeLeaseToken();
        const leaseHash = hashComputeLeaseToken(leaseToken);
        const leaseExpiresAtMs = now + ttl;
        const update = state.sqlite.prepare(
          `UPDATE compute_jobs SET status='leased',assigned_node_id=?,assigned_credential_id=?,
             lease_token_hash=?,lease_expires_at_ms=?,fencing_token=fencing_token+1,attempts=attempts+1,
             leased_at_ms=?,started_at_ms=NULL,error_code=NULL,error_message=NULL,updated_at_ms=?
           WHERE id=? AND status='queued'`,
        ).run(input.nodeId, input.credentialId, leaseHash, leaseExpiresAtMs, now, now, row.id);
        if (update.changes !== 1) continue;
        const claimed = state.sqlite.prepare(`${JOB_SELECT} WHERE j.id=? LIMIT 1`).get(row.id) as any;
        const fencingToken = Number(claimed.fencing_token);
        insertJobEventSqlite({ jobId: row.id, actorUserId: null, nodeId: input.nodeId, eventType: "leased", reason: null, metadata: { fencingToken, leaseExpiresAtMs, attempt: Number(claimed.attempts), modelRuntime: row.model_runtime }, now });
        return { job: workerComputeJob(claimed), leaseToken, fencingToken, leaseExpiresAtMs };
      }
      return null;
    }).immediate();
    if (!result) return { ok: true, job: null };
    return { ok: true, ...result };
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function renewComputeJobLease(input: {
  nodeId: string;
  jobId: string;
  leaseToken: string;
  fencingToken: number;
}): Promise<{ ok: true; status: string; leaseExpiresAtMs: number } | { ok: false; error: ComputeJobError }> {
  const now = nowMs();
  const leaseHash = hashComputeLeaseToken(input.leaseToken);
  const leaseExpiresAtMs = now + computeLeaseTtlMs();
  const leaseInvalid = (row: any): ComputeJobError | null => {
    if (!row) return "not_found";
    if (row.status === "queued") return "not_active";
    if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) return "terminal";
    if (row.lease_token_hash !== leaseHash || Number(row.fencing_token) !== input.fencingToken) return "lease_invalid";
    if (Number(row.lease_expires_at_ms || 0) <= now) return "lease_expired";
    return null;
  };
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_jobs WHERE id=$1 AND assigned_node_id=$2 FOR UPDATE", [input.jobId, input.nodeId]);
        const row = selected.rows[0];
        const invalid = leaseInvalid(row);
        if (invalid) {
          await client.query("COMMIT");
          return { ok: false, error: invalid };
        }
        const wasLeased = row.status === "leased";
        await client.query(
          "UPDATE compute_jobs SET status='running',started_at_ms=COALESCE(started_at_ms,$1),lease_expires_at_ms=$2,updated_at_ms=$1 WHERE id=$3",
          [now, leaseExpiresAtMs, input.jobId],
        );
        if (wasLeased) {
          await insertJobEventPg(client, { jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "running", reason: null, metadata: { fencingToken: input.fencingToken }, now });
        }
        await client.query("COMMIT");
        return { ok: true, status: "running", leaseExpiresAtMs };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const row = state.sqlite.prepare("SELECT * FROM compute_jobs WHERE id=? AND assigned_node_id=?").get(input.jobId, input.nodeId) as any;
      const invalid = leaseInvalid(row);
      if (invalid) throw Object.assign(new Error(invalid), { code: invalid });
      const wasLeased = row.status === "leased";
      state.sqlite.prepare(
        "UPDATE compute_jobs SET status='running',started_at_ms=COALESCE(started_at_ms,?),lease_expires_at_ms=?,updated_at_ms=? WHERE id=?",
      ).run(now, leaseExpiresAtMs, now, input.jobId);
      if (wasLeased) {
        insertJobEventSqlite({ jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "running", reason: null, metadata: { fencingToken: input.fencingToken }, now });
      }
      return { ok: true as const, status: "running", leaseExpiresAtMs };
    }).immediate();
  } catch (error: any) {
    const code = error?.code as ComputeJobError | undefined;
    if (code) return { ok: false, error: code };
    return { ok: false, error: "unavailable" };
  }
}

export async function completeComputeJob(input: {
  nodeId: string;
  jobId: string;
  leaseToken: string;
  fencingToken: number;
  result: Record<string, unknown>;
  metrics?: Record<string, unknown> | null;
}): Promise<{ ok: true; idempotent: boolean; completedAtMs: number } | { ok: false; error: ComputeJobError }> {
  const resultJson = JSON.stringify(input.result);
  const resultBytes = Buffer.byteLength(resultJson, "utf8");
  if (resultBytes <= 0 || resultBytes > COMPUTE_JOB_MAX_RESULT_BYTES) return { ok: false, error: "invalid_request" };
  const metrics = input.metrics ?? null;
  if (metrics && Buffer.byteLength(JSON.stringify(metrics), "utf8") > MAX_METRICS_BYTES) return { ok: false, error: "invalid_request" };
  const now = nowMs();
  const leaseHash = hashComputeLeaseToken(input.leaseToken);

  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_jobs WHERE id=$1 AND assigned_node_id=$2 FOR UPDATE", [input.jobId, input.nodeId]);
        const row = selected.rows[0];
        if (!row) {
          await client.query("COMMIT");
          return { ok: false, error: "not_found" };
        }
        if (row.status === "succeeded" && Number(row.fencing_token) === input.fencingToken) {
          await client.query("COMMIT");
          return { ok: true, idempotent: true, completedAtMs: Number(row.completed_at_ms || now) };
        }
        if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) {
          await client.query("COMMIT");
          return { ok: false, error: "terminal" };
        }
        if (row.status !== "leased" && row.status !== "running") {
          await client.query("COMMIT");
          return { ok: false, error: "not_active" };
        }
        if (row.lease_token_hash !== leaseHash || Number(row.fencing_token) !== input.fencingToken) {
          await client.query("COMMIT");
          return { ok: false, error: "lease_invalid" };
        }
        if (Number(row.lease_expires_at_ms || 0) <= now) {
          await client.query("COMMIT");
          return { ok: false, error: "lease_expired" };
        }
        await client.query(
          `UPDATE compute_jobs SET status='succeeded',result_json=$1::jsonb,result_bytes=$2,
             completed_at_ms=$3,updated_at_ms=$3,lease_token_hash=NULL,lease_expires_at_ms=NULL,
             error_code=NULL,error_message=NULL
           WHERE id=$4`,
          [resultJson, resultBytes, now, input.jobId],
        );
        await insertJobEventPg(client, { jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "succeeded", reason: null, metadata: { fencingToken: input.fencingToken, resultBytes, metrics }, now });
        await settleComputeFreeQuotaForJobPg(client, input.jobId, now);
        await client.query("COMMIT");
        return { ok: true, idempotent: false, completedAtMs: now };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const row = state.sqlite.prepare("SELECT * FROM compute_jobs WHERE id=? AND assigned_node_id=?").get(input.jobId, input.nodeId) as any;
      if (!row) return { ok: false as const, error: "not_found" as ComputeJobError };
      if (row.status === "succeeded" && Number(row.fencing_token) === input.fencingToken) {
        return { ok: true as const, idempotent: true, completedAtMs: Number(row.completed_at_ms || now) };
      }
      if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) return { ok: false as const, error: "terminal" as ComputeJobError };
      if (row.status !== "leased" && row.status !== "running") return { ok: false as const, error: "not_active" as ComputeJobError };
      if (row.lease_token_hash !== leaseHash || Number(row.fencing_token) !== input.fencingToken) return { ok: false as const, error: "lease_invalid" as ComputeJobError };
      if (Number(row.lease_expires_at_ms || 0) <= now) return { ok: false as const, error: "lease_expired" as ComputeJobError };
      state.sqlite.prepare(
        `UPDATE compute_jobs SET status='succeeded',result_json=?,result_bytes=?,
           completed_at_ms=?,updated_at_ms=?,lease_token_hash=NULL,lease_expires_at_ms=NULL,
           error_code=NULL,error_message=NULL
         WHERE id=?`,
      ).run(resultJson, resultBytes, now, now, input.jobId);
      insertJobEventSqlite({ jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "succeeded", reason: null, metadata: { fencingToken: input.fencingToken, resultBytes, metrics }, now });
      settleComputeFreeQuotaForJobSqlite(state.sqlite, input.jobId, now);
      return { ok: true as const, idempotent: false, completedAtMs: now };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function failComputeJob(input: {
  nodeId: string;
  jobId: string;
  leaseToken: string;
  fencingToken: number;
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
}): Promise<{ ok: true; status: string; retryable: boolean } | { ok: false; error: ComputeJobError }> {
  const now = nowMs();
  const leaseHash = hashComputeLeaseToken(input.leaseToken);
  const errorCode = input.errorCode.slice(0, 64);
  const errorMessage = input.errorMessage.slice(0, 500);

  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_jobs WHERE id=$1 AND assigned_node_id=$2 FOR UPDATE", [input.jobId, input.nodeId]);
        const row = selected.rows[0];
        if (!row) {
          await client.query("COMMIT");
          return { ok: false, error: "not_found" };
        }
        if (row.status === "failed" && Number(row.fencing_token) === input.fencingToken) {
          await client.query("COMMIT");
          return { ok: true, status: "failed", retryable: false };
        }
        if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) {
          await client.query("COMMIT");
          return { ok: false, error: "terminal" };
        }
        if (row.status !== "leased" && row.status !== "running") {
          await client.query("COMMIT");
          return { ok: false, error: "not_active" };
        }
        if (row.lease_token_hash !== leaseHash || Number(row.fencing_token) !== input.fencingToken) {
          await client.query("COMMIT");
          return { ok: false, error: "lease_invalid" };
        }
        if (Number(row.lease_expires_at_ms || 0) <= now) {
          await client.query("COMMIT");
          return { ok: false, error: "lease_expired" };
        }
        const retry = input.retryable && Number(row.attempts) < Number(row.max_attempts);
        if (retry) {
          await client.query(
            `UPDATE compute_jobs SET status='queued',assigned_node_id=NULL,assigned_credential_id=NULL,
               lease_token_hash=NULL,lease_expires_at_ms=NULL,started_at_ms=NULL,
               error_code=$1,error_message=$2,updated_at_ms=$3
             WHERE id=$4`,
            [errorCode, errorMessage, now, input.jobId],
          );
          await insertJobEventPg(client, { jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "failed", reason: errorCode, metadata: { fencingToken: input.fencingToken, retryable: true, attempts: Number(row.attempts) }, now });
          await insertJobEventPg(client, { jobId: input.jobId, actorUserId: null, nodeId: null, eventType: "requeued", reason: errorCode, metadata: { attempts: Number(row.attempts) }, now });
          await client.query("COMMIT");
          return { ok: true, status: "queued", retryable: true };
        }
        await client.query(
          `UPDATE compute_jobs SET status='failed',completed_at_ms=$1,updated_at_ms=$1,
             lease_token_hash=NULL,lease_expires_at_ms=NULL,error_code=$2,error_message=$3
           WHERE id=$4`,
          [now, errorCode, errorMessage, input.jobId],
        );
        await insertJobEventPg(client, { jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "failed", reason: errorCode, metadata: { fencingToken: input.fencingToken, retryable: false, attempts: Number(row.attempts) }, now });
        await releaseComputeFreeQuotaForJobPg(client, input.jobId, now);
        await client.query("COMMIT");
        return { ok: true, status: "failed", retryable: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const row = state.sqlite.prepare("SELECT * FROM compute_jobs WHERE id=? AND assigned_node_id=?").get(input.jobId, input.nodeId) as any;
      if (!row) return { ok: false as const, error: "not_found" as ComputeJobError };
      if (row.status === "failed" && Number(row.fencing_token) === input.fencingToken) return { ok: true as const, status: "failed", retryable: false };
      if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) return { ok: false as const, error: "terminal" as ComputeJobError };
      if (row.status !== "leased" && row.status !== "running") return { ok: false as const, error: "not_active" as ComputeJobError };
      if (row.lease_token_hash !== leaseHash || Number(row.fencing_token) !== input.fencingToken) return { ok: false as const, error: "lease_invalid" as ComputeJobError };
      if (Number(row.lease_expires_at_ms || 0) <= now) return { ok: false as const, error: "lease_expired" as ComputeJobError };
      const retry = input.retryable && Number(row.attempts) < Number(row.max_attempts);
      if (retry) {
        state.sqlite.prepare(
          `UPDATE compute_jobs SET status='queued',assigned_node_id=NULL,assigned_credential_id=NULL,
             lease_token_hash=NULL,lease_expires_at_ms=NULL,started_at_ms=NULL,
             error_code=?,error_message=?,updated_at_ms=?
           WHERE id=?`,
        ).run(errorCode, errorMessage, now, input.jobId);
        insertJobEventSqlite({ jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "failed", reason: errorCode, metadata: { fencingToken: input.fencingToken, retryable: true, attempts: Number(row.attempts) }, now });
        insertJobEventSqlite({ jobId: input.jobId, actorUserId: null, nodeId: null, eventType: "requeued", reason: errorCode, metadata: { attempts: Number(row.attempts) }, now });
        return { ok: true as const, status: "queued", retryable: true };
      }
      state.sqlite.prepare(
        `UPDATE compute_jobs SET status='failed',completed_at_ms=?,updated_at_ms=?,
           lease_token_hash=NULL,lease_expires_at_ms=NULL,error_code=?,error_message=?
         WHERE id=?`,
      ).run(now, now, errorCode, errorMessage, input.jobId);
      insertJobEventSqlite({ jobId: input.jobId, actorUserId: null, nodeId: input.nodeId, eventType: "failed", reason: errorCode, metadata: { fencingToken: input.fencingToken, retryable: false, attempts: Number(row.attempts) }, now });
      releaseComputeFreeQuotaForJobSqlite(state.sqlite, input.jobId, now);
      return { ok: true as const, status: "failed", retryable: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function cancelComputeJob(input: {
  jobId: string;
  actorUserId: string;
  reason?: string | null;
}): Promise<{ ok: true; idempotent: boolean } | { ok: false; error: ComputeJobError }> {
  const now = nowMs();
  const reason = (input.reason?.trim() || "cancelled_by_admin").slice(0, 500);
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_jobs WHERE id=$1 FOR UPDATE", [input.jobId]);
        const row = selected.rows[0];
        if (!row) {
          await client.query("COMMIT");
          return { ok: false, error: "not_found" };
        }
        if (row.status === "cancelled") {
          await client.query("COMMIT");
          return { ok: true, idempotent: true };
        }
        if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) {
          await client.query("COMMIT");
          return { ok: false, error: "terminal" };
        }
        await client.query(
          `UPDATE compute_jobs SET status='cancelled',completed_at_ms=$1,updated_at_ms=$1,
             lease_token_hash=NULL,lease_expires_at_ms=NULL,error_code='cancelled',error_message=$2
           WHERE id=$3`,
          [now, reason, input.jobId],
        );
        await insertJobEventPg(client, { jobId: input.jobId, actorUserId: input.actorUserId, nodeId: row.assigned_node_id ?? null, eventType: "cancelled", reason, metadata: { previousStatus: row.status }, now });
        await releaseComputeFreeQuotaForJobPg(client, input.jobId, now);
        await client.query("COMMIT");
        return { ok: true, idempotent: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const row = state.sqlite.prepare("SELECT * FROM compute_jobs WHERE id=?").get(input.jobId) as any;
      if (!row) return { ok: false as const, error: "not_found" as ComputeJobError };
      if (row.status === "cancelled") return { ok: true as const, idempotent: true };
      if (COMPUTE_JOB_TERMINAL_STATUSES.has(String(row.status))) return { ok: false as const, error: "terminal" as ComputeJobError };
      state.sqlite.prepare(
        `UPDATE compute_jobs SET status='cancelled',completed_at_ms=?,updated_at_ms=?,
           lease_token_hash=NULL,lease_expires_at_ms=NULL,error_code='cancelled',error_message=?
         WHERE id=?`,
      ).run(now, now, reason, input.jobId);
      insertJobEventSqlite({ jobId: input.jobId, actorUserId: input.actorUserId, nodeId: row.assigned_node_id ?? null, eventType: "cancelled", reason, metadata: { previousStatus: row.status }, now });
      releaseComputeFreeQuotaForJobSqlite(state.sqlite, input.jobId, now);
      return { ok: true as const, idempotent: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}
