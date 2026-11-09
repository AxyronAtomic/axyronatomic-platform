import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createExperiment, createTrainingJob, createWorker, registerWorkerSession, authorizeJobForWorker } from "./controller/jobs.ts";
import { claimIdempotentRequest } from "./communication/idempotency.ts";
import { canonicalize } from "./communication/canonical.ts";

const cfg = { architecture: "decoder", init: "random" as const, tokenizer: { strategy: "train_new" as const }, corpus: { id: "c" }, training: { objective: "causal_lm", maxSteps: 10 } };
function setup() {
  const p = `/tmp/opencode/bridge5-${randomUUID()}.sqlite`; try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@x`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("idempotency key mismatch, property order canonicalization, processing lease recovery", () => {
  const { db, sqlite, adminId } = setup();
  const w = createWorker(db, adminId, { provider: "colab", label: "c" }); registerWorkerSession(db, w.id, {}, "h");
  const e = createExperiment(db, adminId, { name: "e", modelConfig: cfg }); const j = createTrainingJob(db, adminId, e.id);
  authorizeJobForWorker(db, adminId, j.id, w.id);
  const base:any = { protocol:"axyron.gpu-bridge.v1", type:"job.report", requestId:"req-order-123456", nonce:"nonce-order-1234", ts:new Date().toISOString(), workerSessionId:w.id, jobId:j.id };
  assert.equal(canonicalize({b:1,a:2}), canonicalize({a:2,b:1}));
  const c1 = claimIdempotentRequest(db, { ...base, payload:{a:1,b:2} });
  assert.equal(c1.kind, "fresh");
  // force processing lease expired
  sqlite.prepare("UPDATE protocol_idempotency SET status='processing', expires_at=? WHERE request_id=?").run(Date.now()-1000, base.requestId);
  const c2 = claimIdempotentRequest(db, { ...base, payload:{b:2,a:1} }); // same canonical payload
  assert.equal(c2.kind, "fresh");
  const mismatch = claimIdempotentRequest(db, { ...base, requestId:"req-mismatch-123", nonce:"nonce-mismatch-1", idempotencyKey:"different-key", payload:{} });
  assert.equal(mismatch.kind, "conflict");
  sqlite.close();
});
