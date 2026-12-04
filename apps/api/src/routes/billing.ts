// Commercial catalog activation is delivered by the versioned DB migration.
// Dashboard credit ledger endpoint is part of the authenticated user billing surface.
// PostgreSQL catalog activation uses native boolean literals.
import { Hono } from "hono";
import { z } from "zod/v3";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { auditLog, getBalance, invoices, planOffers, plans, subscriptions } from "@axyron/db";
import { QvaPayClient, qvapayAuthFromEnv, canCreateMerchantInvoices, parseStablecoinAmount, trustWalletConfigFromEnv, verifyEvmStablecoinPayment, verifyTronStablecoinPayment, isValidTransactionHash } from "@axyron/payments";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import {
  isPlanContractable,
  isPlanPublished,
  offerMaxRedemptions,
  parseFeatures,
  planIncludedCredits,
  planInterval,
  resolvePlanPrice,
} from "../lib/pricing.ts";

export const billing = new Hono<Authed>();
const FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";

async function restoreFreeSubscriptionPg(cx: any, userId: string, now: Date) {
  const end = new Date(4102444800000);
  await cx.query(
    `INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
     SELECT $1,$2,id,'active',$3,$4 FROM plans WHERE id=$5
     ON CONFLICT(id) DO UPDATE SET status='active',current_period_end=EXCLUDED.current_period_end,plan_id=EXCLUDED.plan_id`,
    ["free:" + userId, userId, end, now, FREE_PLAN_ID],
  );
}
function restoreFreeSubscriptionSqlite(userId: string, now: Date) {
  state.sqlite.prepare(
    `INSERT OR IGNORE INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
     SELECT ?,?,id,'active',?,? FROM plans WHERE id=?`,
  ).run("free:" + userId, userId, 4102444800000, now.getTime(), FREE_PLAN_ID);
  state.sqlite.prepare(
    "UPDATE subscriptions SET status='active',current_period_end=?,plan_id=? WHERE id=? AND user_id=?",
  ).run(4102444800000, FREE_PLAN_ID, "free:" + userId, userId);
}

async function loadOffers(planIds: string[]): Promise<any[]> {
  if (!planIds.length) return [];
  if (isPg()) {
    return (await pg().query("SELECT * FROM plan_offers WHERE plan_id = ANY($1::text[])", [planIds])).rows;
  }
  return state.db.select().from(planOffers).where(inArray(planOffers.planId, planIds)).all();
}

async function computeExhaustedOffers(offers: any[]): Promise<Set<string>> {
  const exhausted = new Set<string>();
  for (const offer of offers) {
    const max = offerMaxRedemptions(offer);
    if (!max) continue;
    const id = String(offer.id);
    let used = 0;
    if (isPg()) {
      const r = await pg().query(
        "SELECT COUNT(*)::int AS n FROM invoices WHERE status NOT IN ('failed','canceled') AND meta_json->>'offerId'=$1",
        [id],
      );
      used = Number(r.rows[0]?.n ?? 0);
    } else {
      const row = state.sqlite.prepare(
        "SELECT COUNT(*) AS n FROM invoices WHERE status NOT IN ('failed','canceled') AND json_extract(meta_json,'$.offerId')=?",
      ).get(id) as { n?: number } | undefined;
      used = Number(row?.n ?? 0);
    }
    if (used >= max) exhausted.add(id);
  }
  return exhausted;
}

/**
 * Revalidate a selected promotion while holding its row lock and in the same
 * transaction that inserts the invoice/debits the wallet. Pending invoices
 * count as redemptions, matching computeExhaustedOffers, so concurrent buyers
 * cannot both consume the final slot.
 */
function assertOfferAvailableInTransaction(
  cx: any,
  plan: any,
  resolved: any,
  code?: string,
): Promise<void> | void {
  if (!resolved?.promo || !resolved.offerId) return;
  const id = String(resolved.offerId);
  const validate = (offer: any, used: number) => {
    if (!offer) throw new Error("offer_no_longer_available");
    const max = offerMaxRedemptions(offer);
    if (max !== null && used >= max) throw new Error("offer_no_longer_available");
    // Evaluate the offer after acquiring the lock, not at request start: a
    // transaction may have waited long enough for the offer window to close.
    const current = resolvePlanPrice(plan, [offer], Date.now(), { code });
    if (!current.promo || current.offerId !== id || current.finalCents !== resolved.finalCents) {
      throw new Error("offer_no_longer_available");
    }
  };
  if (isPg()) {
    return (async () => {
      const locked = await cx.query("SELECT * FROM plan_offers WHERE id=$1 FOR UPDATE", [id]);
      const offer = locked.rows[0];
      if (!offer) throw new Error("offer_no_longer_available");
      const count = await cx.query(
        "SELECT COUNT(*)::int AS n FROM invoices WHERE status NOT IN ('failed','canceled') AND meta_json->>'offerId'=$1",
        [id],
      );
      validate(offer, Number(count.rows[0]?.n ?? 0));
    })();
  }
  const offer = state.sqlite.prepare("SELECT * FROM plan_offers WHERE id=?").get(id);
  const count = state.sqlite.prepare(
    "SELECT COUNT(*) AS n FROM invoices WHERE status NOT IN ('failed','canceled') AND json_extract(meta_json,'$.offerId')=?",
  ).get(id) as { n?: number } | undefined;
  validate(offer, Number(count?.n ?? 0));
}

/** Shape a plan for the API. Prices are resolved server-side; never computed by clients. */
function presentPlan(plan: any, offers: any[], now: number, code?: string | null) {
  const resolved = resolvePlanPrice(plan, offers, now, { code });
  const interval = planInterval(plan);
  const published = isPlanPublished(plan);
  const contractable = isPlanContractable(plan);
  return {
    id: plan.id,
    name: plan.name,
    description: plan.description ?? null,
    normalPriceCents: resolved.normalCents,
    finalPriceCents: resolved.finalCents,
    priceCents: resolved.finalCents,
    discountCents: resolved.discountCents,
    currency: resolved.currency,
    interval,
    includedCredits: planIncludedCredits(plan),
    active: published,
    published,
    contractable,
    purchasable: contractable,
    sortOrder: Number(plan.sort_order ?? plan.sortOrder ?? 0),
    productKey: plan.product_key ?? plan.productKey ?? null,
    features: parseFeatures(plan.features_json ?? plan.featuresJson),
    offer: resolved.promo
      ? { id: resolved.offerId, label: resolved.offerLabel, startsAt: resolved.offerStartsAt, endsAt: resolved.offerEndsAt }
      : null,
  };
}

function publishedPlanRows() {
  return isPg()
    ? pg().query("SELECT * FROM plans WHERE active=true ORDER BY sort_order ASC, created_at ASC, id ASC").then((r) => r.rows)
    : Promise.resolve(
      state.db.select().from(plans).where(eq(plans.active, true))
        .orderBy(asc(plans.sortOrder), asc(plans.createdAt), asc(plans.id)).all(),
    );
}

billing.get("/public-catalog", async (c) => {
  // Public pricing catalog: expose the commercial prices configured in the
  // backend, including monthly and annual intervals. Availability for checkout
  // is reported separately per plan so no client invents or hardcodes prices.
  const now = Date.now();
  const rows = await publishedPlanRows();
  const offers = await loadOffers(rows.map((plan: any) => String(plan.id)));
  return c.json({ ok: true, plans: rows.map((plan: any) => presentPlan(plan, offers, now)) });
});

billing.get("/public-plans", async (c) => {
  // Published/visible plans. Purchasability is reported per plan and remains
  // fail-closed for unpublished, credit-less or annual plans.
  const now = Date.now();
  const rows = await publishedPlanRows();
  const offers = await loadOffers(rows.map((plan: any) => String(plan.id)));
  return c.json({
    ok: true,
    plans: rows.map((plan: any) => presentPlan(plan, offers, now)),
    note: "Published plans; purchasable is reported per plan and never derived from client input.",
  });
});

billing.use("/plans", requireAuth);
billing.use("/credits", requireAuth);
billing.use("/pricing", requireAuth);
billing.use("/invoices", requireAuth);
billing.use("/credits/*", requireAuth);
billing.use("/subscriptions", requireAuth);
billing.use("/subscriptions/*", requireAuth);

billing.get("/plans", async (c) => {
  // Authenticated checkout catalog: only plans the backend will actually sell.
  // Prices are resolved here (including any active offer) and re-validated at checkout.
  const now = Date.now();
  const rows = isPg()
    ? (await pg().query(`SELECT * FROM plans WHERE active=true AND contractable=true AND included_credits>0 AND interval IN ('month','year') ORDER BY sort_order ASC, created_at ASC, id ASC`)).rows
    : state.db.select().from(plans)
      .where(and(eq(plans.active, true), eq(plans.contractable, true)))
      .orderBy(asc(plans.sortOrder), asc(plans.createdAt), asc(plans.id)).all()
      .filter((plan: any) => isPlanContractable(plan));
  const offers = await loadOffers(rows.map((plan: any) => String(plan.id)));
  return c.json({
    ok: true,
    plans: rows.map((plan: any) => presentPlan(plan, offers, now)),
    note: "Prices/credits are admin-configurable; annual plans use monthly credit grants during each paid annual term.",
  });
});
billing.get("/credits", async (c) => c.json({ ok: true, balance: await ledger().getBalance(c.get("user").id) }));

billing.get("/credits/ledger", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const r = await pg().query(
      `SELECT id,type,source,amount,balance_after,ref_type,ref_id,meta_json,created_at
       FROM credit_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,
      [userId],
    );
    return c.json({ ok: true, entries: r.rows });
  }
  const rows = state.sqlite.prepare(
    `SELECT id,type,source,amount,balance_after AS balanceAfter,ref_type AS refType,ref_id AS refId,meta_json AS metaJson,created_at AS createdAt
     FROM credit_ledger WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 100`,
  ).all(userId);
  return c.json({ ok: true, entries: rows });
});
billing.get("/pricing", async (c) => {
  const unitPriceCents = Number(process.env.CREDITS_PRICE_CENTS_PER_CREDIT);
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) {
    return c.json({ ok: false, error: "credit_pricing_not_configured", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }
  return c.json({ ok: true, currency: "USD", unitPriceCents });
});
billing.get("/invoices", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM invoices WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 200`, [userId]);
    return c.json({ ok: true, invoices: r.rows });
  }
  return c.json({ ok: true, invoices: state.db.select().from(invoices).where(eq(invoices.userId, userId)).orderBy(desc(invoices.createdAt), desc(invoices.id)).limit(200).all() });
});

billing.post("/credits/purchase-intent", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ credits: z.number().int().min(1).max(100000), description: z.string().max(255).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const unitPriceCents = Number(process.env.CREDITS_PRICE_CENTS_PER_CREDIT);
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) return c.json({ ok: false, error: "credit_pricing_not_configured", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const amountCents = parsed.data.credits * unitPriceCents;
  if (!Number.isSafeInteger(amountCents) || amountCents > 10000000) return c.json({ ok: false, error: "purchase_amount_out_of_range", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);

  const userId = c.get("user").id;
  const suppliedKey = c.req.header("Idempotency-Key")?.trim();
  if (suppliedKey && !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "invalid_idempotency_key", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const localId = randomUUID();
  const idempotencyKey = `credits-intent:${userId}:${suppliedKey || localId}`;
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ credits: parsed.data.credits, amountCents, currency: "USD" }))
    .digest("hex");

  const findExisting = async () => isPg()
    ? (await pg().query("SELECT * FROM invoices WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, idempotencyKey])).rows[0]
    : state.db.select().from(invoices).where(eq(invoices.idempotencyKey, idempotencyKey)).get();
  const formatExisting = (row: any) => {
    const rawMeta = row.meta_json ?? row.metaJson;
    const meta = typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta ?? {};
    return {
      ok: true, invoiceId: String(row.id), provider: "qvapay",
      providerStatus: meta.providerStatus ?? "pending_reconciliation",
      providerInvoiceId: row.provider_invoice_id ?? row.providerInvoiceId ?? undefined,
      paymentUrl: meta.paymentUrl ?? undefined,
      credits: Number(meta.credits), amountCents: Number(row.amount_cents ?? row.amountCents),
      currency: String(row.currency), idempotent: true,
      message: "Existing purchase intent reused. Credits are granted only after verified webhook/payment confirmation.",
    };
  };

  const now = new Date();
  const initialMeta = JSON.stringify({
    credits: parsed.data.credits, fingerprint, providerStatus: "provider_request_not_started",
    authMode: "not_checked", paymentUrl: null,
  });

  // Reserve the idempotency key before contacting the payment provider. A retry
  // can therefore never create a second remote invoice for the same client key.
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query(
          `INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'credits',$3,'USD','pending','qvapay',$4,$5::jsonb,$6)`,
          [localId, userId, amountCents, idempotencyKey, initialMeta, now],
        );
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'invoice.created','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), userId, localId, JSON.stringify({ credits: parsed.data.credits, idempotencyKey }), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        state.db.insert(invoices).values({
          id: localId, userId, kind: "credits", amountCents, currency: "USD",
          status: "pending", provider: "qvapay", idempotencyKey, metaJson: initialMeta, createdAt: now,
        }).run();
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: userId, action: "invoice.created",
          targetType: "invoice", targetId: localId,
          metaJson: JSON.stringify({ credits: parsed.data.credits, idempotencyKey }), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error: any) {
    const code = String(error?.code ?? error?.cause?.code ?? "");
    if (code !== "23505" && code !== "SQLITE_CONSTRAINT_UNIQUE" &&
        !(code === "SQLITE_CONSTRAINT" && String(error?.message ?? "").toLowerCase().includes("unique"))) throw error;
    const existing = await findExisting();
    if (!existing) throw error;
    const rawMeta = existing.meta_json ?? existing.metaJson;
    const meta = typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta ?? {};
    if (meta.fingerprint !== fingerprint) {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    return c.json(formatExisting(existing), 202);
  }

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  let providerStatus = "merchant_app_credentials_required";
  let providerInvoiceId: string | undefined;
  let paymentUrl: string | undefined;
  if (canCreateMerchantInvoices(auth) && auth?.mode === "app") {
    // Mark the external side effect as started before making the request. If the
    // process dies mid-flight, retries reuse this local order; reconciliation
    // can recover it by remote_id without issuing another createInvoice call.
    providerStatus = "provider_request_started";
    const startedMeta = JSON.stringify({
      credits: parsed.data.credits, fingerprint, providerStatus,
      authMode: auth.mode, paymentUrl: null,
    });
    if (isPg()) await pg().query("UPDATE invoices SET meta_json=$1::jsonb WHERE id=$2", [startedMeta, localId]);
    else state.db.update(invoices).set({ metaJson: startedMeta }).where(eq(invoices.id, localId)).run();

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
        providerStatus = providerInvoiceId ? "pending_payment" : "provider_response_missing_uuid";
      } else providerStatus = `provider_error_${res.status}`;
    } catch {
      providerStatus = "provider_error_ambiguous";
    }
  }

  const finalMeta = JSON.stringify({
    credits: parsed.data.credits, fingerprint, providerStatus,
    authMode: auth?.mode || "none", paymentUrl: paymentUrl ?? null,
  });
  if (isPg()) {
    await pg().query(
      `UPDATE invoices SET provider_invoice_id=$1,meta_json=$2::jsonb WHERE id=$3 AND provider_invoice_id IS NULL`,
      [providerInvoiceId ?? null, finalMeta, localId],
    );
  } else {
    state.db.update(invoices).set({ providerInvoiceId, metaJson: finalMeta })
      .where(and(eq(invoices.id, localId), isNull(invoices.providerInvoiceId))).run();
  }

  return c.json({
    ok: true, invoiceId: localId, provider: "qvapay", providerStatus,
    providerInvoiceId, paymentUrl, credits: parsed.data.credits,
    amountCents, currency: "USD", idempotent: false,
    message: "Credits granted only after verified webhook/payment confirmation, never by browser redirect. /v2/create_invoice requires app-id/app-secret.", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 202);
});


async function createSubscriptionInvoice(
  userId: string,
  plan: any,
  renewalSubscriptionId?: string,
  promoCode?: string,
  expectedOfferId?: string | null,
  expectedPriceCents?: number,
) {
  const localId = randomUUID();
  const now = new Date();
  const includedCredits = Number(plan.included_credits ?? plan.includedCredits ?? 0);
  const interval = String(plan.interval ?? "month").toLowerCase();
  const periodDays = interval === "year" ? 365 : interval === "month" ? 30 : 0;
  // Resolve the authoritative price server-side from the plan and its offers.
  const offers = await loadOffers([String(plan.id)]);
  const exhausted = await computeExhaustedOffers(offers);
  const resolved = resolvePlanPrice(plan, offers, now.getTime(), { code: promoCode, exhaustedOfferIds: exhausted });
  const priceCents = resolved.finalCents;
  if (!Number.isSafeInteger(priceCents) || priceCents < 0 || !Number.isSafeInteger(includedCredits) || includedCredits < 0 || periodDays === 0) {
    throw new Error("invalid_plan_billing_values");
  }
  if (priceCents === 0) throw new Error("plan_not_billable");
  // Never collect a subscription payment for a plan that grants no usable credits.
  if (includedCredits === 0) throw new Error("plan_credit_allowance_not_configured");
  const meta = {
    credits: includedCredits,
    planId: String(plan.id),
    periodDays,
    interval,
    normalPriceCents: resolved.normalCents,
    finalPriceCents: priceCents,
    ...(resolved.promo
      ? { offerId: resolved.offerId, offerLabel: resolved.offerLabel, promoPriceCents: resolved.finalCents }
      : {}),
    subscriptionAction: renewalSubscriptionId ? "renewal" : "new",
    ...(renewalSubscriptionId ? { subscriptionId: renewalSubscriptionId } : {}),
  };
  const periodEnd = plan.subscription_period_end ?? plan.subscriptionPeriodEnd;
  const periodKey = renewalSubscriptionId ? String(new Date(periodEnd).getTime()) : new Date().toISOString().slice(0, 10);
  let idempotencyKey = renewalSubscriptionId
    ? "sub-intent:" + renewalSubscriptionId + ":" + periodKey
    : "sub-intent:new:" + userId + ":" + String(plan.id) + ":" + periodKey;
  let existing: any;
  if (isPg()) existing = (await pg().query("SELECT * FROM invoices WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, idempotencyKey])).rows[0];
  else existing = state.db.select().from(invoices).where(eq(invoices.idempotencyKey, idempotencyKey)).get();
  const formatExistingInvoice = (row: any) => {
    const rawMeta = row.meta_json ?? row.metaJson;
    const oldMeta = typeof rawMeta === "string" ? JSON.parse(rawMeta) : rawMeta ?? {};
    return { invoiceId: String(row.id), providerInvoiceId: row.provider_invoice_id ?? row.providerInvoiceId ?? undefined,
      paymentUrl: oldMeta.paymentUrl, providerStatus: oldMeta.providerStatus ?? "pending_payment",
      amountCents: Number(row.amount_cents ?? row.amountCents), currency: String(row.currency), planId: String(plan.id), idempotent: true };
  };
  // A provider-confirmed cancellation is terminal for that invoice, not for
  // the subscription period. Give an explicit retry a fresh idempotency key;
  // pending/ambiguous invoices remain reusable to avoid duplicate provider charges.
  if (existing && String(existing.status).toLowerCase() === "canceled") {
    idempotencyKey += ":retry:" + randomUUID();
    existing = null;
  }
  if (existing) {
    // An existing pending/ambiguous provider invoice is the durable result of
    // this idempotent operation. Reuse its immutable quote even if its own
    // redemption now exhausts the offer shown in the refreshed catalog.
    return formatExistingInvoice(existing);
  }
  if (expectedOfferId !== undefined && (resolved.offerId ?? null) !== expectedOfferId) throw new Error("offer_no_longer_available");
  if (expectedPriceCents !== undefined && resolved.finalCents !== expectedPriceCents) throw new Error("offer_no_longer_available");
  const metaJson = JSON.stringify(meta);

  // Persist the local order before contacting QvaPay. remote_id always maps back
  // to this immutable local invoice ID, so an orphaned provider invoice cannot
  // accidentally credit a different customer/order.
  try {
    if (isPg()) {
      await tx(async (cx) => {
        // The same account-row lock is used by paid-webhook activation. This
        // makes the no-active-subscription check atomic with invoice creation.
        const lockedUser = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        if (lockedUser.rowCount !== 1) throw new Error("subscription_user_not_found");
        const pendingInvoice = await cx.query(
          `SELECT id FROM invoices WHERE user_id=$1 AND kind='subscription' AND status='pending'
           AND (provider <> 'trust_wallet' OR NULLIF(meta_json->'crypto'->>'expiresAt','')::timestamptz > NOW()) LIMIT 1`,
          [userId],
        );
        if (pendingInvoice.rowCount) throw new Error("pending_subscription_invoice_exists");
        if (!renewalSubscriptionId) {
          const active = await cx.query(
            `SELECT s.id FROM subscriptions s
             WHERE s.user_id=$1 AND s.status IN ('active','past_due')
               AND s.plan_id<>$2 AND s.current_period_end>NOW() LIMIT 1`,
            [userId, FREE_PLAN_ID],
          );
          if (active.rowCount) throw new Error("active_subscription_exists");
        } else {
          const lockedSubscription = await cx.query(
            "SELECT id,current_period_end,status FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE",
            [renewalSubscriptionId, userId],
          );
          const row = lockedSubscription.rows[0];
          if (!row || !["active", "past_due"].includes(row.status)
            || new Date(row.current_period_end).getTime() !== new Date(periodEnd).getTime()) {
            throw new Error("subscription_renewal_state_changed");
          }
        }
        await assertOfferAvailableInTransaction(cx, plan, resolved, promoCode);
        await cx.query(
          `INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'subscription',$3,'USD','pending','qvapay',$4,$5::jsonb,$6)`,
          [localId, userId, priceCents, idempotencyKey, metaJson, now],
        );
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'subscription.invoice_created','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), userId, localId, JSON.stringify({ planId: plan.id, renewal: !!renewalSubscriptionId }), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const pendingInvoices = state.db.select().from(invoices)
          .where(and(eq(invoices.userId, userId), eq(invoices.kind, "subscription"), eq(invoices.status, "pending"))).all();
        const hasBlockingPendingInvoice = pendingInvoices.some((invoice: any) => {
          if (invoice.provider !== "trust_wallet") return true;
          try {
            const pendingMeta = invoice.metaJson ? JSON.parse(invoice.metaJson) : {};
            const expiresAt = Date.parse(String(pendingMeta.crypto?.expiresAt ?? ""));
            return Number.isFinite(expiresAt) && expiresAt > now.getTime();
          } catch {
            // Malformed expiry is ambiguous: fail closed and keep the invoice blocking.
            return true;
          }
        });
        if (hasBlockingPendingInvoice) throw new Error("pending_subscription_invoice_exists");
        if (!renewalSubscriptionId) {
          const active = state.db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).all()
            .find((item: any) => (item.status === "active" || item.status === "past_due") && item.planId !== FREE_PLAN_ID && new Date(item.currentPeriodEnd).getTime() > Date.now());
          if (active) throw new Error("active_subscription_exists");
        } else {
          const current = state.db.select().from(subscriptions)
            .where(and(eq(subscriptions.id, renewalSubscriptionId), eq(subscriptions.userId, userId))).get();
          if (!current || !["active", "past_due"].includes(current.status)
            || new Date(current.currentPeriodEnd).getTime() !== new Date(periodEnd).getTime()) {
            throw new Error("subscription_renewal_state_changed");
          }
        }
        assertOfferAvailableInTransaction(null, plan, resolved, promoCode);
        state.db.insert(invoices).values({
          id: localId, userId, kind: "subscription", amountCents: priceCents, currency: "USD",
          status: "pending", provider: "qvapay", idempotencyKey,
          metaJson, createdAt: now,
        }).run();
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: userId, action: "subscription.invoice_created",
          targetType: "invoice", targetId: localId,
          metaJson: JSON.stringify({ planId: plan.id, renewal: !!renewalSubscriptionId }), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code !== "23505" && code !== "SQLITE_CONSTRAINT_UNIQUE" && !(code === "SQLITE_CONSTRAINT" && String((error as any)?.message ?? "").toLowerCase().includes("unique"))) throw error;
    const raced = isPg()
      ? (await pg().query("SELECT * FROM invoices WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, idempotencyKey])).rows[0]
      : state.db.select().from(invoices).where(eq(invoices.idempotencyKey, idempotencyKey)).get();
    if (!raced) throw error;
    return formatExistingInvoice(raced);
  }

  let providerInvoiceId: string | undefined;
  let paymentUrl: string | undefined;
  let providerStatus = "merchant_app_credentials_required";
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (canCreateMerchantInvoices(auth) && auth?.mode === "app") {
    // Persist the external-side-effect boundary before calling QvaPay. If the
    // process stops or the response is lost, retries reuse this invoice rather
    // than creating another remote invoice for the same subscription period.
    providerStatus = "provider_request_started";
    const startedMeta = JSON.stringify({ ...meta, providerStatus, authMode: auth.mode, paymentUrl: null });
    if (isPg()) {
      await pg().query("UPDATE invoices SET meta_json=$1::jsonb WHERE id=$2 AND provider_invoice_id IS NULL", [startedMeta, localId]);
    } else {
      state.db.update(invoices).set({ metaJson: startedMeta })
        .where(and(eq(invoices.id, localId), isNull(invoices.providerInvoiceId))).run();
    }
    try {
      const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
      const result = await client.createInvoiceV2({
        amount: priceCents / 100,
        description: `AXYRON ATOMIC subscription ${String(plan.name).slice(0, 180)}`,
        remote_id: localId,
        webhook: process.env.QVPAY_WEBHOOK_CALLBACK_URL || undefined,
      });
      if (result.ok) {
        providerInvoiceId = result.data?.transaction_uuid ? String(result.data.transaction_uuid) : undefined;
        paymentUrl = result.data?.url ? String(result.data.url) : undefined;
        providerStatus = providerInvoiceId ? "pending_payment" : "provider_response_missing_uuid";
      } else providerStatus = `provider_error_${result.status}`;
    } catch {
      providerStatus = "provider_error_ambiguous";
    }
  }

  const finalMeta = JSON.stringify({ ...meta, providerStatus, authMode: auth?.mode || "none", paymentUrl: paymentUrl ?? null });
  if (isPg()) {
    await pg().query(
      `UPDATE invoices SET provider_invoice_id=$1,meta_json=$2::jsonb WHERE id=$3 AND provider_invoice_id IS NULL`,
      [providerInvoiceId ?? null, finalMeta, localId],
    );
  } else {
    state.db.update(invoices).set({ providerInvoiceId, metaJson: finalMeta })
      .where(and(eq(invoices.id, localId), isNull(invoices.providerInvoiceId))).run();
  }
  return {
    invoiceId: localId, providerInvoiceId, paymentUrl, providerStatus, idempotent: false,
    amountCents: priceCents, currency: "USD", planId: String(plan.id),
  };
}


billing.get("/subscriptions/crypto-methods", async (c) => {
  // Crypto settlement currently persists receipts and activates subscriptions in PostgreSQL.
  // Never advertise a configured wallet method when this deployment cannot settle it.
  if (!isPg()) return c.json({ ok: true, methods: [], unavailableReason: "crypto_settlement_requires_postgres" });
  const methods = trustWalletConfigFromEnv(process.env as Record<string, string | undefined>)
    .map((method) => ({ network: method.network, asset: method.asset, standard: method.standard }));
  return c.json({ ok: true, methods });
});

billing.post("/subscriptions/crypto-intent", async (c) => {
  if (!isPg()) return c.json({ ok: false, error: "crypto_settlement_requires_postgres" }, 503);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large"
    ? jsonErrorResponse(c, bodyRes.error)
    : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    planId: z.string().min(1).max(128),
    network: z.enum(["tron", "ethereum", "bsc"]),
    asset: z.enum(["USDT", "USDC"]),
    subscriptionId: z.string().uuid().optional(),
    promoCode: z.string().trim().min(1).max(64).optional(),
    expectedOfferId: z.string().min(1).max(128).nullable().optional(),
    expectedPriceCents: z.number().int().nonnegative().optional(),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);

  const methods = trustWalletConfigFromEnv(process.env as Record<string, string | undefined>);
  const method = methods.find((item) => item.network === parsed.data.network && item.asset === parsed.data.asset);
  if (!method) return c.json({ ok: false, error: "crypto_payment_method_unavailable" }, 503);
  let plan: any;
  if (isPg()) plan = (await pg().query(
    "SELECT * FROM plans WHERE id=$1 AND active=true LIMIT 1", [parsed.data.planId],
  )).rows[0];
  else {
    plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (plan && !plan.active) plan = null;
  }
  if (!plan) return c.json({ ok: false, error: "plan_not_found_or_inactive" }, 404);
  // New crypto purchases must be contractable. Renewals may continue on a
  // published plan even if it stopped being sold to new customers.
  if (!parsed.data.subscriptionId && !isPlanContractable(plan)) {
    return c.json({ ok: false, error: "plan_not_contractable" }, 409);
  }
  const userId = c.get("user").id;
  const suppliedKey = c.req.header("Idempotency-Key")?.trim();
  if (suppliedKey && !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "invalid_idempotency_key" }, 400);
  }
  const idempotencyKey = "crypto-sub-intent:" + userId + ":" + (suppliedKey || randomUUID());
  const findExisting = async () => isPg()
    ? (await pg().query("SELECT * FROM invoices WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, idempotencyKey])).rows[0]
    : state.db.select().from(invoices).where(eq(invoices.idempotencyKey, idempotencyKey)).get();
  let renewalSubscription: any = null;
  if (parsed.data.subscriptionId) {
    if (isPg()) {
      renewalSubscription = (await pg().query(
        "SELECT id,user_id,plan_id,status,current_period_end FROM subscriptions WHERE id=$1 AND user_id=$2 LIMIT 1",
        [parsed.data.subscriptionId, userId],
      )).rows[0];
    } else {
      renewalSubscription = state.db.select().from(subscriptions)
        .where(and(eq(subscriptions.id, parsed.data.subscriptionId), eq(subscriptions.userId, userId))).get();
    }
    if (!renewalSubscription
      || !["active", "past_due"].includes(String(renewalSubscription.status))
      || String(renewalSubscription.plan_id ?? renewalSubscription.planId) !== String(plan.id)) {
      return c.json({ ok: false, error: "renewable_subscription_not_found" }, 404);
    }
  }
  const existing = await findExisting();
  if (existing) {
    const raw = existing.meta_json ?? existing.metaJson;
    const oldMeta = typeof raw === "string" ? JSON.parse(raw) : raw ?? {};
    const oldCrypto = oldMeta.crypto ?? {};
    if (String(oldMeta.planId ?? "") !== String(plan.id)
      || String(oldMeta.subscriptionAction ?? "new") !== (renewalSubscription ? "renewal" : "new")
      || String(oldMeta.subscriptionId ?? "") !== String(renewalSubscription?.id ?? "")
      || String(oldCrypto.network ?? "") !== method.network
      || String(oldCrypto.asset ?? "") !== method.asset
      || String(oldCrypto.contract ?? "").toLowerCase() !== method.contract.toLowerCase()
      || String(oldCrypto.walletAddress ?? "") !== method.walletAddress) {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch" }, 409);
    }
    if (parsed.data.expectedOfferId !== undefined && (oldMeta.offerId ?? null) !== parsed.data.expectedOfferId) {
      return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
    }
    if (parsed.data.expectedPriceCents !== undefined
      && Number(oldMeta.finalPriceCents ?? existing.amount_cents ?? existing.amountCents) !== parsed.data.expectedPriceCents) {
      return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
    }
    return c.json({
      ok: true, idempotent: true, invoiceId: String(existing.id),
      amount: oldCrypto.amount, amountCents: Number(existing.amount_cents ?? existing.amountCents),
      currency: "USD", network: oldCrypto.network, asset: oldCrypto.asset, standard: oldCrypto.standard,
      contract: oldCrypto.contract, walletAddress: oldCrypto.walletAddress,
      confirmationsRequired: oldCrypto.confirmationsRequired, expiresAt: oldCrypto.expiresAt,
      status: String(existing.status),
    }, 202);
  }
  const offers = await loadOffers([String(plan.id)]);
  const exhausted = await computeExhaustedOffers(offers);
  const resolved = resolvePlanPrice(plan, offers, Date.now(), { code: parsed.data.promoCode, exhaustedOfferIds: exhausted });
  if (parsed.data.expectedOfferId !== undefined && (resolved.offerId ?? null) !== parsed.data.expectedOfferId) {
    return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
  }
  if (parsed.data.expectedPriceCents !== undefined && resolved.finalCents !== parsed.data.expectedPriceCents) {
    return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
  }
  const amountCents = resolved.finalCents;
  const interval = String(plan.interval ?? "month").toLowerCase();
  const periodDays = interval === "year" ? 365 : interval === "month" ? 30 : 0;
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || String(plan.currency ?? "USD").toUpperCase() !== "USD" || periodDays === 0) {
    return c.json({ ok: false, error: "plan_not_billable_in_usd" }, 409);
  }
  const amount = String(Math.floor(amountCents / 100)) + "." + String(amountCents % 100).padStart(2, "0");
  let amountRaw: string;
  try { amountRaw = parseStablecoinAmount(amount, method.decimals).toString(); }
  catch { return c.json({ ok: false, error: "invalid_crypto_quote" }, 500); }

  const fingerprint = createHash("sha256").update(JSON.stringify({
    planId: String(plan.id), subscriptionId: parsed.data.subscriptionId ?? null,
    amountCents, offerId: resolved.offerId, network: method.network, asset: method.asset,
    contract: method.contract, recipient: method.walletAddress,
  })).digest("hex");

  const invoiceId = randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 60 * 1000).toISOString();
  const meta = JSON.stringify({
    fingerprint, planId: String(plan.id), credits: Number(plan.included_credits ?? plan.includedCredits ?? 0),
    periodDays, interval, normalPriceCents: resolved.normalCents, finalPriceCents: resolved.finalCents,
    ...(resolved.promo ? { offerId: resolved.offerId, offerLabel: resolved.offerLabel, promoPriceCents: resolved.finalCents } : {}),
    subscriptionAction: renewalSubscription ? "renewal" : "new",
    ...(renewalSubscription ? { subscriptionId: String(renewalSubscription.id) } : {}),
    providerStatus: "awaiting_crypto_transfer",
    crypto: {
      network: method.network, asset: method.asset, standard: method.standard,
      contract: method.contract, decimals: method.decimals, walletAddress: method.walletAddress,
      amount, amountRaw, confirmationsRequired: method.confirmations, expiresAt,
    },
  });
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const lockedUser = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        if (lockedUser.rowCount !== 1) throw new Error("subscription_user_not_found");
        if (renewalSubscription) {
          const lockedSubscription = await cx.query(
            "SELECT id,status,plan_id FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE",
            [String(renewalSubscription.id), userId],
          );
          const current = lockedSubscription.rows[0];
          if (!current || !["active", "past_due"].includes(String(current.status))
            || String(current.plan_id) !== String(plan.id)) throw new Error("renewable_subscription_not_found");
        }
        const pendingInvoice = await cx.query(
          `SELECT id FROM invoices WHERE user_id=$1 AND kind='subscription' AND status='pending'
           AND (provider <> 'trust_wallet' OR NULLIF(meta_json->'crypto'->>'expiresAt','')::timestamptz > NOW()) LIMIT 1`,
          [userId],
        );
        if (pendingInvoice.rowCount) throw new Error("pending_subscription_invoice_exists");
        await assertOfferAvailableInTransaction(cx, plan, resolved, parsed.data.promoCode);
        if (!renewalSubscription) {
          const active = await cx.query(
            "SELECT id FROM subscriptions WHERE user_id=$1 AND status IN ('active','past_due') AND plan_id<>'00000000-0000-4000-8000-000000000011' AND current_period_end>NOW() LIMIT 1", [userId],
          );
          if (active.rowCount) throw new Error("active_subscription_exists");
        }
        await cx.query(
          `INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'subscription',$3,'USD','pending','trust_wallet',$4,$5::jsonb,$6)`,
          [invoiceId, userId, amountCents, idempotencyKey, meta, now],
        );
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'subscription.crypto_intent_created','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), userId, invoiceId, JSON.stringify({ planId: plan.id, network: method.network, asset: method.asset }), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        if (!renewalSubscription) {
          const active = state.db.select().from(subscriptions).where(eq(subscriptions.userId, userId)).all()
            .find((item: any) => (item.status === "active" || item.status === "past_due") && item.planId !== FREE_PLAN_ID && new Date(item.currentPeriodEnd).getTime() > Date.now());
          if (active) throw new Error("active_subscription_exists");
        }
        assertOfferAvailableInTransaction(null, plan, resolved, parsed.data.promoCode);
        state.db.insert(invoices).values({
          id: invoiceId, userId, kind: "subscription", amountCents, currency: "USD",
          status: "pending", provider: "trust_wallet", idempotencyKey, metaJson: meta, createdAt: now,
        }).run();
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: userId, action: "subscription.crypto_intent_created",
          targetType: "invoice", targetId: invoiceId,
          metaJson: JSON.stringify({ planId: plan.id, network: method.network, asset: method.asset }), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "active_subscription_exists") return c.json({ ok: false, error: "active_subscription_exists_use_renewal_or_support" }, 409);
    if (reason === "pending_subscription_invoice_exists") return c.json({ ok: false, error: "pending_subscription_invoice_exists" }, 409);
    if (reason === "renewable_subscription_not_found") return c.json({ ok: false, error: "renewable_subscription_not_found" }, 409);
    if (reason === "offer_no_longer_available") return c.json({ ok: false, error: reason }, 409);
    const code = String((error as any)?.code ?? (error as any)?.cause?.code ?? "");
    if (code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE") {
      const raced = await findExisting();
      if (raced) {
        const raw = raced.meta_json ?? raced.metaJson;
        const racedMeta = typeof raw === "string" ? JSON.parse(raw) : raw ?? {};
        if (racedMeta.fingerprint !== fingerprint) return c.json({ ok: false, error: "idempotency_key_payload_mismatch" }, 409);
        const crypto = racedMeta.crypto ?? {};
        return c.json({
          ok: true, idempotent: true, invoiceId: String(raced.id), amount: crypto.amount,
          amountCents: Number(raced.amount_cents ?? raced.amountCents), currency: "USD",
          network: crypto.network, asset: crypto.asset, standard: crypto.standard,
          contract: crypto.contract, walletAddress: crypto.walletAddress,
          confirmationsRequired: crypto.confirmationsRequired, expiresAt: crypto.expiresAt,
          status: String(raced.status),
        }, 202);
      }
    }
    return c.json({ ok: false, error: "crypto_invoice_creation_failed" }, 500);
  }
  return c.json({
    ok: true, idempotent: false, invoiceId, amount, amountCents, currency: "USD",
    network: method.network, asset: method.asset, standard: method.standard,
    contract: method.contract, walletAddress: method.walletAddress,
    confirmationsRequired: method.confirmations, expiresAt,
    status: "pending", message: "Send the exact amount on the selected network. Subscription activation occurs only after server-side chain verification.",
  }, 202);
});


billing.post("/subscriptions/crypto-verify", async (c) => {
  if (!isPg()) return c.json({ ok: false, error: "crypto_settlement_requires_postgres" }, 503);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large"
    ? jsonErrorResponse(c, bodyRes.error)
    : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    invoiceId: z.string().uuid(),
    txHash: z.string().min(64).max(66),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);

  const userId = c.get("user").id;
  const invoiceResult = await pg().query(
    "SELECT * FROM invoices WHERE id=$1 AND user_id=$2 AND provider='trust_wallet' LIMIT 1",
    [parsed.data.invoiceId, userId],
  );
  const invoice = invoiceResult.rows[0];
  if (!invoice) return c.json({ ok: false, error: "crypto_invoice_not_found" }, 404);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "crypto_invoice_not_payable" }, 409);
  const meta = invoice.meta_json && typeof invoice.meta_json === "object"
    ? invoice.meta_json : invoice.meta_json ? JSON.parse(String(invoice.meta_json)) : {};
  const crypto = meta.crypto ?? {};
  const network = String(crypto.network ?? "");
  const asset = String(crypto.asset ?? "");
  const methods = trustWalletConfigFromEnv(process.env as Record<string, string | undefined>);
  const token = methods.find((item) => item.network === network && item.asset === asset);
  if (!token || token.contract.toLowerCase() !== String(crypto.contract ?? "").toLowerCase()
    || token.walletAddress !== String(crypto.walletAddress ?? "")) {
    return c.json({ ok: false, error: "crypto_payment_configuration_changed" }, 503);
  }
  if (!isValidTransactionHash(token.network, parsed.data.txHash)) {
    return c.json({ ok: false, error: "invalid_transaction_hash" }, 400);
  }

  const normalizedTxHash = parsed.data.txHash.toLowerCase();
  const invoiceExpired = !crypto.expiresAt || Date.parse(String(crypto.expiresAt)) <= Date.now();
  if (invoiceExpired) {
    // A transaction submitted before expiry may still be waiting for chain
    // confirmations. Permit only that same previously verified pending receipt
    // to be rechecked; never accept a new transaction after invoice expiry.
    const priorReceipt = await pg().query(
      "SELECT id FROM crypto_payment_receipts WHERE invoice_id=$1 AND user_id=$2 AND network=$3 AND tx_hash=$4 AND status='pending' LIMIT 1",
      [invoice.id, userId, token.network, normalizedTxHash],
    );
    if (!priorReceipt.rowCount) return c.json({ ok: false, error: "crypto_invoice_expired" }, 410);
  }
  const verification = token.network === "tron"
    ? await verifyTronStablecoinPayment({
      rpcUrl: token.rpcUrl, txHash: normalizedTxHash, token,
      expectedAmount: String(crypto.amount), minConfirmations: Number(crypto.confirmationsRequired),
    })
    : await verifyEvmStablecoinPayment({
      rpcUrl: token.rpcUrl, network: token.network, txHash: normalizedTxHash, token,
      expectedAmount: String(crypto.amount), minConfirmations: Number(crypto.confirmationsRequired),
    });
  if (!verification.ok && verification.reason !== "insufficient_confirmations") {
    return c.json({ ok: false, error: "crypto_transaction_not_accepted", reason: verification.reason }, 422);
  }

  const now = new Date();
  try {
    const settled = await tx(async (cx) => {
      const locked = await cx.query(
        "SELECT * FROM invoices WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [invoice.id, userId],
      );
      const current = locked.rows[0];
      if (!current || current.provider !== "trust_wallet") throw new Error("crypto_invoice_not_found");
      if (current.status === "paid") {
        const receipt = (await cx.query(
          "SELECT status,network,asset,tx_hash,confirmations FROM crypto_payment_receipts WHERE invoice_id=$1",
          [invoice.id],
        )).rows[0];
        if (receipt && String(receipt.tx_hash).toLowerCase() === parsed.data.txHash.toLowerCase()) {
          return { alreadyPaid: true, receipt };
        }
        throw new Error("crypto_invoice_already_settled");
      }
      if (current.status !== "pending") throw new Error("crypto_invoice_not_payable");
      const lockedMeta = current.meta_json && typeof current.meta_json === "object"
        ? current.meta_json : current.meta_json ? JSON.parse(String(current.meta_json)) : {};
      const lockedCrypto = lockedMeta.crypto ?? {};
      if (!lockedCrypto.expiresAt || Date.parse(String(lockedCrypto.expiresAt)) <= Date.now()) {
        const priorReceipt = await cx.query(
          "SELECT id FROM crypto_payment_receipts WHERE invoice_id=$1 AND user_id=$2 AND network=$3 AND tx_hash=$4 AND status='pending' LIMIT 1",
          [invoice.id, userId, token.network, normalizedTxHash],
        );
        if (!priorReceipt.rowCount) throw new Error("crypto_invoice_expired");
      }
      const receiptId = randomUUID();
      const receiptStatus = verification.ok ? "confirmed" : "pending";
      const upsert = await cx.query(
        `INSERT INTO crypto_payment_receipts
          (id,invoice_id,user_id,network,asset,tx_hash,token_contract,recipient,amount_raw,amount_usd_cents,status,confirmations,block_number,verified_at,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)
         ON CONFLICT(network,tx_hash) DO UPDATE SET
           confirmations=EXCLUDED.confirmations, block_number=EXCLUDED.block_number,
           status=EXCLUDED.status, verified_at=EXCLUDED.verified_at, updated_at=EXCLUDED.updated_at
         WHERE crypto_payment_receipts.invoice_id=EXCLUDED.invoice_id
         RETURNING id,status`,
        [receiptId, invoice.id, userId, token.network, token.asset, parsed.data.txHash.toLowerCase(),
          token.contract, token.walletAddress, verification.amountRaw ?? String(crypto.amountRaw),
          Number(current.amount_cents), receiptStatus, verification.confirmations ?? 0,
          verification.blockNumber ?? null, verification.ok ? now : null, now],
      );
      if (upsert.rowCount !== 1) throw new Error("crypto_transaction_already_claimed");
      if (!verification.ok) return { pending: true, confirmations: verification.confirmations ?? 0 };

      const planId = String(lockedMeta.planId ?? "");
      const plan = (await cx.query("SELECT id,active FROM plans WHERE id=$1 LIMIT 1", [planId])).rows[0];
      if (!plan || !plan.active) throw new Error("crypto_subscription_plan_unavailable");
      const userLock = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
      if (userLock.rowCount !== 1) throw new Error("crypto_payment_user_missing");
      const periodDays = Number(lockedMeta.periodDays ?? 30);
      if (!Number.isSafeInteger(periodDays) || periodDays < 1 || periodDays > 366) {
        throw new Error("invalid_crypto_subscription_period");
      }
      let subscriptionId: string;
      let subscriptionPeriodStart: Date;
      let subscriptionPeriodEnd: Date;
      if (lockedMeta.subscriptionAction === "renewal" && lockedMeta.subscriptionId) {
        const existingSubscription = (await cx.query(
          "SELECT id,user_id,plan_id,status,current_period_end FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE",
          [String(lockedMeta.subscriptionId), userId],
        )).rows[0];
        if (!existingSubscription
          || !["active", "past_due"].includes(String(existingSubscription.status))
          || String(existingSubscription.plan_id) !== planId) {
          throw new Error("renewable_subscription_not_found");
        }
        subscriptionId = String(existingSubscription.id);
        const currentEnd = existingSubscription.current_period_end
          ? new Date(existingSubscription.current_period_end) : now;
        const base = Number.isFinite(currentEnd.getTime()) && currentEnd > now ? currentEnd : now;
        subscriptionPeriodStart = base;
        const nextEnd = new Date(base.getTime() + periodDays * 86400_000);
        subscriptionPeriodEnd = nextEnd;
        await cx.query(
          "UPDATE subscriptions SET status='active',current_period_end=$1 WHERE id=$2 AND user_id=$3",
          [nextEnd, subscriptionId, userId],
        );
      } else {
        const active = await cx.query(
          "SELECT id FROM subscriptions WHERE user_id=$1 AND status IN ('active','past_due') AND plan_id<>'00000000-0000-4000-8000-000000000011' AND current_period_end>NOW() LIMIT 1",
          [userId],
        );
        if (active.rowCount) throw new Error("active_subscription_exists");
        await cx.query(
          "UPDATE subscriptions SET status='expired' WHERE user_id=$1 AND plan_id=$2 AND status='active'",
          [userId, FREE_PLAN_ID],
        );
        subscriptionId = randomUUID();
        subscriptionPeriodStart = now;
        subscriptionPeriodEnd = new Date(now.getTime() + periodDays * 86400_000);
        await cx.query(
          `INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
           VALUES($1,$2,$3,'active',$4,$5)`,
          [subscriptionId, userId, planId, subscriptionPeriodEnd, now],
        );
      }
      const paidMeta = JSON.stringify({ ...lockedMeta, providerStatus: "confirmed", subscriptionId,
        periodStart: subscriptionPeriodStart.toISOString(), periodEnd: subscriptionPeriodEnd.toISOString(),
        crypto: { ...lockedCrypto, txHash: parsed.data.txHash.toLowerCase(), confirmations: verification.confirmations } });
      const paid = await cx.query(
        "UPDATE invoices SET status='paid',paid_at=$1,meta_json=$2::jsonb WHERE id=$3 AND status='pending' RETURNING id",
        [now, paidMeta, invoice.id],
      );
      if (paid.rowCount !== 1) throw new Error("crypto_invoice_payment_state_conflict");

      const credits = Number(lockedMeta.credits ?? 0);
      if (!Number.isSafeInteger(credits) || credits < 0) throw new Error("invalid_crypto_credit_metadata");
      if (credits > 0) {
        const ledgerKey = "trust_wallet:" + token.network + ":" + parsed.data.txHash.toLowerCase();
        const grant = await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at)
           VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
           RETURNING id`,
          [randomUUID(), userId, Math.trunc(credits), subscriptionId, ledgerKey, now],
        );
        if (grant.rowCount !== 1) throw new Error("crypto_credit_grant_idempotency_conflict");
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE
             WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
             WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS balance
           FROM credit_ledger WHERE user_id=$1`, [userId],
        );
        const balanceAfter = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$2 WHERE id=$1", [grant.rows[0].id, balanceAfter]);
      }
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'subscription.crypto_payment_confirmed','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), userId, invoice.id, JSON.stringify({
          subscriptionId, network: token.network, asset: token.asset,
          txHash: parsed.data.txHash.toLowerCase(), confirmations: verification.confirmations,
        }), now],
      );
      return { confirmed: true, subscriptionId, confirmations: verification.confirmations };
    });
    if ("pending" in settled && settled.pending) {
      return c.json({ ok: true, status: "pending_confirmations", confirmations: settled.confirmations,
        required: token.confirmations, invoiceId: invoice.id }, 202);
    }
    return c.json({ ok: true, status: "confirmed", ...settled, invoiceId: invoice.id }, 200);
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    const status = reason === "crypto_transaction_already_claimed" ? 409
      : reason === "active_subscription_exists" ? 409
      : reason === "crypto_invoice_expired" ? 410
      : reason === "crypto_invoice_not_found" ? 404 : 409;
    return c.json({ ok: false, error: reason || "crypto_payment_settlement_failed" }, status);
  }
});


billing.post("/subscriptions/wallet-checkout", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    planId: z.string().min(1).max(128),
    promoCode: z.string().trim().min(1).max(64).optional(),
    expectedOfferId: z.string().min(1).max(128).nullable().optional(),
    expectedPriceCents: z.number().int().nonnegative().optional(),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const suppliedKey = c.req.header("Idempotency-Key")?.trim();
  if (!suppliedKey || !/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) return c.json({ ok: false, error: "valid_idempotency_key_required" }, 400);
  const idempotencyKey = "wallet-sub:" + userId + ":" + suppliedKey;
  const prior = isPg()
    ? (await pg().query("SELECT id,status,meta_json FROM invoices WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, idempotencyKey])).rows[0]
    : state.sqlite.prepare("SELECT id,status,meta_json FROM invoices WHERE user_id=? AND idempotency_key=? LIMIT 1").get(userId, idempotencyKey) as any;
  if (prior) {
    const oldMeta = typeof prior.meta_json === "string" ? JSON.parse(prior.meta_json) : prior.meta_json ?? {};
    if (prior.status !== "paid" || String(oldMeta.planId ?? "") !== parsed.data.planId) {
      return c.json({ ok: false, error: "wallet_idempotency_conflict" }, 409);
    }
    if (parsed.data.expectedOfferId !== undefined && (oldMeta.offerId ?? null) !== parsed.data.expectedOfferId) {
      return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
    }
    if (parsed.data.expectedPriceCents !== undefined && Number(oldMeta.priceCents) !== parsed.data.expectedPriceCents) {
      return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
    }
    const balance = isPg()
      ? Number((await pg().query(
          "SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1",
          [userId],
        )).rows[0]?.balance ?? 0)
      : Number((state.sqlite.prepare(
          "SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0) AS balance FROM credit_ledger WHERE user_id=?",
        ).get(userId) as any)?.balance ?? 0);
    return c.json({
      ok: true, idempotent: true, invoiceId: String(prior.id), subscriptionId: String(oldMeta.subscriptionId),
      creditsCharged: Number(oldMeta.creditsCharged), includedCredits: Number(oldMeta.includedCredits),
      balance, currentPeriodEnd: oldMeta.currentPeriodEnd ?? null, currency: "USD",
      priceCents: Number(oldMeta.priceCents), planId: String(oldMeta.planId),
    }, 200);
  }
  const unitPriceCents = Number(process.env.CREDITS_PRICE_CENTS_PER_CREDIT);
  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) return c.json({ ok: false, error: "credit_pricing_not_configured" }, 503);
  let plan: any;
  if (isPg()) plan = (await pg().query("SELECT * FROM plans WHERE id=$1 AND active=true LIMIT 1", [parsed.data.planId])).rows[0];
  else {
    plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (plan && !plan.active) plan = null;
  }
  if (!plan) return c.json({ ok: false, error: "plan_not_found_or_inactive" }, 404);
  if (!isPlanContractable(plan) || String(plan.id) === FREE_PLAN_ID) return c.json({ ok: false, error: "plan_not_contractable" }, 409);
  const offers = await loadOffers([String(plan.id)]);
  const exhausted = await computeExhaustedOffers(offers);
  const resolved = resolvePlanPrice(plan, offers, Date.now(), { code: parsed.data.promoCode, exhaustedOfferIds: exhausted });
  if (parsed.data.expectedOfferId !== undefined && (resolved.offerId ?? null) !== parsed.data.expectedOfferId) {
    return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
  }
  if (parsed.data.expectedPriceCents !== undefined && resolved.finalCents !== parsed.data.expectedPriceCents) {
    return c.json({ ok: false, error: "offer_no_longer_available" }, 409);
  }
  const priceCents = Number(resolved.finalCents);
  const includedCredits = Number(plan.included_credits ?? plan.includedCredits ?? 0);
  const interval = String(plan.interval ?? "month").toLowerCase();
  const periodDays = interval === "year" ? 365 : interval === "month" ? 30 : 0;
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0 || String(plan.currency ?? "USD").toUpperCase() !== "USD"
    || !Number.isSafeInteger(includedCredits) || includedCredits <= 0 || periodDays === 0) {
    return c.json({ ok: false, error: "plan_not_billable_in_usd" }, 409);
  }
  // Round upward: the configured credit price must never undercharge the plan.
  const creditsCharged = Math.ceil(priceCents / unitPriceCents);
  if (!Number.isSafeInteger(creditsCharged) || creditsCharged <= 0) return c.json({ ok: false, error: "wallet_price_out_of_range" }, 409);
  const fingerprint = createHash("sha256").update(JSON.stringify({
    planId: String(plan.id), priceCents, creditsCharged, includedCredits, interval, periodDays, offerId: resolved.offerId ?? null,
  })).digest("hex");
  const now = new Date();
  const invoiceId = randomUUID();
  const subscriptionId = randomUUID();
  const periodEnd = new Date(now.getTime() + periodDays * 86400_000);
  const meta = { fingerprint, planId: String(plan.id), subscriptionId, creditsCharged, includedCredits, priceCents,
    currency: "USD", interval, periodDays, providerStatus: "wallet_debited", subscriptionAction: "new",
    ...(resolved.promo ? { offerId: resolved.offerId, offerLabel: resolved.offerLabel } : {}) };
  const balanceSql = "SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1";
  try {
    let result: any;
    if (isPg()) {
      result = await tx(async (cx) => {
        const userLock = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        if (userLock.rowCount !== 1) throw new Error("wallet_user_not_found");
        const duplicate = await cx.query("SELECT id,status,meta_json FROM invoices WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1", [userId, idempotencyKey]);
        if (duplicate.rowCount) {
          const old = duplicate.rows[0];
          const oldMeta = typeof old.meta_json === "string" ? JSON.parse(old.meta_json) : old.meta_json ?? {};
          if (oldMeta.fingerprint !== fingerprint || old.status !== "paid") throw new Error("wallet_idempotency_conflict");
          const b = await cx.query(balanceSql, [userId]);
          return { idempotent: true, invoiceId: String(old.id), subscriptionId: String(oldMeta.subscriptionId),
            creditsCharged: Number(oldMeta.creditsCharged), includedCredits: Number(oldMeta.includedCredits),
            balance: Number(b.rows[0]?.balance ?? 0), currentPeriodEnd: oldMeta.currentPeriodEnd ?? null };
        }
        const lockedPlan = await cx.query("SELECT id,active,contractable,price_cents,currency,interval,included_credits FROM plans WHERE id=$1 FOR UPDATE", [String(plan.id)]);
        if (lockedPlan.rowCount !== 1 || !lockedPlan.rows[0].active || !lockedPlan.rows[0].contractable) throw new Error("plan_not_contractable");
        const locked = lockedPlan.rows[0];
        if (Number(locked.price_cents) !== Number(plan.price_cents ?? plan.priceCents)
          || String(locked.currency).toUpperCase() !== String(plan.currency ?? "USD").toUpperCase()
          || String(locked.interval).toLowerCase() !== interval
          || Number(locked.included_credits) !== includedCredits) throw new Error("plan_pricing_changed");
        await assertOfferAvailableInTransaction(cx, plan, resolved, parsed.data.promoCode);
        await cx.query("UPDATE subscriptions SET status='expired' WHERE user_id=$1 AND plan_id<>$2 AND status IN ('active','past_due') AND current_period_end<=NOW()", [userId, FREE_PLAN_ID]);
        const pending = await cx.query("SELECT id FROM invoices WHERE user_id=$1 AND kind='subscription' AND status='pending' AND (provider <> 'trust_wallet' OR NULLIF(meta_json->'crypto'->>'expiresAt','') IS NULL OR NULLIF(meta_json->'crypto'->>'expiresAt','')::timestamptz > NOW()) LIMIT 1", [userId]);
        if (pending.rowCount) throw new Error("pending_subscription_invoice_exists");
        const active = await cx.query("SELECT id FROM subscriptions WHERE user_id=$1 AND status IN ('active','past_due') AND plan_id<>$2 AND current_period_end>NOW() LIMIT 1", [userId, FREE_PLAN_ID]);
        if (active.rowCount) throw new Error("active_subscription_exists");
        const b = await cx.query(balanceSql, [userId]);
        const balance = Number(b.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("ledger_balance_invariant_failed");
        if (balance < creditsCharged) throw new Error("insufficient_credits");
        const afterDebit = balance - creditsCharged;
        await cx.query("INSERT INTO credit_ledger(id,user_id,type,source,amount,balance_after,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'purchase_plan','purchase',$3,$4,'subscription',$5,$6,$7::jsonb,$8)",
          [randomUUID(), userId, creditsCharged, afterDebit, invoiceId, "wallet-plan-debit:" + invoiceId, JSON.stringify({ planId: String(plan.id), invoiceId, fingerprint }), now]);
        await cx.query("UPDATE subscriptions SET status='expired' WHERE user_id=$1 AND plan_id=$2 AND status IN ('active','past_due')", [userId, FREE_PLAN_ID]);
        await cx.query("INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,'active',$4,$5)", [subscriptionId, userId, String(plan.id), periodEnd, now]);
        const finalBalance = afterDebit + includedCredits;
        await cx.query("INSERT INTO credit_ledger(id,user_id,type,source,amount,balance_after,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,$4,'subscription',$5,$6,$7::jsonb,$8)",
          [randomUUID(), userId, includedCredits, finalBalance, subscriptionId, "wallet-plan-grant:" + invoiceId, JSON.stringify({ planId: String(plan.id), invoiceId, reason: "included_plan_credits" }), now]);
        const invoiceMeta = JSON.stringify({ ...meta, periodStart: now.toISOString(), periodEnd: periodEnd.toISOString(), currentPeriodEnd: periodEnd.toISOString() });
        await cx.query("INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,idempotency_key,meta_json,created_at,paid_at) VALUES($1,$2,'subscription',$3,'USD','paid','wallet',$4,$5::jsonb,$6,$6)",
          [invoiceId, userId, priceCents, idempotencyKey, invoiceMeta, now]);
        await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.wallet_payment_confirmed','subscription',$3,$4::jsonb,$5)",
          [randomUUID(), userId, subscriptionId, JSON.stringify({ invoiceId, planId: String(plan.id), creditsCharged, includedCredits, priceCents }), now]);
        return { idempotent: false, invoiceId, subscriptionId, creditsCharged, includedCredits, balance: finalBalance, currentPeriodEnd: periodEnd.toISOString() };
      });
    } else {
      result = state.sqlite.transaction(() => {
        const duplicate = state.sqlite.prepare("SELECT id,status,meta_json FROM invoices WHERE user_id=? AND idempotency_key=? LIMIT 1").get(userId, idempotencyKey) as any;
        if (duplicate) {
          const oldMeta = duplicate.meta_json ? JSON.parse(String(duplicate.meta_json)) : {};
          if (oldMeta.fingerprint !== fingerprint || duplicate.status !== "paid") throw new Error("wallet_idempotency_conflict");
          const b = state.sqlite.prepare("SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0) AS balance FROM credit_ledger WHERE user_id=?").get(userId) as any;
          return { idempotent: true, invoiceId: String(duplicate.id), subscriptionId: String(oldMeta.subscriptionId),
            creditsCharged: Number(oldMeta.creditsCharged), includedCredits: Number(oldMeta.includedCredits),
            balance: Number(b?.balance ?? 0), currentPeriodEnd: oldMeta.currentPeriodEnd ?? null };
        }
        const lockedPlan = state.sqlite.prepare("SELECT id,active,contractable,price_cents,currency,interval,included_credits FROM plans WHERE id=?").get(String(plan.id)) as any;
        if (!lockedPlan || !lockedPlan.active || !lockedPlan.contractable) throw new Error("plan_not_contractable");
        if (Number(lockedPlan.price_cents) !== Number(plan.price_cents ?? plan.priceCents)
          || String(lockedPlan.currency).toUpperCase() !== String(plan.currency ?? "USD").toUpperCase()
          || String(lockedPlan.interval).toLowerCase() !== interval
          || Number(lockedPlan.included_credits) !== includedCredits) throw new Error("plan_pricing_changed");
        assertOfferAvailableInTransaction(null, plan, resolved, parsed.data.promoCode);
        state.sqlite.prepare("UPDATE subscriptions SET status='expired' WHERE user_id=? AND plan_id<>? AND status IN ('active','past_due') AND current_period_end<=?")
          .run(userId, FREE_PLAN_ID, now.getTime());
        const pending = state.sqlite.prepare("SELECT id,provider,meta_json FROM invoices WHERE user_id=? AND kind='subscription' AND status='pending'").all(userId) as any[];
        const hasPending = pending.some(item => {
          if (item.provider !== "trust_wallet") return true;
          try { const m = item.meta_json ? JSON.parse(String(item.meta_json)) : {}; const exp = Date.parse(String(m.crypto?.expiresAt ?? "")); return !Number.isFinite(exp) || exp > now.getTime(); }
          catch { return true; }
        });
        if (hasPending) throw new Error("pending_subscription_invoice_exists");
        const active = state.sqlite.prepare("SELECT id FROM subscriptions WHERE user_id=? AND status IN ('active','past_due') AND plan_id<>? AND current_period_end>? LIMIT 1").get(userId, FREE_PLAN_ID, now.getTime());
        if (active) throw new Error("active_subscription_exists");
        const b = state.sqlite.prepare("SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0) AS balance FROM credit_ledger WHERE user_id=?").get(userId) as any;
        const balance = Number(b?.balance ?? 0);
        if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("ledger_balance_invariant_failed");
        if (balance < creditsCharged) throw new Error("insufficient_credits");
        const afterDebit = balance - creditsCharged;
        state.sqlite.prepare("INSERT INTO credit_ledger(id,user_id,type,source,amount,balance_after,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES(?,?,'purchase_plan','purchase',?,?,'subscription',?,?,?,?)")
          .run(randomUUID(), userId, creditsCharged, afterDebit, invoiceId, "wallet-plan-debit:" + invoiceId, JSON.stringify({ planId: String(plan.id), invoiceId, fingerprint }), now.getTime());
        state.sqlite.prepare("UPDATE subscriptions SET status='expired' WHERE user_id=? AND plan_id=? AND status IN ('active','past_due')").run(userId, FREE_PLAN_ID);
        state.sqlite.prepare("INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES(?,?,?,'active',?,?)")
          .run(subscriptionId, userId, String(plan.id), periodEnd.getTime(), now.getTime());
        const finalBalance = afterDebit + includedCredits;
        state.sqlite.prepare("INSERT INTO credit_ledger(id,user_id,type,source,amount,balance_after,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES(?,?,'grant_subscription','subscription',?,?,'subscription',?,?,?,?)")
          .run(randomUUID(), userId, includedCredits, finalBalance, subscriptionId, "wallet-plan-grant:" + invoiceId, JSON.stringify({ planId: String(plan.id), invoiceId, reason: "included_plan_credits" }), now.getTime());
        const invoiceMeta = JSON.stringify({ ...meta, periodStart: now.toISOString(), periodEnd: periodEnd.toISOString(), currentPeriodEnd: periodEnd.toISOString() });
        state.sqlite.prepare("INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,idempotency_key,meta_json,created_at,paid_at) VALUES(?,?,'subscription',?,'USD','paid','wallet',?,?,?,?)")
          .run(invoiceId, userId, priceCents, idempotencyKey, invoiceMeta, now.getTime(), now.getTime());
        state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'subscription.wallet_payment_confirmed','subscription',?,?,?)")
          .run(randomUUID(), userId, subscriptionId, JSON.stringify({ invoiceId, planId: String(plan.id), creditsCharged, includedCredits, priceCents }), now.getTime());
        return { idempotent: false, invoiceId, subscriptionId, creditsCharged, includedCredits, balance: finalBalance, currentPeriodEnd: periodEnd.toISOString() };
      }).immediate();
    }
    return c.json({ ok: true, ...result, currency: "USD", priceCents, planId: String(plan.id) }, result.idempotent ? 200 : 201);
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "insufficient_credits") return c.json({ ok: false, error: reason }, 402);
    if (reason === "active_subscription_exists" || reason === "pending_subscription_invoice_exists" || reason === "plan_not_contractable" || reason === "plan_pricing_changed" || reason === "wallet_idempotency_conflict" || reason === "offer_no_longer_available") return c.json({ ok: false, error: reason }, 409);
    return c.json({ ok: false, error: "wallet_subscription_purchase_failed" }, 500);
  }
});

billing.post("/subscriptions/checkout", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    planId: z.string().min(1).max(128),
    promoCode: z.string().trim().min(1).max(64).optional(),
    expectedOfferId: z.string().min(1).max(128).nullable().optional(),
    expectedPriceCents: z.number().int().nonnegative().optional(),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let plan: any;
  if (isPg()) {
    plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 AND active=true LIMIT 1`, [parsed.data.planId])).rows[0];
  } else {
    plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (plan && !plan.active) plan = null;
  }
  if (!plan) return c.json({ ok: false, error: "plan_not_found_or_inactive", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  // The backend decides sellability; the client cannot bypass the safety gates.
  if (!isPlanContractable(plan)) return c.json({ ok: false, error: "plan_not_contractable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  const activeSubscription = isPg()
    ? (await pg().query("SELECT id FROM subscriptions WHERE user_id=$1 AND status IN ('active','past_due') AND plan_id<>'00000000-0000-4000-8000-000000000011' AND current_period_end>NOW() LIMIT 1", [c.get("user").id])).rows[0]
    : state.db.select().from(subscriptions).where(eq(subscriptions.userId, c.get("user").id)).all().find((sub: any) => (sub.status === "active" || sub.status === "past_due") && sub.planId !== FREE_PLAN_ID && new Date(sub.currentPeriodEnd).getTime() > Date.now());
  if (activeSubscription) return c.json({ ok: false, error: "active_subscription_exists_use_renewal_or_support", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  try {
    const invoice = await createSubscriptionInvoice(
      c.get("user").id, plan, undefined, parsed.data.promoCode,
      parsed.data.expectedOfferId, parsed.data.expectedPriceCents,
    );
    return c.json({ ok: true, ...invoice, message: "Subscription activates and credits are granted only after verified payment confirmation.", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 202);
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "active_subscription_exists") {
      return c.json({ ok: false, error: "active_subscription_exists_use_renewal_or_support", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (reason === "pending_subscription_invoice_exists" || reason === "offer_no_longer_available") return c.json({ ok: false, error: reason }, 409);
    if (reason === "plan_credit_allowance_not_configured" || reason === "plan_not_billable") return c.json({ ok: false, error: reason }, 409);
    return c.json({ ok: false, error: "subscription_invoice_creation_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 500);
  }
});

billing.post("/subscriptions/:id/renew-intent", async (c) => {
  const subscriptionId = c.req.param("id");
  if (!z.string().uuid().safeParse(subscriptionId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const userId = c.get("user").id;
  let plan: any;
  if (isPg()) {
    const row = (await pg().query(
      `SELECT p.*, s.current_period_end AS subscription_period_end FROM subscriptions s JOIN plans p ON p.id=s.plan_id
       WHERE s.id=$1 AND s.user_id=$2 AND s.status IN ('active','past_due') LIMIT 1`,
      [subscriptionId, userId],
    )).rows[0];
    plan = row;
  } else {
    const row = state.db.select({ plan: plans }).from(subscriptions)
      .innerJoin(plans, eq(plans.id, subscriptions.planId))
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId)))
      .get();
    const sub = state.db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId)).get();
    plan = row?.plan && sub && ["active", "past_due"].includes(sub.status) ? { ...row.plan, subscriptionPeriodEnd: sub.currentPeriodEnd } : null;
  }
  if (!plan) return c.json({ ok: false, error: "subscription_not_renewable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  try {
    const invoice = await createSubscriptionInvoice(userId, plan, subscriptionId);
    return c.json({ ok: true, ...invoice, message: "Renewal is manual: the period advances only after verified payment confirmation.", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 202);
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "subscription_renewal_state_changed" || reason === "plan_credit_allowance_not_configured" || reason === "pending_subscription_invoice_exists" || reason === "plan_not_billable" || reason === "offer_no_longer_available") {
      return c.json({ ok: false, error: reason, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    return c.json({ ok: false, error: "subscription_renewal_invoice_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 500);
  }
});


billing.get("/subscriptions", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const result = await pg().query(
      `SELECT s.id,s.status,s.current_period_end,s.created_at,p.id AS plan_id,p.name AS plan_name,p.price_cents,p.currency,p.interval,p.included_credits
       FROM subscriptions s JOIN plans p ON p.id=s.plan_id
       WHERE s.user_id=$1 ORDER BY s.created_at DESC LIMIT 100`,
      [userId],
    );
    return c.json({ ok: true, subscriptions: result.rows });
  }
  const rows = state.db.select({
    id: subscriptions.id, status: subscriptions.status, currentPeriodEnd: subscriptions.currentPeriodEnd,
    createdAt: subscriptions.createdAt, planId: plans.id, planName: plans.name,
    priceCents: plans.priceCents, currency: plans.currency, interval: plans.interval, includedCredits: plans.includedCredits,
  }).from(subscriptions).innerJoin(plans, eq(plans.id, subscriptions.planId))
    .where(eq(subscriptions.userId, userId)).orderBy(desc(subscriptions.createdAt)).limit(100).all();
  return c.json({ ok: true, subscriptions: rows });
});

billing.post("/subscriptions/:id/cancel", async (c) => {
  const userId = c.get("user").id;
  const subscriptionId = c.req.param("id");
  if (!z.string().uuid().safeParse(subscriptionId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date();
  if (isPg()) {
    const result = await tx(async (cx) => {
      // Match crypto settlement lock order (invoice, then subscription).
      // This prevents cancellation racing a chain verification that has
      // already claimed/locked the pending invoice.
      const pendingRenewal = await cx.query(
        `SELECT id FROM invoices WHERE user_id=$1 AND kind='subscription' AND status='pending'
         AND meta_json->>'subscriptionAction'='renewal' AND meta_json->>'subscriptionId'=$2
         AND (provider <> 'trust_wallet'
           OR NULLIF(meta_json->'crypto'->>'expiresAt','')::timestamptz > NOW()
           OR EXISTS (SELECT 1 FROM crypto_payment_receipts r WHERE r.invoice_id=invoices.id AND r.status='pending'))
         LIMIT 1 FOR UPDATE`,
        [userId, subscriptionId],
      );
      if (pendingRenewal.rowCount) return "pending_invoice";
      const locked = await cx.query(
        "SELECT id,status,plan_id FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [subscriptionId, userId],
      );
      const subscription = locked.rows[0];
      if (!subscription || !["active", "past_due"].includes(String(subscription.status))) return "not_cancellable";
      await cx.query("UPDATE subscriptions SET status='canceled' WHERE id=$1 AND user_id=$2", [subscriptionId, userId]);
      if (String(subscription.plan_id) !== FREE_PLAN_ID) await restoreFreeSubscriptionPg(cx, userId, now);
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'subscription.canceled','subscription',$3,'{}'::jsonb,$4)`,
        [randomUUID(), userId, subscriptionId, now],
      );
      return "canceled";
    });
    if (result === "pending_invoice") return c.json({ ok: false, error: "subscription_renewal_invoice_pending" }, 409);
    return result === "canceled" ? c.json({ ok: true }) : c.json({ ok: false, error: "subscription_not_cancellable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  }
  const canceled = state.sqlite.transaction(() => {
    const current = state.db.select().from(subscriptions)
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId))).get();
    if (!current || !["active", "past_due"].includes(current.status)) return "not_cancellable";
    const pendingInvoices = state.db.select().from(invoices)
      .where(and(eq(invoices.userId, userId), eq(invoices.kind, "subscription"), eq(invoices.status, "pending"))).all();
    const hasPendingRenewal = pendingInvoices.some((invoice: any) => {
      try {
        const meta = invoice.metaJson ? JSON.parse(invoice.metaJson) : {};
        if (meta.subscriptionAction !== "renewal" || String(meta.subscriptionId) !== subscriptionId) return false;
        // Match PostgreSQL: an expired Trust Wallet intent no longer blocks
        // cancellation. QvaPay intents remain blocking until provider status
        // is reconciled because their remote payment state is authoritative.
        if (invoice.provider === "trust_wallet") {
          const expiresAt = Date.parse(String(meta.crypto?.expiresAt ?? ""));
          const pendingReceipt = state.sqlite.prepare(
            "SELECT id FROM crypto_payment_receipts WHERE invoice_id=? AND status='pending' LIMIT 1",
          ).get(invoice.id);
          return (Number.isFinite(expiresAt) && expiresAt > now.getTime()) || Boolean(pendingReceipt);
        }
        return true;
      } catch { return false; }
    });
    if (hasPendingRenewal) return "pending_invoice";
    state.db.update(subscriptions).set({ status: "canceled" })
      .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.userId, userId), inArray(subscriptions.status, ["active", "past_due"]))).run();
    if (current.planId !== FREE_PLAN_ID) restoreFreeSubscriptionSqlite(userId, now);
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: userId, action: "subscription.canceled",
      targetType: "subscription", targetId: subscriptionId, metaJson: "{}", createdAt: now,
    }).run();
    return "canceled";
  }).immediate();
  if (canceled === "pending_invoice") return c.json({ ok: false, error: "subscription_renewal_invoice_pending" }, 409);
  return canceled === "canceled" ? c.json({ ok: true }) : c.json({ ok: false, error: "subscription_not_cancellable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
});
