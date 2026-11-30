import { randomUUID } from "node:crypto";
import { isPg, pg } from "./db.ts";
import { state } from "./state.ts";

export type WorkerConnectionState = "connected" | "stale" | "disconnected" | "revoked" | "prepared" | "unknown";

const DEFAULT_HEARTBEAT_TIMEOUT_MINUTES = 5;

export function heartbeatTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env.AXYRON_INFERENCE_WORKER_HEARTBEAT_TIMEOUT_MINUTES ?? DEFAULT_HEARTBEAT_TIMEOUT_MINUTES);
  const minutes = Number.isFinite(raw) ? Math.min(Math.max(Math.trunc(raw), 1), 120) : DEFAULT_HEARTBEAT_TIMEOUT_MINUTES;
  return minutes * 60_000;
}

/**
 * Connection state is derived from the persisted heartbeat, never from a stale
 * `status` column alone: a worker can be left as `active` after it stops polling.
 */
export function workerConnectionState(worker: any, now = Date.now(), timeoutMs = heartbeatTimeoutMs()): WorkerConnectionState {
  if (!worker) return "unknown";
  const revokedAt = worker.tokenRevokedAt ?? worker.token_revoked_at;
  if (worker.status === "revoked" || revokedAt) return "revoked";
  // Registration writes a timestamp but is not a heartbeat. Only `active`
  // workers can be reported as connected; registered/pending are prepared.
  if (worker.status === "pending" || worker.status === "registered") return "prepared";
  const raw = worker.lastHeartbeatAt ?? worker.last_heartbeat_at;
  if (raw == null) return "unknown";
  const at = new Date(raw).getTime();
  if (!Number.isFinite(at)) return "unknown";
  const age = Math.max(0, now - at);
  if (age <= timeoutMs) return "connected";
  if (age <= timeoutMs * 2) return "stale";
  return "disconnected";
}

function parseJson(value: unknown): any {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function timestamp(value: unknown): number | null {
  if (value == null) return null;
  const parsed = new Date(value as any).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function inferenceModel(job: any): { modelName: string; modelId: string | null } {
  const req = parseJson(job?.requestJson ?? job?.request_json)?.req ?? {};
  const providerModelId = typeof req.providerModelId === "string" ? req.providerModelId.trim() : "";
  const modelRef = typeof req.modelRef === "string" ? req.modelRef.trim() : "";
  return {
    modelName: providerModelId || modelRef || "auto-model",
    modelId: providerModelId || null,
  };
}

/** Real provider cost reported by the worker, when it was actually measured. */
export function resultBilling(job: any) {
  const result = parseJson(job?.resultJson ?? job?.result_json);
  const raw = result?.providerBilling ?? result?.provider_billing;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const num = (value: unknown) => {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const totalCostUsd = num(raw.totalCostUsd ?? raw.total_cost_usd);
  return {
    measured: raw.measured === true,
    source: typeof raw.source === "string" ? raw.source : null,
    providerCostUsd: totalCostUsd,
    generationCostUsd: num(raw.generationCostUsd ?? raw.generation_cost_usd),
    warmupCostUsd: num(raw.warmupCostUsd ?? raw.warmup_cost_usd),
  };
}

export function inferenceTimings(job: any, now = Date.now()) {
  const created = timestamp(job?.createdAt ?? job?.created_at);
  const queued = timestamp(job?.queuedAt ?? job?.queued_at);
  const running = timestamp(job?.runningAt ?? job?.running_at);
  const settled = timestamp(job?.settledAt ?? job?.settled_at);
  const canceled = timestamp(job?.canceledAt ?? job?.canceled_at);
  const updated = timestamp(job?.updatedAt ?? job?.updated_at);
  const terminal = ["succeeded", "failed", "canceled"].includes(String(job?.status));
  const finished = settled ?? canceled ?? (terminal ? updated : null);
  return {
    queueMs: queued != null && running != null ? Math.max(0, running - queued) : null,
    queueWaitMs: queued != null && running == null && !terminal ? Math.max(0, now - queued) : null,
    executionMs: running != null && finished != null ? Math.max(0, finished - running) : null,
    totalMs: created != null && finished != null ? Math.max(0, finished - created) : null,
  };
}

/** Removes prompt/result payloads and adds derived model and timing fields. */
export function publicInferenceJob(job: any, now = Date.now()) {
  const { requestJson: _requestJson, request_json: _requestJsonSnake, resultJson: _resultJson, result_json: _resultJsonSnake, ...rest } = job ?? {};
  return {
    ...rest,
    ...inferenceModel(job),
    ...inferenceTimings(job, now),
  };
}

const USER_JOB_COLUMNS = `id,status,provider,provider_job_id AS "providerJobId",
  estimated_cost_credits AS "estimatedCostCredits",reserved_credits AS "reservedCredits",
  consumed_credits AS "consumedCredits",error,last_provider_status AS "lastProviderStatus",
  worker_session_id AS "workerSessionId",worker_attempts AS "workerAttempts",
  queued_at AS "queuedAt",running_at AS "runningAt",settled_at AS "settledAt",
  canceled_at AS "canceledAt",created_at AS "createdAt",updated_at AS "updatedAt",
  request_json AS "requestJson"`;

/**
 * Appends an inference lifecycle event to the existing audit log. The job row
 * remains authoritative; a failed event write must never fail the request.
 */
export async function recordInferenceEvent(input: {
  action: string;
  jobId: string;
  userId?: string | null;
  meta?: Record<string, unknown>;
}) {
  const now = new Date();
  const id = randomUUID();
  const metaJson = JSON.stringify(input.meta ?? {});
  try {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,$3,'gpu_job',$4,$5::jsonb,$6)`,
        [id, input.userId ?? null, input.action, input.jobId, metaJson, now],
      );
    } else {
      state.sqlite.prepare(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES(?,?,?,'gpu_job',?,?,?)`,
      ).run(id, input.userId ?? null, input.action, input.jobId, metaJson, now.getTime());
    }
  } catch (error) {
    console.error("[inference-events] unable to persist event", {
      action: input.action,
      jobId: input.jobId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function withoutInternalWorkerId(job: any) {
  const { workerSessionId: _workerSessionId, ...rest } = job ?? {};
  return rest;
}

export async function loadUserInferenceJobs(userId: string, limit = 100) {
  const bounded = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const now = Date.now();
  if (isPg()) {
    const result = await pg().query(
      `SELECT ${USER_JOB_COLUMNS} FROM gpu_jobs WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [userId, bounded],
    );
    return result.rows.map((job: any) => withoutInternalWorkerId(publicInferenceJob(job, now)));
  }
  const rows = state.sqlite.prepare(
    `SELECT ${USER_JOB_COLUMNS} FROM gpu_jobs WHERE user_id=? ORDER BY created_at DESC, id DESC LIMIT ?`,
  ).all(userId, bounded);
  return rows.map((job: any) => withoutInternalWorkerId(publicInferenceJob(job, now)));
}

export async function loadUserInferenceJob(userId: string, jobId: string) {
  const now = Date.now();
  if (isPg()) {
    const result = await pg().query(
      `SELECT ${USER_JOB_COLUMNS} FROM gpu_jobs WHERE id=$1 AND user_id=$2 LIMIT 1`,
      [jobId, userId],
    );
    return result.rows[0] ? withoutInternalWorkerId(publicInferenceJob(result.rows[0], now)) : null;
  }
  const row = state.sqlite.prepare(
    `SELECT ${USER_JOB_COLUMNS} FROM gpu_jobs WHERE id=? AND user_id=? LIMIT 1`,
  ).get(jobId, userId);
  return row ? withoutInternalWorkerId(publicInferenceJob(row, now)) : null;
}

const ADMIN_JOB_COLUMNS = `j.id,j.user_id AS "userId",u.email AS "userEmail",j.status,j.provider,
  j.provider_job_id AS "providerJobId",j.estimated_cost_credits AS "estimatedCostCredits",
  j.reserved_credits AS "reservedCredits",j.consumed_credits AS "consumedCredits",
  j.error,j.last_provider_status AS "lastProviderStatus",j.worker_session_id AS "workerSessionId",
  j.worker_attempts AS "workerAttempts",j.queued_at AS "queuedAt",j.running_at AS "runningAt",
  j.settled_at AS "settledAt",j.canceled_at AS "canceledAt",j.created_at AS "createdAt",
  j.updated_at AS "updatedAt",j.request_json AS "requestJson",j.result_json AS "resultJson"`;

const WORKER_COLUMNS = `id,provider,label,status,readiness,hardware_json AS "hardwareJson",
  capabilities_json AS "capabilitiesJson",last_heartbeat_at AS "lastHeartbeatAt",
  last_metrics_json AS "lastMetricsJson",token_expires_at AS "tokenExpiresAt",
  token_rotated_at AS "tokenRotatedAt",token_revoked_at AS "tokenRevokedAt",
  created_at AS "createdAt",updated_at AS "updatedAt"`;

const MODEL_EXPRESSION = isPg()
  ? `COALESCE(NULLIF(j.request_json->'req'->>'providerModelId',''), NULLIF(j.request_json->'req'->>'modelRef',''), 'auto-model')`
  : `COALESCE(NULLIF(json_extract(j.request_json,'$.req.providerModelId'),''), NULLIF(json_extract(j.request_json,'$.req.modelRef'),''), 'auto-model')`;

export type InferenceStatusFilter = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";

const VALID_STATUSES: readonly InferenceStatusFilter[] = ["reserved", "queued", "running", "succeeded", "failed", "canceled"];

export function parseInferenceStatus(value: string | undefined): InferenceStatusFilter | null {
  return VALID_STATUSES.includes(value as InferenceStatusFilter) ? (value as InferenceStatusFilter) : null;
}

export async function buildInferenceOverview(opts: { limit?: number; status?: string } = {}) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
  const status = parseInferenceStatus(opts.status);
  const now = Date.now();
  const timeoutMs = heartbeatTimeoutMs();

  let countRows: any[];
  let jobRows: any[];
  let workerRows: any[];
  let modelRows: any[];

  if (isPg()) {
    const jobsSql = `SELECT ${ADMIN_JOB_COLUMNS} FROM gpu_jobs j LEFT JOIN users u ON u.id=j.user_id
      ${status ? "WHERE j.status=$2" : ""} ORDER BY j.created_at DESC, j.id DESC LIMIT $1`;
    const [counts, jobs, workers, models] = await Promise.all([
      pg().query(`SELECT status, COUNT(*) AS count FROM gpu_jobs GROUP BY status`),
      pg().query(jobsSql, status ? [limit, status] : [limit]),
      pg().query(`SELECT ${WORKER_COLUMNS} FROM worker_sessions ORDER BY created_at DESC`),
      pg().query(`SELECT ${MODEL_EXPRESSION} AS model, COUNT(*) AS jobs,
          COALESCE(SUM(CASE WHEN j.status='succeeded' THEN j.consumed_credits ELSE 0 END),0) AS "consumedCredits",
          COALESCE(SUM(CASE WHEN j.status='succeeded' THEN j.estimated_cost_credits ELSE 0 END),0) AS "estimatedCredits",
          COUNT(*) FILTER (WHERE j.status IN ('failed','canceled')) AS failed
        FROM gpu_jobs j GROUP BY 1 ORDER BY "consumedCredits" DESC, jobs DESC LIMIT 50`),
    ]);
    countRows = counts.rows;
    jobRows = jobs.rows;
    workerRows = workers.rows;
    modelRows = models.rows;
  } else {
    const jobsSql = `SELECT ${ADMIN_JOB_COLUMNS} FROM gpu_jobs j LEFT JOIN users u ON u.id=j.user_id
      ${status ? "WHERE j.status=?" : ""} ORDER BY j.created_at DESC, j.id DESC LIMIT ?`;
    countRows = state.sqlite.prepare(`SELECT status, COUNT(*) AS count FROM gpu_jobs GROUP BY status`).all();
    jobRows = status ? state.sqlite.prepare(jobsSql).all(status, limit) : state.sqlite.prepare(jobsSql).all(limit);
    workerRows = state.sqlite.prepare(`SELECT ${WORKER_COLUMNS} FROM worker_sessions ORDER BY created_at DESC`).all();
    modelRows = state.sqlite.prepare(`SELECT ${MODEL_EXPRESSION} AS model, COUNT(*) AS jobs,
        COALESCE(SUM(CASE WHEN j.status='succeeded' THEN j.consumed_credits ELSE 0 END),0) AS "consumedCredits",
        COALESCE(SUM(CASE WHEN j.status='succeeded' THEN j.estimated_cost_credits ELSE 0 END),0) AS "estimatedCredits",
        SUM(CASE WHEN j.status IN ('failed','canceled') THEN 1 ELSE 0 END) AS failed
      FROM gpu_jobs j GROUP BY 1 ORDER BY "consumedCredits" DESC, jobs DESC LIMIT 50`).all();
  }

  const byStatus: Record<string, number> = {};
  for (const row of countRows) byStatus[String(row.status)] = Number(row.count ?? 0);
  const active = (byStatus.reserved ?? 0) + (byStatus.queued ?? 0) + (byStatus.running ?? 0);
  const completed = byStatus.succeeded ?? 0;
  const failed = (byStatus.failed ?? 0) + (byStatus.canceled ?? 0);

  const workers = workerRows.map((worker: any) => {
    const connection = workerConnectionState(worker, now, timeoutMs);
    const heartbeatAt = timestamp(worker.lastHeartbeatAt);
    return {
      ...worker,
      connection,
      heartbeatAgeMs: heartbeatAt == null ? null : Math.max(0, now - heartbeatAt),
    };
  });
  const workerSummary = {
    total: workers.length,
    connected: workers.filter((w) => w.connection === "connected").length,
    stale: workers.filter((w) => w.connection === "stale").length,
    disconnected: workers.filter((w) => w.connection === "disconnected").length,
    revoked: workers.filter((w) => w.connection === "revoked").length,
    prepared: workers.filter((w) => w.connection === "prepared").length,
    unknown: workers.filter((w) => w.connection === "unknown").length,
  };
  const inferenceState = workerSummary.connected > 0
    ? "worker_connected"
    : workerSummary.stale > 0
      ? "worker_stale"
      : workers.length > 0
        ? "worker_disconnected"
        : "no_worker";

  const jobs = jobRows.map((job: any) => {
    const worker = workers.find((w) => w.id === (job.workerSessionId ?? job.worker_session_id));
    return {
      ...publicInferenceJob(job, now),
      billing: resultBilling(job),
      workerConnection: worker?.connection ?? "unknown",
      workerLastHeartbeatAt: worker?.lastHeartbeatAt ?? null,
    };
  });

  return {
    ok: true,
    generatedAt: new Date(now).toISOString(),
    heartbeatTimeoutMinutes: timeoutMs / 60_000,
    inferenceState,
    summary: {
      total: Object.values(byStatus).reduce((sum, count) => sum + count, 0),
      active,
      completed,
      failed,
      byStatus,
    },
    workers: { summary: workerSummary, items: workers },
    byModel: modelRows.map((row: any) => ({
      model: String(row.model),
      jobs: Number(row.jobs ?? 0),
      consumedCredits: Number(row.consumedCredits ?? 0),
      estimatedCredits: Number(row.estimatedCredits ?? 0),
      failed: Number(row.failed ?? 0),
    })),
    recentErrors: jobs.filter((job) => job.error).slice(0, 50),
    jobs,
  };
}
