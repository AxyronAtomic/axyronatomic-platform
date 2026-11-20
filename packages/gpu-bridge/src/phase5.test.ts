import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession, authorizeJobForWorker } from "./controller/jobs.ts";
import { claimIdempotentRequest, completeIdempotentRequest, failIdempotentRequest, abandonIdempotentRequest } from "./communication/idempotency.ts";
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
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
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
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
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
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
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


test("idempotency failure and abandon outcomes are fenced by the active lease", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "onlinegpu", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const base:any = { protocol:"axyron.gpu-bridge.v1", type:"job.report", ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id, payload:{case:"fencing"} };

  const failRequest = { ...base, requestId:"req-fail-valid-12345", nonce:"nonce-fail-valid-1234", idempotencyKey:"req-fail-valid-12345" };
  const failClaim = await claimIdempotentRequest(db, failRequest);
  assert.equal(failClaim.kind, "fresh");
  if (failClaim.kind !== "fresh") throw new Error("expected fresh fail claim");
  assert.equal(failIdempotentRequest(db, w.id, failRequest.requestId, failClaim.ownerToken, 500, { error:"worker_failed" }), true);
  assert.equal(failIdempotentRequest(db, w.id, failRequest.requestId, failClaim.ownerToken, 500, { error:"duplicate" }), false);

  const abandonRequest = { ...base, requestId:"req-abandon-valid-123", nonce:"nonce-abandon-valid-12", idempotencyKey:"req-abandon-valid-123" };
  const abandonClaim = await claimIdempotentRequest(db, abandonRequest);
  assert.equal(abandonClaim.kind, "fresh");
  if (abandonClaim.kind !== "fresh") throw new Error("expected fresh abandon claim");
  assert.equal(abandonIdempotentRequest(db, w.id, abandonRequest.requestId, abandonClaim.ownerToken), true);
  assert.equal(abandonIdempotentRequest(db, w.id, abandonRequest.requestId, abandonClaim.ownerToken), false);
  const afterAbandon = await claimIdempotentRequest(db, abandonRequest);
  assert.equal(afterAbandon.kind, "fresh");

  const expiredFailRequest = { ...base, requestId:"req-fail-expired-123", nonce:"nonce-fail-expired-12", idempotencyKey:"req-fail-expired-123" };
  const expiredFailClaim = await claimIdempotentRequest(db, expiredFailRequest);
  assert.equal(expiredFailClaim.kind, "fresh");
  if (expiredFailClaim.kind !== "fresh") throw new Error("expected fresh expired-fail claim");
  sqlite.prepare("UPDATE protocol_idempotency SET lease_expires_at=? WHERE request_id=?").run(Date.now()-1000, expiredFailRequest.requestId);
  assert.equal(failIdempotentRequest(db, w.id, expiredFailRequest.requestId, expiredFailClaim.ownerToken, 500, { error:"late_failure" }), false);

  const expiredCompleteRequest = { ...base, requestId:"req-complete-expired-1", nonce:"nonce-complete-expired", idempotencyKey:"req-complete-expired-1" };
  const expiredCompleteClaim = await claimIdempotentRequest(db, expiredCompleteRequest);
  assert.equal(expiredCompleteClaim.kind, "fresh");
  if (expiredCompleteClaim.kind !== "fresh") throw new Error("expected fresh expired-complete claim");
  sqlite.prepare("UPDATE protocol_idempotency SET lease_expires_at=? WHERE request_id=?").run(Date.now()-1000, expiredCompleteRequest.requestId);
  assert.equal(completeIdempotentRequest(db, w.id, expiredCompleteRequest.requestId, expiredCompleteClaim.ownerToken, 200, { ok:true, late:true }), false);

  const expiredAbandonRequest = { ...base, requestId:"req-abandon-expired-12", nonce:"nonce-abandon-expired-1", idempotencyKey:"req-abandon-expired-12" };
  const expiredAbandonClaim = await claimIdempotentRequest(db, expiredAbandonRequest);
  assert.equal(expiredAbandonClaim.kind, "fresh");
  if (expiredAbandonClaim.kind !== "fresh") throw new Error("expected fresh expired-abandon claim");
  sqlite.prepare("UPDATE protocol_idempotency SET lease_expires_at=? WHERE request_id=?").run(Date.now()-1000, expiredAbandonRequest.requestId);
  assert.equal(abandonIdempotentRequest(db, w.id, expiredAbandonRequest.requestId, expiredAbandonClaim.ownerToken), false);

  // A nonce is single-use per worker session, even when the requestId changes.
  const nonceOwnerRequest = { ...base, requestId:"req-nonce-owner-12345", nonce:"nonce-reused-123456", idempotencyKey:"req-nonce-owner-12345" };
  const nonceOwnerClaim = await claimIdempotentRequest(db, nonceOwnerRequest);
  assert.equal(nonceOwnerClaim.kind, "fresh");
  const nonceReplayRequest = { ...base, requestId:"req-nonce-replay-12345", nonce:"nonce-reused-123456", idempotencyKey:"req-nonce-replay-12345" };
  const nonceReplayClaim = await claimIdempotentRequest(db, nonceReplayRequest);
  assert.deepEqual(nonceReplayClaim, { kind: "conflict", reason: "idempotency_nonce_conflict" });

  sqlite.close();
});
