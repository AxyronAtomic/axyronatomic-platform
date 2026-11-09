import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { conversations, getBalance, gpuJobs, markInferenceJobQueued, messages, releaseInference, reserveCredits } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { makeOrchestrator } from "../lib/gpu.ts";

export const chat = new Hono<Authed>();
chat.use("*", requireAuth);

chat.get("/conversations", (c) => {
  const userId = c.get("user").id;
  return c.json({ ok: true, conversations: state.db.select().from(conversations).where(eq(conversations.userId, userId)).orderBy(desc(conversations.createdAt)).all() });
});

chat.post("/conversations", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const title = z.object({ title: z.string().min(1).max(120).optional() }).safeParse(body);
  const t = title.success && title.data.title ? title.data.title : "Nueva conversación";
  const id = randomUUID(); const now = new Date();
  state.db.insert(conversations).values({ id, userId: c.get("user").id, title: t, createdAt: now }).run();
  return c.json({ ok: true, conversation: { id, title: t } }, 201);
});

chat.post("/conversations/:id/messages", async (c) => {
  const userId = c.get("user").id;
  const convId = c.req.param("id");
  const conv = state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get();
  if (!conv) return c.json({ ok: false, error: "not_found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ content: z.string().min(1).max(24000), maxTokens: z.number().int().min(1).max(2048).optional(), temperature: z.number().min(0).max(2).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const now = new Date();
  const msgId = randomUUID();
  state.db.insert(messages).values({ id: msgId, conversationId: convId, role: "user", content: parsed.data.content, createdAt: now }).run();

  const orchestrator = makeOrchestrator();
  const req = { userId, modelRef: "Korzadi/AXYRON-ATOMIC-2", prompt: parsed.data.content, maxTokens: parsed.data.maxTokens ?? 512, temperature: parsed.data.temperature ?? 0.2 };
  const v = orchestrator.validate(req);
  if (v) return c.json({ ok: false, error: v, inference: "not_started" }, 400);
  const quote = await orchestrator.select(req);
  const estimated = Math.max(1, quote?.estimatedCredits || 1);
  const balance = getBalance(state.db, userId);
  if (balance < estimated) return c.json({ ok: false, error: "insufficient_credits", balance, inference: "not_started" }, 402);
  if (!quote) {
    const assistantId = randomUUID();
    state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content: "No hay proveedor GPU compatible/configurado para AXYRON ATOMIC 2. No se generan respuestas simuladas.", createdAt: new Date() }).run();
    return c.json({ ok: true, messageId: assistantId, inference: "not_configured", reason: "no_compatible_provider", balance }, 202);
  }

  const jobId = randomUUID();
  state.db.insert(gpuJobs).values({ id: jobId, userId, status: "reserved", provider: quote.provider, estimatedCostCredits: estimated, reservedCredits: estimated, requestJson: JSON.stringify({ conversationId: convId, messageId: msgId, req }), createdAt: now, updatedAt: now, consumedCredits: null, providerJobId: null, resultJson: null, error: null, lastProviderStatus: "reserved", queuedAt: null, runningAt: null, settledAt: null, canceledAt: null }).run();
  try { reserveCredits(state.db, userId, estimated, jobId); } catch {
    state.db.update(gpuJobs).set({ status: "failed", error: "reserve_failed", updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
    return c.json({ ok: false, error: "insufficient_credits", inference: "not_started" }, 402);
  }

  const run = await orchestrator.run(req, estimated);
  if (run.status !== "submitted") {
    releaseInference(state.db, userId, jobId, estimated, "failed", run.reason);
    const assistantId = randomUUID();
    const content = run.reason === "paid_execution_not_authorized"
      ? "Inferencia no ejecutada: proveedor configurado pero ejecución pagada no autorizada (ALLOW_PAID_GPU_EXECUTION=false). Créditos reservados liberados."
      : `Inferencia privada AXYRON ATOMIC 2 no disponible (${run.reason}). No se generan respuestas simuladas. Créditos reservados liberados.`;
    state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
    return c.json({ ok: true, messageId: assistantId, jobId, inference: "blocked_or_pending", reason: run.reason, balance: getBalance(state.db, userId) }, 202);
  }

  markInferenceJobQueued(state.db, jobId, { providerJobId: run.providerJobId, providerStatus: "submitted" });
  state.db.update(gpuJobs).set({ provider: run.provider, updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
  const assistantId = randomUUID();
  const content = `Trabajo enviado a ${run.provider} (job ${run.providerJobId}). Resultado real aún no confirmado; créditos reservados, no liquidados.`;
  state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
  return c.json({ ok: true, messageId: assistantId, jobId, inference: "submitted", billing: "reserved_pending_confirmed_result", provider: run.provider, providerJobId: run.providerJobId, balance: getBalance(state.db, userId) }, 202);
});

chat.get("/conversations/:id/messages", (c) => {
  const userId = c.get("user").id; const convId = c.req.param("id");
  const conv = state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get();
  if (!conv) return c.json({ ok: false, error: "not_found" }, 404);
  return c.json({ ok: true, messages: state.db.select().from(messages).where(eq(messages.conversationId, convId)).all() });
});
