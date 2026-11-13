import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession } from "./controller/jobs.ts";
import { InMemoryReplayGuard, validateWorkerEnvelope, authorizeWorkerJobAction } from "./controller/portable.ts";
import { parseEnvelope } from "./communication/protocol.ts";
import { InMemoryObjectStore } from "./storage/objects.ts";
import { putCheckpointObject, verifyStoredCheckpointManifest, resumableParts } from "./transfer/checkpoints.ts";
import { onlinegpuAdapter } from "./adapters/providers.ts";
import { SimulatedHttpPollingTransport } from "./transport/http-poll.ts";

const cfg = { architecture: "decoder", init: "random" as const, parameterCountTarget: "dev-small", tokenizer: { strategy: "train_new" as const }, corpus: { id: "c" }, training: { objective: "causal_lm", maxSteps: 10, gradientAccumulation: 4, gradientCheckpointing: true, optimizer: "adamw", learningRate: 0.0002, scheduler: "cosine", precision: "bf16-if-available", checkpointEverySteps: 5, evaluationEverySteps: 5 } };
function setup() {
  const p = `/tmp/opencode/bridge2-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("protocol validates HTTPS-polled envelope, freshness, replay and job authorization", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, { gpu_name: "Authorized GPU" }, "hash");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  const { authorizeJobForWorker } = await import("./controller/jobs.ts");
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const env = { protocol: "axyron.gpu-bridge.v1", type: "job.report", requestId: "req-12345678", nonce: "nonce-12345678", ts: new Date().toISOString(), workerSessionId: w.id, jobId: j.id, payload: { step: 1 } };
  const replay = new InMemoryReplayGuard();
  assert.equal(validateWorkerEnvelope(db, replay, env).type, "job.report");
  assert.throws(() => validateWorkerEnvelope(db, replay, env), /replay_detected/);
  assert.throws(() => parseEnvelope({ ...env, type: "rm -rf /" }), /Invalid/);
  sqlite.close();
});

test("portable object storage + resumable checkpoint verification", async () => {
  const store = new InMemoryObjectStore();
  const bytes = new TextEncoder().encode("checkpoint-partial-bytes");
  const put = await putCheckpointObject(store, "exp1/job1/ckpt-1.bin", bytes);
  const ok = await verifyStoredCheckpointManifest(store, { checkpointId: "c1", jobId: "j1", objectKey: "exp1/job1/ckpt-1.bin", sha256: put.sha256, bytes: bytes.byteLength, createdAt: new Date().toISOString(), resumable: true });
  assert.equal(ok.ok, true);
  const bad = await verifyStoredCheckpointManifest(store, { checkpointId: "c1", jobId: "j1", objectKey: "exp1/job1/ckpt-1.bin", sha256: "bad", bytes: bytes.byteLength, createdAt: new Date().toISOString(), resumable: true });
  assert.equal(bad.ok, false);
  assert.deepEqual(resumableParts(10, 4).map(p => p.index), [0,1,2]);
});

test("onlinegpu adapter normalizes hardware and transport mock is isolated", async () => {
  const hw = onlinegpuAdapter.normalizeHardware({ gpu_name: "Authorized GPU", vram_mb: 16384, cuda_version: "12.4", torch: "2.4.0" });
  assert.equal(hw.gpuName, "Authorized GPU"); assert.equal(hw.vramMb, 16384);
  const transport = new SimulatedHttpPollingTransport([{ ok: true, job: null }]);
  assert.deepEqual(await transport.poll("x", "w"), { ok: true, job: null });
  await transport.report("x", { type: "worker.heartbeat" });
  assert.equal(transport.sent.length, 1);
});

test("worker job authorization blocks cross-worker access", async () => {
  const { db, sqlite, adminId } = setup();
  const w1 = createWorker(db, adminId, { provider: "onlinegpu", label: "c1" }); registerWorkerSession(db, w1.id, {}, "h");
  const w2 = createWorker(db, adminId, { provider: "onlinegpu", label: "c2" }); registerWorkerSession(db, w2.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  const { trainingJobs } = await import("@axyron/db"); const { eq } = await import("drizzle-orm");
  db.update(trainingJobs).set({ workerSessionId: w1.id } as any).where(eq(trainingJobs.id, j.id)).run();
  const { authorizeJobForWorker } = await import("./controller/jobs.ts");
  authorizeJobForWorker(db, adminId, j.id, w1.id);
  assert.throws(() => authorizeWorkerJobAction(db, w2.id, j.id, "report"), /job_authorization_missing_or_expired|job_not_assigned_to_worker/);
  sqlite.close();
});
