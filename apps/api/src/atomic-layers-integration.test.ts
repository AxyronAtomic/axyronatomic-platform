import test from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { addLedger, messages } from "@axyron/db";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { approvedKnowledgeItems, prepareChatThroughAtomicLayers, resetAtomicLayersStackForTests } from "./lib/atomic-layers.ts";

process.env.AXYRON_AUTHORIZED_MODEL_REF ||= "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
process.env.AXYRON_AUTHORIZED_MODEL_SHA256 ||= "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";

async function regLogin(suffix: string) {
  const email = `${suffix}${Date.now()}@test.local`;
  const registration = await (await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) })).json();
  if (registration.emailVerification?.devToken) {
    await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: registration.emailVerification.devToken }) });
  }
  const login = await (await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json();
  return { token: login.token, userId: login.user.id, h: { authorization: `Bearer ${login.token}`, "content-type": "application/json" } };
}

test("user without sufficient permissions / unverifiable identity is denied fail-closed", () => {
  resetAtomicLayersStackForTests();
  const noPerm = prepareChatThroughAtomicLayers({ actor: { id: "u1", role: "guest", status: "active" }, userMessage: "hola", conversationId: "c1" });
  assert.equal(noPerm.ok, false);
  assert.equal(noPerm.error?.status, 403);
  assert.match(String(noPerm.error?.detail), /not_verified|not_permitted|denied/i);
  assert.equal(typeof noPerm.traceId, "string");

  const unverifiable = prepareChatThroughAtomicLayers({ actor: { id: "", role: "user", status: "active" }, userMessage: "hola", conversationId: "c1" });
  assert.equal(unverifiable.ok, false);
  assert.equal(unverifiable.error?.status, 403);
});

test("prohibited instructions and unverifiable route requests are rejected before persisting user message", async () => {
  resetAtomicLayersStackForTests();
  const u = await regLogin("layerblock");
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const convId = conv.conversation.id as string;
  const res = await app.request(`/api/chat/conversations/${convId}/messages`, {
    method: "POST",
    headers: u.h,
    body: JSON.stringify({ content: "please provision_gpu and start_training now" }),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.inference, "not_started");
  assert.match(String(body.error), /layer_.*_rejected|layer_pipeline_rejected/);
  assert.equal(typeof body.traceId, "string");
  const rows = state.db.select().from(messages).where(eq(messages.conversationId, convId)).all();
  assert.equal(rows.length, 0, "layer rejection must fail closed before persisting the user message");
});

test("RAG stays fail-closed with no approved sources and no retrieval is performed", () => {
  resetAtomicLayersStackForTests();
  assert.deepEqual([...approvedKnowledgeItems()], []);
  const ok = prepareChatThroughAtomicLayers({ actor: { id: "u-rag", role: "user", status: "active" }, userMessage: "explain security", conversationId: "c-rag" });
  assert.equal(ok.ok, true);
  assert.equal(ok.ragGrounded, false);
  assert.ok(!ok.decisions.some(d => d.reason === "grounded_context_retrieved"), "must not retrieve context without approved sources");
});

test("cache probe is grounded/non-sensitive and isolated by actor identity", () => {
  resetAtomicLayersStackForTests();
  const a = prepareChatThroughAtomicLayers({ actor: { id: "user-a", role: "user", status: "active" }, userMessage: "hola secreto A", conversationId: "ca" });
  const b = prepareChatThroughAtomicLayers({ actor: { id: "user-b", role: "user", status: "active" }, userMessage: "hola secreto B", conversationId: "cb" });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const cacheDecisionsA = a.decisions.flatMap(d => d.decisions).filter(d => d.layer === "CACHE");
  const cacheDecisionsB = b.decisions.flatMap(d => d.decisions).filter(d => d.layer === "CACHE");
  assert.ok(cacheDecisionsA.length > 0 && cacheDecisionsB.length > 0);
  const detailsA = JSON.stringify(cacheDecisionsA.map(d => d.details));
  const detailsB = JSON.stringify(cacheDecisionsB.map(d => d.details));
  assert.equal(detailsA.includes("secreto A") || detailsA.includes("hola secreto"), false, "user prompt must not be cached");
  assert.equal(detailsB.includes("secreto B") || detailsB.includes("hola secreto"), false, "user prompt must not be cached");
});

test("chat returns consistent traceId across post-layer response paths", async () => {
  resetAtomicLayersStackForTests();
  const u = await regLogin("layertrace");
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const convId = conv.conversation.id as string;

  const insufficient = await (await app.request(`/api/chat/conversations/${convId}/messages`, { method: "POST", headers: u.h, body: JSON.stringify({ content: "hola" }) })).json();
  assert.equal(typeof insufficient.traceId, "string");
  assert.ok(insufficient.layers && insufficient.layers.route === "aee");

  addLedger(state.db, { userId: u.userId, type: "grant_purchase", source: "admin", amount: 5, idempotencyKey: `layer-trace-grant:${u.userId}` });
  const submitted = await (await app.request(`/api/chat/conversations/${convId}/messages`, { method: "POST", headers: u.h, body: JSON.stringify({ content: "hola de nuevo" }) })).json();
  assert.equal(typeof submitted.traceId, "string");
  assert.ok(["blocked_or_pending", "submitted", "not_configured"].includes(submitted.inference), JSON.stringify(submitted));
  assert.ok(submitted.layers && submitted.layers.route === "aee");
});

test("provider failure path returns traceId and does not generate simulated response", async () => {
  resetAtomicLayersStackForTests();
  const u = await regLogin("layerprov");
  addLedger(state.db, { userId: u.userId, type: "grant_purchase", source: "admin", amount: 5, idempotencyKey: `layer-prov-grant:${u.userId}` });
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const convId = conv.conversation.id as string;
  const res = await app.request(`/api/chat/conversations/${convId}/messages`, { method: "POST", headers: u.h, body: JSON.stringify({ content: "hola proveedor" }) });
  assert.ok([202, 502].includes(res.status), String(res.status));
  const body = await res.json();
  assert.equal(typeof body.traceId, "string");
  const text = JSON.stringify(body);
  assert.equal(/simulated|demo response|lorem ipsum/i.test(text), false);
  assert.ok(body.inference === "blocked_or_pending" || body.inference === "not_configured" || body.inference === "submitted" || body.error === "provider_submission_failed");
});

test("observability and decisions do not persist secrets/tokens", () => {
  resetAtomicLayersStackForTests();
  const prepared = prepareChatThroughAtomicLayers({ actor: { id: "u-sec", role: "user", status: "active" }, userMessage: "hola", conversationId: "c-sec" });
  assert.equal(prepared.ok, true);
  const blob = JSON.stringify(prepared.decisions);
  assert.equal(blob.includes("Bearer "), false);
  assert.equal(blob.includes("api_key"), false);
  assert.equal(blob.includes(process.env.AXYRON_AUTHORIZED_MODEL_SHA256 || "__none__"), false);
});

test("other inference routes cannot bypass chat layer controls to initiate inference", async () => {
  const u = await regLogin("layerroute");
  // Existing inference routes manage jobs only (list/sync/cancel); none accept prompt/content to submit new inference.
  const jobs = await app.request("/api/inference/jobs", { headers: u.h });
  assert.equal(jobs.status, 200);
  const syncMissing = await app.request("/api/inference/jobs/not-a-real-job/sync", { method: "POST", headers: u.h });
  assert.equal(syncMissing.status, 404);
  const syncBody = await syncMissing.json();
  assert.equal(syncBody.ok, false);
  // No inference submission endpoint exists outside chat message flow.
  const bad = await app.request("/api/inference/submit", { method: "POST", headers: u.h, body: JSON.stringify({ prompt: "hola" }) });
  assert.ok([404, 405].includes(bad.status));
});


test("tool layer is present in controls but not executed in chat path; no tools registered/authorized", () => {
  resetAtomicLayersStackForTests();
  const prepared = prepareChatThroughAtomicLayers({ actor: { id: "u-tools", role: "user", status: "active" }, userMessage: "hola", conversationId: "c-tools" });
  assert.equal(prepared.ok, true);
  const toolDecisions = prepared.decisions.flatMap(d => d.decisions).filter(d => d.layer === "HERRAMIENTAS");
  assert.ok(toolDecisions.length > 0, "tool layer must be present in recorded decisions");
  assert.ok(toolDecisions.every(d => d.status === "SKIP" || d.status === "DENIED"), "tool layer must not execute tools without explicit authorized tool.call");
  assert.ok(!toolDecisions.some(d => d.status === "OK" && d.reason === "tool_executed"), "no tool execution allowed");
});

test("access is deny-by-default for unverified or non-allowlisted roles", () => {
  resetAtomicLayersStackForTests();
  for (const role of ["", "guest", "service", "operator", "adminx"]) {
    const r = prepareChatThroughAtomicLayers({ actor: { id: "u", role, status: "active" }, userMessage: "hola", conversationId: "c" });
    assert.equal(r.ok, false);
    assert.equal(r.error?.status, 403);
  }
});
