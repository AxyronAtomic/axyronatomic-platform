import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { auditLog, conversations, getBalance, gpuJobs, messages, releaseInference, reserveCredits, settleInference } from "@axyron/db";
import { normalizeProviderStatus, type GpuOrchestrator, type JobRequest } from "@axyron/gpu-orchestrator";
import type { AppDb } from "@axyron/db";
import { validateInferenceResultIdentity } from "./inference-result-identity.ts";

export type InferenceDb = AppDb;
export type Ctx = { db: InferenceDb; orchestrator: GpuOrchestrator };

/**
 * Public interface retained for compatibility; direct submission is intentionally
 * not a legitimate path. Chat route is the only authorized execution path and
 * enforces atomic layers, trace propagation, reservation lifecycle and billing.
 */
export async function createAndSubmitInference(_ctx: Ctx, _input: { userId: string; conversationId: string; prompt: string; maxTokens?: number; temperature?: number }) {
  return { ok: false as const, status: 403, body: { ok: false, error: "inference_submit_not_wired", inference: "not_started", reason: "direct_submission_bypasses_atomic_layers" } };
}

export function extractAssistantText(output: unknown): string | null {
  if (output == null) return null;
  if (typeof output === "string") return output;
  const o = output as any;
  const candidates = [o.text, o.output, o.result, o.message, o.content, o?.choices?.[0]?.message?.content, o?.choices?.[0]?.text, o?.data?.text, o?.response];
  for (const c of candidates) if (typeof c === "string" && c.trim()) return c;
  return null;
}

/** Repairs settled-job artifacts idempotently, including after a process crash. */
function ensureSettledArtifacts(ctx: Ctx, job: any, userId: string, text?: string | null) {
  const result = (() => {
    try { return job.resultJson ? JSON.parse(job.resultJson) : null; } catch { return null; }
  })();
  const content = text || extractAssistantText(result);
  const request = (() => {
    try { return JSON.parse(job.requestJson); } catch { return null; }
  })();
  const conversationId = request?.conversationId;
  if (conversationId && content) {
    const conversation = ctx.db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId))).get();
    if (conversation) {
      const existing = ctx.db.select({ id: messages.id }).from(messages).where(eq(messages.gpuJobId, job.id)).get();
      if (!existing) {
        ctx.db.insert(messages).values({
          id: `assistant:${job.id}`, conversationId, role: "assistant", content,
          gpuJobId: job.id, createdAt: new Date(),
        }).onConflictDoNothing().run();
      }
    }
  }
  const existingAudit = ctx.db.select({ id: auditLog.id }).from(auditLog)
    .where(and(eq(auditLog.action, "inference.settled_confirmed_result"), eq(auditLog.targetType, "gpu_job"), eq(auditLog.targetId, job.id))).get();
  if (!existingAudit) {
    ctx.db.insert(auditLog).values({
      id: `audit:settle:${job.id}`, actorUserId: userId,
      action: "inference.settled_confirmed_result", targetType: "gpu_job", targetId: job.id,
      metaJson: JSON.stringify({ consumed: Number(job.consumedCredits ?? 0) }), createdAt: new Date(),
    }).onConflictDoNothing().run();
  }
}

export async function syncInferenceJob(ctx: Ctx, jobId: string, userId: string) {
  const job = ctx.db.select().from(gpuJobs).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId))).get();
  if (!job) return { ok: false as const, status: 404, body: { ok: false, error: "not_found" } };
  if (["succeeded", "failed", "canceled"].includes(job.status)) {
    if (job.status === "succeeded") ensureSettledArtifacts(ctx, job, userId);
    return { ok: true as const, status: 200, body: { ok: true, job, terminal: true } };
  }
  if (!job.providerJobId) return { ok: true as const, status: 200, body: { ok: true, job, terminal: false, sync: "no_provider_job_id" } };
  const adapter = ctx.orchestrator.getAdapter(job.provider as any);
  const normalized = await normalizeProviderStatus(adapter, job.providerJobId);
  ctx.db.update(gpuJobs).set({ lastProviderStatus: normalized.raw || normalized.lifecycle }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), inArray(gpuJobs.status, ["reserved", "queued", "running"]))).run();
  if (normalized.lifecycle === "running") {
    // A delayed provider poll must never move a job back from a terminal state.
    // Only the first transition to running refreshes updatedAt. Repeated provider
    // polls must not keep a stalled job artificially fresh for recovery.
    ctx.db.update(gpuJobs).set({
      status: "running",
      runningAt: new Date(),
      lastProviderStatus: normalized.raw || "running",
      updatedAt: new Date(),
    }).where(and(
      eq(gpuJobs.id, jobId),
      eq(gpuJobs.userId, userId),
      inArray(gpuJobs.status, ["reserved", "queued"]),
    )).run();
  }
  if (normalized.lifecycle === "succeeded") {
    const text = extractAssistantText(normalized.output);
    if (!text) return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), sync: "succeeded_no_extractable_result", lifecycle: normalized.lifecycle } };
    const result = { text, provider: job.provider, providerJobId: job.providerJobId, confirmed: true, modelRef: (normalized.output as any)?.modelRef ?? (normalized.output as any)?.model_ref, modelSha256: (normalized.output as any)?.modelSha256 ?? (normalized.output as any)?.model_sha256 };
    const s = settleInference(ctx.db, userId, jobId, job.reservedCredits, job.reservedCredits, { result, providerStatus: normalized.raw || "succeeded" });
    const settledJob = ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    if (settledJob) ensureSettledArtifacts(ctx, settledJob, userId, text);
    return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), settled: s, terminal: true } };
  }
  if (normalized.lifecycle === "failed" || normalized.lifecycle === "canceled" || normalized.lifecycle === "timed_out") {
    const status = normalized.lifecycle === "canceled" ? "canceled" : "failed";
    const r = releaseInference(ctx.db, userId, jobId, job.reservedCredits, status as any, normalized.error || normalized.lifecycle);
    return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), released: r, terminal: true } };
  }
  return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), terminal: false, lifecycle: normalized.lifecycle } };
}

export function listInferenceJobs(db: InferenceDb, userId: string, limit = 50) {
  return db.select().from(gpuJobs).where(eq(gpuJobs.userId, userId)).orderBy(desc(gpuJobs.createdAt)).limit(Math.min(Math.max(limit, 1), 200)).all();
}

export async function cancelInferenceJob(ctx: Ctx, jobId: string, userId: string) {
  const job = ctx.db.select().from(gpuJobs).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId))).get();
  if (!job) return { ok: false as const, status: 404, body: { ok: false, error: "not_found" } };
  if (["succeeded", "failed", "canceled"].includes(job.status)) return { ok: true as const, status: 200, body: { ok: true, job, deduped: true } };
  // A worker-owned GPU job cannot be safely canceled from the API: the worker may already be generating.
  // Releasing its reservation here would allow paid compute to finish after the user was refunded.
  if (job.provider === "gpu.ai" && job.workerSessionId) {
    return { ok: false as const, status: 409, body: { ok: false, error: "worker_cancellation_not_supported", job } };
  }
  if (job.providerJobId) {
    const adapter = ctx.orchestrator.getAdapter(job.provider as any);
    if (!adapter?.cancel) {
      return { ok: false as const, status: 409, body: { ok: false, error: "provider_cancellation_unconfirmed" } };
    }
    try {
      await adapter.cancel(job.providerJobId);
    } catch {
      return { ok: false as const, status: 409, body: { ok: false, error: "provider_cancellation_unconfirmed" } };
    }
    // A successful cancel() call only confirms that the request was sent.
    // Keep the reservation until a subsequent provider poll confirms a terminal state.
    const synced = await syncInferenceJob(ctx, jobId, userId);
    const syncedBody = synced.body as any;
    const syncedJob = syncedBody.job;
    if (syncedBody.terminal && syncedJob?.status === "canceled") return synced;
    if (syncedBody.terminal) return synced;
    return { ok: false as const, status: 409, body: { ok: false, error: "provider_cancellation_pending", job: syncedJob ?? job } };
  }
  if (job.error === "provider_submission_outcome_unknown" || job.error === "provider_submission_missing_reference") {
    return { ok: false as const, status: 409, body: { ok: false, error: "provider_submission_outcome_unknown" } };
  }
  const r = releaseInference(ctx.db, userId, jobId, job.reservedCredits, "canceled", "user_canceled");
  return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), released: r } };
}


export interface SqliteRecoverySummary {
  scanned: number;
  settled: number;
  released: number;
  pending: number;
  errors: Array<{ jobId: string; error: string }>;
}

/**
 * Recovers stale SQLite inference jobs without guessing provider outcomes.
 * Jobs with ambiguous submission outcomes stay reserved for manual reconciliation.
 */
export async function recoverInferenceJobs(
  ctx: Ctx,
  opts: { olderThanMinutes?: number; limit?: number } = {},
): Promise<SqliteRecoverySummary> {
  const minutes = Math.min(Math.max(Math.trunc(opts.olderThanMinutes ?? 30), 1), 60 * 24 * 7);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 500);
  const cutoff = new Date(Date.now() - minutes * 60_000);
  const rows = ctx.db.select().from(gpuJobs)
    .where(and(inArray(gpuJobs.status, ["reserved", "queued", "running"]), isNull(gpuJobs.workerSessionId), lt(gpuJobs.updatedAt, cutoff)))
    .orderBy(gpuJobs.updatedAt).limit(limit).all();
  const summary: SqliteRecoverySummary = { scanned: rows.length, settled: 0, released: 0, pending: 0, errors: [] };
  for (const row of rows) {
    try {
      if (row.providerJobId) {
        const result = await syncInferenceJob(ctx, row.id, row.userId);
        const body = result.body as { terminal?: boolean; job?: { status?: string } };
        // Classify from persisted state; sync may omit release/settlement details on deduplicated jobs.
        const recoveredStatus = body.job?.status;
        if (body.terminal && recoveredStatus === "succeeded") summary.settled += 1;
        else if (body.terminal && (recoveredStatus === "failed" || recoveredStatus === "canceled")) summary.released += 1;
        else summary.pending += 1;
        continue;
      }
      if (row.error === "provider_submission_outcome_unknown" || row.error === "provider_submission_missing_reference" || row.error === "credit_reservation_outcome_unknown") {
        summary.pending += 1;
        continue;
      }
      releaseInference(ctx.db, row.userId, row.id, row.reservedCredits, "failed", "recovery_no_provider_job");
      const recovered = ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, row.id)).get();
      if (recovered?.status === "failed" || recovered?.status === "canceled") summary.released += 1;
      else if (recovered?.status === "succeeded") summary.settled += 1;
      else summary.pending += 1;
    } catch (error) {
      summary.errors.push({ jobId: row.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return summary;
}
