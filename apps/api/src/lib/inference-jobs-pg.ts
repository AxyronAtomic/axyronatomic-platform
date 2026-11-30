import type pg from "pg";
import { ledgerApi } from "@axyron/db";
import { normalizeProviderStatus, type ProviderAdapter } from "@axyron/gpu-orchestrator";
import { extractAssistantText } from "./inference-jobs.ts";
import { validateInferenceResultIdentity } from "./inference-result-identity.ts";

export interface InferenceOrchestrator {
  getAdapter(name?: string): ProviderAdapter | undefined;
}

type JobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";
const TERMINAL: ReadonlySet<JobStatus> = new Set(["succeeded", "failed", "canceled"]);

interface PgJob {
  id: string;
  user_id: string;
  status: JobStatus;
  provider: string | null;
  provider_job_id: string | null;
  reserved_credits: string | number;
  consumed_credits: string | number | null;
  request_json: unknown;
  result_json: unknown;
  last_provider_status: string | null;
  error?: string | null;
}

function isTerminal(status: string): status is "succeeded" | "failed" | "canceled" {
  return TERMINAL.has(status as JobStatus);
}

async function getJob(pool: pg.Pool, jobId: string, userId: string): Promise<PgJob | null> {
  const r = await pool.query<PgJob>(
    `SELECT id,user_id,status,provider,provider_job_id,reserved_credits,consumed_credits,request_json,result_json,last_provider_status,error
       FROM gpu_jobs WHERE id=$1 AND user_id=$2 LIMIT 1`,
    [jobId, userId],
  );
  return r.rows[0] ?? null;
}

function parseRequest(job: PgJob): { conversationId?: string } | null {
  const raw = job.request_json;
  if (raw == null) return null;
  try { return typeof raw === "string" ? JSON.parse(raw) : raw as { conversationId?: string }; } catch { return null; }
}

function resultText(job: PgJob, fallback?: string | null): string | null {
  if (fallback) return fallback;
  const raw = job.result_json;
  if (raw == null) return null;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return extractAssistantText(parsed);
  } catch { return null; }
}

/** Idempotently records the final assistant message and audit row for a settled job. */
async function ensureSettledArtifacts(pool: pg.Pool, job: PgJob, text?: string | null) {
  const conversationId = parseRequest(job)?.conversationId;
  const content = resultText(job, text);
  if (conversationId && content) {
    await pool.query(
      `UPDATE messages
          SET content=$1, role='assistant'
        WHERE gpu_job_id=$2
          AND conversation_id=$3`,
      [content, job.id, conversationId],
    );
    await pool.query(
      `INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at)
       SELECT $1,$2,'assistant',$3,$4,$5
        WHERE EXISTS (SELECT 1 FROM conversations WHERE id=$2 AND user_id=$6)
          AND NOT EXISTS (SELECT 1 FROM messages WHERE gpu_job_id=$4 AND conversation_id=$2)
       ON CONFLICT (id) DO NOTHING`,
      [`assistant:${job.id}`, conversationId, content, job.id, new Date(), job.user_id],
    );
  }
  await pool.query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
     VALUES($1,$2,'inference.settled_confirmed_result','gpu_job',$3,$4::jsonb,$5)
     ON CONFLICT (id) DO NOTHING`,
    [`audit:settle:${job.id}`, job.user_id, job.id, JSON.stringify({ consumed: Number(job.consumed_credits ?? 0) }), new Date()],
  );
}

async function markRunning(pool: pg.Pool, jobId: string, userId: string, providerStatus: string) {
  await pool.query(
    `UPDATE gpu_jobs
        SET status='running', running_at=COALESCE(running_at,now()), last_provider_status=$1, updated_at=now()
      WHERE id=$2 AND user_id=$3 AND status IN ('reserved','queued')`,
    [providerStatus, jobId, userId],
  );
}

export async function syncInferenceJobPg(pool: pg.Pool, orchestrator: InferenceOrchestrator, jobId: string, userId: string) {
  const L = ledgerApi(pool);
  const job = await getJob(pool, jobId, userId);
  if (!job) return { ok: false as const, status: 404, body: { ok: false, error: "not_found" } };
  if (isTerminal(job.status)) {
    if (job.status === "succeeded") await ensureSettledArtifacts(pool, job);
    return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), terminal: true } };
  }
  if (job.provider === "gpu.ai") {
    return { ok: false as const, status: 409, body: { ok: false, error: "worker_cancellation_not_supported", job } };
  }
  if (!job.provider_job_id) {
    return { ok: true as const, status: 200, body: { ok: true, job, terminal: false, sync: "no_provider_job_id" } };
  }

  const adapter = orchestrator.getAdapter(job.provider ?? undefined);
  const normalized = await normalizeProviderStatus(adapter, job.provider_job_id);
  const providerStatus = normalized.raw || normalized.lifecycle;
  await pool.query(
    `UPDATE gpu_jobs SET last_provider_status=$1 WHERE id=$2 AND user_id=$3 AND status IN ('reserved','queued','running')`,
    [providerStatus, jobId, userId],
  );

  if (normalized.lifecycle === "running") {
    await markRunning(pool, jobId, userId, providerStatus);
    return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), terminal: false, lifecycle: "running" } };
  }

  if (normalized.lifecycle === "succeeded") {
    const text = extractAssistantText(normalized.output);
    if (!text) {
      // A provider "success" without a usable result must never settle credits.
      return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), sync: "succeeded_no_extractable_result", lifecycle: normalized.lifecycle } };
    }
    const reserved = Number(job.reserved_credits);
    try {
      const settled = await L.settleInference(userId, jobId, reserved, reserved, {
        result: { text, provider: job.provider, providerJobId: job.provider_job_id, confirmed: true, modelRef: (normalized.output as any)?.modelRef ?? (normalized.output as any)?.model_ref, modelSha256: (normalized.output as any)?.modelSha256 ?? (normalized.output as any)?.model_sha256 },
        providerStatus,
      });
      const after = await getJob(pool, jobId, userId);
      if (after) await ensureSettledArtifacts(pool, after, text);
      return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), settled, terminal: true } };
    } catch (error) {
      const after = await getJob(pool, jobId, userId);
      if (after && isTerminal(after.status)) {
        if (after.status === "succeeded") await ensureSettledArtifacts(pool, after, text);
        return { ok: true as const, status: 200, body: { ok: true, job: after, terminal: true, deduped: true } };
      }
      return { ok: false as const, status: 409, body: { ok: false, error: "job_state_conflict", detail: error instanceof Error ? error.message : String(error) } };
    }
  }

  if (normalized.lifecycle === "failed" || normalized.lifecycle === "canceled" || normalized.lifecycle === "timed_out") {
    const status = normalized.lifecycle === "canceled" ? "canceled" : "failed";
    try {
      const released = await L.releaseInference(userId, jobId, Number(job.reserved_credits), status, normalized.error || normalized.lifecycle);
      return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), released, terminal: true } };
    } catch (error) {
      const after = await getJob(pool, jobId, userId);
      if (after && isTerminal(after.status)) {
        if (after.status === "succeeded") await ensureSettledArtifacts(pool, after);
        return { ok: true as const, status: 200, body: { ok: true, job: after, terminal: true, deduped: true } };
      }
      return { ok: false as const, status: 409, body: { ok: false, error: "job_state_conflict", detail: error instanceof Error ? error.message : String(error) } };
    }
  }

  return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), terminal: false, lifecycle: normalized.lifecycle } };
}

export async function cancelInferenceJobPg(pool: pg.Pool, orchestrator: InferenceOrchestrator, jobId: string, userId: string) {
  const L = ledgerApi(pool);
  const job = await getJob(pool, jobId, userId);
  if (!job) return { ok: false as const, status: 404, body: { ok: false, error: "not_found" } };
  if (isTerminal(job.status)) {
    if (job.status === "succeeded") await ensureSettledArtifacts(pool, job);
    return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), deduped: true } };
  }
  // A worker-owned GPU job cannot be safely canceled from the API: the worker may already be generating.
  // Keep the reservation until a worker-side cancellation protocol can stop and acknowledge the run.
  if (job.provider === "gpu.ai" && (job as any).worker_session_id) {
    return { ok: false as const, status: 409, body: { ok: false, error: "worker_cancellation_not_supported", job } };
  }
  if (job.provider_job_id) {
    const adapter = orchestrator.getAdapter(job.provider ?? undefined);
    if (!adapter?.cancel) {
      return { ok: false as const, status: 409, body: { ok: false, error: "provider_cancellation_unconfirmed" } };
    }
    try {
      await adapter.cancel(job.provider_job_id);
    } catch {
      return { ok: false as const, status: 409, body: { ok: false, error: "provider_cancellation_unconfirmed" } };
    }
    // A successful cancel() call only confirms that the request was sent.
    // Keep the reservation until a subsequent provider poll confirms a terminal state.
    const synced = await syncInferenceJobPg(pool, orchestrator, jobId, userId);
    const syncedBody = synced.body as any;
    const syncedJob = syncedBody.job;
    if (syncedBody.terminal) return synced;
    return { ok: false as const, status: 409, body: { ok: false, error: "provider_cancellation_pending", job: syncedJob ?? job } };
  }
  if (job.error === "provider_submission_outcome_unknown" || job.error === "provider_submission_missing_reference") {
    return { ok: false as const, status: 409, body: { ok: false, error: "provider_submission_outcome_unknown" } };
  }
  try {
    const released = await L.releaseInference(userId, jobId, Number(job.reserved_credits), "canceled", "user_canceled");
    return { ok: true as const, status: 200, body: { ok: true, job: await getJob(pool, jobId, userId), released } };
  } catch (error) {
    const after = await getJob(pool, jobId, userId);
    if (after && isTerminal(after.status)) {
      if (after.status === "succeeded") await ensureSettledArtifacts(pool, after);
      return { ok: true as const, status: 200, body: { ok: true, job: after, terminal: true, deduped: true } };
    }
    return { ok: false as const, status: 409, body: { ok: false, error: "job_state_conflict", detail: error instanceof Error ? error.message : String(error) } };
  }
}

export interface RecoverySummary {
  scanned: number;
  settled: number;
  released: number;
  pending: number;
  errors: Array<{ jobId: string; error: string }>;
}

/**
 * Recovers incomplete inference jobs:
 * - jobs with a provider id are synced (settle only on confirmed result);
 * - stale jobs without a provider id have their reservation released as failed.
 */
export async function recoverInferenceJobsPg(
  pool: pg.Pool,
  orchestrator: InferenceOrchestrator,
  opts: { olderThanMinutes?: number; limit?: number } = {},
): Promise<RecoverySummary> {
  const minutes = Math.min(Math.max(Math.trunc(opts.olderThanMinutes ?? 30), 1), 60 * 24 * 7);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 500);
  const cutoff = new Date(Date.now() - minutes * 60_000);
  const rows = await pool.query<{ id: string; user_id: string; provider_job_id: string | null; error: string | null }>(
    `SELECT id,user_id,provider_job_id,error FROM gpu_jobs
      WHERE status IN ('reserved','queued','running') AND worker_session_id IS NULL AND updated_at < $1
      ORDER BY updated_at ASC LIMIT $2`,
    [cutoff, limit],
  );
  const L = ledgerApi(pool);
  const summary: RecoverySummary = { scanned: rows.rows.length, settled: 0, released: 0, pending: 0, errors: [] };
  for (const row of rows.rows) {
    try {
      if (row.provider_job_id) {
        const result = await syncInferenceJobPg(pool, orchestrator, row.id, row.user_id);
        const body = result.body as { terminal?: boolean; job?: { status?: string } };
        // Classify from persisted state; sync may omit release/settlement details on deduplicated jobs.
        const recoveredStatus = body.job?.status;
        if (body.terminal && recoveredStatus === "succeeded") summary.settled += 1;
        else if (body.terminal && (recoveredStatus === "failed" || recoveredStatus === "canceled")) summary.released += 1;
        else summary.pending += 1;
      } else if (row.error === "provider_submission_outcome_unknown" || row.error === "provider_submission_missing_reference" || row.error === "credit_reservation_outcome_unknown") {
        // A provider may have accepted a request before the API lost its response.
        // Without a provider ID there is no safe basis for releasing its reservation.
        summary.pending += 1;
      } else {
        const job = await getJob(pool, row.id, row.user_id);
        if (!job) continue;
        await L.releaseInference(row.user_id, row.id, Number(job.reserved_credits), "failed", "recovery_no_provider_job");
        const recovered = await getJob(pool, row.id, row.user_id);
        if (recovered?.status === "failed" || recovered?.status === "canceled") summary.released += 1;
        else if (recovered?.status === "succeeded") summary.settled += 1;
        else summary.pending += 1;
      }
    } catch (error) {
      summary.errors.push({ jobId: row.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return summary;
}
