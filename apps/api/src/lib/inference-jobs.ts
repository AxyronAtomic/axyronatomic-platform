import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { auditLog, conversations, getBalance, gpuJobs, messages, releaseInference, reserveCredits, settleInference } from "@axyron/db";
import { normalizeProviderStatus, type GpuOrchestrator, type JobRequest } from "@axyron/gpu-orchestrator";
import type { AppDb } from "@axyron/db";

export type InferenceDb = AppDb;
export type Ctx = { db: InferenceDb; orchestrator: GpuOrchestrator };

/**
 * Not wired to any HTTP route and not a legitimate consumer path.
 * Direct submission bypasses chat atomic-layer controls (ACCESS/GUARDRAILS/RAG/ROUTER/CACHE/OBSERVABILITY),
 * trace propagation, and chat-specific conversation/message handling. Kept inaccessible fail-closed.
 */
export async function createAndSubmitInference(_ctx: Ctx, _input: { userId: string; conversationId: string; prompt: string; maxTokens?: number; temperature?: number }) {
  return { ok: false as const, status: 403, body: { ok: false, error: "inference_submit_not_wired", inference: "not_started", reason: "direct_submission_bypasses_atomic_layers" } };
}

/** @internal preserved implementation reference; never call directly. Chat route enforces all controls. */
async function _createAndSubmitInference_unreachable(ctx: Ctx, input: { userId: string; conversationId: string; prompt: string; maxTokens?: number; temperature?: number }) {
  const req: JobRequest = { userId: input.userId, modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF || "", modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256 || "", prompt: input.prompt, maxTokens: input.maxTokens ?? 512, temperature: input.temperature ?? 0.2 };
  const v = ctx.orchestrator.validate(req);
  if (v) return { ok: false as const, status: 400, body: { ok: false, error: v, inference: "not_started" } };
  const quote = await ctx.orchestrator.select(req);
  const estimated = Math.max(1, quote?.estimatedCredits || 1);
  const balance = getBalance(ctx.db, input.userId);
  if (balance < estimated) return { ok: false as const, status: 402, body: { ok: false, error: "insufficient_credits", balance, inference: "not_started" } };
  if (!quote) return { ok: true as const, status: 202, body: { ok: true, inference: "not_configured", reason: "no_compatible_provider", balance } };

  const now = new Date(); const jobId = randomUUID(); const msgId = randomUUID();
  ctx.db.insert(messages).values({ id: msgId, conversationId: input.conversationId, role: "user", content: input.prompt, createdAt: now }).run();
  ctx.db.insert(gpuJobs).values({ id: jobId, userId: input.userId, status: "reserved", provider: quote.provider, estimatedCostCredits: estimated, reservedCredits: estimated, requestJson: JSON.stringify({ conversationId: input.conversationId, messageId: msgId, req }), createdAt: now, updatedAt: now, consumedCredits: null, providerJobId: null, resultJson: null, error: null, lastProviderStatus: "reserved", queuedAt: null, runningAt: null, settledAt: null, canceledAt: null }).run();
  try { reserveCredits(ctx.db, input.userId, estimated, jobId); } catch {
    ctx.db.update(gpuJobs).set({ status: "failed", error: "reserve_failed", updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
    return { ok: false as const, status: 402, body: { ok: false, error: "insufficient_credits", inference: "not_started" } };
  }
  let run: Awaited<ReturnType<typeof ctx.orchestrator.run>>;
  try {
    run = await ctx.orchestrator.run(req, estimated);
  } catch {
    // A thrown provider/network error must not strand reserved user credits.
    releaseInference(ctx.db, input.userId, jobId, estimated, "failed", "provider_submission_failed");
    ctx.db.update(gpuJobs).set({ status: "failed", error: "provider_submission_failed", updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
    const assistantId = randomUUID();
    const content = "No se pudo enviar la inferencia al proveedor GPU. La reserva de créditos fue liberada; puedes intentarlo más tarde.";
    ctx.db.insert(messages).values({ id: assistantId, conversationId: input.conversationId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
    return { ok: false as const, status: 502, body: { ok: false, error: "provider_submission_failed", inference: "not_started", jobId, messageId: assistantId, balance: getBalance(ctx.db, input.userId) } };
  }
  if (run.status !== "submitted") {
    releaseInference(ctx.db, input.userId, jobId, estimated, "failed", run.reason);
    const assistantId = randomUUID();
    const content = run.reason === "paid_execution_not_authorized"
      ? "Inferencia no ejecutada: proveedor configurado pero ejecución pagada no autorizada (ALLOW_PAID_GPU_EXECUTION=false). Créditos reservados liberados."
      : `Inferencia privada AXYRON ATOMIC 2 no disponible (${run.reason}). No se generan respuestas simuladas. Créditos reservados liberados.`;
    ctx.db.insert(messages).values({ id: assistantId, conversationId: input.conversationId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
    return { ok: true as const, status: 202, body: { ok: true, messageId: assistantId, jobId, inference: "blocked_or_pending", reason: run.reason, balance: getBalance(ctx.db, input.userId) } };
  }
  ctx.db.update(gpuJobs).set({ status: "queued", providerJobId: run.providerJobId, lastProviderStatus: "submitted", queuedAt: new Date(), updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
  ctx.db.update(gpuJobs).set({ provider: run.provider, updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
  const assistantId = randomUUID();
  ctx.db.insert(messages).values({ id: assistantId, conversationId: input.conversationId, role: "assistant", content: `Trabajo enviado a ${run.provider} (job ${run.providerJobId}). Resultado real aún no confirmado; créditos reservados, no liquidados.`, gpuJobId: jobId, createdAt: new Date() }).run();
  return { ok: true as const, status: 202, body: { ok: true, messageId: assistantId, jobId, inference: "submitted", billing: "reserved_pending_confirmed_result", provider: run.provider, providerJobId: run.providerJobId, balance: getBalance(ctx.db, input.userId) } };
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
