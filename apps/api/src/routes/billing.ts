import { Hono } from "hono";
import { z } from "zod/v3";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { auditLog, getBalance, invoices, plans } from "@axyron/db";
import { QvaPayClient, qvapayAuthFromEnv, canCreateMerchantInvoices } from "@axyron/payments";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";

export const billing = new Hono<Authed>();
billing.use("*", requireAuth);

billing.get("/plans", async (c) => {
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM plans ORDER BY created_at ASC`);
    return c.json({ ok: true, plans: r.rows, note: "Prices/credits admin-configurable; no public free inference." });
  }
  return c.json({ ok: true, plans: state.db.select().from(plans).all(), note: "Prices/credits admin-configurable; no public free inference." });
});
billing.get("/credits", async (c) => c.json({ ok: true, balance: await ledger().getBalance(c.get("user").id) }));
billing.get("/pricing", async (c) => {
  const unitPriceCents = Number(process.env.CREDITS_PRICE_CENTS_PER_CREDIT);
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) {
    return c.json({ ok: false, error: "credit_pricing_not_configured" }, 503);
  }
  return c.json({ ok: true, currency: "USD", unitPriceCents });
});
billing.get("/invoices", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM invoices WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200`, [userId]);
    return c.json({ ok: true, invoices: r.rows });
  }
  return c.json({ ok: true, invoices: state.db.select().from(invoices).where(eq(invoices.userId, userId)).orderBy(desc(invoices.createdAt)).all() });
});

billing.post("/credits/purchase-intent", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ credits: z.number().int().min(1).max(100000), description: z.string().max(255).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const unitPriceCents = Number(process.env.CREDITS_PRICE_CENTS_PER_CREDIT);
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) return c.json({ ok: false, error: "credit_pricing_not_configured" }, 503);
  const amountCents = parsed.data.credits * unitPriceCents;
  if (!Number.isSafeInteger(amountCents) || amountCents > 10000000) return c.json({ ok: false, error: "purchase_amount_out_of_range" }, 400);
  const userId = c.get("user").id;
  const localId = randomUUID();
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  const now = new Date();
  let providerInvoiceId: string | undefined;
  let paymentUrl: string | undefined;
  let providerStatus = "pending_integration";
  if (canCreateMerchantInvoices(auth) && auth?.mode === "app") {
    try {
      const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
      const res = await client.createInvoiceV2({
        amount: amountCents / 100,
        description: (parsed.data.description || `AXYRON ATOMIC credits ${parsed.data.credits}`).slice(0, 255),
        remote_id: localId,
        webhook: process.env.QVPAY_WEBHOOK_CALLBACK_URL || undefined,
      });
      if (res.ok) {
        const d = res.data || {};
        providerInvoiceId = d.transaction_uuid ? String(d.transaction_uuid) : undefined;
        paymentUrl = d.url ? String(d.url) : undefined;
        providerStatus = providerInvoiceId ? "pending_payment" : "pending_integration";
      } else providerStatus = `provider_error_${res.status}`;
    } catch { providerStatus = "provider_error"; }
  } else {
    providerStatus = "merchant_app_credentials_required";
  }
  const meta = JSON.stringify({ credits: parsed.data.credits, providerStatus, authMode: auth?.mode || "none" });
  if (isPg()) {
    await tx(async (cx) => {
      await cx.query(`INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,provider_invoice_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'credits',$3,$4,'pending','qvapay',$5,$6,$7::jsonb,$8)`,
        [localId, userId, amountCents, "USD", providerInvoiceId ?? null, `intent:${localId}`, meta, now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice.created','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), userId, localId, JSON.stringify({ providerStatus, hasUrl: !!paymentUrl }), now]);
    });
  } else {
    state.db.insert(invoices).values({ id: localId, userId, kind: "credits", amountCents, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId, idempotencyKey: `intent:${localId}`, metaJson: meta, createdAt: now }).run();
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: userId, action: "invoice.created", targetType: "invoice", targetId: localId, metaJson: JSON.stringify({ providerStatus, hasUrl: !!paymentUrl }), createdAt: now }).run();
  }
  return c.json({ ok: true, invoiceId: localId, provider: "qvapay", providerStatus, providerInvoiceId, paymentUrl, credits: parsed.data.credits, amountCents, currency: "USD", message: "Credits granted only after verified webhook/payment confirmation, never by browser redirect. /v2/create_invoice requires app-id/app-secret." }, 202);
});
