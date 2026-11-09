import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { auditLog, trainingCheckpoints, trainingExperiments, trainingJobs, workerSessions } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import type { NativeModelConfig } from "../types.ts";
import { validateNativeModelConfig } from "../experiments/config.ts";

export function listWorkers(db: AppDb) { return db.select().from(workerSessions).orderBy(desc(workerSessions.createdAt)).all(); }
export function listExperiments(db: AppDb) { return db.select().from(trainingExperiments).orderBy(desc(trainingExperiments.createdAt)).all(); }
export function listJobs(db: AppDb) { return db.select().from(trainingJobs).orderBy(desc(trainingJobs.createdAt)).all(); }

export function createWorker(db: AppDb, actorUserId: string, input: { provider: string; label: string; hardwareJson?: unknown; capabilities?: string[] }) {
  const id = randomUUID(); const now = new Date();
  db.insert(workerSessions).values({ id, provider: input.provider as any, label: input.label, status: "pending", hardwareJson: JSON.stringify(input.hardwareJson || {}), capabilitiesJson: JSON.stringify(input.capabilities || []), createdAt: now, updatedAt: now }).run();
  db.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "gpu_bridge.worker_created", targetType: "worker_session", targetId: id, metaJson: JSON.stringify({ provider: input.provider }), createdAt: now }).run();
  return { id };
}

export function registerWorkerSession(db: AppDb, id: string, hardware: unknown, tokenHash?: string) {
  const now = new Date();
  db.update(workerSessions).set({ status: "registered", hardwareJson: JSON.stringify(hardware || {}), tokenHash, lastHeartbeatAt: now, updatedAt: now }).where(eq(workerSessions.id, id)).run();
}

export function heartbeatWorker(db: AppDb, id: string, metrics?: unknown) {
  const now = new Date();
  db.update(workerSessions).set({ status: "active", lastHeartbeatAt: now, lastMetricsJson: metrics ? JSON.stringify(metrics) : undefined, updatedAt: now }).where(eq(workerSessions.id, id)).run();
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

export function assignJob(db: AppDb, jobId: string, workerSessionId: string) {
  const now = new Date();
  db.update(trainingJobs).set({ workerSessionId, status: "assigned", updatedAt: now }).where(and(eq(trainingJobs.id, jobId), eq(trainingJobs.status, "queued"))).run();
}

export function updateJobStatus(db: AppDb, jobId: string, status: string, patch: { metrics?: unknown; error?: string; lastCheckpointId?: string } = {}) {
  const now = new Date();
  db.update(trainingJobs).set({ status: status as any, metricsJson: patch.metrics ? JSON.stringify(patch.metrics) : undefined, error: patch.error, lastCheckpointId: patch.lastCheckpointId, updatedAt: now }).where(eq(trainingJobs.id, jobId)).run();
}

export function recordCheckpoint(db: AppDb, input: { jobId: string; step?: number; uri?: string; sha256?: string; bytes?: number; verified: boolean; transferred: boolean; meta?: unknown }) {
  const id = randomUUID(); const now = new Date();
  db.insert(trainingCheckpoints).values({ id, jobId: input.jobId, step: input.step, uri: input.uri, sha256: input.sha256, bytes: input.bytes, verified: input.verified, transferred: input.transferred, metaJson: input.meta ? JSON.stringify(input.meta) : undefined, createdAt: now }).run();
  updateJobStatus(db, input.jobId, "checkpointing", { lastCheckpointId: id });
  return { id };
}
