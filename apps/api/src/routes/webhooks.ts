import { Hono } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { addLedger, auditLog, invoices } from "@axyron/db";
import { randomUUID } from "node:crypto";
import { state } from "../lib/state.ts";

export const webhooks = new Hono();

function safeEqualHex(a: string, b: string) {
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(Buffer.from(a), Buffer.from(b)); } catch { return false; }
}

function verifySignature(secret: string, raw: string, headers: Headers): boolean {
  // Verified against QvaPay TopUp webhook docs (HMAC-SHA256 of raw body, x-qvapay-signature sha256=<hex>).
  // Merchant invoice webhook signature format must be confirmed with current official docs; we accept
  // the documented pattern and fail closed when signature headers are present but invalid.
  const candidates = [headers.get("x-qvapay-signature"), headers.get("x-signature"), headers.get("signature")].filter(Boolean) as string[];
  if (!candidates.length) return false;
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  return candidates.some(sig => safeEqualHex(sig.trim().replace(/^sha256=/i, ""), expected));
}

webhooks.post("/qvapay", async (c) => {
  const secret = process.env.QVPAY_WEBHOOK_SECRET;
  if (!secret || secret.startsWith("replace-")) return c.json({ ok: false, error: "webhook_not_configured" }, 503);
  const raw = await c.req.text();
  if (!verifySignature(secret, raw, c.req.raw.headers)) return c.json({ ok: false, error: "invalid_signature" }, 401);
  let body: any = {};
  try { body = JSON.parse(raw || "{}"); } catch { return c.json({ ok: false, error: "invalid_json" }, 400); }
  const providerInvoiceId = String(body.transaction_uuid ?? body.uuid ?? body.invoice_id ?? body.id ?? body.remote_id ?? "");
  const status = String(body.status ?? body.state ?? "").toLowerCase();
  if (!providerInvoiceId) return c.json({ ok: false, error: "invalid_payload" }, 400);
  const inv = state.db.select().from(invoices).where(eq(invoices.providerInvoiceId, providerInvoiceId)).get();
  if (!inv) {
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.ignored", targetType: "provider_invoice", targetId: providerInvoiceId, metaJson: JSON.stringify({ status }), createdAt: new Date() }).run();
    return c.json({ ok: true, ignored: true, idempotent: false });
  }
  if (inv.status === "paid") return c.json({ ok: true, idempotent: true });
  if (status === "paid" || status === "completed" || status === "success") {
    const meta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    const credits = Number(body.credits ?? body.meta?.credits ?? meta.credits ?? 0);
    state.db.update(invoices).set({ status: "paid", paidAt: new Date(), metaJson: JSON.stringify({ ...meta, webhookStatus: status, txId: body.tx_id ?? null }) }).where(eq(invoices.id, inv.id)).run();
    if (credits > 0) addLedger(state.db, { userId: inv.userId, type: "grant_purchase", source: "purchase", amount: Math.trunc(credits), refType: "invoice", refId: inv.id, idempotencyKey: `qvapay:${providerInvoiceId}` });
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.paid", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, credits }), createdAt: new Date() }).run();
  } else if (["failed", "canceled", "cancelled", "expired", "rejected"].includes(status)) {
    state.db.update(invoices).set({ status: status === "cancelled" ? "canceled" : (status as any) }).where(eq(invoices.id, inv.id)).run();
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.status", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ status, providerInvoiceId }), createdAt: new Date() }).run();
  }
  return c.json({ ok: true });
});
