import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { workerSessions } from "@axyron/db";
import { getDb, getPg, isPostgresRuntime } from "../lib/state.ts";
import {
  verifyWorkerToken, parseEnvelope, validateEnvelopeFreshness, assertAllowedWorkerAction,
  heartbeatWorker, pollAuthorizedJob, recordCheckpoint, updateJobStatus, authorizeWorkerJobAction,
  claimIdempotentRequest, completeIdempotentRequest, failIdempotentRequest, abandonIdempotentRequest, consumeProtocolNonce, actionForMessageType,
} from "@axyron/gpu-bridge";

export const gpuBridgeWorker = new Hono();

type WorkerError = "worker_unauthorized" | "worker_token_expired" | "worker_revoked" | "invalid_envelope" | "worker_mismatch" | "replay_detected" | "idempotency_conflict" | "idempotency_processing" | "idempotency_key_required";
function statusFor(err: WorkerError) {
  return ({ worker_unauthorized: 401, worker_token_expired: 401, worker_revoked: 403, invalid_envelope: 400, worker_mismatch: 403, replay_detected: 409, idempotency_conflict: 409, idempotency_processing: 409, idempotency_key_required: 400 } as const)[err] || 400;
}
function bridgeErrorStatus(msg: string) {
  if (/worker_revoked|token_revoked/.test(msg)) return 403;
  if (/expired|token_expired|authorization_missing_or_expired/.test(msg)) return 410;
  if (/not_assigned|not_authorized|action_not_authorized|worker_mismatch/.test(msg)) return 403;
  if (/not_found/.test(msg)) return 404;
  if (/idempotency_key_required/.test(msg)) return 400;
  if (/postgres_unavailable|connection terminated|ECONNREFUSED|timeout|database|query_failed/i.test(msg)) return 503;
  if (/invalid_|job_id_required/.test(msg)) return 400;
  if (/replay|conflict|nonce/.test(msg)) return 409;
  return 403;
}
function claimConflictStatus(reason: string) {
  if (reason === "idempotency_key_required") return 400;
  return 409;
}

async function requireWorker(c: any) {
  const auth = c.req.header("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const sessionId = c.req.header("x-worker-session-id") || "";
  if (!token || !sessionId) return { ok: false as const, error: "worker_unauthorized" as WorkerError };
  const row = isPostgresRuntime()
    ? await (await import("@axyron/gpu-bridge")).getPgWorkerSession(getPg(), sessionId)
    : getDb().select().from(workerSessions).where(eq(workerSessions.id, sessionId)).get();
  if (!row || !row.tokenHash) return { ok: false as const, error: "worker_unauthorized" as WorkerError };
  if (row.status === "revoked" || row.tokenRevokedAt) return { ok: false as const, error: "worker_revoked" as WorkerError };
  if (row.tokenExpiresAt && row.tokenExpiresAt < new Date()) return { ok: false as const, error: "worker_token_expired" as WorkerError };
  if (!verifyWorkerToken(token, row.tokenHash)) return { ok: false as const, error: "worker_unauthorized" as WorkerError };
  return { ok: true as const, worker: row };
}

gpuBridgeWorker.post("/poll", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  if (isPostgresRuntime()) {
    try {
      const job = await (await import("@axyron/gpu-bridge")).pollPgAuthorizedJob(getPg(), r.worker.id);
      return c.json({ ok: true, worker: { id: r.worker.id, readiness: r.worker.readiness, status: r.worker.status }, authorizedJob: job, protocol: "axyron.gpu-bridge.v1", realSessionValidated: false });
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      return c.json({ ok: false, error: msg }, bridgeErrorStatus(msg));
    }
  }
  const job = pollAuthorizedJob(getDb(), r.worker.id);
  return c.json({ ok: true, worker: { id: r.worker.id, readiness: r.worker.readiness, status: r.worker.status }, authorizedJob: job, protocol: "axyron.gpu-bridge.v1", realSessionValidated: false });
});

gpuBridgeWorker.post("/heartbeat", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const body = await c.req.json().catch(() => ({}));
  try {
    if (isPostgresRuntime()) await (await import("@axyron/gpu-bridge")).heartbeatPgWorker(getPg(), r.worker.id, body.metrics || body.hardware || {});
    else heartbeatWorker(getDb(), r.worker.id, body.metrics || body.hardware || {});
    return c.json({ ok: true });
  }
  catch (e) { const msg = String(e instanceof Error ? e.message : e); return c.json({ ok: false, error: msg }, bridgeErrorStatus(msg)); }
});

const reportPayload = z.object({
  protocol: z.literal("axyron.gpu-bridge.v1"), type: z.string(), requestId: z.string().min(8).max(128), nonce: z.string().min(8).max(128),
  ts: z.string(), workerSessionId: z.string().min(8).max(128), jobId: z.string().min(1).max(128).optional(), payload: z.unknown(),
}).strict();

gpuBridgeWorker.post("/report", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  // Do not fall through to the SQLite-only report/idempotency controller in PG mode.
  // Report writes require a single PostgreSQL transaction and are implemented as a separate gate.
  const raw = await c.req.json().catch(() => null);
  const parsedEnv = reportPayload.safeParse(raw);
  if (!parsedEnv.success) return c.json({ ok: false, error: "invalid_envelope" }, 400);
  let ownerToken: string | null = null; let env: any = null;
  try {
    env = parseEnvelope(parsedEnv.data);
    validateEnvelopeFreshness(env); assertAllowedWorkerAction(env);
    if (env.workerSessionId !== r.worker.id) return c.json({ ok: false, error: "worker_mismatch" }, 403);
    const idemKey = c.req.header("idempotency-key");
    if (isPostgresRuntime()) {
      const result = await (await import("@axyron/gpu-bridge")).processPgWorkerReport(getPg(), env, idemKey);
      if (result.kind === "response") return c.json(result.body as any, result.status as any);
      if (result.kind === "conflict") return c.json({ ok: false, error: result.reason, requestId: env.requestId }, claimConflictStatus(result.reason) as any);
      return c.json({ ok: false, error: "idempotency_processing", requestId: env.requestId, retryable: true }, 409);
    }
    const claim = await claimIdempotentRequest(getDb(), { ...env, idempotencyKey: idemKey }, { requireIdempotencyKey: true });
    if (claim.kind === "replay") return c.json(claim.body, claim.status as any);
    if (claim.kind === "conflict") return c.json({ ok: false, error: claim.reason, requestId: env.requestId }, claimConflictStatus(claim.reason) as any);
    if (claim.kind === "processing") return c.json({ ok: false, error: "idempotency_processing", requestId: env.requestId, retryable: claim.retryable }, 409);
    ownerToken = claim.ownerToken;
    // Persist nonce independently of the short-lived response/idempotency record.
    // Same requestId is allowed for lease recovery; reuse by another request is rejected.
    if (!consumeProtocolNonce(getDb(), r.worker.id, env.nonce, env.requestId)) {
      abandonIdempotentRequest(getDb(), r.worker.id, env.requestId, ownerToken);
      ownerToken = null;
      return c.json({ ok: false, error: "replay_detected", requestId: env.requestId }, 409);
    }
    const action = actionForMessageType(env.type as any);
    if (env.jobId) {
      try { authorizeWorkerJobAction(getDb(), r.worker.id, env.jobId, action); }
      catch (authErr) {
        // avoid poisoning key for a later legitimate owner/request path; abandon only current owner
        if (ownerToken) abandonIdempotentRequest(getDb(), r.worker.id, env.requestId, ownerToken);
        const msg = String(authErr instanceof Error ? authErr.message : authErr);
        return c.json({ ok: false, error: msg }, bridgeErrorStatus(msg));
      }
    }
    if (env.type === "job.checkpoint" && env.jobId) {
      const p = z.object({ step: z.number().int().nonnegative().optional(), uri: z.string().max(2048).optional(), sha256: z.string().max(128).optional(), bytes: z.number().int().nonnegative().max(1024*1024*1024*64).optional(), verified: z.boolean().default(false), transferred: z.boolean().default(false), meta: z.unknown().optional() }).parse(env.payload);
      recordCheckpoint(getDb(), { jobId: env.jobId, workerSessionId: r.worker.id, ...p });
    } else if (["job.report","job.complete","job.fail","job.accept","job.cancel"].includes(env.type) && env.jobId) {
      const status = env.type === "job.complete" ? "completed" : env.type === "job.fail" ? "failed" : env.type === "job.accept" ? "running" : env.type === "job.cancel" ? "canceled" : "running";
      updateJobStatus(getDb(), env.jobId, status, { metrics: env.payload, error: (env.payload as any)?.error }, { workerSessionId: r.worker.id, action });
    }
    const body = { ok: true, accepted: true, requestId: env.requestId, idempotent: false };
    if (ownerToken && !completeIdempotentRequest(getDb(), r.worker.id, env.requestId, ownerToken, 200, { ...body, idempotent: true })) {
      // The lease may have expired or been reclaimed after the side effect ran.
      // Never tell the worker this request was durably accepted without terminal ownership.
      return c.json({ ok: false, error: "idempotency_lease_lost", requestId: env.requestId, retryable: true }, 409);
    }
    return c.json(body);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    if (ownerToken && env?.workerSessionId && env?.requestId) {
      try { failIdempotentRequest(getDb(), env.workerSessionId, env.requestId, ownerToken, bridgeErrorStatus(msg), { ok:false,error:msg }); } catch {}
    }
    return c.json({ ok: false, error: msg }, bridgeErrorStatus(msg));
  }
});
