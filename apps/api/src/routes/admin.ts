import { Hono } from "hono";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { auditLog, gpuJobs, invoices, plans, subscriptions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAdmin, requireAuth, requirePermission, type Authed } from "../middleware/auth.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";
import { gpuOrchestrator } from "../lib/gpu.ts";
import { recoverInferenceJobsPg } from "../lib/inference-jobs-pg.ts";

export const admin = new Hono<Authed>();
admin.use("*", requireAuth, requireAdmin);

async function list(table: string, order = "created_at DESC", limit = 100) {
  return (await pg().query(`SELECT * FROM ${table} ORDER BY ${order} LIMIT $1`, [limit])).rows;
}

admin.get("/summary", async (c) => {
  if (isPg()) return c.json({
    ok: true,
    users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
    plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
  });
  return c.json({
    ok: true,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  if (!isPg()) return c.json({ ok: false, error: "pg_recovery_requires_postgres" }, 501);
  const body = await c.req.json().catch(() => ({}));
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(body ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const summary = await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data);
  await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
    [randomUUID(), c.get("user").id, JSON.stringify(parsed.data), new Date()],
  );
  return c.json({ ok: true, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(0).max(10000000), currency: z.string().default("USD"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(true) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,'month',$5,$6,$7)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else { state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: "month", includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run(); state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run(); }
  return c.json({ ok: true, id }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found" }, 404);
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found" }, 404);
    state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
    if (parsed.data.status === "active" && plan.includedCredits > 0) await ledger().addLedger({ userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` } as any);
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
  }
  return c.json({ ok: true, id }, 201);
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ userId: z.string().uuid(), amount: z.number().int().min(1).max(1000000), reason: z.string().min(3).max(500) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const now = new Date();
  await ledger().addLedger({ userId: parsed.data.userId, type: "adjust_admin", source: "admin", amount: parsed.data.amount, refType: "admin_adjustment", refId: randomUUID(), meta: { reason: parsed.data.reason, actor: c.get("user").id } } as any);
  if (isPg()) await pg().query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, parsed.data.userId, JSON.stringify(parsed.data), now]);
  else state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "credits.adjusted", targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
  return c.json({ ok: true });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else { state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run(); state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "user.status_changed", targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run(); }
  return c.json({ ok: true });
});
