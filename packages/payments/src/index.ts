import { createHmac, timingSafeEqual } from "node:crypto";

export type QvaPayWebhookContract = "topup_official" | "merchant_invoice_official";

export interface QvaPayWebhookVerifyOptions {
  /** Explicit QvaPay webhook contract. Merchant invoice HMAC is documented in the official payment guide. */
  contract: QvaPayWebhookContract;
  headerName?: string;
  allowLegacyHeaders?: boolean;
}

export function verifyQvaPayWebhookSignatureDetailed(secret: string, rawBody: string, headers: Headers, opts: QvaPayWebhookVerifyOptions): { ok: boolean; reason?: string } {
  if (!secret || secret.startsWith("replace-")) return { ok: false, reason: "webhook_secret_missing" };
  const names = opts.contract === "merchant_invoice_official"
    ? ["x-qvapay-signature"]
    : [opts.headerName, "x-qvapay-signature", ...(opts.allowLegacyHeaders ? ["x-signature", "signature"] : [])].filter(Boolean) as string[];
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
  // Local intent description only; live invoices must be created by QvaPayClient on the server.
  return { mode: "documented_v2_invoice_intent", ...input, warning: "Intent metadata only; not a provider invoice and not proof of payment." };
}
export * from "./qvapay.ts";
export * from "./trust-wallet.ts";
