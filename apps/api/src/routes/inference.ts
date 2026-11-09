import { Hono } from "hono";
import { eq, and, desc } from "drizzle-orm";
import { gpuJobs } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { isPg, pg } from "../lib/db.ts";

export const inference = new Hono<Authed>();
inference.use("*", requireAuth);

inference.get("/jobs", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const r = await pg().query(`SELECT id,status,provider,provider_job_id,estimated_cost_credits,reserved_credits,consumed_credits,error,created_at,updated_at FROM gpu_jobs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`, [userId]);
    return c.json({ ok: true, jobs: r.rows });
  }
  return c.json({ ok: true, jobs: state.db.select().from(gpuJobs).where(eq(gpuJobs.userId, userId)).orderBy(desc(gpuJobs.createdAt)).limit(100).all() });
});

inference.get("/jobs/:id", async (c) => {
  const userId = c.get("user").id; const id = c.req.param("id");
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM gpu_jobs WHERE id=$1 AND user_id=$2 LIMIT 1`, [id, userId]);
    if (!r.rowCount) return c.json({ ok: false, error: "not_found" }, 404);
    return c.json({ ok: true, job: r.rows[0], settlement: r.rows[0].status === "succeeded" ? "settled" : "not_settled_or_pending" });
  }
  const job = state.db.select().from(gpuJobs).where(and(eq(gpuJobs.id, id), eq(gpuJobs.userId, userId))).get();
  if (!job) return c.json({ ok: false, error: "not_found" }, 404);
  return c.json({ ok: true, job, settlement: job.status === "succeeded" ? "settled" : "not_settled_or_pending" });
});
