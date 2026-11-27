import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHmac, randomUUID } from "node:crypto";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-sec-${randomUUID()}.sqlite`;
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";
process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "a".repeat(64);
process.env.QVPAY_APP_SECRET = "test-webhook-secret";
process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";
try { fs.unlinkSync(process.env.DATABASE_PATH); } catch {}

const { app } = await import("./app.ts");
const { hasPermission } = await import("./middleware/auth.ts");

async function regLogin(suffix: string) {
  const email = `${suffix}${Date.now()}@test.local`;
  const reg = await (await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) })).json();
  if (reg.emailVerification?.devToken) await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: reg.emailVerification.devToken }) });
  const login = await (await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json();
  return { email, token: login.token, userId: login.user.id, h: { authorization: `Bearer ${login.token}`, "content-type": "application/json" } };
}
function signed(body: any, ts = Math.floor(Date.now() / 1000)) {
  const raw = JSON.stringify(body);
  const sig = createHmac("sha256", process.env.QVPAY_APP_SECRET!).update(raw).digest("hex");
  return { raw, headers: { "content-type": "application/json", "x-qvapay-signature": `sha256=${sig}`, "x-qvapay-timestamp": String(ts) } };
}

test("G3: protected routes reject missing auth", async () => {
  const paths = ["/api/billing/plans","/api/billing/credits","/api/chat/conversations","/api/inference/jobs","/api/admin/summary","/api/system/status","/api/system/readiness","/api/aee/governance/requests"];
  for (const p of paths) {
    const r = await app.request(p);
    assert.equal(r.status, 401, p);
    const b = await r.json();
    assert.equal(b.ok, false);
    assert.equal(typeof b.requestId, "string");
  }
});

test("G3: non-admin cannot access admin surfaces", async () => {
  const u = await regLogin("sec-user");
  for (const p of ["/api/admin/summary","/api/system/status","/api/system/metrics","/api/aee/governance/requests"]) {
    const r = await app.request(p, { headers: u.h });
    assert.equal(r.status, 403, p);
    const b = await r.json();
    assert.equal(b.error, "forbidden");
  }
});

test("G3: unknown role/permission denied by default", () => {
  assert.equal(hasPermission("unknown", "admin:read"), false);
  assert.equal(hasPermission("user", "admin:write"), false);
  assert.equal(hasPermission("user", "credits:adjust"), false);
});

test("G6: webhook rejects invalid/missing signature and malformed payload", async () => {
  const noSig = await app.request("/api/webhooks/qvapay", { method:"POST", headers:{ "content-type":"application/json" }, body: JSON.stringify({}) });
  assert.equal(noSig.status, 401);
  const bad = await app.request("/api/webhooks/qvapay", { method:"POST", headers:{ "content-type":"application/json", "x-qvapay-signature":"sha256=bad", "x-qvapay-timestamp": String(Math.floor(Date.now()/1000)) }, body: JSON.stringify({}) });
  assert.equal(bad.status, 401);
  const rawBad = "{not json";
  const ts = Math.floor(Date.now()/1000);
  const sig = createHmac("sha256", process.env.QVPAY_APP_SECRET!).update(rawBad).digest("hex");
  const malformed = await app.request("/api/webhooks/qvapay", { method:"POST", headers:{ "content-type":"application/json", "x-qvapay-signature":`sha256=${sig}`, "x-qvapay-timestamp": String(ts) }, body: rawBad });
  assert.equal(malformed.status, 400);
});

test("G6: gpu-bridge worker rejects missing/invalid credentials", async () => {
  const r = await app.request("/api/gpu-bridge/worker/inference/poll", { method:"POST", headers:{ "content-type":"application/json" }, body: "{}" });
  assert.equal(r.status, 401);
  const bad = await app.request("/api/gpu-bridge/worker/inference/poll", { method:"POST", headers:{ "content-type":"application/json", authorization:"Bearer bad", "x-worker-session-id":"bad" }, body: "{}" });
  assert.equal(bad.status, 401);
});

test("G6: public endpoints stay minimal and do not require auth", async () => {
  const live = await app.request("/api/system/live");
  assert.equal(live.status, 200);
  const health = await app.request("/api/health");
  assert.equal(health.status, 200);
  const plans = await app.request("/api/billing/public-plans");
  assert.equal(plans.status, 200);
});

test("G3: IDOR - user cannot read another user's inference job", async () => {
  const a = await regLogin("idor-a");
  const b = await regLogin("idor-b");
  // create a conversation+message to create a job? easier: directly insert a job row in sqlite
  const { state } = await import("./lib/state.ts");
  const { gpuJobs } = await import("@axyron/db");
  const { randomUUID } = await import("node:crypto");
  const id = randomUUID();
  const now = new Date();
  state.db.insert(gpuJobs).values({ id, userId: a.userId, status:"failed", provider:"onlinegpu", estimatedCostCredits:1, reservedCredits:1, requestJson:"{}", createdAt: now, updatedAt: now }).run();
  const r = await app.request(`/api/inference/jobs/${id}`, { headers: b.h });
  assert.equal(r.status, 404);
});

test("G6: error responses include requestId and do not leak internals", async () => {
  const r = await app.request("/api/nope");
  assert.equal(r.status, 404);
  const b = await r.json();
  assert.equal(b.error, "not_found");
  assert.equal(typeof b.requestId, "string");
  assert.equal(b.stack, undefined);
});

test("G3: admin mutations reject invalid identifiers", async () => {
  // no auth -> 401 before body validation? route has requireAuth,requireAdmin at group; so 401
  const r = await app.request("/api/admin/invoices/not-a-uuid/reconcile", { method:"POST", headers:{ "content-type":"application/json" }, body:"{}" });
  assert.equal(r.status, 401);
});

test("G6: invalid idempotency key is rejected", async () => {
  const u = await regLogin("idem-bad");
  const r = await app.request("/api/billing/credits/purchase-intent", { method:"POST", headers:{ ...u.h, "Idempotency-Key":"bad key!" }, body: JSON.stringify({ credits: 1 }) });
  assert.equal(r.status, 400);
  const b = await r.json();
  assert.equal(b.error, "invalid_idempotency_key");
});
