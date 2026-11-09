import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { workerSessions } from "@axyron/db";
import { getDb } from "../lib/state.ts";
import { verifyWorkerToken, parseEnvelope, validateEnvelopeFreshness, assertAllowedWorkerAction, consumeProtocolNonce, heartbeatWorker, pollAuthorizedJob, recordCheckpoint, updateJobStatus, authorizeWorkerJobAction } from "@axyron/gpu-bridge";

export const gpuBridgeWorker = new Hono();

async function requireWorker(c: any) {
  const auth = c.req.header("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const sessionId = c.req.header("x-worker-session-id") || "";
  if (!token || !sessionId) return { ok: false as const, error: "worker_unauthorized" };
  const db = getDb(); const row = db.select().from(workerSessions).where(eq(workerSessions.id, sessionId)).get();
  if (!row || row.status === "revoked" || !row.tokenHash || row.tokenRevokedAt) return { ok: false as const, error: "worker_unauthorized" };
  if (row.tokenExpiresAt && row.tokenExpiresAt < new Date()) return { ok: false as const, error: "worker_token_expired" };
  if (!verifyWorkerToken(token, row.tokenHash)) return { ok: false as const, error: "worker_unauthorized" };
  return { ok: true as const, worker: row };
}

gpuBridgeWorker.post("/poll", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, 401);
  const job = pollAuthorizedJob(getDb(), r.worker.id);
  return c.json({ ok: true, worker: { id: r.worker.id, readiness: r.worker.readiness, status: r.worker.status }, authorizedJob: job, protocol: "axyron.gpu-bridge.v1", realSessionValidated: false });
});

gpuBridgeWorker.post("/heartbeat", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, 401);
  const body = await c.req.json().catch(() => ({}));
  heartbeatWorker(getDb(), r.worker.id, body.metrics || body.hardware || {});
  return c.json({ ok: true });
});

const reportPayload = z.object({
  protocol: z.literal("axyron.gpu-bridge.v1"), type: z.string(), requestId: z.string().min(8).max(128), nonce: z.string().min(8).max(128), ts: z.string(), workerSessionId: z.string(), jobId: z.string().optional(), payload: z.unknown(),
});

gpuBridgeWorker.post("/report", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, 401);
  const raw = await c.req.json().catch(() => null);
  const parsedEnv = reportPayload.safeParse(raw);
  if (!parsedEnv.success) return c.json({ ok: false, error: "invalid_envelope" }, 400);
  try {
    const env = parseEnvelope(parsedEnv.data); validateEnvelopeFreshness(env); assertAllowedWorkerAction(env);
    if (env.workerSessionId !== r.worker.id) return c.json({ ok: false, error: "worker_mismatch" }, 403);
    if (!consumeProtocolNonce(getDb(), r.worker.id, env.nonce, env.requestId)) return c.json({ ok: false, error: "replay_detected" }, 409);
    const action = env.type === "job.accept" ? "report" : env.type.replace("job.", "");
    if (env.jobId) authorizeWorkerJobAction(getDb(), r.worker.id, env.jobId, action);
    if (env.type === "job.checkpoint" && env.jobId) {
      const p = z.object({ step: z.number().int().nonnegative().optional(), uri: z.string().max(2048).optional(), sha256: z.string().max(128).optional(), bytes: z.number().int().nonnegative().max(1024*1024*1024*64).optional(), verified: z.boolean().default(false), transferred: z.boolean().default(false), meta: z.unknown().optional() }).parse(env.payload);
      recordCheckpoint(getDb(), { jobId: env.jobId, workerSessionId: r.worker.id, ...p });
    } else if (["job.report","job.complete","job.fail","job.accept","job.cancel"].includes(env.type) && env.jobId) {
      const status = env.type === "job.complete" ? "completed" : env.type === "job.fail" ? "failed" : env.type === "job.accept" ? "running" : env.type === "job.cancel" ? "canceled" : "running";
      updateJobStatus(getDb(), env.jobId, status, { metrics: env.payload, error: (env.payload as any)?.error }, { workerSessionId: r.worker.id, action });
    }
    return c.json({ ok: true, accepted: true, requestId: env.requestId });
  } catch (e) { return c.json({ ok: false, error: String(e instanceof Error ? e.message : e) }, 403); }
});
