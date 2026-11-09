import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { conversations, getBalance, gpuJobs, messages, reserveCredits } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";

export const chat = new Hono<Authed>();
chat.use("*", requireAuth);

chat.get("/conversations", (c) => {
  const userId = c.get("user").id;
  return c.json({ ok: true, conversations: state.db.select().from(conversations).where(eq(conversations.userId, userId)).orderBy(desc(conversations.createdAt)).all() });
});

chat.post("/conversations", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const title = z.object({ title: z.string().min(1).max(120).optional() }).parse(body).title || "Nueva conversación";
  const id = randomUUID(); const now = new Date();
  state.db.insert(conversations).values({ id, userId: c.get("user").id, title, createdAt: now }).run();
  return c.json({ ok: true, conversation: { id, title } }, 201);
});

chat.post("/conversations/:id/messages", async (c) => {
  const userId = c.get("user").id;
  const convId = c.req.param("id");
  const conv = state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get();
  if (!conv) return c.json({ ok: false, error: "not_found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ content: z.string().min(1).max(8000) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const now = new Date();
  const msgId = randomUUID();
  state.db.insert(messages).values({ id: msgId, conversationId: convId, role: "user", content: parsed.data.content, createdAt: now }).run();

  const balance = getBalance(state.db, userId);
  const estimated = 1;
  if (balance < estimated) return c.json({ ok: false, error: "insufficient_credits", balance, inference: "not_started" }, 402);

  const jobId = randomUUID();
  state.db.insert(gpuJobs).values({ id: jobId, userId, status: "reserved", estimatedCostCredits: estimated, reservedCredits: estimated, requestJson: JSON.stringify({ conversationId: convId, messageId: msgId }), createdAt: now, updatedAt: now }).run();
  reserveCredits(state.db, userId, estimated, jobId);
  state.db.update(gpuJobs).set({ status: "failed", error: "inference_not_integrated", updatedAt: new Date() }).where(eq(gpuJobs.id, jobId)).run();
  // release on integration failure
  const { releaseReserved } = await import("@axyron/db");
  releaseReserved(state.db, userId, estimated, jobId);

  const assistantId = randomUUID();
  const content = "La integración privada con AXYRON ATOMIC 2 está pendiente. No se generan respuestas simuladas del modelo. Tus créditos reservados fueron liberados por fallo de integración.";
  state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
  return c.json({ ok: true, messageId: assistantId, jobId, inference: "pending_integration", balance: getBalance(state.db, userId) }, 202);
});

chat.get("/conversations/:id/messages", (c) => {
  const userId = c.get("user").id; const convId = c.req.param("id");
  const conv = state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get();
  if (!conv) return c.json({ ok: false, error: "not_found" }, 404);
  const rows = state.db.select().from(messages).where(eq(messages.conversationId, convId)).all();
  return c.json({ ok: true, messages: rows });
});
