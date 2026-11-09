import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { addLedger, auditLog, gpuJobs, invoices, plans, subscriptions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAdmin, requireAuth, type Authed } from "../middleware/auth.ts";

export const admin = new Hono<Authed>();
admin.use("*", requireAuth, requireAdmin);

admin.get("/summary", (c) => c.json({
  ok: true,
  users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map(u => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
  plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
  subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
  invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
  jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
  audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
}));

admin.post("/plans", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(0).max(10000000), currency: z.string().default("USD"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(true) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = randomUUID(); const now = new Date();
  state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: "month", includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
  return c.json({ ok: true, id }, 201);
});

admin.post("/subscriptions/assign", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
  if (!plan) return c.json({ ok: false, error: "plan_not_found" }, 404);
  const now = new Date();
  const id = randomUUID();
  state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
  if (parsed.data.status === "active" && plan.includedCredits > 0) {
    addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
  }
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
  return c.json({ ok: true, id }, 201);
});

admin.post("/credits/adjust", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ userId: z.string().uuid(), amount: z.number().int().min(1).max(1000000), reason: z.string().min(3).max(500), idempotencyKey: z.string().min(8).max(128).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const now = new Date();
  const refId = parsed.data.idempotencyKey ? `admin-adjust:${parsed.data.idempotencyKey}` : randomUUID();
  const r = addLedger(state.db, { userId: parsed.data.userId, type: "adjust_admin", source: "admin", amount: parsed.data.amount, refType: "admin_adjustment", refId, idempotencyKey: parsed.data.idempotencyKey ? `admin-adjust:${parsed.data.userId}:${parsed.data.idempotencyKey}` : undefined, meta: { reason: parsed.data.reason, actor: c.get("user").id } });
  if (!r.deduped) state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "credits.adjusted", targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
  return c.json({ ok: true, deduped: r.deduped, balance: r.balance });
});

admin.post("/users/:id/status", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = c.req.param("id"); const now = new Date();
  state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "user.status_changed", targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
  return c.json({ ok: true });
});


admin.get("/inference/jobs", (c) => c.json({ ok: true, jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(200).all() }));

admin.post("/inference/jobs/:id/settle", async (c) => {
  const body = await c.req.json().catch(() => null);
  // Admin may only record accounting settlement after a confirmed real result path; arbitrary result payloads are not accepted.
  const parsed = z.object({ consumedCredits: z.number().int().min(0).max(1000000), providerStatus: z.string().max(120).optional(), note: z.string().max(500).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const job = state.db.select().from(gpuJobs).where(eq(gpuJobs.id, c.req.param("id"))).get();
  if (!job) return c.json({ ok: false, error: "not_found" }, 404);
  if (!job.resultJson && !/confirmed|completed|succeeded|success/i.test(parsed.data.providerStatus || job.lastProviderStatus || "")) {
    return c.json({ ok: false, error: "settlement_requires_confirmed_real_result" }, 409);
  }
  try {
    const r = (await import("@axyron/db")).settleInference(state.db, job.userId, job.id, parsed.data.consumedCredits, job.reservedCredits, { providerStatus: parsed.data.providerStatus || job.lastProviderStatus || "admin_confirmed" });
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "inference.job_settled", targetType: "gpu_job", targetId: job.id, metaJson: JSON.stringify({ consumedCredits: parsed.data.consumedCredits, providerStatus: parsed.data.providerStatus || null, deduped: r.deduped, note: parsed.data.note || null }), createdAt: new Date() }).run();
    return c.json({ ok: true, ...r });
  } catch (e) { return c.json({ ok: false, error: String(e instanceof Error ? e.message : e) }, 409); }
});

admin.post("/inference/jobs/:id/fail", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = z.object({ error: z.string().max(500).optional(), status: z.enum(["failed","canceled"]).default("failed") }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const job = state.db.select().from(gpuJobs).where(eq(gpuJobs.id, c.req.param("id"))).get();
  if (!job) return c.json({ ok: false, error: "not_found" }, 404);
  const r = (await import("@axyron/db")).releaseInference(state.db, job.userId, job.id, job.reservedCredits, parsed.data.status, parsed.data.error || parsed.data.status);
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "inference.job_released", targetType: "gpu_job", targetId: job.id, metaJson: JSON.stringify({ status: parsed.data.status, deduped: r.deduped }), createdAt: new Date() }).run();
  return c.json({ ok: true, ...r });
});
