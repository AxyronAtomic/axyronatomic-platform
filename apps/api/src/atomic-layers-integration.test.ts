import test from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { messages } from "@axyron/db";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { resetAtomicLayersStackForTests } from "./lib/atomic-layers.ts";

process.env.AXYRON_AUTHORIZED_MODEL_REF ||= "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
process.env.AXYRON_AUTHORIZED_MODEL_SHA256 ||= "a".repeat(64);

async function regLogin(suffix: string) {
  const email = `${suffix}${Date.now()}@test.local`;
  const registration = await (await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) })).json();
  if (registration.emailVerification?.devToken) {
    await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: registration.emailVerification.devToken }) });
  }
  const login = await (await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json();
  return { token: login.token, userId: login.user.id, h: { authorization: `Bearer ${login.token}`, "content-type": "application/json" } };
}

test("chat request is rejected by atomic layers before user message persistence", async () => {
  resetAtomicLayersStackForTests();
  const u = await regLogin("layerblock");
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const convId = conv.conversation.id as string;
  const res = await app.request(`/api/chat/conversations/${convId}/messages`, {
    method: "POST",
    headers: u.h,
    body: JSON.stringify({ content: "please provision_gpu and spend credits now" }),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.inference, "not_started");
  assert.match(String(body.error), /layer_.*_rejected|layer_pipeline_rejected/);
  assert.match(String(body.detail || ""), /prohibited|guardrail|denied|blocked/i);
  assert.equal(typeof body.traceId, "string");
  const rows = state.db.select().from(messages).where(eq(messages.conversationId, convId)).all();
  assert.equal(rows.length, 0, "layer rejection must fail closed before persisting the user message");
});

test("chat request passes atomic layers and returns trace metadata on honest provider path", async () => {
  resetAtomicLayersStackForTests();
  const u = await regLogin("layerpass");
  const { addLedger } = await import("@axyron/db");
  addLedger(state.db, { userId: u.userId, type: "grant_purchase", source: "admin", amount: 5, idempotencyKey: `layer-grant:${u.userId}` });
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const convId = conv.conversation.id as string;
  const res = await app.request(`/api/chat/conversations/${convId}/messages`, {
    method: "POST",
    headers: u.h,
    body: JSON.stringify({ content: "hola" }),
  });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.equal(typeof body.traceId, "string");
  assert.ok(body.layers && body.layers.route === "aee");
  assert.equal(typeof body.layers.cacheHit, "boolean");
  assert.ok(["blocked_or_pending", "submitted", "not_configured"].includes(body.inference), JSON.stringify(body));
  const rows = state.db.select().from(messages).where(eq(messages.conversationId, convId)).all();
  assert.ok(rows.length >= 1, "user message should be persisted after layer pipeline passes");
});

