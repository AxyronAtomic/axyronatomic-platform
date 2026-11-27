import { Hono } from "hono";
import { eq, and, desc } from "drizzle-orm";
import { gpuJobs } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { rateLimit } from "../middleware/rate-limit.ts";
import { isPg, pg } from "../lib/db.ts";
import { gpuOrchestrator } from "../lib/gpu.ts";
import { syncInferenceJob, cancelInferenceJob } from "../lib/inference-jobs.ts";
import { syncInferenceJobPg, cancelInferenceJobPg } from "../lib/inference-jobs-pg.ts";

export const inference = new Hono<Authed>();
inference.use("*", requireAuth);
// sync/cancel can reach the paid GPU provider: bound how often one client can trigger them.
const providerCallLimit = rateLimit({ bucket: "inference-provider-call", limit: process.env.APP_ENV === "test" ? 1000 : 30, windowMs: 60_000 });
inference.use("/jobs/:id/sync", providerCallLimit);
inference.use("/jobs/:id/cancel", providerCallLimit);

// Rows are returned as a whole, so internal worker/lease/credential columns must never
// reach the job owner (a claim token would let anyone holding it forge worker reports).
const INTERNAL_KEY = /(claim|access|refresh|auth|bearer|worker|session)_?token|token_?hash|secret|credential|api_?key|password|fencing|lease|idempotency|worker_?(session_?)?id|endpoint/i;
function publicJob<T extends Record<string, unknown>>(row: T): Partial<T> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !INTERNAL_KEY.test(key))) as Partial<T>;
}

inference.get("/jobs", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const r = await pg().query(`SELECT id,status,provider,provider_job_id,estimated_cost_credits,reserved_credits,consumed_credits,error,created_at,updated_at FROM gpu_jobs WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 100`, [userId]);
    return c.json({ ok: true, jobs: r.rows });
  }
  const jobs = state.db.select({
    id: gpuJobs.id, status: gpuJobs.status, provider: gpuJobs.provider,
    providerJobId: gpuJobs.providerJobId, estimatedCostCredits: gpuJobs.estimatedCostCredits,
    reservedCredits: gpuJobs.reservedCredits, consumedCredits: gpuJobs.consumedCredits,
    error: gpuJobs.error, createdAt: gpuJobs.createdAt, updatedAt: gpuJobs.updatedAt,
  }).from(gpuJobs).where(eq(gpuJobs.userId, userId))
    .orderBy(desc(gpuJobs.createdAt), desc(gpuJobs.id)).limit(100).all();
  return c.json({ ok: true, jobs });
});

function parseJobId(c: any) {
  const id = c.req.param("id");
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return null;
  return id;
}

inference.get("/jobs/:id", async (c) => {
  const userId = c.get("user").id; const id = parseJobId(c);
  if (!id) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM gpu_jobs WHERE id=$1 AND user_id=$2 LIMIT 1`, [id, userId]);
    if (!r.rowCount) return c.json({ ok: false, error: "not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    const j = r.rows[0];
    return c.json({ ok: true, job: publicJob(j), settlement: j.status === "succeeded" && j.settled_at ? "settled_confirmed_result" : j.status === "succeeded" ? "succeeded_unverified_settlement_flag" : "not_settled_or_pending" });
  }
  const job = state.db.select().from(gpuJobs).where(and(eq(gpuJobs.id, id), eq(gpuJobs.userId, userId))).get();
  if (!job) return c.json({ ok: false, error: "not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  return c.json({ ok: true, job: publicJob(job as Record<string, unknown>), settlement: job.status === "succeeded" && job.settledAt ? "settled_confirmed_result" : "not_settled_or_pending" });
});

inference.post("/jobs/:id/sync", async (c) => {
  const userId = c.get("user").id; const id = parseJobId(c);
  if (!id) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (isPg()) {
    const r = await syncInferenceJobPg(pg(), gpuOrchestrator, id, userId);
    return c.json(r.body, r.status as any);
  }
  const r = await syncInferenceJob({ db: state.db as any, orchestrator: gpuOrchestrator }, id, userId);
  return c.json(r.body, r.status as any);
});

inference.post("/jobs/:id/cancel", async (c) => {
  const userId = c.get("user").id; const id = parseJobId(c);
  if (!id) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (isPg()) {
    const r = await cancelInferenceJobPg(pg(), gpuOrchestrator, id, userId);
    return c.json(r.body, r.status as any);
  }
  const r = await cancelInferenceJob({ db: state.db as any, orchestrator: gpuOrchestrator }, id, userId);
  return c.json(r.body, r.status as any);
});
