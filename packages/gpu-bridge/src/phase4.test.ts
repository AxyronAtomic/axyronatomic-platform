import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession, authorizeJobForWorker } from "./controller/jobs.ts";
import { claimIdempotentRequest, completeIdempotentRequest } from "./communication/idempotency.ts";
import { parseEnvelope, sanitizeBaseUrl, WORKER_MESSAGE_TYPES } from "./communication/protocol.ts";
import { HttpWorkerClient } from "./transport/http-worker-client.ts";
import { LocalFsObjectStore } from "./storage/persistent.ts";
import { sha256Hex } from "./checkpoints/integrity.ts";

const cfg = { architecture: "decoder", init: "random" as const, tokenizer: { strategy: "train_new" as const }, corpus: { id: "c" }, training: { objective: "causal_lm", maxSteps: 10 } };
function setup() {
  const p = `/tmp/opencode/bridge4-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("job.cancel is coherent in protocol types", () => {
  assert.ok(WORKER_MESSAGE_TYPES.includes("job.cancel" as any));
  const env = parseEnvelope({ protocol: "axyron.gpu-bridge.v1", type: "job.cancel", requestId: "req-cancel-1234", nonce: "nonce-cancel-123", ts: new Date().toISOString(), workerSessionId: "worker-12345678", jobId: "job-12345678", payload: { reason: "test" } });
  assert.equal(env.type, "job.cancel");
});

test("idempotency: same requestId different payload is conflict; same payload returns replay", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const env:any = { protocol:"axyron.gpu-bridge.v1", type:"job.report", requestId:"req-same-123456", nonce:"nonce-same-1234", ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id, payload:{step:1}, idempotencyKey:"req-same-123456" };
  const c1 = await claimIdempotentRequest(db, env);
  assert.equal(c1.kind, "fresh");
  if (c1.kind === "fresh") completeIdempotentRequest(db, w.id, env.requestId, c1.ownerToken, 200, { ok:true, idempotent:true });
  const c2 = await claimIdempotentRequest(db, env);
  assert.equal(c2.kind, "replay");
  assert.equal((await claimIdempotentRequest(db, { ...env, payload:{step:99} })).kind, "conflict");
  sqlite.close();
});

test("HTTPS required except explicit localhost dev mode; redirects not followed", async () => {
  assert.throws(() => sanitizeBaseUrl("http://example.com"), /insecure_base_url_requires_https/);
  assert.equal(sanitizeBaseUrl("http://localhost:8787", true), "http://localhost:8787");
  assert.equal(sanitizeBaseUrl("https://api.example.com/path"), "https://api.example.com");
  const fetchMock:any = async () => ({ ok:false, status:302, json: async()=>({}), text: async()=>"" });
  const c = new HttpWorkerClient({ baseUrl:"https://control.invalid", workerSessionId:"w", workerToken:"t", retries:0 }, fetchMock);
  const r = await c.poll();
  assert.equal(r.error, "redirect_not_allowed");
});

test("transfer manifest/hash mismatch and safe key validation (local mock adapter)", async () => {
  const dir = `/tmp/opencode/store-${randomUUID()}`; const store = new LocalFsObjectStore(dir);
  const bytes = new TextEncoder().encode("data");
  await assert.rejects(() => store.put({ key: "../evil", bytes }), /invalid_object_key/);
  await assert.rejects(() => store.put({ key: "a/b", bytes, sha256: "bad" }), /object_sha_mismatch/);
  const put = await store.put({ key: "a/b", bytes, sha256: sha256Hex(bytes) });
  assert.equal(put.sha256, sha256Hex(bytes));
});

test("authorization rejects unknown/duplicate actions", () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  assert.throws(() => authorizeJobForWorker(db, adminId, j.id, w.id, 60, ["report","rm -rf /"] as any), /unknown_or_unsafe_action/);
  assert.throws(() => authorizeJobForWorker(db, adminId, j.id, w.id, 60, ["report","report"] as any), /duplicate_action/);
  sqlite.close();
});

test("mock cloud multipart contract verifies parts and completes manifest (no real cloud)", async () => {
  const { MockCloudObjectStorage } = await import("./storage/contracts.ts");
  const s = new MockCloudObjectStorage();
  const init = await s.initMultipart("exp/job/ckpt.bin");
  const p1 = new TextEncoder().encode("part1-"); const p2 = new TextEncoder().encode("part2");
  const { sha256Hex } = await import("./checkpoints/integrity.ts");
  await s.putPart({ uploadId: init.uploadId, key: init.key, part: { partNumber: 1, offset: 0, bytes: p1, sha256: sha256Hex(p1) } });
  await s.putPart({ uploadId: init.uploadId, key: init.key, part: { partNumber: 2, offset: p1.byteLength, bytes: p2, sha256: sha256Hex(p2) } });
  const done = await s.completeMultipart({ uploadId: init.uploadId, key: init.key, parts: [{ partNumber: 1, sha256: sha256Hex(p1) }, { partNumber: 2, sha256: sha256Hex(p2) }] });
  assert.equal(done.bytes, p1.byteLength + p2.byteLength);
  assert.ok(await s.getManifest(done.manifestKey));
});
