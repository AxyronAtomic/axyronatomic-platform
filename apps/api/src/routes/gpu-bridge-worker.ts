import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { workerSessions } from "@axyron/db";
import { getDb } from "../lib/state.ts";
import { verifyWorkerToken, parseEnvelope, validateEnvelopeFreshness, assertAllowedWorkerAction, consumeProtocolNonce, heartbeatWorker, pollAuthorizedJob, recordCheckpoint, updateJobStatus } from "@axyron/gpu-bridge";

export const gpuBridgeWorker = new Hono();

async function requireWorker(c: any) {
  const auth = c.req.header("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const sessionId = c.req.header("x-worker-session-id") || (await c.req.json().catch(()=>({}))).workerSessionId;
  if (!token || !sessionId) return null;
  const db = getDb(); const row = db.select().from(workerSessions).where(eq(workerSessions.id, sessionId)).get();
  if (!row || row.status === "revoked" || !row.tokenHash) return null;
  if (row.tokenExpiresAt && row.tokenExpiresAt < new Date()) return null;
  if (row.tokenRevokedAt) return null;
  if (!verifyWorkerToken(token, row.tokenHash)) return null;
  return row;
}

gpuBridgeWorker.post("/poll", async (c) => {
  const worker = await requireWorker(c); if (!worker) return c.json({ ok: false, error: "worker_unauthorized" }, 401);
  const job = pollAuthorizedJob(getDb(), worker.id);
  return c.json({ ok: true, worker: { id: worker.id, readiness: worker.readiness, status: worker.status }, authorizedJob: job, protocol: "axyron.gpu-bridge.v1", realSessionValidated: false });
});

gpuBridgeWorker.post("/heartbeat", async (c) => {
  const worker = await requireWorker(c); if (!worker) return c.json({ ok: false, error: "worker_unauthorized" }, 401);
  const body = await c.req.json().catch(() => ({}));
  heartbeatWorker(getDb(), worker.id, body.metrics || body.hardware || {});
  return c.json({ ok: true });
});

gpuBridgeWorker.post("/report", async (c) => {
  const worker = await requireWorker(c); if (!worker) return c.json({ ok: false, error: "worker_unauthorized" }, 401);
  const env = await c.req.json().catch(() => null);
  try {
    const parsed = parseEnvelope(env); validateEnvelopeFreshness(parsed); assertAllowedWorkerAction(parsed);
    if (parsed.workerSessionId !== worker.id) return c.json({ ok: false, error: "worker_mismatch" }, 403);
    if (!consumeProtocolNonce(getDb(), worker.id, parsed.nonce, parsed.requestId)) return c.json({ ok: false, error: "replay_detected" }, 409);
    if (parsed.type === "job.checkpoint") {
      const p = z.object({ step: z.number().optional(), uri: z.string().optional(), sha256: z.string().optional(), bytes: z.number().optional(), verified: z.boolean().default(false), transferred: z.boolean().default(false) }).parse(parsed.payload);
      recordCheckpoint(getDb(), { jobId: parsed.jobId!, ...p });
    } else if (["job.report","job.complete","job.fail","job.accept"].includes(parsed.type) && parsed.jobId) {
      const status = parsed.type === "job.complete" ? "completed" : parsed.type === "job.fail" ? "failed" : parsed.type === "job.accept" ? "running" : "running";
      updateJobStatus(getDb(), parsed.jobId, status, { metrics: parsed.payload, error: (parsed.payload as any)?.error });
    }
    return c.json({ ok: true, accepted: true });
  } catch (e) { return c.json({ ok: false, error: String(e) }, 400); }
});
