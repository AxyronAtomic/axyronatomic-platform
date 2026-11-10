import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession, authorizeJobForWorker } from "./controller/jobs.ts";
import { claimIdempotentRequest, completeIdempotentRequest } from "./communication/idempotency.ts";
import { canonicalize } from "./communication/canonical.ts";

const cfg = { architecture: "decoder", init: "random" as const, tokenizer: { strategy: "train_new" as const }, corpus: { id: "c" }, training: { objective: "causal_lm", maxSteps: 10 } };
function setup() {
  const p = `/tmp/opencode/bridge5-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("idempotency key required/mismatch, property order canonicalization, expired lease recovery with fencing", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "colab", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const base:any = { protocol:"axyron.gpu-bridge.v1", type:"job.report", requestId:"req-order-123456", nonce:"nonce-order-1234", ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id };
  assert.equal(canonicalize({b:1,a:2}), canonicalize({a:2,b:1}));
  const c1 = await claimIdempotentRequest(db, { ...base, idempotencyKey: base.requestId, payload:{a:1,b:2} });
  assert.equal(c1.kind, "fresh");
  // force processing lease expired; keep same identity
  sqlite.prepare("UPDATE protocol_idempotency SET status='processing', lease_expires_at=?, record_expires_at=? WHERE request_id=?").run(Date.now()-1000, Date.now()+60000, base.requestId);
  const c2 = await claimIdempotentRequest(db, { ...base, idempotencyKey: base.requestId, payload:{b:2,a:1} }); // same canonical payload
  assert.equal(c2.kind, "fresh");
  if (c2.kind === "fresh") assert.equal(completeIdempotentRequest(db, w.id, base.requestId, c2.ownerToken, 200, { ok:true, replayable:true }), true);
  const replay = await claimIdempotentRequest(db, { ...base, idempotencyKey: base.requestId, payload:{b:2,a:1} });
  assert.equal(replay.kind, "replay");
  const mismatch = await claimIdempotentRequest(db, { ...base, requestId:"req-mismatch-123", nonce:"nonce-mismatch-1", idempotencyKey:"different-key", payload:{} });
  assert.equal(mismatch.kind, "conflict");
  sqlite.close();
});

test("concurrent lease claims on same SQLite file: only one fresh owner", async () => {
  const p = `/tmp/opencode/bridge5c-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  const w = createWorker(db, adminId, { provider: "colab", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w.id);
  sqlite.close();
  const env:any = { protocol:"axyron.gpu-bridge.v1", type:"job.report", requestId:"req-concurrent-12345", nonce:"nonce-concurrent-12", ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id, idempotencyKey:"req-concurrent-12345", payload:{step:1} };
  const claims = await Promise.all(Array.from({length:8}, async () => {
    const { db: d2, sqlite: s2 } = createDb(p);
    try { return await claimIdempotentRequest(d2, env); } finally { s2.close(); }
  }));
  const fresh = claims.filter(c=>c.kind==="fresh");
  assert.equal(fresh.length, 1, JSON.stringify(claims.map(c=>c.kind)));
  try { fs.unlinkSync(p); } catch {}
});

test("late owner cannot overwrite completed fenced result", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "colab", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const base:any = { protocol:"axyron.gpu-bridge.v1", type:"job.report", requestId:"req-fence-1234567", nonce:"nonce-fence-12345", ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id, idempotencyKey:"req-fence-1234567", payload:{x:1} };
  const c1 = await claimIdempotentRequest(db, base); assert.equal(c1.kind, "fresh");
  sqlite.prepare("UPDATE protocol_idempotency SET status='processing', lease_expires_at=?, owner_token=? WHERE request_id=?").run(Date.now()-1000, 'stale-owner', base.requestId);
  const c2 = await claimIdempotentRequest(db, base); assert.equal(c2.kind, "fresh");
  if (c2.kind !== "fresh") throw new Error("expected fresh");
  assert.equal(completeIdempotentRequest(db, w.id, base.requestId, c2.ownerToken, 200, { ok:true, owner:"new" }), true);
  // stale owner attempts completion must not overwrite and must report that fencing rejected it
  assert.equal(completeIdempotentRequest(db, w.id, base.requestId, "stale-owner", 500, { ok:false, owner:"stale" }), false);
  const row = db.select().from((await import("@axyron/db")).protocolIdempotency).where((await import("drizzle-orm")).eq((await import("@axyron/db")).protocolIdempotency.requestId, base.requestId)).get() as any;
  assert.equal(row.status, "completed");
  assert.match(row.responseJson, /"owner":"new"/);
  sqlite.close();
});
