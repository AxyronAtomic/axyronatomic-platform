import { createHmac, timingSafeEqual } from "node:crypto";
export function verifyHmacSha256Hex(secret: string, rawBody: string, signatureHex: string): boolean {
  if (!secret || !signatureHex) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  if (expected.length !== signatureHex.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(signatureHex));
}
export interface QvaPayInvoiceIntent { localInvoiceId: string; amountCents: number; currency: string; description: string; }
export function buildQvaPayIntent(input: QvaPayInvoiceIntent) {
  // Test/integration placeholder: real request shape must follow current official QvaPay docs before production.
  return { mode: "test_pending_official_docs", ...input, warning: "Do not use for real payments; verify official API, signatures, and idempotency." };
}
export * from "./qvapay.ts";
