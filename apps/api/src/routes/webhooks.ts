import { Hono } from "hono";
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { addLedger, invoices } from "@axyron/db";
import { state } from "../lib/state.ts";

export const webhooks = new Hono();

webhooks.post("/qvapay", async (c) => {
  const secret = process.env.QVPAY_WEBHOOK_SECRET;
  if (!secret) return c.json({ ok: false, error: "webhook_not_configured" }, 503);
  const sig = c.req.header("x-qvapay-signature") || "";
  const raw = await c.req.text();
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  const okSig = sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!okSig) return c.json({ ok: false, error: "invalid_signature" }, 401);
  const body = JSON.parse(raw || "{}");
  const providerInvoiceId = String(body.invoice_id || body.id || "");
  const status = String(body.status || "");
  if (!providerInvoiceId) return c.json({ ok: false, error: "invalid_payload" }, 400);
  const inv = state.db.select().from(invoices).where(eq(invoices.providerInvoiceId, providerInvoiceId)).get();
  if (!inv) return c.json({ ok: true, ignored: true });
  if (inv.status === "paid") return c.json({ ok: true, idempotent: true });
  if (status === "paid") {
    state.db.update(invoices).set({ status: "paid", paidAt: new Date() }).where(eq(invoices.id, inv.id)).run();
    const credits = Number(body.credits || 0);
    if (credits > 0) addLedger(state.db, { userId: inv.userId, type: "grant_purchase", source: "purchase", amount: credits, refType: "invoice", refId: inv.id, idempotencyKey: `qvapay:${providerInvoiceId}` });
  } else if (status === "failed" || status === "canceled") {
    state.db.update(invoices).set({ status }).where(eq(invoices.id, inv.id)).run();
  }
  return c.json({ ok: true });
});
