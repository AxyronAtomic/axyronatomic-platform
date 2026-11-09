import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { conversations } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { makeOrchestrator } from "../lib/gpu.ts";
import { createAndSubmitInference, listInferenceJobs, syncInferenceJob, cancelInferenceJob } from "../lib/inference-jobs.ts";

export const chat = new Hono<Authed>();
chat.use("*", requireAuth);

chat.get("/conversations", (c) => c.json({ ok: true, conversations: state.db.select().from(conversations).where(eq(conversations.userId, c.get("user").id)).orderBy(desc(conversations.createdAt)).all() }));

chat.post("/conversations", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const title = z.object({ title: z.string().min(1).max(120).optional() }).safeParse(body);
  const t = title.success && title.data.title ? title.data.title : "Nueva conversación";
  const { randomUUID } = await import("node:crypto");
  const id = randomUUID(); const now = new Date();
  state.db.insert(conversations).values({ id, userId: c.get("user").id, title: t, createdAt: now }).run();
  return c.json({ ok: true, conversation: { id, title: t } }, 201);
});

chat.post("/conversations/:id/messages", async (c) => {
  const userId = c.get("user").id; const convId = c.req.param("id");
  const conv = state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get();
  if (!conv) return c.json({ ok: false, error: "not_found" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ content: z.string().min(1).max(24000), maxTokens: z.number().int().min(1).max(2048).optional(), temperature: z.number().min(0).max(2).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const r = await createAndSubmitInference({ db: state.db, orchestrator: makeOrchestrator() }, { userId, conversationId: convId, prompt: parsed.data.content, maxTokens: parsed.data.maxTokens, temperature: parsed.data.temperature });
  return c.json(r.body, r.status as any);
});

chat.get("/conversations/:id/messages", async (c) => {
  const userId = c.get("user").id; const convId = c.req.param("id");
  const conv = state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get();
  if (!conv) return c.json({ ok: false, error: "not_found" }, 404);
  const { messages } = await import("@axyron/db");
  return c.json({ ok: true, messages: state.db.select().from(messages).where(eq(messages.conversationId, convId)).all() });
});

chat.get("/jobs", (c) => c.json({ ok: true, jobs: listInferenceJobs(state.db, c.get("user").id, Number(c.req.query("limit") || 50)) }));
chat.get("/jobs/:id", async (c) => { const r = await syncInferenceJob({ db: state.db, orchestrator: makeOrchestrator() }, c.req.param("id"), c.get("user").id); return c.json(r.body, r.status as any); });
chat.post("/jobs/:id/cancel", async (c) => { const r = await cancelInferenceJob({ db: state.db, orchestrator: makeOrchestrator() }, c.req.param("id"), c.get("user").id); return c.json(r.body, r.status as any); });
