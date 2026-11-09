import { Hono } from "hono";
import { desc } from "drizzle-orm";
import { auditLog, gpuJobs, invoices, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAdmin, requireAuth, type Authed } from "../middleware/auth.ts";

export const admin = new Hono<Authed>();
admin.use("*", requireAuth, requireAdmin);

admin.get("/summary", (c) => c.json({
  ok: true,
  users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map(u => ({ id: u.id, email: u.email, role: u.role, status: u.status })),
  invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
  jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
  audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
}));
