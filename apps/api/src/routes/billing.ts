import { Hono } from "hono";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { auditLog, getBalance, invoices, plans } from "@axyron/db";
import { QvaPayClient, qvapayAuthFromEnv, canCreateMerchantInvoices } from "@axyron/payments";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";

export const billing = new Hono<Authed>();
billing.use("*", requireAuth);

billing.get("/plans", (c) => c.json({ ok: true, plans: state.db.select().from(plans).all(), note: "Prices/credits admin-configurable; no public free inference." }));
billing.get("/credits", (c) => c.json({ ok: true, balance: getBalance(state.db, c.get("user").id) }));
billing.get("/invoices", (c) => c.json({ ok: true, invoices: state.db.select().from(invoices).where(eq(invoices.userId, c.get("user").id)).orderBy(desc(invoices.createdAt)).all() }));

billing.post("/credits/purchase-intent", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ credits: z.number().int().min(1).max(100000), amountCents: z.number().int().min(0).max(10000000), currency: z.string().default("USD"), description: z.string().max(255).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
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
        amount: parsed.data.amountCents / 100,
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
  state.db.insert(invoices).values({ id: localId, userId, kind: "credits", amountCents: parsed.data.amountCents, currency: parsed.data.currency, status: "pending", provider: "qvapay", providerInvoiceId, idempotencyKey: `intent:${localId}`, metaJson: JSON.stringify({ credits: parsed.data.credits, providerStatus, authMode: auth?.mode || "none" }), createdAt: now }).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: userId, action: "invoice.created", targetType: "invoice", targetId: localId, metaJson: JSON.stringify({ providerStatus, hasUrl: !!paymentUrl }), createdAt: now }).run();
  return c.json({ ok: true, invoiceId: localId, provider: "qvapay", providerStatus, providerInvoiceId, paymentUrl, credits: parsed.data.credits, message: "Credits granted only after verified webhook/payment confirmation, never by browser redirect. /v2/create_invoice requires app-id/app-secret." }, 202);
});
