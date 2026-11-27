import { Hono } from "hono";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { getDb, getPg, isPostgresRuntime } from "../lib/state.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import {
  createExperiment, createTrainingJob, createWorker, heartbeatWorker,
  listExperiments, listJobs, listWorkers, recordCheckpoint, registerWorkerSession, updateJobStatus,
  generateWorkerToken, hashWorkerToken, rotateWorkerSessionToken,
  createPgWorker, registerPgWorkerSession, revokePgWorkerSession, rotatePgWorkerSessionToken, heartbeatPgWorker, createPgExperiment, createPgTrainingJob, authorizePgJobForWorker, updatePgJobStatus, recordPgCheckpoint,
} from "@axyron/gpu-bridge";

export const gpuBridge = new Hono<Authed>();
gpuBridge.use("*", requireAuth, requireAdmin, auditAdminAccess, async (c, next) => {
  // PostgreSQL access is allowlisted per route; unported admin operations fail closed.
  const pgReadOnlySummary = c.req.method === "GET" && c.req.path.endsWith("/summary");
  const pgCreateWorker = c.req.method === "POST" && c.req.path.endsWith("/workers");
  const pgRegisterWorker = c.req.method === "POST" && /\/workers\/[^/]+\/register$/.test(c.req.path);
  const pgRotateWorker = c.req.method === "POST" && /\/workers\/[^/]+\/rotate-token$/.test(c.req.path);
  const pgRevokeWorker = c.req.method === "POST" && /\/workers\/[^/]+\/revoke$/.test(c.req.path);
  const pgHeartbeatWorker = c.req.method === "POST" && /\/workers\/[^/]+\/heartbeat$/.test(c.req.path);
  const pgCreateExperiment = c.req.method === "POST" && c.req.path.endsWith("/experiments");
  const pgCreateJob = c.req.method === "POST" && c.req.path.endsWith("/jobs");
  const pgAuthorizeJob = c.req.method === "POST" && /\/jobs\/[^/]+\/authorize$/.test(c.req.path);
  const pgUpdateJobStatus = c.req.method === "POST" && /\/jobs\/[^/]+\/status$/.test(c.req.path);
  const pgRecordCheckpoint = c.req.method === "POST" && /\/jobs\/[^/]+\/checkpoints$/.test(c.req.path);
  if (isPostgresRuntime() && !(pgReadOnlySummary || pgCreateWorker || pgRegisterWorker || pgRotateWorker || pgRevokeWorker || pgHeartbeatWorker || pgCreateExperiment || pgCreateJob || pgAuthorizeJob || pgUpdateJobStatus || pgRecordCheckpoint)) {
    return c.json({ ok: false, error: "postgres_gpu_bridge_admin_not_integrated", retryable: true, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
  await next();
});

gpuBridge.get("/summary", async (c) => {
  if (isPostgresRuntime()) {
    const pg = getPg();
    // Never return token_hash or other credential material from the admin summary.
    // Explicit aliases preserve the camelCase API shape used by the SQLite controller.
    const [workers, experiments, jobs] = await Promise.all([
      pg.query(`
        SELECT id, provider, label, status, readiness,
          hardware_json AS "hardwareJson", capabilities_json AS "capabilitiesJson",
          last_heartbeat_at AS "lastHeartbeatAt", last_metrics_json AS "lastMetricsJson",
          created_at AS "createdAt", updated_at AS "updatedAt"
        FROM worker_sessions ORDER BY created_at DESC
      `),
      pg.query(`
        SELECT id, name, status, model_config_json AS "modelConfigJson",
          notes, created_by AS "createdBy", created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM training_experiments ORDER BY created_at DESC
      `),
      pg.query(`
        SELECT id, experiment_id AS "experimentId",
          worker_session_id AS "workerSessionId", status,
          config_json AS "configJson", metrics_json AS "metricsJson",
          last_checkpoint_id AS "lastCheckpointId", error,
          created_by AS "createdBy", created_at AS "createdAt",
          updated_at AS "updatedAt"
        FROM training_jobs ORDER BY created_at DESC
      `),
    ]);
    return c.json({
      ok: true,
      workers: workers.rows,
      experiments: experiments.rows,
      jobs: jobs.rows,
      status: "gpu_bridge_postgres_admin_partial",
      realExternalGpuValidated: false,
    });
  }
  const db = getDb();
  // Keep SQLite and PostgreSQL summaries consistent: never expose worker credential hashes.
  const workers = listWorkers(db).map(({ tokenHash: _tokenHash, ...worker }) => worker);
  return c.json({ ok: true, workers, experiments: listExperiments(db), jobs: listJobs(db), status: "gpu_bridge_base_local_only", realExternalGpuValidated: false });
});

gpuBridge.post("/workers", async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { provider: string; label: string; capabilities?: string[] };
  if (isPostgresRuntime()) return c.json({ ok: true, ...await createPgWorker(getPg(), user.id, body) });
  return c.json({ ok: true, ...createWorker(getDb(), user.id, body) });
});

gpuBridge.post("/workers/:id/register", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { hardware?: unknown; capabilities?: string[] };
  const token = generateWorkerToken();
  if (isPostgresRuntime()) await registerPgWorkerSession(getPg(), c.req.param("id"), body.hardware || {}, hashWorkerToken(token));
  else registerWorkerSession(getDb(), c.req.param("id"), body.hardware || {}, hashWorkerToken(token));
  return c.json({ ok: true, workerId: c.req.param("id"), workerTokenOnce: token, note: "No external GPU session validated. Store token securely outside Git; rotate/revoke for production." });
});

gpuBridge.post("/workers/:id/heartbeat", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { metrics?: unknown };
  if (isPostgresRuntime()) await heartbeatPgWorker(getPg(), c.req.param("id"), body.metrics);
  else heartbeatWorker(getDb(), c.req.param("id"), body.metrics);
  return c.json({ ok: true });
});

gpuBridge.post("/experiments", async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { name: string; modelConfig: any; notes?: string };
  try { return c.json({ ok: true, ...(isPostgresRuntime() ? await createPgExperiment(getPg(), user.id, body) : createExperiment(getDb(), user.id, body)) }); }
  catch (e) { return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400); }
});

gpuBridge.post("/jobs", async (c) => {
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { experimentId: string };
  try { return c.json({ ok: true, ...(isPostgresRuntime() ? await createPgTrainingJob(getPg(), user.id, body.experimentId) : createTrainingJob(getDb(), user.id, body.experimentId)) }); }
  catch (e) { return c.json({ ok: false, error: "invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400); }
});

gpuBridge.post("/jobs/:id/status", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { status: string; metrics?: unknown; error?: string };
  if (isPostgresRuntime()) await updatePgJobStatus(getPg(), c.req.param("id"), body.status, body);
  else updateJobStatus(getDb(), c.req.param("id"), body.status, body);
  return c.json({ ok: true });
});

gpuBridge.post("/jobs/:id/checkpoints", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { workerSessionId?: string; step?: number; uri?: string; sha256?: string; bytes?: number; verified?: boolean; transferred?: boolean; meta?: unknown };
  if (isPostgresRuntime()) {
    const user = c.get("user");
    const assigned = body.workerSessionId ? null : await getPg().query("SELECT worker_session_id FROM training_jobs WHERE id=$1", [c.req.param("id")]);
    const workerSessionId = body.workerSessionId || assigned?.rows?.[0]?.worker_session_id;
    if (!workerSessionId) return c.json({ ok: false, error: "worker_session_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    return c.json({ ok: true, ...await recordPgCheckpoint(getPg(), user.id, { jobId: c.req.param("id"), workerSessionId, step: body.step, uri: body.uri, sha256: body.sha256, bytes: body.bytes, meta: body.meta }) });
  }
  const { trainingJobs } = await import("@axyron/db"); const { eq } = await import("drizzle-orm");
  const job = getDb().select().from(trainingJobs).where(eq(trainingJobs.id, c.req.param("id"))).get();
  if (!body.workerSessionId && !job?.workerSessionId) return c.json({ ok: false, error: "worker_session_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  return c.json({ ok: true, ...recordCheckpoint(getDb(), { jobId: c.req.param("id"), workerSessionId: body.workerSessionId || job!.workerSessionId!, step: body.step, uri: body.uri, sha256: body.sha256, bytes: body.bytes, verified: !!body.verified, transferred: !!body.transferred, meta: body.meta }) });
});

gpuBridge.post("/jobs/:id/authorize", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return jsonErrorResponse(c, bodyRes.error);
  const body = (bodyRes.data ?? {}) as { workerSessionId: string; ttlMinutes?: number };
  const result = isPostgresRuntime()
    ? await authorizePgJobForWorker(getPg(), user.id, c.req.param("id"), body.workerSessionId, body.ttlMinutes)
    : (await import("@axyron/gpu-bridge")).authorizeJobForWorker(getDb(), user.id, c.req.param("id"), body.workerSessionId, body.ttlMinutes);
  return c.json({ ok: true, ...result });
});

gpuBridge.post("/workers/:id/rotate-token", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  try {
    const result = isPostgresRuntime() ? await rotatePgWorkerSessionToken(getPg(), user.id, c.req.param("id")) : rotateWorkerSessionToken(getDb(), user.id, c.req.param("id"));
    return c.json({ ok: true, workerId: c.req.param("id"), workerTokenOnce: result.token, expiresAt: result.expiresAt, note: "Previous token and job authorizations were invalidated. Store this token securely; it is shown once." });
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    const safe = /^(worker_not_found|worker_token_expired|worker_revoked|invalid_worker_session)$/.test(msg) ? msg : "invalid_request";
    return c.json({ ok: false, error: safe, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
});

gpuBridge.post("/workers/:id/revoke", async (c) => {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(c.req.param("id"))) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user");
  if (isPostgresRuntime()) await revokePgWorkerSession(getPg(), user.id, c.req.param("id"));
  else {
    const { revokeWorkerSession } = await import("@axyron/gpu-bridge");
    revokeWorkerSession(getDb(), user.id, c.req.param("id"));
  }
  return c.json({ ok: true });
});
