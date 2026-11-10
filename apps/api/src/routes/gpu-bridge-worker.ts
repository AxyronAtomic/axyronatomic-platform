import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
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
  const raw = await c.req.json().catch(() => null);
  const parsedEnv = reportPayload.safeParse(raw);
  if (!parsedEnv.success) return c.json({ ok: false, error: "invalid_envelope" }, 400);

  let env: any;
  let ownerToken: string | null = null;
  try {
    env = parseEnvelope(parsedEnv.data);
    validateEnvelopeFreshness(env); assertAllowedWorkerAction(env);
    if (env.workerSessionId !== r.worker.id) return c.json({ ok: false, error: "worker_mismatch" }, 403);
    const idemKey = c.req.header("idempotency-key");

    if (isPostgresRuntime()) {
      const pg = getPg();
      const bridge = await import("@axyron/gpu-bridge");
      const claim = await bridge.claimPgIdempotentRequest(pg, { ...env, idempotencyKey: idemKey }, { requireIdempotencyKey: true });
      if (claim.kind === "replay") return c.json(claim.body as any, claim.status as any);
      if (claim.kind === "conflict") return c.json({ ok: false, error: claim.reason, requestId: env.requestId }, claim.reason === "idempotency_key_required" || claim.reason === "idempotency_key_mismatch" ? 400 : 409);
      if (claim.kind === "processing") return c.json({ ok: false, error: "idempotency_processing", requestId: env.requestId, retryable: claim.retryable }, 409);
      ownerToken = claim.ownerToken;

      if (!await bridge.consumePgProtocolNonce(pg, r.worker.id, env.nonce, env.requestId)) {
        await bridge.failPgIdempotentRequest(pg, r.worker.id, env.requestId, claim.ownerToken, 409, { ok: false, error: "replay_detected", requestId: env.requestId });
        ownerToken = null;
        return c.json({ ok: false, error: "replay_detected", requestId: env.requestId }, 409);
      }

      const action = actionForMessageType(env.type as any);
      const result = await bridge.executePgIdempotentEffect(
        pg, r.worker.id, env.requestId, claim.ownerToken,
        async (client: any) => {
          const worker = await client.query(
            "SELECT id, status, token_hash, token_expires_at, token_revoked_at FROM worker_sessions WHERE id=$1 FOR UPDATE",
            [r.worker.id],
          );
          const w = worker.rows[0];
          const now = new Date();
          if (!w || !w.token_hash || w.status !== "active" || w.token_revoked_at || (w.token_expires_at && new Date(w.token_expires_at) <= now)) {
            throw new Error("worker_not_authorized");
          }
          if (!env.jobId) return { accepted: true };
          const authResult = await client.query(
            `SELECT a.actions_json, a.id AS authorization_id, j.id, j.status, j.worker_session_id
               FROM job_authorizations a JOIN training_jobs j ON j.id=a.job_id
              WHERE a.worker_session_id=$1 AND a.job_id=$2 AND a.revoked_at IS NULL AND a.expires_at > $3
              ORDER BY a.created_at DESC, a.id LIMIT 1 FOR UPDATE OF a,j`,
            [r.worker.id, env.jobId, now],
          );
          const auth = authResult.rows[0];
          if (!auth) throw new Error("job_authorization_missing_or_expired");
          const actions = Array.isArray(auth.actions_json) ? auth.actions_json : JSON.parse(auth.actions_json || "[]");
          if (!actions.includes(action)) throw new Error("action_not_authorized");
          if (auth.worker_session_id && auth.worker_session_id !== r.worker.id) throw new Error("job_not_assigned_to_worker");

          const terminal = ["completed", "failed", "canceled"];
          const transitions: Record<string, string[]> = {
            queued: ["assigned", "canceled", "failed"],
            assigned: ["assigned", "running", "checkpointing", "paused", "recoverable", "canceled", "failed"],
            running: ["running", "checkpointing", "paused", "recoverable", "completed", "failed", "canceled"],
            checkpointing: ["checkpointing", "running", "paused", "recoverable", "completed", "failed", "canceled"],
            paused: ["paused", "assigned", "running", "canceled", "failed"],
            recoverable: ["recoverable", "assigned", "running", "canceled", "failed"],
            completed: ["completed"], failed: ["failed"], canceled: ["canceled"],
          };
          if (terminal.includes(auth.status) && !transitions[auth.status]?.includes("running")) throw new Error("invalid_job_transition");

          if (env.type === "job.checkpoint") {
            const checkpoint = z.object({
              step: z.number().int().nonnegative().optional(),
              uri: z.string().min(1).max(2048).refine(v => !/[\\0\\r\\n]/.test(v), "invalid URI").optional(),
              sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
              bytes: z.number().int().positive().max(1024*1024*1024*64).optional(),
              verified: z.boolean().default(false), transferred: z.boolean().default(false), meta: z.unknown().optional(),
            }).parse(env.payload);
            if (!transitions[auth.status]?.includes("checkpointing")) throw new Error("invalid_job_transition");
            const checkpointId = randomUUID();
            await client.query(
              `INSERT INTO training_checkpoints(id,job_id,step,uri,sha256,bytes,verified,transferred,meta_json,created_at)
               VALUES($1,$2,$3,$4,$5,$6,false,false,$7::jsonb,$8)`,
              [checkpointId, env.jobId, checkpoint.step ?? null, checkpoint.uri ?? null, checkpoint.sha256 ?? null,
                checkpoint.bytes ?? null, checkpoint.meta === undefined ? null : JSON.stringify(checkpoint.meta), now],
            );
            const changed = await client.query(
              "UPDATE training_jobs SET status='checkpointing', last_checkpoint_id=$3, updated_at=$4 WHERE id=$1 AND status=$2 AND worker_session_id=$5",
              [env.jobId, auth.status, checkpointId, now, r.worker.id],
            );
            if (changed.rowCount !== 1) throw new Error("job_checkpoint_conflict");
            return { accepted: true, checkpointId };
          }

          const target = env.type === "job.complete" ? "completed" : env.type === "job.fail" ? "failed" : env.type === "job.cancel" ? "canceled" : "running";
          if (!transitions[auth.status]?.includes(target)) throw new Error("invalid_job_transition");
          const payload = env.payload && typeof env.payload === "object" ? env.payload as any : {};
          const changed = await client.query(
            `UPDATE training_jobs SET status=$3, metrics_json=$4::jsonb, error=$5, updated_at=$6
              WHERE id=$1 AND status=$2 AND worker_session_id=$7`,
            [env.jobId, auth.status, target, JSON.stringify(env.payload ?? {}), typeof payload.error === "string" ? payload.error : null, now, r.worker.id],
          );
          if (changed.rowCount !== 1) throw new Error("job_status_conflict");
          return { accepted: true, status: target };
        },
        value => ({ status: 200, body: { ok: true, accepted: true, requestId: env.requestId, idempotent: true, result: value } }),
      );
      if (!result.committed) { ownerToken = null; return c.json({ ok: false, error: "idempotency_lease_lost", requestId: env.requestId, retryable: true }, 409); }
      ownerToken = null;
      return c.json({ ok: true, accepted: true, requestId: env.requestId, idempotent: false, result: result.value });
    }

    const claim = await claimIdempotentRequest(getDb(), { ...env, idempotencyKey: idemKey }, { requireIdempotencyKey: true });
    if (claim.kind === "replay") return c.json(claim.body, claim.status as any);
    if (claim.kind === "conflict") return c.json({ ok: false, error: claim.reason, requestId: env.requestId }, claimConflictStatus(claim.reason) as any);
    if (claim.kind === "processing") return c.json({ ok: false, error: "idempotency_processing", requestId: env.requestId, retryable: claim.retryable }, 409);
    ownerToken = claim.ownerToken;
    if (!consumeProtocolNonce(getDb(), r.worker.id, env.nonce, env.requestId)) {
      abandonIdempotentRequest(getDb(), r.worker.id, env.requestId, ownerToken); ownerToken = null;
      return c.json({ ok: false, error: "replay_detected", requestId: env.requestId }, 409);
    }
    const action = actionForMessageType(env.type as any);
    if (env.jobId) authorizeWorkerJobAction(getDb(), r.worker.id, env.jobId, action);
    if (env.type === "job.checkpoint" && env.jobId) {
      const p = z.object({ step: z.number().int().nonnegative().optional(), uri: z.string().max(2048).optional(), sha256: z.string().max(128).optional(), bytes: z.number().int().nonnegative().max(1024*1024*1024*64).optional(), verified: z.boolean().default(false), transferred: z.boolean().default(false), meta: z.unknown().optional() }).parse(env.payload);
      recordCheckpoint(getDb(), { jobId: env.jobId, workerSessionId: r.worker.id, ...p });
    } else if (["job.report","job.complete","job.fail","job.accept","job.cancel"].includes(env.type) && env.jobId) {
      const status = env.type === "job.complete" ? "completed" : env.type === "job.fail" ? "failed" : env.type === "job.accept" ? "running" : env.type === "job.cancel" ? "canceled" : "running";
      updateJobStatus(getDb(), env.jobId, status, { metrics: env.payload, error: (env.payload as any)?.error }, { workerSessionId: r.worker.id, action });
    }
    const body = { ok: true, accepted: true, requestId: env.requestId, idempotent: false };
    if (ownerToken && !completeIdempotentRequest(getDb(), r.worker.id, env.requestId, ownerToken, 200, { ...body, idempotent: true })) {
      return c.json({ ok: false, error: "idempotency_lease_lost", requestId: env.requestId, retryable: true }, 409);
    }
    return c.json(body);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    if (ownerToken && env?.workerSessionId && env?.requestId) {
      const status = bridgeErrorStatus(msg);
      try {
        if (isPostgresRuntime()) {
          if (status < 500) {
            const bridge = await import("@axyron/gpu-bridge");
            await bridge.failPgIdempotentRequest(getPg(), env.workerSessionId, env.requestId, ownerToken, status, { ok: false, error: msg });
          }
        } else {
          failIdempotentRequest(getDb(), env.workerSessionId, env.requestId, ownerToken, status, { ok: false, error: msg });
        }
      } catch {}
    }
    return c.json({ ok: false, error: msg }, bridgeErrorStatus(msg));
  }
});
