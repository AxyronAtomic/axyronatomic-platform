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
