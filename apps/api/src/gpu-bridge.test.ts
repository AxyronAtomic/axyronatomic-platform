import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { hashPassword, makeToken } from "./lib/auth.ts";
import { auditLog, protocolIdempotency, sessions, trainingCheckpoints, users, workerSessions } from "@axyron/db";

function setup() {
  state.sqlite.exec("PRAGMA foreign_keys=OFF; DELETE FROM protocol_idempotency; DELETE FROM protocol_replay_nonces; DELETE FROM job_authorizations; DELETE FROM training_checkpoints; DELETE FROM training_jobs; DELETE FROM training_experiments; DELETE FROM worker_sessions; PRAGMA foreign_keys=ON;");
}
function createUser(role: "admin"|"user") {
  const id = randomUUID(); const now = new Date(); const token = makeToken();
  state.db.insert(users).values({ id, email: `${role}-${id}@test.local`, passwordHash: hashPassword("12345678Aa!"), role, status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  state.db.insert(sessions).values({ id: randomUUID(), userId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now()+3600000), createdAt: now }).run();
  return { token };
}
const modelConfig = { architecture: "decoder", init: "random", tokenizer: { strategy: "train_new" }, corpus: { id: "c" }, training: { objective: "causal_lm", gradientAccumulation: 2, gradientCheckpointing: true, optimizer: "adamw", scheduler: "cosine", checkpointEverySteps: 5, evaluationEverySteps: 5 } };
async function jpost(path: string, token: string, body: unknown, extra: Record<string,string> = {}) {
  const res = await app.request(path, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  return { res, json: await res.json().catch(() => ({})) as any };
}

test("privileged GPU bridge requests write start and completion audit records", async () => {
  setup();
  const admin = createUser("admin");
  const before = state.db.select().from(auditLog).all().length;
  const res = await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${admin.token}` } });
  assert.equal(res.status, 200);
  const records = state.db.select().from(auditLog).all().slice(before);
  assert.ok(records.some((row: { action: string; targetId: string | null }) => row.action === "admin.request_started" && row.targetId === "/api/admin/gpu-bridge/summary"));
  assert.ok(records.some((row: { action: string; targetId: string | null }) => row.action === "admin.request_completed" && row.targetId === "/api/admin/gpu-bridge/summary"));
});

test("gpu bridge admin endpoints require admin and support mocked flow", async () => {
  setup();
  const admin = createUser("admin"); const user = createUser("user");
  assert.equal((await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${user.token}` } })).status, 403);
  const w = await jpost("/api/admin/gpu-bridge/workers", admin.token, { provider: "onlinegpu", label: "og1" });
  const reg = await jpost(`/api/admin/gpu-bridge/workers/${w.json.id}/register`, admin.token, { hardware: { gpu_name: "authorized-gpu", vram_mb: 16384, cuda_version: "12.4" } });
  assert.equal(reg.res.status, 200);
  const e = await jpost("/api/admin/gpu-bridge/experiments", admin.token, { name: "e1", modelConfig });
  const job = await jpost("/api/admin/gpu-bridge/jobs", admin.token, { experimentId: e.json.id });
  await jpost(`/api/admin/gpu-bridge/jobs/${job.json.id}/authorize`, admin.token, { workerSessionId: w.json.id });
  const sum = await (await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${admin.token}` } })).json() as any;
  assert.equal(sum.realExternalGpuValidated, false); assert.ok(sum.workers.length >= 1); assert.ok(sum.jobs.length >= 1);
  assert.ok(sum.workers.every((worker: Record<string, unknown>) => !("tokenHash" in worker)), "worker credential hashes must never appear in admin summaries");
});

test("worker protocol blocks cross-worker, revoked and expired authorization (simulated)", async () => {
  setup(); const admin = createUser("admin");
  const w1 = await jpost("/api/admin/gpu-bridge/workers", admin.token, { provider: "onlinegpu", label: "og1" });
  const w2 = await jpost("/api/admin/gpu-bridge/workers", admin.token, { provider: "onlinegpu", label: "og2" });
  const r1 = await jpost(`/api/admin/gpu-bridge/workers/${w1.json.id}/register`, admin.token, {});
  const r2 = await jpost(`/api/admin/gpu-bridge/workers/${w2.json.id}/register`, admin.token, {});
  const e = await jpost("/api/admin/gpu-bridge/experiments", admin.token, { name: "e1", modelConfig });
  const j = await jpost("/api/admin/gpu-bridge/jobs", admin.token, { experimentId: e.json.id });
  await jpost(`/api/admin/gpu-bridge/jobs/${j.json.id}/authorize`, admin.token, { workerSessionId: w1.json.id });
  const mkEnv = (workerId: string, type: string, nonce: string) => ({ protocol: "axyron.gpu-bridge.v1", type, requestId: `req-${nonce}`, nonce, ts: new Date().toISOString(), workerSessionId: workerId, jobId: j.json.id, payload: { step: 1 } });
  const h2 = (nonce:string) => ({ authorization: `Bearer ${r2.json.workerTokenOnce}`, "x-worker-session-id": w2.json.id, "content-type": "application/json", "idempotency-key": `req-${nonce}` });
  const cross = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: h2('nonce-cross-123456'), body: JSON.stringify(mkEnv(w2.json.id, "job.report", "nonce-cross-123456")) });
  assert.equal(cross.status, 403);
  const h1 = (nonce:string) => ({ authorization: `Bearer ${r1.json.workerTokenOnce}`, "x-worker-session-id": w1.json.id, "content-type": "application/json", "idempotency-key": `req-${nonce}` });
  const ok = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: h1('nonce-ok-123456'), body: JSON.stringify(mkEnv(w1.json.id, "job.report", "nonce-ok-123456")) });
  assert.equal(ok.status, 200);
  // Exact retries use the cached idempotent response and do not re-run the action.
  const exactRetry = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: h1('nonce-ok-123456'), body: JSON.stringify(mkEnv(w1.json.id, "job.report", "nonce-ok-123456")) });
  assert.equal(exactRetry.status, 200);
  // Even if the short-lived idempotency row is gone, durable nonce retention
  // blocks a different request from replaying the same worker nonce.
  state.sqlite.prepare("DELETE FROM protocol_idempotency WHERE worker_session_id=? AND request_id=?").run(w1.json.id, "req-nonce-ok-123456");
  const reusedNonceEnv = { ...mkEnv(w1.json.id, "job.report", "nonce-ok-123456"), requestId: "req-new-request-123456" };
  const reusedNonce = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: { ...h1('nonce-ok-123456'), "idempotency-key": reusedNonceEnv.requestId }, body: JSON.stringify(reusedNonceEnv) });
  assert.equal(reusedNonce.status, 409);
  assert.equal((await reusedNonce.json() as any).error, "replay_detected");
  // revoke worker 2 and ensure denied
  await jpost(`/api/admin/gpu-bridge/workers/${w2.json.id}/revoke`, admin.token, {});
  const revoked = await app.request("/api/gpu-bridge/worker/poll", { method: "POST", headers: h2('poll-revoked-12345'), body: JSON.stringify({}) });
  assert.ok([401,403].includes(revoked.status));
  const revokedReport = await app.request("/api/gpu-bridge/worker/report", {
    method: "POST", headers: h2('report-revoked-12345'),
    body: JSON.stringify({ protocol: "axyron.gpu-bridge.v1", type: "worker.heartbeat", requestId: "req-report-revoked-12345", nonce: "nonce-report-revoked-12345", ts: new Date().toISOString(), workerSessionId: w2.json.id, payload: {} }),
  });
  assert.equal(revokedReport.status, 403);
  // A revoked identity must not be reactivated by the registration endpoint.
  const reRegister = await jpost(`/api/admin/gpu-bridge/workers/${w2.json.id}/register`, admin.token, {});
  assert.ok(reRegister.res.status >= 400);
  const revokedRow = state.db.select().from(workerSessions).where((await import("drizzle-orm")).eq(workerSessions.id, w2.json.id)).get();
  assert.equal(revokedRow?.status, "revoked");
  assert.ok(revokedRow?.tokenRevokedAt);
  // Token rotation must never resurrect a revoked worker identity.
  const rotateRevoked = await jpost(`/api/admin/gpu-bridge/workers/${w2.json.id}/rotate-token`, admin.token, {});
  assert.ok(rotateRevoked.res.status >= 400);
  const stillRevoked = state.db.select().from(workerSessions).where((await import("drizzle-orm")).eq(workerSessions.id, w2.json.id)).get();
  assert.equal(stillRevoked?.status, "revoked");
  assert.ok(stillRevoked?.tokenRevokedAt);
  // expire auth for w1
  state.sqlite.prepare("UPDATE job_authorizations SET expires_at=? WHERE worker_session_id=?").run(Date.now() - 60_000, w1.json.id);
  const expired = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: h1('nonce-exp-123456'), body: JSON.stringify(mkEnv(w1.json.id, "job.complete", "nonce-exp-123456")) });
  assert.ok([403,410].includes(expired.status));
});

test("gpu bridge rejects forbidden base-weight init", async () => {
  setup(); const admin = createUser("admin");
  const res = await app.request("/api/admin/gpu-bridge/experiments", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "bad", modelConfig: { ...modelConfig, forbiddenBaseWeights: ["Qwen/Qwen2.5-7B-Instruct"] } }) });
  assert.equal(res.status, 400);
});


test("SQLite worker report rolls back checkpoint effects when idempotency completion cannot commit", async () => {
  setup();
  const admin = createUser("admin");
  const w = await jpost("/api/admin/gpu-bridge/workers", admin.token, { provider: "onlinegpu", label: "atomicity" });
  const reg = await jpost(`/api/admin/gpu-bridge/workers/${w.json.id}/register`, admin.token, {});
  const e = await jpost("/api/admin/gpu-bridge/experiments", admin.token, { name: "atomicity", modelConfig });
  const job = await jpost("/api/admin/gpu-bridge/jobs", admin.token, { experimentId: e.json.id });
  await jpost(`/api/admin/gpu-bridge/jobs/${job.json.id}/authorize`, admin.token, { workerSessionId: w.json.id });

  const requestId = "req-checkpoint-atomic-0001";
  const nonce = "nonce-checkpoint-atomic-0001";
  state.sqlite.exec(`
    CREATE TRIGGER fail_idempotency_completion
    BEFORE UPDATE OF status ON protocol_idempotency
    WHEN NEW.status = 'completed'
    BEGIN
      SELECT RAISE(ABORT, 'injected_idempotency_completion_failure');
    END;
  `);
  const response = await app.request("/api/gpu-bridge/worker/report", {
    method: "POST",
    headers: {
      authorization: `Bearer ${reg.json.workerTokenOnce}`,
      "x-worker-session-id": w.json.id,
      "content-type": "application/json",
      "idempotency-key": requestId,
    },
    body: JSON.stringify({
      protocol: "axyron.gpu-bridge.v1",
      type: "job.checkpoint",
      requestId,
      nonce,
      ts: new Date().toISOString(),
      workerSessionId: w.json.id,
      jobId: job.json.id,
      payload: { step: 7, uri: "s3://test/checkpoint-7", sha256: "a".repeat(64), bytes: 128 },
    }),
  });
  assert.notEqual(response.status, 200);
  const checkpoints = state.db.select().from(trainingCheckpoints).all();
  assert.equal(checkpoints.length, 0, "checkpoint insert must roll back with failed idempotency completion");
  const idem = state.db.select().from(protocolIdempotency).where((await import("drizzle-orm")).eq(protocolIdempotency.requestId, requestId)).get();
  assert.equal(idem?.status, "failed", "the failed request should be recorded as terminal after rollback");
  state.sqlite.exec("DROP TRIGGER fail_idempotency_completion;");
});
