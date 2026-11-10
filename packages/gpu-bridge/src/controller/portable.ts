import { and, eq, gt, isNull, lt } from "drizzle-orm";
import { auditLog, jobAuthorizations, protocolReplayNonces, trainingJobs, workerSessions } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import { createHash, randomUUID } from "node:crypto";
import { parseEnvelope, validateEnvelopeFreshness, assertAllowedWorkerAction } from "../communication/protocol.ts";
import { canonicalize } from "../communication/canonical.ts";

export class InMemoryReplayGuard {
  private seen = new Set<string>();
  check(key: string) { if (this.seen.has(key)) throw new Error("replay_detected"); this.seen.add(key); }
}
function sha256Sync(s: string) { return createHash("sha256").update(s).digest("hex"); }
function replayKeySync(env: { workerSessionId: string; nonce: string; requestId: string; type: string; payload: unknown }) {
  return sha256Sync(`${env.workerSessionId}:${env.nonce}:${env.requestId}:${env.type}:${sha256Sync(canonicalize(env.payload ?? null))}`);
}

const MAX_TTL_MINUTES = 24 * 60;
export function validateTtlMinutes(ttlMinutes: number) {
  if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > MAX_TTL_MINUTES) throw new Error("invalid_ttl");
}
export function validateIdentifier(id: string | undefined, name: string) {
  if (!id || typeof id !== "string" || id.length < 3 || id.length > 128 || /[\0\n\r]/.test(id)) throw new Error(`invalid_${name}`);
}

export function assertWorkerActive(worker: { status: string; tokenRevokedAt?: Date | null; tokenExpiresAt?: Date | null }) {
  if (worker.status === "revoked") throw new Error("worker_revoked");
  if (!["registered", "active"].includes(worker.status)) throw new Error("worker_not_active");
  if (worker.tokenRevokedAt) throw new Error("worker_token_revoked");
  if (worker.tokenExpiresAt && worker.tokenExpiresAt <= new Date()) throw new Error("worker_token_expired");
}

export function getActiveJobAuthorization(db: AppDb, workerSessionId: string, jobId: string) {
  const now = new Date();
  return db.select().from(jobAuthorizations).where(and(
    eq(jobAuthorizations.workerSessionId, workerSessionId),
    eq(jobAuthorizations.jobId, jobId),
    isNull(jobAuthorizations.revokedAt),
    gt(jobAuthorizations.expiresAt, now),
  )).get();
}

export function authorizeWorkerJobAction(db: AppDb, workerSessionId: string, jobId: string, action: string) {
  validateIdentifier(workerSessionId, "worker_session_id"); validateIdentifier(jobId, "job_id"); validateIdentifier(action, "action");
  const worker = db.select().from(workerSessions).where(eq(workerSessions.id, workerSessionId)).get();
  if (!worker) throw new Error("worker_not_found");
  assertWorkerActive(worker);
  const job = db.select().from(trainingJobs).where(eq(trainingJobs.id, jobId)).get();
  if (!job) throw new Error("job_not_found");
  if (job.workerSessionId && job.workerSessionId !== workerSessionId) throw new Error("job_not_assigned_to_worker");
  const auth = getActiveJobAuthorization(db, workerSessionId, jobId);
  if (!auth) throw new Error("job_authorization_missing_or_expired");
  const actions = JSON.parse(auth.actionsJson) as string[];
  if (!actions.includes(action)) throw new Error("action_not_authorized");
  return { worker, job, auth };
}
// backward-compatible alias
export const authorizeWorkerJob = (db: AppDb, workerSessionId: string, jobId: string) => authorizeWorkerJobAction(db, workerSessionId, jobId, "report");

export function revokeJobAuthorization(db: AppDb, actorUserId: string, authorizationId: string) {
  const now = new Date();
  db.update(jobAuthorizations).set({ revokedAt: now }).where(and(eq(jobAuthorizations.id, authorizationId), isNull(jobAuthorizations.revokedAt))).run();
  db.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.job_auth_revoked", targetType: "job_authorization", targetId: authorizationId, createdAt: now }).run();
}

export function revokeJobAuthorizationsForWorker(db: AppDb, actorUserId: string | null, workerSessionId: string) {
  const now = new Date();
  db.update(jobAuthorizations).set({ revokedAt: now }).where(and(eq(jobAuthorizations.workerSessionId, workerSessionId), isNull(jobAuthorizations.revokedAt))).run();
  db.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.job_auth_revoked_worker", targetType: "worker_session", targetId: workerSessionId, createdAt: now }).run();
}

export function consumeProtocolNonceDurably(db: AppDb, workerSessionId: string, nonce: string, requestId: string, retentionMs = 10 * 60_000) {
  validateIdentifier(workerSessionId, "worker_session_id");
  validateIdentifier(nonce, "nonce");
  validateIdentifier(requestId, "request_id");
  if (!Number.isSafeInteger(retentionMs) || retentionMs < 60_000 || retentionMs > 24 * 60 * 60_000) throw new Error("invalid_nonce_retention");
  const now = new Date();
  try {
    return db.transaction((tx) => {
      tx.delete(protocolReplayNonces).where(lt(protocolReplayNonces.expiresAt, now)).run();
      tx.insert(protocolReplayNonces).values({
        id: randomUUID(),
        workerSessionId,
        nonce,
        requestId,
        expiresAt: new Date(now.getTime() + retentionMs),
        createdAt: now,
      }).run();
      return true;
    });
  } catch {
    // A unique worker+nonce collision is a replay; fail closed for any storage error.
    return false;
  }
}

export function validateWorkerEnvelope(db: AppDb, replay: InMemoryReplayGuard, input: unknown) {
  const env = parseEnvelope(input);
  validateEnvelopeFreshness(env);
  assertAllowedWorkerAction(env);
  const rk = replayKeySync(env);
  if (!consumeProtocolNonceDurably(db, env.workerSessionId, env.nonce, env.requestId)) throw new Error("replay_detected");
  replay.check(rk);
  const action = env.type.startsWith("job.") ? (env.type === "job.accept" ? "report" : env.type.replace("job.", "")) : env.type.replace("worker.", "");
  if (env.jobId) authorizeWorkerJobAction(db, env.workerSessionId, env.jobId, action);
  else {
    const worker = db.select().from(workerSessions).where(eq(workerSessions.id, env.workerSessionId)).get();
    if (!worker) throw new Error("worker_not_found"); assertWorkerActive(worker);
  }
  db.insert(auditLog).values({ id: rk.slice(0, 32), actorUserId: null, action: `gpu_bridge.protocol.${env.type}`, targetType: env.jobId ? "training_job" : "worker_session", targetId: env.jobId || env.workerSessionId, metaJson: JSON.stringify({ requestId: env.requestId }), createdAt: new Date() }).run();
  return env;
}
