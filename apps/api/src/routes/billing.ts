import { Hono } from "hono";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { auditLog, getBalance, getSqlite, invoices, plans } from "@axyron/db";
import { QvaPayClient, qvapayAuthFromEnv, canCreateMerchantInvoices } from "@axyron/payments";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";

export const billing = new Hono<Authed>();
billing.use("*", requireAuth);

function creditsUnitCents() {
  const n = Number(process.env.CREDITS_UNIT_CENTS ?? "100");
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 100;
}
function tx<T>(fn: () => T): T { const s = getSqlite(state.db); return s?.transaction ? s.transaction(fn).immediate() : fn(); }

billing.get("/plans", (c) => c.json({ ok: true, plans: state.db.select().from(plans).all(), note: "Prices/credits admin-configurable; no public free inference." }));
billing.get("/credits", (c) => c.json({ ok: true, balance: getBalance(state.db, c.get("user").id) }));
billing.get("/invoices", (c) => c.json({ ok: true, invoices: state.db.select().from(invoices).where(eq(invoices.userId, c.get("user").id)).orderBy(desc(invoices.createdAt)).all() }));

billing.post("/credits/purchase-intent", async (c) => {
  // Server computes amount/currency/credits source of truth. Client amount is ignored to avoid arbitrary credit grants.
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ credits: z.number().int().min(1).max(100000), currency: z.string().trim().toUpperCase().default("USD"), description: z.string().max(255).optional(), amountCents: z.number().int().min(1).max(10000000).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const currency = parsed.data.currency === "USD" ? "USD" : parsed.data.currency;
  const expectedAmountCents = parsed.data.credits * creditsUnitCents();
  if (expectedAmountCents <= 0) return c.json({ ok: false, error: "invalid_pricing" }, 400);
  if (parsed.data.amountCents != null && parsed.data.amountCents !== expectedAmountCents) {
    return c.json({ ok: false, error: "amount_mismatch_local_pricing", expectedAmountCents, credits: parsed.data.credits }, 400);
  }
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
        amount: expectedAmountCents / 100,
        description: (parsed.data.description || `AXYRON ATOMIC credits ${parsed.data.credits}`).slice(0, 255),
        remote_id: localId,
        webhook: process.env.QVPAY_WEBHOOK_CALLBACK_URL || undefined,
      });
      if (res.ok) {
        const d = res.data || {};
        providerInvoiceId = d.transaction_uuid ? String(d.transaction_uuid) : (d.remote_id ? String(d.remote_id) : undefined);
        paymentUrl = d.url ? String(d.url) : (d.signedUrl ? String(d.signedUrl) : undefined);
        providerStatus = providerInvoiceId ? "pending_payment" : "pending_integration";
      } else providerStatus = `provider_error_${res.status}`;
    } catch { providerStatus = "provider_error"; }
  } else {
    providerStatus = "merchant_app_credentials_required";
  }
  tx(() => {
    state.db.insert(invoices).values({ id: localId, userId, kind: "credits", amountCents: expectedAmountCents, currency, status: "pending", provider: "qvapay", providerInvoiceId, providerStatus, idempotencyKey: `intent:${localId}`, metaJson: JSON.stringify({ expectedCredits: parsed.data.credits, credits: parsed.data.credits, providerStatus, authMode: auth?.mode || "none", pricing: { unitCents: creditsUnitCents(), source: "server" } }), createdAt: now }).run();
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: userId, action: "invoice.created", targetType: "invoice", targetId: localId, metaJson: JSON.stringify({ providerStatus, hasUrl: !!paymentUrl, expectedAmountCents, currency, expectedCredits: parsed.data.credits }), createdAt: now }).run();
  });
  return c.json({ ok: true, invoiceId: localId, provider: "qvapay", providerStatus, providerInvoiceId, paymentUrl, credits: parsed.data.credits, amountCents: expectedAmountCents, currency, message: "Credits granted only after verified webhook/payment confirmation and only from local invoice expectedCredits. Browser redirect never grants credits." }, 202);
});
