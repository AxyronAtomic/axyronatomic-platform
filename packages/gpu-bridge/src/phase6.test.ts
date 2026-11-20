import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession, authorizeJobForWorker } from "./controller/jobs.ts";
import { claimIdempotentRequest, completeIdempotentRequest, failIdempotentRequest, canonicalPayloadHash, consumeProtocolNonce } from "./communication/idempotency.ts";
import { canonicalize, CanonicalizationError } from "./communication/canonical.ts";

const cfg = { architecture: "decoder", init: "random" as const, tokenizer: { strategy: "train_new" as const }, corpus: { id: "c" }, training: { objective: "causal_lm", maxSteps: 10 } };
function setup() {
  const p = `/tmp/opencode/bridge6-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}
function baseEnv(w: any, j: any, requestId: string, nonce: string, payload: unknown) {
  return { protocol:"axyron.gpu-bridge.v1", type:"job.report", requestId, nonce, ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id, payload, idempotencyKey: requestId };
}

test("Phase6: SHA-256 portable hash (not FNV) and deterministic canonicalization rejects non-JSON values", async () => {
  assert.equal(canonicalize({z:1,a:{b:2}}), canonicalize({a:{b:2},z:1}));
  const h = await canonicalPayloadHash({a:1});
  assert.match(h, /^[a-f0-9]{64}$/);
  assert.throws(() => canonicalize({x: undefined as any}), CanonicalizationError);
  assert.throws(() => canonicalize({x: () => 1} as any), CanonicalizationError);
  assert.throws(() => canonicalize({x: 1n as any}), CanonicalizationError);
  assert.throws(() => canonicalize({x: Infinity} as any), CanonicalizationError);
  const cyc: any = {a:1}; cyc.self = cyc; assert.throws(() => canonicalize(cyc), CanonicalizationError);
});

test("Phase6: two concurrent same-key claims -> one fresh owner, other processing; replay after completion; no overwrite by late owner", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider:"onlinegpu", label:"c" }); registerWorkerSession(db,w.id,{},"h");
  const e = createExperiment(db, adminId, { name:"e", modelConfig:cfg }); const j = createTrainingJob(db, adminId, e.id); authorizeJobForWorker(db,adminId,j.id,w.id);
  const env = baseEnv(w,j,"req-conc-1234567","nonce-conc-12345",{step:1});
  const [a,b] = await Promise.all([claimIdempotentRequest(db,env), claimIdempotentRequest(db,env)]);
  const kinds = [a.kind,b.kind].sort();
  // SQLite serializes; distributed PG requires true atomic claim - not validated here.
  assert.equal(kinds.filter(kind => kind === "fresh").length, 1, JSON.stringify(kinds));
  assert.equal(kinds.filter(kind => kind === "processing").length, 1, JSON.stringify(kinds));
  const owner = (a.kind==="fresh"?a:b.kind==="fresh"?b:null) as any;
  assert.ok(owner?.ownerToken);
  assert.equal(completeIdempotentRequest(db,w.id,env.requestId,owner.ownerToken,200,{ok:true,data:"original"}), true);
  const replay = await claimIdempotentRequest(db,env);
  assert.equal(replay.kind,"replay");
  assert.deepEqual((replay as any).body,{ok:true,data:"original",});
  // late/error from stale owner must not overwrite
  assert.equal(failIdempotentRequest(db,w.id,env.requestId,"stale-owner",500,{ok:false,error:"late"}), false);
  assert.equal(completeIdempotentRequest(db,w.id,env.requestId,"stale-owner",500,{ok:false,error:"late-complete"}), false);
  const replay2 = await claimIdempotentRequest(db,env);
  assert.equal(replay2.kind,"replay");
  assert.equal((replay2 as any).body.data,"original");
  sqlite.close();
});

test("Phase6: different payload same key conflicts; missing/mismatched key policy", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider:"onlinegpu", label:"c" }); registerWorkerSession(db,w.id,{},"h");
  const e = createExperiment(db, adminId, { name:"e", modelConfig:cfg }); const j = createTrainingJob(db, adminId, e.id); authorizeJobForWorker(db,adminId,j.id,w.id);
  const env = baseEnv(w,j,"req-diff-1234567","nonce-diff-12345",{step:1});
  const c1 = await claimIdempotentRequest(db,env); assert.equal(c1.kind,"fresh");
  if(c1.kind==="fresh") failIdempotentRequest(db,w.id,env.requestId,c1.ownerToken,400,{ok:false,error:"bad"}); // terminal
  const diff = await claimIdempotentRequest(db,{...env,nonce:"nonce-diff-99999",payload:{step:2}});
  assert.equal(diff.kind,"conflict");
  const miss = await claimIdempotentRequest(db,{...env,requestId:"req-miss-1234567",nonce:"nonce-miss-12345",idempotencyKey:undefined} as any,{requireIdempotencyKey:true});
  assert.equal(miss.kind,"conflict");
  const bad = await claimIdempotentRequest(db,{...env,requestId:"req-badk-1234567",nonce:"nonce-badk-12345",idempotencyKey:"other"});
  assert.equal(bad.kind,"conflict");
  sqlite.close();
});

test("Phase6: expired lease recovery allows one new owner; completed replay survives lease expiry semantics", async () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider:"onlinegpu", label:"c" }); registerWorkerSession(db,w.id,{},"h");
  const e = createExperiment(db, adminId, { name:"e", modelConfig:cfg }); const j = createTrainingJob(db, adminId, e.id); authorizeJobForWorker(db,adminId,j.id,w.id);
  const env = baseEnv(w,j,"req-lease-123456","nonce-lease-1234",{step:1});
  const c1 = await claimIdempotentRequest(db,env); assert.equal(c1.kind,"fresh"); if(c1.kind==="fresh") assert.equal(c1.recovered,false);
  sqlite.prepare("UPDATE protocol_idempotency SET lease_expires_at=?, record_expires_at=? WHERE request_id=?").run(Date.now()-5000, Date.now()+60000, env.requestId);
  const c2 = await claimIdempotentRequest(db,env); assert.equal(c2.kind,"fresh"); if(c2.kind==="fresh") assert.equal(c2.recovered,true);
  // old owner cannot complete
  if(c1.kind==="fresh") {
    assert.equal(completeIdempotentRequest(db,w.id,env.requestId,c1.ownerToken,200,{ok:true,owner:"old"}), false);
    assert.equal(failIdempotentRequest(db,w.id,env.requestId,c1.ownerToken,500,{ok:false,error:"old-owner"}), false);
  }
  const row = sqlite.prepare("SELECT status,response_json FROM protocol_idempotency WHERE request_id=?").get(env.requestId) as any;
  assert.equal(row.status,"processing"); // old owner fenced out
  if(c2.kind==="fresh") assert.equal(completeIdempotentRequest(db,w.id,env.requestId,c2.ownerToken,200,{ok:true,owner:"new"}), true);
  const replay = await claimIdempotentRequest(db,env); assert.equal(replay.kind,"replay"); assert.equal((replay as any).body.owner,"new");
  sqlite.close();
});

test("Phase10: durable worker nonce is consumed once and rejects replay across connections", () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider:"onlinegpu", label:"nonce-test" });
  registerWorkerSession(db, w.id, {}, "token-hash");
  const nonce = `nonce-${randomUUID()}`;
  const requestId = `request-${randomUUID()}`;
  assert.equal(consumeProtocolNonce(db, w.id, nonce, requestId), true);
  // A duplicate is rejected unless the caller proves it reclaimed the same processing lease.
  assert.equal(consumeProtocolNonce(db, w.id, nonce, requestId), false);
  assert.equal(consumeProtocolNonce(db, w.id, nonce, requestId, 10 * 60_000, true), true);
  // A different request cannot reuse the nonce during its retention window.
  assert.equal(consumeProtocolNonce(db, w.id, nonce, `request-${randomUUID()}`, 10 * 60_000, true), false);
  sqlite.close();
});

