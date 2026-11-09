import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { hashPassword, makeToken } from "./lib/auth.ts";
import { sessions, users } from "@axyron/db";

function setup() {
  state.sqlite.exec("PRAGMA foreign_keys=OFF; DELETE FROM protocol_nonces; DELETE FROM job_authorizations; DELETE FROM training_checkpoints; DELETE FROM training_jobs; DELETE FROM training_experiments; DELETE FROM worker_sessions; PRAGMA foreign_keys=ON;");
}
function createUser(role: "admin"|"user") {
  const id = randomUUID(); const now = new Date(); const token = makeToken();
  state.db.insert(users).values({ id, email: `${role}-${id}@test.local`, passwordHash: hashPassword("12345678Aa!"), role, status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  state.db.insert(sessions).values({ id: randomUUID(), userId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now()+3600000), createdAt: now }).run();
  return { token };
}
const modelConfig = { architecture: "decoder", init: "random", tokenizer: { strategy: "train_new" }, corpus: { id: "c" }, training: { objective: "causal_lm", gradientAccumulation: 2, gradientCheckpointing: true, optimizer: "adamw", scheduler: "cosine", checkpointEverySteps: 5, evaluationEverySteps: 5 } };

test("gpu bridge admin endpoints require admin and support mocked flow", async () => {
  setup();
  const admin = createUser("admin"); const user = createUser("user");
  assert.equal((await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${user.token}` } })).status, 403);
  const w = await app.request("/api/admin/gpu-bridge/workers", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ provider: "colab", label: "c1" }) });
  const wj = await w.json() as any;
  const reg = await app.request(`/api/admin/gpu-bridge/workers/${wj.id}/register`, { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ hardware: { gpu_name: "T4", vram_mb: 15360, cuda_version: "12.4" } }) });
  assert.equal(reg.status, 200);
  const exp = await app.request("/api/admin/gpu-bridge/experiments", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "e1", modelConfig }) });
  const ej = await exp.json() as any;
  const job = await app.request("/api/admin/gpu-bridge/jobs", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ experimentId: ej.id }) });
  const jj = await job.json() as any;
  await app.request(`/api/admin/gpu-bridge/jobs/${jj.id}/authorize`, { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ workerSessionId: wj.id }) });
  const sum = await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${admin.token}` } });
  const sj = await sum.json() as any; assert.equal(sj.realColabValidated, false); assert.ok(sj.workers.length >= 1); assert.ok(sj.jobs.length >= 1);
});

test("gpu bridge worker protocol uses HTTPS-style polling/replay protection (simulated)", async () => {
  setup(); const admin = createUser("admin");
  const w = await (await app.request("/api/admin/gpu-bridge/workers", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ provider: "colab", label: "c1" }) })).json() as any;
  const reg = await (await app.request(`/api/admin/gpu-bridge/workers/${w.id}/register`, { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ hardware: { gpu_name: "T4" } }) })).json() as any;
  const e = await (await app.request("/api/admin/gpu-bridge/experiments", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "e1", modelConfig }) })).json() as any;
  const j = await (await app.request("/api/admin/gpu-bridge/jobs", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ experimentId: e.id }) })).json() as any;
  await app.request(`/api/admin/gpu-bridge/jobs/${j.id}/authorize`, { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ workerSessionId: w.id }) });
  const hdr = { authorization: `Bearer ${reg.workerTokenOnce}`, "x-worker-session-id": w.id, "content-type": "application/json" };
  const poll = await (await app.request("/api/gpu-bridge/worker/poll", { method: "POST", headers: hdr, body: JSON.stringify({}) })).json() as any;
  assert.equal(poll.ok, true); assert.equal(poll.authorizedJob.job.id, j.id); assert.equal(poll.realSessionValidated, false);
  const env = { protocol: "axyron.gpu-bridge.v1", type: "job.report", requestId: "req-12345678", nonce: "nonce-12345678", ts: new Date().toISOString(), workerSessionId: w.id, jobId: j.id, payload: { step: 1 } };
  const rep = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: hdr, body: JSON.stringify(env) });
  assert.equal(rep.status, 200);
  const replay = await app.request("/api/gpu-bridge/worker/report", { method: "POST", headers: hdr, body: JSON.stringify(env) });
  assert.equal(replay.status, 409);
});

test("gpu bridge rejects forbidden base-weight init", async () => {
  setup(); const admin = createUser("admin");
  const res = await app.request("/api/admin/gpu-bridge/experiments", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "bad", modelConfig: { ...modelConfig, forbiddenBaseWeights: ["Qwen/Qwen2.5-7B-Instruct"] } }) });
  assert.equal(res.status, 400);
});
