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


test("QvaPayClient uses documented v2 paths", async () => {
  const calls: any[] = [];
  const f = (async (url: any, init: any) => { calls.push(String(url)); return new Response("{}", { status: 200 }); }) as any;
  const client = new QvaPayClient({ auth: { mode: "app", appId: "A", appSecret: "S" }, fetchImpl: f });
  await client.getInfoV2();
  await client.createInvoiceV2({ amount: 1, description: "d", remote_id: "r" });
  await client.getTransactionV2("abc-123");
  assert.ok(calls[0].endsWith("/v2/info"));
  assert.ok(calls[1].endsWith("/v2/create_invoice"));
  assert.ok(calls[2].endsWith("/v2/transactions/abc-123"));
});

test("merchant invoices require app auth", async () => {
  const { canCreateMerchantInvoices } = await import("./qvapay.ts");
  assert.equal(canCreateMerchantInvoices({ mode: "user", token: "t" }), false);
  assert.equal(canCreateMerchantInvoices({ mode: "app", appId: "i", appSecret: "s" }), true);
});

test("merchant webhook signature is fail-closed until contract explicitly verified", async () => {
  const { verifyQvaPayWebhookSignatureDetailed } = await import("./index.ts");
  const raw = '{"status":"paid"}';
  const secret = "s";
  const sig = createHmac("sha256", secret).update(raw).digest("hex");
  const h = new Headers({ "x-qvapay-signature": `sha256=${sig}` });
  const prev = process.env.QVPAY_MERCHANT_WEBHOOK_SIGNATURE_VERIFIED;
  delete process.env.QVPAY_MERCHANT_WEBHOOK_SIGNATURE_VERIFIED;
  const blocked = verifyQvaPayWebhookSignatureDetailed(secret, raw, h, { contract: "merchant_pending_official" });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "merchant_webhook_contract_unverified");
  process.env.QVPAY_MERCHANT_WEBHOOK_SIGNATURE_VERIFIED = "true";
  const allowed = verifyQvaPayWebhookSignatureDetailed(secret, raw, h, { contract: "merchant_pending_official" });
  assert.equal(allowed.ok, true);
  if (prev == null) delete process.env.QVPAY_MERCHANT_WEBHOOK_SIGNATURE_VERIFIED; else process.env.QVPAY_MERCHANT_WEBHOOK_SIGNATURE_VERIFIED = prev;
});
