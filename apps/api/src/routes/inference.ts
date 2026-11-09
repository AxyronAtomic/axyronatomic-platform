import { Hono } from "hono";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { state } from "../lib/state.ts";
import { makeOrchestrator } from "../lib/gpu.ts";
import { listInferenceJobs, syncInferenceJob, cancelInferenceJob } from "../lib/inference-jobs.ts";

export const inference = new Hono<Authed>();
inference.use("*", requireAuth);
inference.get("/jobs", (c) => c.json({ ok: true, jobs: listInferenceJobs(state.db, c.get("user").id, Number(c.req.query("limit") || 50)) }));
inference.get("/jobs/:id", async (c) => { const r = await syncInferenceJob({ db: state.db, orchestrator: makeOrchestrator() }, c.req.param("id"), c.get("user").id); return c.json(r.body, r.status as any); });
inference.post("/jobs/:id/cancel", async (c) => { const r = await cancelInferenceJob({ db: state.db, orchestrator: makeOrchestrator() }, c.req.param("id"), c.get("user").id); return c.json(r.body, r.status as any); });
