import { and, desc, eq } from "drizzle-orm";
import { auditLog, trainingJobs, workerSessions } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import { parseEnvelope, validateEnvelopeFreshness, assertAllowedWorkerAction, replayKey } from "../communication/protocol.ts";

export class InMemoryReplayGuard {
  private seen = new Set<string>();
  check(key: string) { if (this.seen.has(key)) throw new Error("replay_detected"); this.seen.add(key); }
}

export function authorizeWorkerJob(db: AppDb, workerSessionId: string, jobId: string) {
  const worker = db.select().from(workerSessions).where(eq(workerSessions.id, workerSessionId)).get();
  if (!worker || worker.status === "revoked") throw new Error("worker_not_authorized");
  const job = db.select().from(trainingJobs).where(eq(trainingJobs.id, jobId)).get();
  if (!job) throw new Error("job_not_found");
  if (job.workerSessionId && job.workerSessionId !== workerSessionId) throw new Error("job_not_assigned_to_worker");
  return { worker, job };
}

export function claimNextAuthorizedJob(db: AppDb, workerSessionId: string) {
  const worker = db.select().from(workerSessions).where(eq(workerSessions.id, workerSessionId)).get();
  if (!worker || worker.status === "revoked") throw new Error("worker_not_authorized");
  const job = db.select().from(trainingJobs).where(and(eq(trainingJobs.status, "queued" as any))).orderBy(desc(trainingJobs.createdAt)).get();
  return job || null;
}

export function validateWorkerEnvelope(db: AppDb, replay: InMemoryReplayGuard, input: unknown) {
  const env = parseEnvelope(input);
  validateEnvelopeFreshness(env);
  assertAllowedWorkerAction(env);
  replay.check(replayKey(env));
  const worker = db.select().from(workerSessions).where(eq(workerSessions.id, env.workerSessionId)).get();
  if (!worker || worker.status === "revoked") throw new Error("worker_not_authorized");
  if (env.jobId) authorizeWorkerJob(db, env.workerSessionId, env.jobId);
  db.insert(auditLog).values({ id: replayKey(env).slice(0, 32), actorUserId: null, action: `gpu_bridge.protocol.${env.type}`, targetType: env.jobId ? "training_job" : "worker_session", targetId: env.jobId || env.workerSessionId, metaJson: JSON.stringify({ requestId: env.requestId }), createdAt: new Date() }).run();
  return env;
}
