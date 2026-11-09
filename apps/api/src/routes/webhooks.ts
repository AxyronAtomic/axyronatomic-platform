import { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { addLedger, auditLog, getSqlite, invoices } from "@axyron/db";
import { verifyQvaPayWebhookSignatureDetailed } from "@axyron/payments";
import { state } from "../lib/state.ts";

export const webhooks = new Hono();

export function verifyQvaPayWebhookSignature(secret: string, raw: string, headers: Headers): boolean {
  // Default path preserves existing behavior for already-verified test flows, but production merchant crediting is gated below.
  return verifyQvaPayWebhookSignatureDetailed(secret, raw, headers, {
    contract: process.env.QVPAY_WEBHOOK_CONTRACT === "merchant" ? "merchant_pending_official" : "topup_official",
    headerName: process.env.QVPAY_WEBHOOK_SIGNATURE_HEADER || undefined,
    allowLegacyHeaders: process.env.QVPAY_WEBHOOK_ALLOW_LEGACY_HEADERS === "true",
  }).ok;
}

function normalizeStatus(raw: string): "paid" | "failed" | "canceled" | "expired" | "pending" | "ignored" {
  const s = String(raw || "").toLowerCase();
  if (["paid", "completed", "success", "succeeded", "confirmed"].includes(s)) return "paid";
  if (["failed", "rejected", "declined", "error"].includes(s)) return "failed";
  if (["canceled", "cancelled", "void"].includes(s)) return "canceled";
  if (["expired", "timeout"].includes(s)) return "expired";
  if (["pending", "created", "processing", "open"].includes(s)) return "pending";
  return "ignored";
}

function eventId(raw: string, providerInvoiceId: string, status: string) {
  return createHash("sha256").update(`${providerInvoiceId}|${status}|${raw}`).digest("hex").slice(0, 40);
}

webhooks.post("/qvapay", async (c) => {
  const explicitWebhookSecret = (process.env.QVPAY_WEBHOOK_SECRET || "").trim();
  const legacyFallback = process.env.QVPAY_ALLOW_APP_SECRET_WEBHOOK_FALLBACK === "true" ? (process.env.QVPAY_APP_SECRET || "").trim() : "";
  const secret = explicitWebhookSecret || legacyFallback;
  const contract = process.env.QVPAY_WEBHOOK_CONTRACT === "merchant" ? "merchant_pending_official" : "topup_official";
  if (!secret || secret.startsWith("replace-")) return c.json({ ok: false, error: "webhook_not_configured" }, 503);
  if (contract === "merchant_pending_official" && !explicitWebhookSecret) return c.json({ ok: false, error: "webhook_not_configured", reason: "merchant_requires_explicit_webhook_secret" }, 503);
  const raw = await c.req.text();
  const sig = verifyQvaPayWebhookSignatureDetailed(secret, raw, c.req.raw.headers, {
    contract,
    headerName: process.env.QVPAY_WEBHOOK_SIGNATURE_HEADER || undefined,
    allowLegacyHeaders: process.env.QVPAY_WEBHOOK_ALLOW_LEGACY_HEADERS === "true",
  });
  if (!sig.ok) return c.json({ ok: false, error: "invalid_signature", reason: sig.reason }, sig.reason === "merchant_webhook_contract_unverified" ? 503 : 401);
  let body: any = {};
  try { body = JSON.parse(raw || "{}"); } catch { return c.json({ ok: false, error: "invalid_json" }, 400); }

  // Merchant/provider contract mapping is partially confirmed; we accept known ID/status fields but treat local invoice as source of truth.
  const providerInvoiceId = String(body.transaction_uuid ?? body.uuid ?? body.invoice_id ?? body.id ?? "");
  const remoteId = String(body.remote_id ?? body.remoteId ?? "");
  const statusRaw = String(body.status ?? body.state ?? "");
  const status = normalizeStatus(statusRaw);
  if (!providerInvoiceId && !remoteId) return c.json({ ok: false, error: "invalid_payload" }, 400);
  const eid = eventId(raw, providerInvoiceId || remoteId, statusRaw);

  const sqlite = getSqlite(state.db);
  const run = <T,>(fn: () => T): T => sqlite?.transaction ? sqlite.transaction(fn).immediate() : fn();
  return c.json(run(() => {
    const inv = providerInvoiceId
      ? state.db.select().from(invoices).where(eq(invoices.providerInvoiceId, providerInvoiceId)).get()
      : state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!inv) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.ignored", targetType: "provider_invoice", targetId: providerInvoiceId || remoteId, metaJson: JSON.stringify({ status: statusRaw, mapped: status, remoteId: remoteId || null }), createdAt: new Date() }).run();
      return { ok: true, ignored: true, idempotent: false };
    }
    if (inv.provider !== "qvapay") return { ok: false, error: "invoice_provider_mismatch" };
    if (providerInvoiceId && inv.providerInvoiceId && inv.providerInvoiceId !== providerInvoiceId) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.id_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ expected: inv.providerInvoiceId, got: providerInvoiceId }), createdAt: new Date() }).run();
      return { ok: false, error: "provider_invoice_mismatch" };
    }
    // Reject out-of-order/unsafe paid events when amount/currency conflict with local invoice.
    const reportedAmount = body.amount != null ? Number(body.amount) : null;
    if (reportedAmount != null && Number.isFinite(reportedAmount) && Math.abs(Math.round(reportedAmount * 100) - inv.amountCents) > 1) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.amount_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ localAmountCents: inv.amountCents, reportedAmount }), createdAt: new Date() }).run();
      return { ok: false, error: "amount_mismatch" };
    }
    const reportedCurrency = body.currency ? String(body.currency).toUpperCase() : null;
    if (reportedCurrency && inv.currency && reportedCurrency !== String(inv.currency).toUpperCase()) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.currency_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ localCurrency: inv.currency, reportedCurrency }), createdAt: new Date() }).run();
      return { ok: false, error: "currency_mismatch" };
    }
    const meta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    const seen = Array.isArray(meta.webhookEventIds) ? meta.webhookEventIds : [];
    if (seen.includes(eid) || inv.webhookEventId === eid) return { ok: true, idempotent: true, invoiceId: inv.id };
    if (inv.status === "paid") return { ok: true, idempotent: true, invoiceId: inv.id };

    if (status === "paid") {
      const credits = Number(meta.expectedCredits ?? meta.credits ?? 0);
      if (!Number.isInteger(credits) || credits <= 0) {
        state.db.update(invoices).set({ providerStatus: statusRaw, webhookEventId: eid, metaJson: JSON.stringify({ ...meta, webhookStatus: statusRaw, webhookError: "missing_local_expected_credits", webhookEventIds: [...seen, eid].slice(-20) }) }).where(eq(invoices.id, inv.id)).run();
        return { ok: false, error: "invoice_missing_expected_credits" };
      }
      const now = new Date();
      // Credits are granted only from local invoice expectedCredits, never from webhook body.
      state.db.update(invoices).set({ status: "paid", paidAt: inv.paidAt ?? now, providerInvoiceId: inv.providerInvoiceId || providerInvoiceId || null, providerStatus: statusRaw, webhookEventId: eid, metaJson: JSON.stringify({ ...meta, webhookStatus: statusRaw, webhookTxId: body.tx_id ?? null, webhookAmountReported: reportedAmount, webhookEventIds: [...seen, eid].slice(-20) }) }).where(eq(invoices.id, inv.id)).run();
      addLedger(state.db, { userId: inv.userId, type: "grant_purchase", source: "purchase", amount: Math.trunc(credits), refType: "invoice", refId: inv.id, idempotencyKey: `qvapay-paid:${inv.id}`, meta: { providerInvoiceId: providerInvoiceId || null, remoteId: remoteId || null } });
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.paid", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId: providerInvoiceId || null, remoteId: remoteId || null, credits, amountCents: inv.amountCents, currency: inv.currency }), createdAt: now }).run();
      return { ok: true, invoiceId: inv.id, status: "paid" };
    }

    if (status === "failed" || status === "canceled" || status === "expired") {
      state.db.update(invoices).set({ status, providerStatus: statusRaw, webhookEventId: eid, metaJson: JSON.stringify({ ...meta, webhookStatus: statusRaw, webhookEventIds: [...seen, eid].slice(-20) }) }).where(eq(invoices.id, inv.id)).run();
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.status", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ status: statusRaw, mapped: status, providerInvoiceId: providerInvoiceId || null }), createdAt: new Date() }).run();
      return { ok: true, invoiceId: inv.id, status };
    }
    if (status === "pending") {
      state.db.update(invoices).set({ providerStatus: statusRaw, webhookEventId: eid, metaJson: JSON.stringify({ ...meta, webhookStatus: statusRaw, webhookEventIds: [...seen, eid].slice(-20) }) }).where(eq(invoices.id, inv.id)).run();
      return { ok: true, invoiceId: inv.id, status: "pending" };
    }
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.ignored_status", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ status: statusRaw }), createdAt: new Date() }).run();
    return { ok: true, ignoredStatus: true, invoiceId: inv.id };
  }));
});
