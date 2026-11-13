import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { auditLog, conversations, getBalance, gpuJobs, messages, releaseInference, reserveCredits, settleInference } from "@axyron/db";
import { normalizeProviderStatus, type GpuOrchestrator, type JobRequest } from "@axyron/gpu-orchestrator";
import type { AppDb } from "@axyron/db";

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

export async function syncInferenceJob(ctx: Ctx, jobId: string, userId: string) {
  const job = ctx.db.select().from(gpuJobs).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId))).get();
  if (!job) return { ok: false as const, status: 404, body: { ok: false, error: "not_found" } };
  if (["succeeded", "failed", "canceled"].includes(job.status)) return { ok: true as const, status: 200, body: { ok: true, job, terminal: true } };
  if (!job.providerJobId) return { ok: true as const, status: 200, body: { ok: true, job, terminal: false, sync: "no_provider_job_id" } };
  const adapter = ctx.orchestrator.getAdapter(job.provider as any);
  const normalized = await normalizeProviderStatus(adapter, job.providerJobId);
  ctx.db.update(gpuJobs).set({ lastProviderStatus: normalized.raw || normalized.lifecycle, updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
  if (normalized.lifecycle === "running") ctx.db.update(gpuJobs).set({ status: "running", runningAt: new Date(), lastProviderStatus: normalized.raw || "running", updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
  if (normalized.lifecycle === "succeeded") {
    const text = extractAssistantText(normalized.output);
    if (!text) return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), sync: "succeeded_no_extractable_result", lifecycle: normalized.lifecycle } };
    const result = { text, provider: job.provider, providerJobId: job.providerJobId, confirmed: true };
    const s = settleInference(ctx.db, userId, jobId, job.reservedCredits, job.reservedCredits, { result, providerStatus: normalized.raw || "succeeded" });
    const assistantId = randomUUID();
    const req = (() => { try { return JSON.parse(job.requestJson); } catch { return null; } })();
    const conversationId = req?.conversationId;
    if (conversationId) ctx.db.insert(messages).values({ id: assistantId, conversationId, role: "assistant", content: text, gpuJobId: jobId, createdAt: new Date() }).run();
    ctx.db.insert(auditLog).values({ id: randomUUID(), actorUserId: userId, action: "inference.settled_confirmed_result", targetType: "gpu_job", targetId: jobId, metaJson: JSON.stringify({ deduped: s.deduped, consumed: s.consumed }), createdAt: new Date() }).run();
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
  if (job.providerJobId) {
    const adapter = ctx.orchestrator.getAdapter(job.provider as any);
    try { await adapter?.cancel?.(job.providerJobId); } catch {}
  }
  const r = releaseInference(ctx.db, userId, jobId, job.reservedCredits, "canceled", "user_canceled");
  return { ok: true as const, status: 200, body: { ok: true, job: ctx.db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get(), released: r } };
}
