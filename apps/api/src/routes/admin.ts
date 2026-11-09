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
  users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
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
  const parsed = z.object({ userId: z.string().uuid(), amount: z.number().int().min(1).max(1000000), reason: z.string().min(3).max(500) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const now = new Date();
  addLedger(state.db, { userId: parsed.data.userId, type: "adjust_admin", source: "admin", amount: parsed.data.amount, refType: "admin_adjustment", refId: randomUUID(), meta: { reason: parsed.data.reason, actor: c.get("user").id } });
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "credits.adjusted", targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
  return c.json({ ok: true });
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

