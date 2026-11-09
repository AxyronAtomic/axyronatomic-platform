import { Hono } from "hono";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { addLedger, auditLog, gpuJobs, invoices, plans, subscriptions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAdmin, requireAuth, type Authed } from "../middleware/auth.ts";

export const admin = new Hono<Authed>();
admin.use("*", requireAuth, requireAdmin);

admin.get("/summary", (c) => c.json({
  ok: true,
  users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map(u => ({ id: u.id, email: u.email, role: u.role, status: u.status, createdAt: u.createdAt })),
  invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
  jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
  audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
}));

admin.post("/plans", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ name: z.string().min(2), priceCents: z.number().int().min(0), currency: z.string().default("USD"), includedCredits: z.number().int().min(0).default(0) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = randomUUID(); const now = new Date();
  state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: "month", includedCredits: parsed.data.includedCredits, active: true, createdAt: now }).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
  return c.json({ ok: true, id }, 201);
});

admin.post("/credits/adjust", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ userId: z.string().uuid(), amount: z.number().int().min(1), reason: z.string().min(3) }).safeParse(body);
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
