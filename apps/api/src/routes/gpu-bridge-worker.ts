import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { workerSessions } from "@axyron/db";
import { getDb, getPg, isPostgresRuntime } from "../lib/state.ts";
import { getGpuTransferService } from "../lib/gpu-transfer.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import {
  verifyWorkerToken, parseEnvelope, validateEnvelopeFreshness, assertAllowedWorkerAction, assertWorkerActive,
  heartbeatWorker, pollAuthorizedJob, recordCheckpoint, updateJobStatus, authorizeWorkerJobAction,
  claimIdempotentRequest, executeSqliteIdempotentEffect, failIdempotentRequest, consumeProtocolNonce, actionForMessageType,
} from "@axyron/gpu-bridge";

export const gpuBridgeWorker = new Hono();

type WorkerError = "worker_unauthorized" | "worker_token_expired" | "worker_revoked" | "worker_inactive" | "invalid_envelope" | "worker_mismatch" | "replay_detected" | "idempotency_conflict" | "idempotency_processing" | "idempotency_key_required";
function statusFor(err: WorkerError) {
  return ({ worker_unauthorized: 401, worker_token_expired: 401, worker_revoked: 403, worker_inactive: 403, invalid_envelope: 400, worker_mismatch: 403, replay_detected: 409, idempotency_conflict: 409, idempotency_processing: 409, idempotency_key_required: 400 } as const)[err] || 400;
}

// Only machine-readable snake_case codes may reach a worker. Anything else
// (SQL errors, connection strings, stack text) is replaced by a generic code.
const SAFE_CODE = /^[a-z][a-z0-9_]{2,63}$/;
function publicError(status: number, msg: string, fallback = "worker_request_rejected") {
  if (status >= 500) return "worker_unavailable";
  return SAFE_CODE.test(msg) ? msg : fallback;
}
function logBridgeError(event: string, msg: string, extra: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ level: "error", event, message: msg.slice(0, 300), ...extra }));
}

function bridgeErrorStatus(msg: string) {
  if (/worker_revoked|token_revoked/.test(msg)) return 403;
  if (/expired|token_expired|authorization_missing_or_expired/.test(msg)) return 410;
  if (/not_assigned|not_authorized|action_not_authorized|worker_mismatch/.test(msg)) return 403;
  if (/not_found/.test(msg)) return 404;
  if (/idempotency_key_required/.test(msg)) return 400;
  if (/postgres_unavailable|connection terminated|ECONNREFUSED|timeout|database|query_failed/i.test(msg)) return 503;
  if (/invalid_|job_id_required/.test(msg)) return 400;
  if (/replay|conflict|nonce|lease_lost/.test(msg)) return 409;
  // Known-shaped codes that we do not recognise stay a denial (fail closed).
  // Raw exception text is an unexpected failure, not an authorization decision.
  return SAFE_CODE.test(msg) ? 403 : 500;
}
function bridgeFail(c: any, e: unknown, event: string) {
  const msg = String(e instanceof Error ? e.message : e);
  const status = bridgeErrorStatus(msg);
  if (status >= 500) logBridgeError(event, msg);
  return c.json({ ok: false, error: publicError(status, msg) }, status);
}
function transferFail(c: any, e: unknown, status: number, event: string) {
  const msg = String(e instanceof Error ? e.message : e);
  if (status >= 500) {
    logBridgeError(event, msg);
    return c.json({ ok: false, error: "transfer_unavailable" }, status);
  }
  return c.json({ ok: false, error: SAFE_CODE.test(msg) ? msg : "transfer_request_rejected" }, status);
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
  // Verify the credential BEFORE revealing anything about the session state, so a
  // caller who only knows a session id cannot learn whether it is revoked/expired.
  if (!verifyWorkerToken(token, row.tokenHash)) return { ok: false as const, error: "worker_unauthorized" as WorkerError };
  if (row.status === "revoked" || row.tokenRevokedAt) return { ok: false as const, error: "worker_revoked" as WorkerError };
  // Fail closed: a token without a valid expiry is treated as expired. Missing,
  // null or malformed timestamps never grant a non-expiring credential.
  const expiresAt = row.tokenExpiresAt instanceof Date
    ? row.tokenExpiresAt.getTime()
    : typeof row.tokenExpiresAt === "string" ? Date.parse(row.tokenExpiresAt) : Number.NaN;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return { ok: false as const, error: "worker_token_expired" as WorkerError };
  }
  // Suspended/quarantined/pending workers must not poll, heartbeat or transfer.
  try { assertWorkerActive(row); } catch { return { ok: false as const, error: "worker_inactive" as WorkerError }; }
  return { ok: true as const, worker: row };
}

gpuBridgeWorker.post("/transfers/start", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const bodyRes = await readJsonBodySafe(c); if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as any;
  if (typeof body.jobId !== "string" || typeof body.objectKey !== "string" ||
    typeof body.totalBytes !== "number" || typeof body.expectedSha256 !== "string" ||
    typeof body.partSizeBytes !== "number") {
    return c.json({ ok: false, error: "invalid_request" }, 400);
  }
  try {
    const session = await getGpuTransferService().start({
      workerId: r.worker.id, jobId: body.jobId, objectKey: body.objectKey,
      totalBytes: body.totalBytes, expectedSha256: body.expectedSha256,
      partSizeBytes: body.partSizeBytes, ttlMs: body.ttlMs,
    });
    return c.json({ ok: true, transfer: session }, 201);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    const status = /forbidden|not_authorized|authorization/.test(msg) ? 403 : /invalid|ttl/.test(msg) ? 400 : 503;
    return transferFail(c, e, status, "gpu_bridge.transfer_start_failed");
  }
});

gpuBridgeWorker.post("/transfers/part", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const bodyRes = await readJsonBodySafe(c, 8_000_000); if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as any;
  if (typeof body.transferId !== "string" || typeof body.jobId !== "string" ||
    !Number.isInteger(body.partNumber) || typeof body.bytesBase64 !== "string") {
    return c.json({ ok: false, error: "invalid_request" }, 400);
  }
  try {
    const encoded = body.bytesBase64.trim();
    if (!encoded || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
      return c.json({ ok: false, error: "invalid_part" }, 400);
    }
    const bytes = Uint8Array.from(Buffer.from(encoded, "base64"));
    if (!bytes.byteLength || Buffer.from(bytes).toString("base64") !== encoded) {
      return c.json({ ok: false, error: "invalid_part" }, 400);
    }
    const session = await getGpuTransferService().resumePart({
      transferId: body.transferId, workerId: r.worker.id, jobId: body.jobId,
      partNumber: body.partNumber, bytes,
    });
    return c.json({ ok: true, transfer: session });
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    const status = /forbidden/.test(msg) ? 403 : /expired/.test(msg) ? 410 : /not_found/.test(msg) ? 404 : /part_number_invalid|part_size_invalid|incomplete|invalid/.test(msg) ? 400 : /verification|operation_in_progress|not_uploading/.test(msg) ? 409 : 503;
    return transferFail(c, e, status, "gpu_bridge.transfer_part_failed");
  }
});

gpuBridgeWorker.post("/transfers/complete", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const bodyRes = await readJsonBodySafe(c); if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as any;
  if (typeof body.transferId !== "string" || typeof body.jobId !== "string") {
    return c.json({ ok: false, error: "invalid_request" }, 400);
  }
  try {
    const receipt = await getGpuTransferService().complete({
      transferId: body.transferId, workerId: r.worker.id, jobId: body.jobId,
    });
    return c.json({ ok: true, receipt });
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    const status = /forbidden/.test(msg) ? 403 : /expired/.test(msg) ? 410 : /not_found/.test(msg) ? 404 : /incomplete/.test(msg) ? 400 : /completion_conflict|integrity|persistence|not_uploading/.test(msg) ? 409 : 503;
    return transferFail(c, e, status, "gpu_bridge.transfer_complete_failed");
  }
});

gpuBridgeWorker.post("/transfers/cleanup", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const bodyRes = await readJsonBodySafe(c); if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as any;
  if (typeof body.jobId !== "string") return c.json({ ok: false, error: "invalid_request" }, 400);
  try {
    const cleaned = await getGpuTransferService().cleanupExpired({
      workerId: r.worker.id, jobId: body.jobId, limit: body.limit,
    });
    return c.json({ ok: true, cleaned });
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    const status = /forbidden|authorization/.test(msg) ? 403 : /invalid/.test(msg) ? 400 : 503;
    return transferFail(c, e, status, "gpu_bridge.transfer_cleanup_failed");
  }
});

gpuBridgeWorker.post("/inference/poll", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  try {
    const bridge = await import("@axyron/gpu-bridge");
    const job = isPostgresRuntime() ? await bridge.claimInferenceJobPg(getPg(), r.worker.id) : await bridge.claimInferenceJobSqlite(getDb(), r.worker.id);
    return c.json({ ok: true, authorizedJob: job, protocol: "axyron.inference-worker.v1" });
  } catch (e) { return bridgeFail(c, e, "gpu_bridge.inference_poll_failed"); }
});

const inferenceReportBody = z.object({
  jobId: z.string().min(1).max(128),
  type: z.string().min(1).max(32),
  claimToken: z.string().min(1).max(512),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

gpuBridgeWorker.post("/inference/report", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const bodyRes = await readJsonBodySafe(c); if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const parsedBody = inferenceReportBody.safeParse(bodyRes.data ?? {});
  if (!parsedBody.success) return c.json({ ok: false, error: "invalid_request" }, 400);
  const body = parsedBody.data;
  // Bounded error text: never persist unbounded worker-controlled strings.
  const errorText = String(body.error || body.type).slice(0, 2000);
  try {
    const bridge = await import("@axyron/gpu-bridge");
    if (body.type === "complete") {
      const result = isPostgresRuntime() ? await bridge.completeInferenceJobPg(getPg(), r.worker.id, body.jobId, body.claimToken, body.result) : await bridge.completeInferenceJobSqlite(getDb(), r.worker.id, body.jobId, body.claimToken, body.result);
      return c.json({ ok: true, completed: true, result });
    }
    if (body.type === "fail" || body.type === "cancel") {
      const result = isPostgresRuntime() ? await bridge.failInferenceJobPg(getPg(), r.worker.id, body.jobId, body.claimToken, errorText, body.type === "cancel") : await bridge.failInferenceJobSqlite(getDb(), r.worker.id, body.jobId, body.claimToken, errorText, body.type === "cancel");
      return c.json({ ok: true, terminal: true, result });
    }
    return c.json({ ok: false, error: "unsupported_report_type" }, 400);
  } catch (e) { return bridgeFail(c, e, "gpu_bridge.inference_report_failed"); }
});

gpuBridgeWorker.post("/poll", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  if (isPostgresRuntime()) {
    try {
      const job = await (await import("@axyron/gpu-bridge")).pollPgAuthorizedJob(getPg(), r.worker.id);
      return c.json({ ok: true, worker: { id: r.worker.id, readiness: r.worker.readiness, status: r.worker.status }, authorizedJob: job, protocol: "axyron.gpu-bridge.v1", realSessionValidated: false });
    } catch (e) {
      return bridgeFail(c, e, "gpu_bridge.poll_failed");
    }
  }
  try {
    const job = pollAuthorizedJob(getDb(), r.worker.id);
    return c.json({ ok: true, worker: { id: r.worker.id, readiness: r.worker.readiness, status: r.worker.status }, authorizedJob: job, protocol: "axyron.gpu-bridge.v1", realSessionValidated: false });
  } catch (e) {
    return bridgeFail(c, e, "gpu_bridge.poll_failed");
  }
});

const MAX_HEARTBEAT_METRICS_BYTES = 16_384;

gpuBridgeWorker.post("/heartbeat", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as any;
  const metrics = body.metrics || body.hardware || {};
  let metricsSize = Number.POSITIVE_INFINITY;
  try { metricsSize = JSON.stringify(metrics).length; } catch { /* non-serialisable payload is rejected below */ }
  if (typeof metrics !== "object" || Array.isArray(metrics) || metricsSize > MAX_HEARTBEAT_METRICS_BYTES) {
    return c.json({ ok: false, error: "invalid_request" }, 400);
  }
  try {
    if (isPostgresRuntime()) await (await import("@axyron/gpu-bridge")).heartbeatPgWorker(getPg(), r.worker.id, metrics);
    else heartbeatWorker(getDb(), r.worker.id, metrics);
    return c.json({ ok: true });
  }
  catch (e) { return bridgeFail(c, e, "gpu_bridge.heartbeat_failed"); }
});

const reportPayload = z.object({
  protocol: z.literal("axyron.gpu-bridge.v1"), type: z.string(), requestId: z.string().min(8).max(128), nonce: z.string().min(8).max(128),
  ts: z.string(), workerSessionId: z.string().min(8).max(128), jobId: z.string().min(1).max(128).optional(), payload: z.unknown(),
}).strict();

gpuBridgeWorker.post("/report", async (c) => {
  const r = await requireWorker(c); if (!r.ok) return c.json({ ok: false, error: r.error }, statusFor(r.error));
  const rawRes = await readJsonBodySafe(c);
  if (!rawRes.ok) return jsonErrorResponse(c, rawRes.error);
  const raw = rawRes.data;
  const parsedEnv = reportPayload.safeParse(raw);
  if (!parsedEnv.success) return c.json({ ok: false, error: "invalid_envelope", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);

  let env: any;
  let ownerToken: string | null = null;
  try {
    env = parseEnvelope(parsedEnv.data);
    validateEnvelopeFreshness(env); assertAllowedWorkerAction(env);
    if (env.workerSessionId !== r.worker.id) return c.json({ ok: false, error: "worker_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
    const idemKey = c.req.header("idempotency-key");

    if (isPostgresRuntime()) {
      const bridge = await import("@axyron/gpu-bridge");
      const result = await bridge.processPgWorkerReport(getPg(), env, idemKey);
      if (result.kind === "response") return c.json(result.body as any, result.status as any);
      if (result.kind === "conflict") {
        const status = result.reason === "idempotency_key_required" || result.reason === "idempotency_key_mismatch" ? 400 : 409;
        return c.json({ ok: false, error: result.reason, requestId: env.requestId }, status as any);
      }
      return c.json({ ok: false, error: "idempotency_processing", requestId: env.requestId, retryable: true }, 409);
    }

    const claim = await claimIdempotentRequest(getDb(), { ...env, idempotencyKey: idemKey }, { requireIdempotencyKey: true });
    if (claim.kind === "replay") return c.json(claim.body, claim.status as any);
    if (claim.kind === "conflict") return c.json({ ok: false, error: claim.reason, requestId: env.requestId }, claimConflictStatus(claim.reason) as any);
    if (claim.kind === "processing") return c.json({ ok: false, error: "idempotency_processing", requestId: env.requestId, retryable: claim.retryable }, 409);
    ownerToken = claim.ownerToken;

    const committed = executeSqliteIdempotentEffect(
      getDb(), r.worker.id, env.requestId, ownerToken,
      () => {
        // Re-check worker lifecycle under the same write transaction. The
        // preflight token check alone can race with an administrator revoking
        // a worker between authentication and report execution.
        const currentWorker = getDb().select().from(workerSessions).where(eq(workerSessions.id, r.worker.id)).get();
        if (!currentWorker?.tokenHash) throw new Error("worker_not_authorized");
        assertWorkerActive(currentWorker);
        // Nonce consumption, authorization, job/checkpoint mutation and the
        // terminal idempotency response share one SQLite transaction.
        if (!consumeProtocolNonce(getDb(), r.worker.id, env.nonce, env.requestId, 10 * 60_000, claim.recovered === true)) {
          const body = { ok: false, error: "replay_detected", requestId: env.requestId };
          return { status: 409, body, value: null };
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
        const body = { ok: true, accepted: true, requestId: env.requestId, idempotent: true };
        return { status: 200, body, value: null };
      },
    );
    if (!committed.committed) {
      return c.json({ ok: false, error: "idempotency_lease_lost", requestId: env.requestId, retryable: true, outcome: "not_executed" }, 409);
    }
    ownerToken = null;
    return c.json(committed.body as any, committed.status as any);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    // Payload validation failures are client errors; never echo the raw Zod text.
    const isValidation = e instanceof z.ZodError;
    const status = isValidation ? 400 : bridgeErrorStatus(msg);
    const safeError = isValidation ? "invalid_payload" : publicError(status, msg, "worker_report_rejected");
    if (status >= 500) logBridgeError("gpu_bridge.worker_report_failed", msg, { requestId: env?.requestId, workerSessionId: env?.workerSessionId });
    // Same policy on SQLite and PostgreSQL: only a definitive (<500) outcome is
    // recorded as the terminal idempotent response. A transient 5xx must stay
    // retryable, otherwise retries would replay a stored 503 until the lease ends.
    if (ownerToken && env?.workerSessionId && env?.requestId && status < 500) {
      try {
        if (isPostgresRuntime()) {
          const bridge = await import("@axyron/gpu-bridge");
          await bridge.failPgIdempotentRequest(getPg(), env.workerSessionId, env.requestId, ownerToken, status, { ok: false, error: safeError });
        } else {
          failIdempotentRequest(getDb(), env.workerSessionId, env.requestId, ownerToken, status, { ok: false, error: safeError });
        }
      } catch (recordError) {
        logBridgeError("gpu_bridge.idempotency_failure_record_failed", String(recordError instanceof Error ? recordError.message : recordError), { requestId: env?.requestId, workerSessionId: env?.workerSessionId });
      }
    }
    return c.json({ ok: false, error: safeError, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, status as any);
  }
});
