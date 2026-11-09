import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { buildQvaPayIntent, verifyHmacSha256Hex } from "./index.ts";

test("verifies hmac", () => {
  const raw = '{"a":1}'; const secret = "s";
  const sig = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyHmacSha256Hex(secret, raw, sig), true);
  assert.equal(verifyHmacSha256Hex(secret, raw, "bad"), false);
});

test("builds test intent", () => {
  const i = buildQvaPayIntent({ localInvoiceId:"1", amountCents: 100, currency:"USD", description:"x" });
  assert.equal(i.mode, "test_pending_official_docs");
});

test("rejects tampered payload", () => {
  const raw = '{"status":"paid"}'; const secret = "s";
  const sig = createHmac("sha256", secret).update(raw).digest("hex");
  assert.equal(verifyHmacSha256Hex(secret, '{"status":"failed"}', sig), false);
});
import { QvaPayClient, qvapayAuthFromEnv } from "./qvapay.ts";

test("qvapayAuthFromEnv prefers app credentials", () => {
  const a = qvapayAuthFromEnv({ QVPAY_APP_ID: "i", QVPAY_APP_SECRET: "s", QVPAY_USER_TOKEN: "t" });
  assert.deepEqual(a, { mode: "app", appId: "i", appSecret: "s" });
  assert.deepEqual(qvapayAuthFromEnv({ QVPAY_USER_TOKEN: "t" }), { mode: "user", token: "t" });
  assert.equal(qvapayAuthFromEnv({}), null);
});

test("QvaPayClient sends app headers", async () => {
  const calls: any[] = [];
  const client = new QvaPayClient({ auth: { mode: "app", appId: "A", appSecret: "S" }, fetchImpl: (async (url: any, init: any) => { calls.push({ url, init }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }) as any });
  const r = await client.getBalanceV2();
  assert.equal(r.status, 200);
  assert.equal(calls[0].init.headers["app-id"], "A");
  assert.equal(calls[0].init.headers["app-secret"], "S");
});

test("QvaPayClient sends bearer token", async () => {
  const calls: any[] = [];
  const client = new QvaPayClient({ auth: { mode: "user", token: "T" }, fetchImpl: (async (url: any, init: any) => { calls.push({ url, init }); return new Response("{}", { status: 200 }); }) as any });
  await client.request("GET", "/x");
  assert.equal(calls[0].init.headers.authorization, "Bearer T");
});
