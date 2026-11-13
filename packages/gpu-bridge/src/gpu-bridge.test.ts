import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, heartbeatWorker, recordCheckpoint, registerWorkerSession } from "./controller/jobs.ts";
import { parseNvidiaSmiFixture, validateHardwareReport } from "./hardware/detect.ts";
import { sha256Hex, verifyCheckpoint } from "./checkpoints/integrity.ts";
import { nextStateOnDisconnect } from "./recovery/reconnect.ts";
import { generateWorkerToken, hashWorkerToken, verifyWorkerToken } from "./communication/auth.ts";

const cfg = { architecture: "transformer-decoder", init: "random" as const, tokenizer: { strategy: "train_new" as const }, corpus: { id: "corpus-1" }, training: { objective: "causal_lm", maxSteps: 10 } };

function setup() {
  const p = `/tmp/opencode/axyron-bridge-${randomUUID()}.sqlite`;
  try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@test.local`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("job/session/experiment registration and status flow", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "onlinegpu-1" });
  registerWorkerSession(db, w.id, { gpuName: "T4", cudaVersion: "12.1" }, hashWorkerToken("t"));
  heartbeatWorker(db, w.id, { loss: 1.2 });
  const e = createExperiment(db, adminId, { name: "exp", modelConfig: cfg });
  const j = createTrainingJob(db, adminId, e.id);
  const { authorizeJobForWorker } = await import("./controller/jobs.ts");
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const ck = recordCheckpoint(db, { jobId: j.id, workerSessionId: w.id, step: 1, sha256: sha256Hex("abc"), verified: true, transferred: false });
  assert.ok(w.id && e.id && j.id && ck.id);
  sqlite.close();
});

test("hardware detection via fixture", () => {
  const hw = parseNvidiaSmiFixture("GPU Name: Tesla T4\nVRAM MB: 15360\nCUDA Version: 12.4\n");
  assert.equal(hw.gpuName, "Tesla T4");
  assert.deepEqual(validateHardwareReport(hw), []);
});

test("checkpoint integrity/hash", () => {
  const data = Buffer.from("checkpoint-bytes");
  const hash = sha256Hex(data);
  assert.equal(verifyCheckpoint(hash, data).ok, true);
  assert.equal(verifyCheckpoint(hash, Buffer.from("tampered")).ok, false);
});

test("disconnect/reconnect recovery decision", () => {
  assert.equal(nextStateOnDisconnect("running", true), "recoverable");
  assert.equal(nextStateOnDisconnect("running", false), "failed");
  assert.equal(nextStateOnDisconnect("completed", false), "completed");
});

test("worker token auth hash", () => {
  const t = generateWorkerToken(); const h = hashWorkerToken(t);
  assert.equal(verifyWorkerToken(t, h), true);
  assert.equal(verifyWorkerToken(t + "x", h), false);
});

test("rejects forbidden base-weight init config", () => {
  const { db, sqlite, adminId } = setup();
  assert.throws(() => createExperiment(db, adminId, { name: "bad", modelConfig: { ...cfg, forbiddenBaseWeights: ["Qwen/Qwen2.5-7B-Instruct"] } }));
  sqlite.close();
});
