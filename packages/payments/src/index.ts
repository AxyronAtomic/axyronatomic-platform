import { createHmac, timingSafeEqual } from "node:crypto";

export type QvaPayWebhookContract = "topup_official" | "merchant_pending_official";

export interface QvaPayWebhookVerifyOptions {
  /** Explicit contract mode. Merchant invoice webhook signature contract is not fully confirmed publicly in-repo; do not enable credit granting until verified. */
  contract: QvaPayWebhookContract;
  headerName?: string;
  allowLegacyHeaders?: boolean;
}

export function verifyQvaPayWebhookSignatureDetailed(secret: string, rawBody: string, headers: Headers, opts: QvaPayWebhookVerifyOptions): { ok: boolean; reason?: string } {
  if (!secret || secret.startsWith("replace-")) return { ok: false, reason: "webhook_secret_missing" };
  if (opts.contract === "merchant_pending_official" && process.env.QVPAY_MERCHANT_WEBHOOK_SIGNATURE_VERIFIED !== "true") {
    // Fail closed: TopUp HMAC is documented; merchant invoice webhook signature format must be explicitly verified before crediting.
    return { ok: false, reason: "merchant_webhook_contract_unverified" };
  }
  const names = [opts.headerName, "x-qvapay-signature", ...(opts.allowLegacyHeaders ? ["x-signature", "signature"] : [])].filter(Boolean) as string[];
  const candidates = names.map(n => headers.get(n)).filter(Boolean) as string[];
  if (!candidates.length) return { ok: false, reason: "signature_header_missing" };
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  for (const sig of candidates) {
    const normalized = sig.trim().replace(/^sha256=/i, "");
    if (!/^[a-f0-9]{64}$/i.test(normalized)) continue;
    if (normalized.length === expected.length && timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(normalized, "hex"))) return { ok: true };
  }
  return { ok: false, reason: "signature_mismatch" };
}

export function verifyHmacSha256Hex(secret: string, rawBody: string, signatureHex: string): boolean {
  if (!secret || !signatureHex) return false;
  const normalized = signatureHex.trim().replace(/^sha256=/i, "");
  if (!/^[a-f0-9]{64}$/i.test(normalized)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  if (expected.length !== normalized.length) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(normalized, "hex"));
}
export interface QvaPayInvoiceIntent { localInvoiceId: string; amountCents: number; currency: string; description: string; }
export function buildQvaPayIntent(input: QvaPayInvoiceIntent) {
  // Test/integration placeholder: real request shape must follow current official QvaPay docs before production.
  return { mode: "test_pending_official_docs", ...input, warning: "Do not use for real payments; verify official API, signatures, and idempotency." };
}
export * from "./qvapay.ts";
