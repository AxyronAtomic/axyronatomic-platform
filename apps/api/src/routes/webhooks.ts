import { Hono } from "hono";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { auditLog, invoices, subscriptions, plans, creditLedger, addLedger } from "@axyron/db";
import { state } from "../lib/state.ts";
import { isPg } from "../lib/db.ts";
import { applyQvaPayInvoiceEventPg } from "../lib/qvapay-events.ts";
import { readTextBodySafe, resolveMaxJsonBytes } from "../lib/safe-json.ts";

export const webhooks = new Hono();

function safeEqualHex(a: string, b: string) {
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(Buffer.from(a), Buffer.from(b)); } catch { return false; }
}

export function verifyQvaPayWebhookSignature(secret: string, raw: string, headers: Headers): boolean {
  const timestampHeader = headers.get("x-qvapay-timestamp");
  const timestamp = timestampHeader == null ? NaN : Number(timestampHeader);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowSeconds - timestamp) > 300) return false;
  // Merchant invoice webhooks have one documented signature header. Do not accept
  // undocumented aliases: they blur the boundary with unrelated webhook contracts.
  const signature = headers.get("x-qvapay-signature");
  if (!signature || !/^sha256=[a-f0-9]{64}$/i.test(signature.trim())) return false;
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  return safeEqualHex(signature.trim().slice("sha256=".length).toLowerCase(), expected);
}

webhooks.post("/qvapay", async (c) => {
  const secret = process.env.QVPAY_APP_SECRET;
  if (!secret || secret.startsWith("replace-")) return c.json({ ok: false, error: "webhook_not_configured", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const rawResult = await readTextBodySafe(c, resolveMaxJsonBytes());
  if (!rawResult.ok) {
    if (rawResult.error === "payload_too_large") return c.json({ ok: false, error: "payload_too_large", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 413);
    return c.json({ ok: false, error: "payload_read_error", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const raw = rawResult.text;
  if (!verifyQvaPayWebhookSignature(secret, raw, c.req.raw.headers)) return c.json({ ok: false, error: "invalid_signature", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 401);
  let body: any = {};
  try { body = JSON.parse(raw || "{}"); } catch { return c.json({ ok: false, error: "invalid_json", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400); }
  // Merchant invoice contract only: TopUp's "uuid" payload is intentionally rejected.
  const providerInvoiceId = typeof body.transaction_uuid === "string" ? body.transaction_uuid.trim() : "";
  const remoteId = typeof body.remote_id === "string" ? body.remote_id.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!providerInvoiceId || !remoteId || !["pending", "paid", "cancelled"].includes(status)) {
    return c.json({ ok: false, error: "invalid_merchant_invoice_payload", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }

  // Money received but the order cannot be fulfilled: leave a durable trail and
  // answer 409 so the provider/monitoring sees it (no silent 200 or retryable 500).
  const unfulfilledDetails = (reason: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ reason, providerInvoiceId, remoteId, amount: body.amount, ...extra });
  const logUnfulfilled = (invoiceId: string, reason: string) => {
    console.error(JSON.stringify({ level: "error", event: "billing.paid_unfulfilled", invoiceId, reason }));
  };

  if (isPg()) {
    const result = await applyQvaPayInvoiceEventPg({
      providerInvoiceId, remoteId, status: status as "pending" | "paid" | "cancelled",
      amount: body.amount, txId: body.tx_id,
    });
    return c.json(result.body, result.status as any);
  }

  let inv = state.db.select().from(invoices).where(eq(invoices.providerInvoiceId, providerInvoiceId)).get();
  if (!inv) {
    // Same remote_id recovery as PostgreSQL, atomically under the SQLite write lock.
    const bound = state.sqlite.transaction(() => {
      const candidate = state.db.select().from(invoices)
        .where(and(eq(invoices.id, remoteId), eq(invoices.provider, "qvapay"), isNull(invoices.providerInvoiceId))).get();
      if (!candidate) return null;
      const updated = state.db.update(invoices).set({ providerInvoiceId })
        .where(and(eq(invoices.id, remoteId), isNull(invoices.providerInvoiceId))).run();
      if (Number((updated as any)?.changes ?? 0) !== 1) return null;
      state.db.insert(auditLog).values({
        id: randomUUID(), action: "webhook.qvapay.bound_by_remote_id", targetType: "invoice",
        targetId: remoteId, metaJson: JSON.stringify({ providerInvoiceId, remoteId }), createdAt: new Date(),
      }).run();
      return state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get() ?? null;
    }).immediate();
    if (!bound) {
      const existingLocal = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
      if (existingLocal) {
        state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.correlation_mismatch", targetType: "invoice", targetId: remoteId, metaJson: JSON.stringify({ providerInvoiceId, remoteId }), createdAt: new Date() }).run();
        if (status === "paid") {
          state.db.insert(auditLog).values({ id: randomUUID(), action: "billing.paid_unfulfilled", targetType: "invoice", targetId: remoteId, metaJson: unfulfilledDetails("invoice_correlation_mismatch"), createdAt: new Date() }).run();
          logUnfulfilled(remoteId, "invoice_correlation_mismatch");
        }
        return c.json({ ok: false, error: "invoice_correlation_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
      }
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.ignored", targetType: "provider_invoice", targetId: providerInvoiceId, metaJson: JSON.stringify({ status, remoteId }), createdAt: new Date() }).run();
      return c.json({ ok: true, ignored: true, idempotent: false });
    }
    inv = bound;
  }
  if (inv.id !== remoteId) {
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.correlation_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, remoteId }), createdAt: new Date() }).run();
    if (status === "paid") {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "billing.paid_unfulfilled", targetType: "invoice", targetId: inv.id, metaJson: unfulfilledDetails("invoice_correlation_mismatch"), createdAt: new Date() }).run();
      logUnfulfilled(inv.id, "invoice_correlation_mismatch");
    }
    return c.json({ ok: false, error: "invoice_correlation_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  if (inv.status === "paid") {
    const paidMeta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    const expectedCredits = Number(paidMeta.credits ?? paidMeta.expectedCredits ?? 0);
    if (expectedCredits > 0) {
      const grant = state.db.select().from(creditLedger)
        .where(eq(creditLedger.idempotencyKey, `qvapay:${providerInvoiceId}`)).get();
      const expectedType = inv.kind === "subscription" ? "grant_subscription" : "grant_purchase";
      const expectedSource = inv.kind === "subscription" ? "subscription" : "purchase";
      const expectedRefType = inv.kind === "subscription" ? "subscription" : "invoice";
      if (!grant || grant.userId !== inv.userId || grant.type !== expectedType
        || grant.source !== expectedSource || grant.amount !== expectedCredits
        || grant.refType !== expectedRefType || (inv.kind === "credits" && grant.refId !== inv.id)
        || (inv.kind === "subscription" && !grant.refId)) {
        if (status === "paid") {
          state.db.insert(auditLog).values({ id: randomUUID(), action: "billing.paid_unfulfilled", targetType: "invoice", targetId: inv.id, metaJson: unfulfilledDetails("paid_invoice_ledger_invariant_failed"), createdAt: new Date() }).run();
          logUnfulfilled(inv.id, "paid_invoice_ledger_invariant_failed");
        }
        return c.json({ ok: false, error: "paid_invoice_ledger_invariant_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
      }
    }
    return c.json({ ok: true, idempotent: true });
  }
  if (status === "paid") {
    const paidAmount = Number(body.amount);
    const expectedAmountCents = Number(inv.amountCents);
    const meta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    const credits = Number(meta.credits ?? meta.expectedCredits ?? 0);
    const auditUnfulfilled = (reason: string, extra: Record<string, unknown> = {}) => {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "billing.paid_unfulfilled", targetType: "invoice", targetId: inv!.id, metaJson: unfulfilledDetails(reason, extra), createdAt: new Date() }).run();
      logUnfulfilled(inv!.id, reason);
    };
    if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== expectedAmountCents) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.amount_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ expectedAmountCents, receivedAmount: body.amount }), createdAt: new Date() }).run();
      auditUnfulfilled("amount_mismatch", { expectedAmountCents, receivedAmount: body.amount });
      return c.json({ ok: false, error: "amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (!Number.isSafeInteger(credits) || credits < 0 || (inv.kind === "credits" && credits === 0) ||
        (inv.kind !== "credits" && inv.kind !== "subscription")) {
      auditUnfulfilled("invalid_invoice_credit_metadata");
      return c.json({ ok: false, error: "invalid_invoice_credit_metadata", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    // Keep invoice transition, credit grant, and audit record in one SQLite transaction.
    // A failure at any point rolls back the payment transition as well as the ledger grant.
    let idempotent = false;
    let rejection: string | null = null;
    state.sqlite.transaction(() => {
      // Re-read after acquiring the write lock: the earlier lookup is not authoritative
      // when two provider callbacks arrive concurrently.
      const current = state.db.select().from(invoices).where(eq(invoices.id, inv.id)).get();
      if (!current) throw new Error("invoice_not_found");
      if (current.status === "paid") { idempotent = true; return; }
      if (current.status !== "pending") { rejection = "invoice_not_payable"; return; }
      const currentMeta = current.metaJson ? JSON.parse(current.metaJson) : {};
      const currentCredits = Number(currentMeta.credits ?? currentMeta.expectedCredits ?? 0);
      if (!Number.isSafeInteger(currentCredits) || currentCredits < 0 ||
          (current.kind === "credits" && currentCredits === 0) ||
          (current.kind !== "credits" && current.kind !== "subscription")) {
        rejection = "invalid_invoice_credit_metadata"; return;
      }
      let currentSubscriptionId: string | null = null;
      const periodDays = Number(currentMeta.periodDays ?? 30);
      if (current.kind === "subscription") {
        if (!["new", "renewal"].includes(String(currentMeta.subscriptionAction)) || !currentMeta.planId ||
            !Number.isSafeInteger(periodDays) || periodDays < 1 || periodDays > 366) {
          rejection = "invalid_subscription_invoice_metadata"; return;
        }
        if (currentMeta.subscriptionAction === "renewal") {
          const sub = state.db.select().from(subscriptions).where(and(eq(subscriptions.id, String(currentMeta.subscriptionId || "")), eq(subscriptions.userId, current.userId))).get();
          if (!sub || !["active", "past_due"].includes(sub.status)) { rejection = "subscription_not_renewable"; return; }
          currentSubscriptionId = sub.id;
        } else {
          const plan = state.db.select().from(plans).where(eq(plans.id, String(currentMeta.planId))).get();
          if (!plan) { rejection = "subscription_plan_missing"; return; }
          const active = state.db.select().from(subscriptions).where(eq(subscriptions.userId, current.userId)).all()
            .find((item: any) => item.status === "active" || item.status === "past_due");
          if (active) { rejection = "active_subscription_exists"; return; }
          currentSubscriptionId = randomUUID();
        }
      }
      if (Number(current.amountCents) !== expectedAmountCents) throw new Error("invoice_amount_changed");
      const updated = state.db.update(invoices)
        .set({ status: "paid", paidAt: new Date(), metaJson: JSON.stringify({ ...currentMeta, webhookStatus: status, txId: body.tx_id ?? null }) })
        .where(and(eq(invoices.id, current.id), eq(invoices.status, "pending"))).run();
      const changes = Number((updated as any)?.changes ?? 0);
      if (changes !== 1) throw new Error("invoice_payment_state_conflict");
      if (current.kind === "subscription" && currentSubscriptionId) {
        if (currentMeta.subscriptionAction === "renewal") {
          const sub = state.db.select().from(subscriptions).where(eq(subscriptions.id, currentSubscriptionId)).get();
          if (!sub) throw new Error("subscription_not_found");
          const base = Math.max(new Date(sub.currentPeriodEnd).getTime(), Date.now());
          state.db.update(subscriptions).set({ status: "active", currentPeriodEnd: new Date(base + periodDays * 86400_000) }).where(eq(subscriptions.id, currentSubscriptionId)).run();
        } else {
          state.db.insert(subscriptions).values({
            id: currentSubscriptionId, userId: current.userId, planId: String(currentMeta.planId),
            status: "active", currentPeriodEnd: new Date(Date.now() + periodDays * 86400_000), createdAt: new Date(),
          }).run();
        }
      }
      if (currentCredits > 0) {
        const isSubscription = current.kind === "subscription";
        // Use the synchronous SQLite ledger implementation so the grant is
        // completed before this transaction commits.
        addLedger(state.db, {
          userId: current.userId, type: isSubscription ? "grant_subscription" : "grant_purchase",
          source: isSubscription ? "subscription" : "purchase", amount: currentCredits,
          refType: isSubscription ? "subscription" : "invoice",
          refId: isSubscription ? currentSubscriptionId! : current.id,
          idempotencyKey: `qvapay:${providerInvoiceId}`,
        });
      }
      state.db.insert(auditLog).values({
        id: randomUUID(), action: "webhook.qvapay.paid", targetType: "invoice",
        targetId: current.id, metaJson: JSON.stringify({ providerInvoiceId, credits: currentCredits }), createdAt: new Date(),
      }).run();
    }).immediate();
    if (idempotent) return c.json({ ok: true, idempotent: true });
    if (rejection) {
      auditUnfulfilled(rejection);
      return c.json({ ok: false, error: rejection, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
  } else if (status === "cancelled") {
    const cancellation = state.sqlite.transaction(() => {
      const current = state.db.select().from(invoices).where(eq(invoices.id, inv.id)).get();
      if (!current || current.providerInvoiceId !== providerInvoiceId || current.id !== remoteId) {
        throw new Error("invoice_correlation_changed");
      }
      if (current.status !== "pending") return current.status;
      const updated = state.db.update(invoices).set({ status: "canceled" })
        .where(and(eq(invoices.id, current.id), eq(invoices.status, "pending"))).run();
      if (Number((updated as any)?.changes ?? 0) !== 1) throw new Error("invoice_cancellation_state_conflict");
      state.db.insert(auditLog).values({
        id: randomUUID(), action: "webhook.qvapay.status", targetType: "invoice",
        targetId: current.id, metaJson: JSON.stringify({ status, providerInvoiceId }), createdAt: new Date(),
      }).run();
      return "canceled";
    }).immediate();
    if (cancellation === "paid") return c.json({ ok: true, idempotent: true });
  }
  return c.json({ ok: true });
});
