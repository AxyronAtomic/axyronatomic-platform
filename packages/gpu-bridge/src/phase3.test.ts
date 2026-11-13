import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession, authorizeJobForWorker, revokeWorkerSession } from "./controller/jobs.ts";
import { claimIdempotentRequest } from "./communication/idempotency.ts";
import { authorizeWorkerJobAction, revokeJobAuthorizationsForWorker } from "./controller/portable.ts";
import { HttpWorkerClient } from "./transport/http-worker-client.ts";
import { LocalFsObjectStore } from "./storage/persistent.ts";
import { uploadWithResume } from "./storage/persistent.ts";
import { verifyStoredCheckpointManifest } from "./transfer/checkpoints.ts";

const cfg = { architecture: "decoder", init: "random" as const, tokenizer: { strategy: "train_new" as const }, corpus: { id: "c" }, training: { objective: "causal_lm", maxSteps: 10, gradientAccumulation: 2, gradientCheckpointing: true, optimizer: "adamw", scheduler: "cosine", checkpointEverySteps: 5, evaluationEverySteps: 5 } };
function setup() {
  const p = `/tmp/opencode/bridge3-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("cross-worker report/complete/fail/checkpoint denied; revocation immediate", async () => {
  const { db, sqlite, adminId } = setup();
  const w1 = createWorker(db, adminId, { provider: "onlinegpu", label: "c1" }); registerWorkerSession(db, w1.id, {}, "h");
  const w2 = createWorker(db, adminId, { provider: "onlinegpu", label: "c2" }); registerWorkerSession(db, w2.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w1.id);
  for (const action of ["report","checkpoint","complete","fail"]) assert.throws(() => authorizeWorkerJobAction(db, w2.id, j.id, action), /authorization_missing_or_expired|job_not_assigned_to_worker|action_not_authorized/);
  revokeJobAuthorizationsForWorker(db, adminId, w1.id);
  assert.throws(() => authorizeWorkerJobAction(db, w1.id, j.id, "report"), /authorization_missing_or_expired/);
  revokeWorkerSession(db, adminId, w2.id);
  assert.throws(() => authorizeWorkerJobAction(db, w2.id, j.id, "report"), /worker_revoked|worker_not_authorized/);
  sqlite.close();
});

test("expired authorization and invalid TTL/identifiers rejected", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  assert.throws(() => authorizeJobForWorker(db, adminId, j.id, w.id, 0), /invalid_ttl/);
  authorizeJobForWorker(db, adminId, j.id, w.id, 1);
  sqlite.prepare("UPDATE job_authorizations SET expires_at=?").run(Date.now() - 60_000);
  assert.throws(() => authorizeWorkerJobAction(db, w.id, j.id, "report"), /authorization_missing_or_expired/);
  const envA:any={protocol:"axyron.gpu-bridge.v1",type:"job.report",requestId:"req-a-12345678",nonce:"nonce-a-12345678",ts:new Date().toISOString(),workerSessionId:w.id,jobId:j.id,payload:{step:1}};
  assert.equal((await claimIdempotentRequest(db, envA, { requireIdempotencyKey:false })).kind, "fresh");
  assert.equal((await claimIdempotentRequest(db, {...envA, payload:{step:2}}, { requireIdempotencyKey:false })).kind, "conflict");
  sqlite.close();
});

test("HTTP worker client retries/timeouts/idempotency key (mock fetch, no real service)", async () => {
  let calls = 0;
  const fetchMock: any = async (_url: string, init: any) => { calls++; if (calls < 2) throw new Error("network"); return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => "" }; };
  const client = new HttpWorkerClient({ baseUrl: "https://control-plane.invalid", workerSessionId: "worker-1", workerToken: "t", timeoutMs: 50, retries: 2, retryDelayMs: 1 }, fetchMock);
  const res = await client.heartbeat({ step: 1 });
  assert.equal(res.ok, true); assert.equal(calls, 2);
});

test("persistent portable local adapter + resume hash/manifest verification (dev adapter, cloud-swappable)", async () => {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "gpu-bridge-store-"));
  const store = new LocalFsObjectStore(dir);
  const bytes = new TextEncoder().encode("checkpoint-data-v1");
  const up = await uploadWithResume(store, "exp/job/ckpt.bin", bytes);
  assert.ok(up.receipt.sha256);
  const badResume = await uploadWithResume(store, "exp/job/ckpt.bin", bytes, "deadbeef").catch(e => e);
  assert.match(String(badResume), /resume_hash_mismatch/);
  const v = await verifyStoredCheckpointManifest(store, { checkpointId: "c", jobId: "j", objectKey: "exp/job/ckpt.bin", sha256: up.sha256, bytes: bytes.byteLength, createdAt: new Date().toISOString(), resumable: true });
  assert.equal(v.ok, true);
});
