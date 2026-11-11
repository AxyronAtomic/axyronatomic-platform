import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNotNull, isNull, ne, or } from "drizzle-orm";
import { auditLog, jobAuthorizations, protocolIdempotency, trainingCheckpoints, trainingExperiments, trainingJobs, workerSessions } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import type { NativeModelConfig } from "../types.ts";
import { validateNativeModelConfig } from "../experiments/config.ts";
import { validateAllowedActions } from "../communication/protocol.ts";
import { generateWorkerToken, hashWorkerToken } from "../communication/auth.ts";
import { authorizeWorkerJobAction, revokeJobAuthorizationsForWorker, validateTtlMinutes } from "./portable.ts";

export function listWorkers(db: AppDb) { return db.select().from(workerSessions).orderBy(desc(workerSessions.createdAt)).all(); }
export function listExperiments(db: AppDb) { return db.select().from(trainingExperiments).orderBy(desc(trainingExperiments.createdAt)).all(); }
export function listJobs(db: AppDb) { return db.select().from(trainingJobs).orderBy(desc(trainingJobs.createdAt)).all(); }

export function createWorker(db: AppDb, actorUserId: string, input: { provider: string; label: string; hardwareJson?: unknown; capabilities?: string[] }) {
  const id = randomUUID(); const now = new Date();
  db.insert(workerSessions).values({ id, provider: input.provider as any, label: input.label, status: "pending", readiness: "simulated", hardwareJson: JSON.stringify(input.hardwareJson || {}), capabilitiesJson: JSON.stringify(input.capabilities || []), createdAt: now, updatedAt: now }).run();
  db.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.worker_created", targetType: "worker_session", targetId: id, metaJson: JSON.stringify({ provider: input.provider }), createdAt: now }).run();
  return { id };
}

export function registerWorkerSession(db: AppDb, id: string, hardware: unknown, tokenHash?: string, tokenTtlHours = 24) {
  if (!Number.isInteger(tokenTtlHours) || tokenTtlHours < 1 || tokenTtlHours > 168) throw new Error("invalid_token_ttl");
  const now = new Date(); const tokenExpiresAt = new Date(now.getTime() + tokenTtlHours * 3600_000);
  // Revocation is terminal for this worker identity. Re-enrollment must create a new session.
  const changed = db.update(workerSessions).set({
    status: "registered", readiness: "prepared", hardwareJson: JSON.stringify(hardware || {}),
    tokenHash, tokenExpiresAt, tokenRevokedAt: null as any, lastHeartbeatAt: now, updatedAt: now,
  }).where(and(eq(workerSessions.id, id), ne(workerSessions.status, "revoked"))).run();
  if (Number((changed as any)?.changes ?? 0) !== 1) throw new Error("worker_not_found_or_revoked");
}

export function revokeWorkerSession(db: AppDb, actorUserId: string, id: string) {
  const now = new Date();
  db.transaction((tx) => {
    tx.update(workerSessions).set({ status: "revoked", tokenRevokedAt: now, updatedAt: now }).where(eq(workerSessions.id, id)).run();
    tx.update(jobAuthorizations).set({ revokedAt: now }).where(and(eq(jobAuthorizations.workerSessionId, id), isNull(jobAuthorizations.revokedAt))).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.worker_revoked", targetType: "worker_session", targetId: id, createdAt: now }).run();
  });
}

export function heartbeatWorker(db: AppDb, id: string, metrics?: unknown) {
  const now = new Date();
  const worker = db.select().from(workerSessions).where(eq(workerSessions.id, id)).get();
  if (!worker || !worker.tokenHash || worker.status === "revoked" || worker.tokenRevokedAt) throw new Error("worker_not_authorized");
  if (worker.tokenExpiresAt && worker.tokenExpiresAt <= now) throw new Error("worker_token_expired");
  // Conditional update prevents a heartbeat racing with revocation from restoring an active status.
  const changed = db.update(workerSessions).set({ status: "active", readiness: "connected", lastHeartbeatAt: now, lastMetricsJson: metrics ? JSON.stringify(metrics) : undefined, updatedAt: now })
    .where(and(
      eq(workerSessions.id, id),
      isNotNull(workerSessions.tokenHash),
      isNull(workerSessions.tokenRevokedAt),
      or(eq(workerSessions.status, "registered"), eq(workerSessions.status, "active"), eq(workerSessions.status, "stale"), eq(workerSessions.status, "disconnected")),
      or(isNull(workerSessions.tokenExpiresAt), gt(workerSessions.tokenExpiresAt, now)),
    )).run();
  if ((changed as any)?.changes !== 1) throw new Error("worker_not_authorized");
}

export function createExperiment(db: AppDb, actorUserId: string, input: { name: string; modelConfig: NativeModelConfig; notes?: string }) {
  const issues = validateNativeModelConfig(input.modelConfig);
  if (issues.length) throw new Error(`invalid_model_config:${issues.join(",")}`);
  const id = randomUUID(); const now = new Date();
  db.insert(trainingExperiments).values({ id, name: input.name, status: "draft", modelConfigJson: JSON.stringify(input.modelConfig), notes: input.notes, createdBy: actorUserId, createdAt: now, updatedAt: now }).run();
  db.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.experiment_created", targetType: "training_experiment", targetId: id, createdAt: now }).run();
  return { id };
}

export function createTrainingJob(db: AppDb, actorUserId: string, experimentId: string) {
  const exp = db.select().from(trainingExperiments).where(eq(trainingExperiments.id, experimentId)).get();
  if (!exp) throw new Error("experiment_not_found");
  const id = randomUUID(); const now = new Date();
  db.insert(trainingJobs).values({ id, experimentId, status: "queued", configJson: exp.modelConfigJson, metricsJson: JSON.stringify({}), createdBy: actorUserId, createdAt: now, updatedAt: now }).run();
  db.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.job_queued", targetType: "training_job", targetId: id, createdAt: now }).run();
  return { id };
}

export function authorizeJobForWorker(db: AppDb, actorUserId: string, jobId: string, workerSessionId: string, ttlMinutes = 120, actions = ["poll","heartbeat","report","checkpoint","complete","fail","cancel","accept"]) {
  validateTtlMinutes(ttlMinutes);
  const safeActions = validateAllowedActions(actions);
  const result = db.transaction((tx) => {
    const worker = tx.select().from(workerSessions).where(eq(workerSessions.id, workerSessionId)).get();
    if (!worker || !["registered", "active"].includes(worker.status) || worker.tokenRevokedAt || !worker.tokenHash) throw new Error("worker_not_authorized");
    if (worker.tokenExpiresAt && worker.tokenExpiresAt <= new Date()) throw new Error("worker_token_expired");
    const job = tx.select().from(trainingJobs).where(eq(trainingJobs.id, jobId)).get();
    if (!job) throw new Error("job_not_found");
    if (["completed","failed","canceled"].includes(job.status)) throw new Error("job_not_authorizable");
    if (job.workerSessionId && job.workerSessionId !== workerSessionId) throw new Error("job_already_assigned");
    const id = randomUUID(); const now = new Date(); const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
    // Conditional claim is the final arbiter: concurrent callers cannot overwrite a different worker's claim.
    const claim = tx.update(trainingJobs).set({ workerSessionId, status: job.status === "queued" ? "assigned" : job.status, updatedAt: now })
      .where(and(eq(trainingJobs.id, jobId), or(isNull(trainingJobs.workerSessionId), eq(trainingJobs.workerSessionId, workerSessionId)), eq(trainingJobs.status, job.status))).run();
    if ((claim as any)?.changes !== 1) throw new Error("job_claim_conflict");
    const activeAuthorization = tx.select().from(jobAuthorizations).where(and(eq(jobAuthorizations.jobId, jobId), eq(jobAuthorizations.workerSessionId, workerSessionId), isNull(jobAuthorizations.revokedAt))).get();
    if (activeAuthorization && activeAuthorization.expiresAt > now) throw new Error("job_authorization_already_active");
    tx.insert(jobAuthorizations).values({ id, jobId, workerSessionId, actionsJson: JSON.stringify(safeActions), expiresAt, createdAt: now }).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.job_authorized", targetType: "training_job", targetId: jobId, metaJson: JSON.stringify({ workerSessionId }), createdAt: now }).run();
    return { id, expiresAt };
  });
  return result;
}

const JOB_TRANSITIONS: Record<string, readonly string[]> = {
  queued: ["assigned", "canceled", "failed"],
  assigned: ["assigned", "running", "checkpointing", "paused", "recoverable", "canceled", "failed"],
  running: ["running", "checkpointing", "paused", "recoverable", "completed", "failed", "canceled"],
  checkpointing: ["checkpointing", "running", "paused", "recoverable", "completed", "failed", "canceled"],
  paused: ["paused", "assigned", "running", "canceled", "failed"],
  recoverable: ["recoverable", "assigned", "running", "canceled", "failed"],
  completed: ["completed"],
  failed: ["failed"],
  canceled: ["canceled"],
};

export function updateJobStatus(db: AppDb, jobId: string, status: string, patch: { metrics?: unknown; error?: string; lastCheckpointId?: string } = {}, auth?: { workerSessionId: string; action: string }) {
  return db.transaction((tx) => {
    if (auth) authorizeWorkerJobAction(tx as any, auth.workerSessionId, jobId, auth.action);
    const job = tx.select().from(trainingJobs).where(eq(trainingJobs.id, jobId)).get();
    if (!job) throw new Error("job_not_found");
    if (auth && job.workerSessionId !== auth.workerSessionId) throw new Error("job_not_assigned_to_worker");
    if (!JOB_TRANSITIONS[job.status]?.includes(status)) throw new Error("invalid_job_transition");
    const now = new Date();
    const changed = tx.update(trainingJobs).set({ status: status as any, metricsJson: patch.metrics ? JSON.stringify(patch.metrics) : undefined, error: patch.error, lastCheckpointId: patch.lastCheckpointId, updatedAt: now })
      .where(and(eq(trainingJobs.id, jobId), eq(trainingJobs.status, job.status))).run();
    if ((changed as any)?.changes !== 1) throw new Error("job_status_conflict");
    return { ok: true, status };
  });
}

export function rotateWorkerSessionToken(db: AppDb, actorUserId: string, workerSessionId: string, ttlHours = 24) {
  if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 168) throw new Error("invalid_token_ttl");
  const token = generateWorkerToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000);
  db.transaction((tx) => {
    const worker = tx.select().from(workerSessions).where(eq(workerSessions.id, workerSessionId)).get();
    if (!worker || worker.status === "revoked" || worker.tokenRevokedAt) throw new Error("worker_not_authorized");
    // Revoke and rotate are competing lifecycle transitions. Fence the write so
    // a stale rotation cannot clear a revocation committed after the initial read.
    const changed = tx.update(workerSessions).set({ tokenHash: hashWorkerToken(token), tokenExpiresAt: expiresAt, tokenRevokedAt: null as any, tokenRotatedAt: now, updatedAt: now })
      .where(and(
        eq(workerSessions.id, workerSessionId),
        ne(workerSessions.status, "revoked"),
        isNull(workerSessions.tokenRevokedAt),
      )).run();
    if (Number((changed as any)?.changes ?? 0) !== 1) throw new Error("worker_not_authorized");
    tx.update(jobAuthorizations).set({ revokedAt: now }).where(and(eq(jobAuthorizations.workerSessionId, workerSessionId), isNull(jobAuthorizations.revokedAt))).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.worker_token_rotated", targetType: "worker_session", targetId: workerSessionId, createdAt: now }).run();
  });
  return { token, expiresAt };
}

export function recordCheckpoint(db: AppDb, input: { jobId: string; workerSessionId: string; step?: number; uri?: string; sha256?: string; bytes?: number; verified: boolean; transferred: boolean; meta?: unknown }) {
  return db.transaction((tx) => {
    authorizeWorkerJobAction(tx as any, input.workerSessionId, input.jobId, "checkpoint");
    const job = tx.select().from(trainingJobs).where(eq(trainingJobs.id, input.jobId)).get();
    if (!job) throw new Error("job_not_found");
    if (job.workerSessionId !== input.workerSessionId) throw new Error("job_not_assigned_to_worker");
    if (!JOB_TRANSITIONS[job.status]?.includes("checkpointing")) throw new Error("invalid_job_transition");
    if (input.step !== undefined && (!Number.isSafeInteger(input.step) || input.step < 0)) throw new Error("checkpoint_step_invalid");
    if (input.uri !== undefined && (typeof input.uri !== "string" || input.uri.length < 1 || input.uri.length > 2048 || /[\\0\\r\\n]/.test(input.uri))) throw new Error("checkpoint_uri_invalid");
    if (input.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(input.sha256)) throw new Error("checkpoint_hash_invalid");
    if (input.bytes !== undefined && (!Number.isSafeInteger(input.bytes) || input.bytes < 1)) throw new Error("checkpoint_size_invalid");
    const id = randomUUID(); const now = new Date();
    tx.insert(trainingCheckpoints).values({ id, jobId: input.jobId, step: input.step, uri: input.uri, sha256: input.sha256, bytes: input.bytes, verified: false, transferred: false, metaJson: input.meta ? JSON.stringify(input.meta) : undefined, createdAt: now }).run();
    const changed = tx.update(trainingJobs).set({ status: "checkpointing" as any, lastCheckpointId: id, updatedAt: now })
      .where(and(eq(trainingJobs.id, input.jobId), eq(trainingJobs.status, job.status), eq(trainingJobs.workerSessionId, input.workerSessionId))).run();
    if ((changed as any)?.changes !== 1) throw new Error("job_checkpoint_conflict");
    return { id };
  });
}

export function pollAuthorizedJob(db: AppDb, workerSessionId: string) {
  const now = new Date();
  const worker = db.select().from(workerSessions).where(eq(workerSessions.id, workerSessionId)).get();
  if (!worker) throw new Error("worker_not_found");
  if (!worker.tokenHash || worker.status !== "active" || worker.tokenRevokedAt) throw new Error("worker_not_authorized");
  if (worker.tokenExpiresAt && worker.tokenExpiresAt <= now) throw new Error("worker_token_expired");
  const auths = db.select().from(jobAuthorizations).where(and(eq(jobAuthorizations.workerSessionId, workerSessionId), isNull(jobAuthorizations.revokedAt))).orderBy(desc(jobAuthorizations.createdAt)).all();
  for (const auth of auths) {
    if (auth.expiresAt <= now) continue;
    const actions = JSON.parse(auth.actionsJson) as string[];
    if (!actions.includes("poll") && !actions.includes("report")) continue;
    const job = db.select().from(trainingJobs).where(eq(trainingJobs.id, auth.jobId)).get();
    if (!job) continue;
    if (job.workerSessionId && job.workerSessionId !== workerSessionId) continue;
    if (!["queued","assigned","running","checkpointing","recoverable","paused"].includes(job.status)) continue;
    return { authorizationId: auth.id, job: { id: job.id, status: job.status, config: JSON.parse(job.configJson), metrics: job.metricsJson ? JSON.parse(job.metricsJson) : {}, experimentId: job.experimentId } };
  }
  return null;
}

export { consumeProtocolNonce } from "../communication/idempotency.ts";
