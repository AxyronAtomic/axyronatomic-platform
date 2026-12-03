import { Hono } from "hono";
import { createHash, createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { auditLog, invoices, subscriptions, plans, creditLedger, addLedger } from "@axyron/db";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { readTextBodySafe, resolveMaxJsonBytes } from "../lib/safe-json.ts";
import { createNotificationOnce } from "../lib/notifications.ts";

async function notifyInvoiceEvent(input: { invoiceId: string; userId: string; providerInvoiceId: string; kind: string; status: "paid" | "cancelled"; credits?: number }) {
  const paid = input.status === "paid";
  try {
    await createNotificationOnce({
      id: "payment:" + input.providerInvoiceId + ":" + input.status,
      userId: input.userId,
      kind: paid ? "payment_confirmed" : "payment_cancelled",
      title: paid ? (input.kind === "subscription" ? "Suscripción activada" : "Pago confirmado") : "Pago cancelado",
      message: paid ? (input.kind === "subscription" ? "Tu suscripción quedó activada y los créditos incluidos se han procesado." : "Tu pago fue confirmado" + (input.credits ? " y se añadieron " + input.credits + " créditos." : ".")) : "El proveedor confirmó la cancelación de tu factura. No se añadieron créditos.",
      href: input.kind === "subscription" ? "/app/billing" : "/app/credits",
    });
  } catch (error) {
    console.error("[notifications] unable to persist payment event", { invoiceId: input.invoiceId, status: input.status, error: error instanceof Error ? error.message : String(error) });
  }
}


export const webhooks = new Hono();
const FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";

function safeEqualHex(a: string, b: string) {
  if (a.length !== b.length) return false;
  try { return timingSafeEqual(Buffer.from(a), Buffer.from(b)); } catch { return false; }
}

function matchesPaidWebhookReplay(invoiceAmountCents: number, paidMeta: any, body: any): boolean {
  const paidAmount = Number(body?.amount);
  if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== Number(invoiceAmountCents)) return false;
  const storedTxId = paidMeta?.txId == null ? null : String(paidMeta.txId).trim();
  const incomingTxId = body?.tx_id == null ? null : String(body.tx_id).trim();
  if (storedTxId && incomingTxId && storedTxId !== incomingTxId) return false;
  return true;
}

function qvaPayEventKey(providerInvoiceId: string, status: string): string {
  return `${providerInvoiceId}:${status}`;
}

function qvaPayPayloadHash(body: any): string {
  const amount = Number(body?.amount);
  const canonical = {
    transactionUuid: String(body?.transaction_uuid ?? "").trim(),
    remoteId: String(body?.remote_id ?? "").trim(),
    status: String(body?.status ?? "").trim().toLowerCase(),
    amountCents: Number.isFinite(amount) ? Math.round(amount * 100) : null,
  };
  // tx_id is optional in the authenticated detail response. Validate it separately
  // on paid webhook replays when both copies contain it, but do not make the durable
  // event fingerprint differ between provider polling and webhook delivery.
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

async function recordQvaPayEventPg(cx: any, input: {
  providerInvoiceId: string; status: string; payloadHash: string; invoiceId: string | null; outcome: string;
}): Promise<boolean> {
  await cx.query(
    `INSERT INTO provider_webhook_events(provider,event_key,payload_hash,invoice_id,event_status,outcome)
     VALUES('qvapay',$1,$2,$3,$4,$5) ON CONFLICT(provider,event_key) DO NOTHING`,
    [qvaPayEventKey(input.providerInvoiceId, input.status), input.payloadHash, input.invoiceId, input.status, input.outcome],
  );
  if (input.outcome === "settled_after_admin_authorization") {
    await cx.query(
      `UPDATE provider_webhook_events SET outcome=$1
       WHERE provider='qvapay' AND event_key=$2 AND payload_hash=$3 AND outcome='rejected_after_cancellation'`,
      [input.outcome, qvaPayEventKey(input.providerInvoiceId, input.status), input.payloadHash],
    );
  }
  const existing = (await cx.query(
    "SELECT payload_hash FROM provider_webhook_events WHERE provider='qvapay' AND event_key=$1 LIMIT 1",
    [qvaPayEventKey(input.providerInvoiceId, input.status)],
  )).rows[0];
  return Boolean(existing && String(existing.payload_hash).trim() === input.payloadHash);
}

function recordQvaPayEventSqlite(sqlite: any, input: {
  providerInvoiceId: string; status: string; payloadHash: string; invoiceId: string | null; outcome: string;
}): boolean {
  sqlite.prepare(
    `INSERT OR IGNORE INTO provider_webhook_events(provider,event_key,payload_hash,invoice_id,event_status,outcome,received_at)
     VALUES('qvapay',?,?,?,?,?,?)`,
  ).run(qvaPayEventKey(input.providerInvoiceId, input.status), input.payloadHash, input.invoiceId, input.status, input.outcome, Date.now());
  if (input.outcome === "settled_after_admin_authorization") {
    sqlite.prepare(
      `UPDATE provider_webhook_events SET outcome=?
       WHERE provider='qvapay' AND event_key=? AND payload_hash=? AND outcome='rejected_after_cancellation'`,
    ).run(input.outcome, qvaPayEventKey(input.providerInvoiceId, input.status), input.payloadHash);
  }
  const existing = sqlite.prepare(
    "SELECT payload_hash FROM provider_webhook_events WHERE provider='qvapay' AND event_key=? LIMIT 1",
  ).get(qvaPayEventKey(input.providerInvoiceId, input.status)) as { payload_hash?: string } | undefined;
  return Boolean(existing && existing.payload_hash === input.payloadHash);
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
  const eventPayloadHash = qvaPayPayloadHash(body);
  const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!providerInvoiceId || !remoteId || !["pending", "paid", "cancelled"].includes(status)) {
    return c.json({ ok: false, error: "invalid_merchant_invoice_payload", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }

  if (isPg()) {
    let notificationTarget: { userId: string; invoiceId: string; kind: string; credits: number } | null = null;
    const result = await tx(async (cx) => {
      const r = await cx.query(`SELECT * FROM invoices WHERE provider_invoice_id=$1 FOR UPDATE`, [providerInvoiceId]);
      const inv = r.rows[0];
      if (!inv) {
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.ignored','provider_invoice',$2,$3::jsonb,$4)`, [randomUUID(), providerInvoiceId, JSON.stringify({ status, remoteId }), new Date()]);
        return { ok: true, ignored: true, idempotent: false };
      }
      // remote_id is the merchant's external invoice identifier. Matching only the
      // provider UUID is insufficient: a valid event for another local order must
      // never credit this account.
      if (String(inv.id) !== remoteId) {
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.correlation_mismatch','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, remoteId }), new Date()]);
        return { ok: false, error: "invoice_correlation_mismatch" };
      }
      // Serialize subscription activation against administrator entitlement replacement.
      // Acquire the account lock before checking for another active subscription.
      if (status === "paid" && inv.kind === "subscription") {
        const accountLock = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [inv.user_id]);
        if (accountLock.rowCount !== 1) return { ok: false, error: "subscription_user_not_found" };
      }
      if (inv.status === "paid") {
        const paidMeta = inv.meta_json && typeof inv.meta_json === "object" ? inv.meta_json
          : inv.meta_json ? JSON.parse(String(inv.meta_json)) : {};
        if (status === "paid" && !matchesPaidWebhookReplay(Number(inv.amount_cents), paidMeta, body)) {
          await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.replay_conflict','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, receivedAmount: body.amount, receivedTxId: body.tx_id ?? null }), new Date()]);
          return { ok: false, error: "paid_webhook_replay_mismatch" };
        }
        if (status === "cancelled" && !(await recordQvaPayEventPg(cx, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "ignored_after_paid" }))) {
          return { ok: false, error: "webhook_event_replay_mismatch" };
        }
        const expectedCredits = Number(paidMeta.credits ?? paidMeta.expectedCredits ?? 0);
        if (expectedCredits > 0) {
          const grant = (await cx.query(
            "SELECT user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
            [`qvapay:${providerInvoiceId}`],
          )).rows[0];
          const expectedType = inv.kind === "subscription" ? "grant_subscription" : "grant_purchase";
          const expectedSource = inv.kind === "subscription" ? "subscription" : "purchase";
          const expectedRefType = inv.kind === "subscription" ? "subscription" : "invoice";
          if (!grant || String(grant.user_id) !== String(inv.user_id) || grant.type !== expectedType
            || grant.source !== expectedSource || Number(grant.amount) !== expectedCredits
            || grant.ref_type !== expectedRefType || (inv.kind === "credits" && String(grant.ref_id) !== String(inv.id))
            || (inv.kind === "subscription" && !grant.ref_id)) {
            return { ok: false, error: "paid_invoice_ledger_invariant_failed" };
          }
        }
        if (status === "paid" && !(await recordQvaPayEventPg(cx, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "replay_verified" }))) {
          await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.event_conflict','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, status }), new Date()]);
          return { ok: false, error: "webhook_event_replay_mismatch" };
        }
        return { ok: true, idempotent: true };
      }
      if (status === "paid") {
        if (inv.status === "canceled") {
          if (!(await recordQvaPayEventPg(cx, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "rejected_after_cancellation" }))) {
            return { ok: false, error: "webhook_event_replay_mismatch" };
          }
          await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.out_of_order_paid','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, status }), new Date()]);
          return { ok: false, error: "paid_webhook_after_cancellation_requires_reconciliation" };
        }
        if (inv.status !== "pending") return { ok: false, error: "invoice_not_payable" };
        // Lock the account before subscription activation or credit grant. This
        // serializes distinct paid invoices for the same user, not just retries
        // of one provider invoice.
        const lockedUser = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [inv.user_id]);
        if (lockedUser.rowCount !== 1) return { ok: false, error: "invoice_user_missing" };
        const paidAmount = Number(body.amount);
        const expectedAmountCents = Number(inv.amount_cents);
        const meta = inv.meta_json && typeof inv.meta_json === "object" ? inv.meta_json : inv.meta_json ? JSON.parse(String(inv.meta_json)) : {};
        const credits = Number(meta.credits ?? meta.expectedCredits ?? 0);
        if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== expectedAmountCents) {
          await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.amount_mismatch','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ expectedAmountCents, receivedAmount: body.amount }), new Date()]);
          return { ok: false, error: "amount_mismatch" };
        }
        if (!Number.isSafeInteger(credits) || credits < 0 || (inv.kind === "credits" && credits === 0)) {
          return { ok: false, error: "invalid_invoice_credit_metadata" };
        }
        if (inv.kind === "subscription" && meta.planId) {
          const plan = (await cx.query("SELECT id,interval FROM plans WHERE id=$1 LIMIT 1", [String(meta.planId)])).rows[0];
          if (!plan) return { ok: false, error: "subscription_plan_missing" };
        }
        let subscriptionId: string | null = null;
        let subscriptionPeriodStart: Date | null = null;
        let subscriptionPeriodEnd: Date | null = null;
        const settlementAt = new Date();
        const periodDays = Number(meta.periodDays ?? 30);
        if (inv.kind === "subscription") {
          if (!["new", "renewal"].includes(String(meta.subscriptionAction)) || !meta.planId ||
              !Number.isSafeInteger(periodDays) || periodDays < 1 || periodDays > 366) {
            return { ok: false, error: "invalid_subscription_invoice_metadata" };
          }
          if (meta.subscriptionAction === "renewal") {
            const sub = (await cx.query(`SELECT id,status,plan_id,current_period_end FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE`, [String(meta.subscriptionId || ""), inv.user_id])).rows[0];
            if (!sub || !["active", "past_due"].includes(String(sub.status))) return { ok: false, error: "subscription_not_renewable" };
            // The invoice snapshots its plan at intent creation. If the
            // subscription was switched while payment was pending, do not
            // charge/grant the old plan while extending the new one.
            if (String(sub.plan_id) !== String(meta.planId)) return { ok: false, error: "subscription_plan_changed" };
            subscriptionId = String(sub.id);
            const priorEnd = sub.current_period_end ? new Date(sub.current_period_end) : settlementAt;
            subscriptionPeriodStart = Number.isFinite(priorEnd.getTime()) && priorEnd > settlementAt ? priorEnd : settlementAt;
            subscriptionPeriodEnd = new Date(subscriptionPeriodStart.getTime() + periodDays * 86400_000);
          } else {
            const plan = (await cx.query(`SELECT id FROM plans WHERE id=$1 LIMIT 1`, [String(meta.planId)])).rows[0];
            if (!plan) return { ok: false, error: "subscription_plan_missing" };
            const active = await cx.query(
              `SELECT s.id FROM subscriptions s
               WHERE s.user_id=$1 AND s.status IN ('active','past_due')
                 AND s.plan_id<>$2 AND s.current_period_end>NOW() LIMIT 1`,
              [inv.user_id, FREE_PLAN_ID],
            );
            if (active.rowCount) return { ok: false, error: "active_subscription_exists" };
            subscriptionId = randomUUID();
            subscriptionPeriodStart = settlementAt;
            subscriptionPeriodEnd = new Date(settlementAt.getTime() + periodDays * 86400_000);
          }
        } else if (inv.kind !== "credits") {
          return { ok: false, error: "unsupported_invoice_kind" };
        }
        const settledMeta = { ...meta, webhookStatus: status, txId: body.tx_id ?? null,
          ...(subscriptionPeriodStart && subscriptionPeriodEnd ? { periodStart: subscriptionPeriodStart.toISOString(), periodEnd: subscriptionPeriodEnd.toISOString(), subscriptionId } : {}) };
        const transitioned = await cx.query(`UPDATE invoices SET status='paid', paid_at=$1, meta_json=$2::jsonb WHERE id=$3 AND status='pending' RETURNING id`, [settlementAt, JSON.stringify(settledMeta), inv.id]);
        if (transitioned.rowCount !== 1) throw new Error("invoice_payment_state_conflict");
        if (inv.kind === "subscription" && subscriptionId) {
          if (meta.subscriptionAction === "renewal") {
            if (!subscriptionPeriodEnd) throw new Error("subscription_period_not_resolved");
            await cx.query(`UPDATE subscriptions SET status='active', current_period_end=$1 WHERE id=$2 AND user_id=$3`, [subscriptionPeriodEnd, subscriptionId, inv.user_id]);
          } else {
            await cx.query(
              "UPDATE subscriptions SET status='expired' WHERE user_id=$1 AND plan_id=$2 AND status='active'",
              [inv.user_id, FREE_PLAN_ID],
            );
            if (!subscriptionPeriodEnd) throw new Error("subscription_period_not_resolved");
            await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,'active',$4,$5)`, [subscriptionId, inv.user_id, String(meta.planId), subscriptionPeriodEnd, settlementAt]);
          }
        }
        if (credits > 0) {
          // Serialize ledger writes for this account against the shared user-row lock.
          const lockedUser = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [inv.user_id]);
          if (lockedUser.rowCount !== 1) throw new Error("credit_grant_user_not_found");
          const isSubscription = inv.kind === "subscription";
          const ledgerType = isSubscription ? "grant_subscription" : "grant_purchase";
          const ledgerSource = isSubscription ? "subscription" : "purchase";
          const ledgerRefType = isSubscription ? "subscription" : "invoice";
          const ledgerRefId = isSubscription ? subscriptionId : inv.id;
          const idempotencyKey = `qvapay:${providerInvoiceId}`;
          const grant = await cx.query(
            `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
             ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
             RETURNING id`,
            [randomUUID(), inv.user_id, ledgerType, ledgerSource, Math.trunc(credits), ledgerRefType, ledgerRefId, idempotencyKey, new Date()],
          );
          if (grant.rowCount === 1) {
            const balance = await cx.query<{ balance: string | number }>(
              `SELECT COALESCE(SUM(CASE
                 WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
                 WHEN type IN ('reserve','purchase_plan') THEN -amount
                 ELSE 0
               END), 0)::bigint AS balance
               FROM credit_ledger WHERE user_id=$1`,
              [inv.user_id],
            );
            const balanceAfter = Number(balance.rows[0]?.balance ?? 0);
            if (!Number.isSafeInteger(balanceAfter) || balanceAfter < 0) throw new Error("ledger_balance_invariant_failed");
            await cx.query("UPDATE credit_ledger SET balance_after=$2 WHERE id=$1", [grant.rows[0].id, balanceAfter]);
          }
          if (grant.rowCount !== 1) {
            const existingGrant = (await cx.query(
              `SELECT user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1`,
              [idempotencyKey],
            )).rows[0];
            if (!existingGrant ||
                String(existingGrant.user_id) !== String(inv.user_id) ||
                String(existingGrant.type) !== ledgerType ||
                String(existingGrant.source) !== ledgerSource ||
                Number(existingGrant.amount) !== Math.trunc(credits) ||
                String(existingGrant.ref_type) !== ledgerRefType ||
                String(existingGrant.ref_id) !== String(ledgerRefId)) {
              throw new Error("qvapay_credit_ledger_idempotency_conflict");
            }
          }
        }
        notificationTarget = { userId: String(inv.user_id), invoiceId: String(inv.id), kind: String(inv.kind), credits: Math.trunc(credits) };
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice',$3,$4::jsonb,$5)`, [randomUUID(), inv.kind === "subscription" ? (meta.subscriptionAction === "renewal" ? "subscription.renewed" : "subscription.activated") : "webhook.qvapay.paid", inv.id, JSON.stringify({ providerInvoiceId, credits, subscriptionId }), new Date()]);
        if (!(await recordQvaPayEventPg(cx, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: meta.qvapayLatePaymentAuthorization ? "settled_after_admin_authorization" : "settled" }))) {
          throw new Error("webhook_event_replay_mismatch");
        }
      } else if (status === "cancelled") {
        await cx.query(`UPDATE invoices SET status='canceled' WHERE id=$1 AND status='pending'`, [inv.id]);
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.status','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ status, providerInvoiceId }), new Date()]);
        if (!(await recordQvaPayEventPg(cx, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "cancelled_or_terminal" }))) {
          return { ok: false, error: "webhook_event_replay_mismatch" };
        }
      }
      return { ok: true };
    });
    const settledNotification = notificationTarget as { userId: string; invoiceId: string; kind: string; credits: number } | null;
    if (status === "paid" && result?.ok && settledNotification) await notifyInvoiceEvent({ userId: settledNotification.userId, invoiceId: settledNotification.invoiceId, kind: settledNotification.kind, credits: settledNotification.credits, providerInvoiceId, status: "paid" });
    if (status === "cancelled" && result?.ok) {
      const owner = await pg().query("SELECT id,user_id,kind,status FROM invoices WHERE provider_invoice_id=$1 LIMIT 1", [providerInvoiceId]);
      const row = owner.rows[0];
      if (row && row.status === "canceled") await notifyInvoiceEvent({ invoiceId: String(row.id), userId: String(row.user_id), providerInvoiceId, kind: String(row.kind), status: "cancelled" });
    }
    return c.json(result);
  }

  const inv = state.db.select().from(invoices).where(eq(invoices.providerInvoiceId, providerInvoiceId)).get();
  if (!inv) {
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.ignored", targetType: "provider_invoice", targetId: providerInvoiceId, metaJson: JSON.stringify({ status, remoteId }), createdAt: new Date() }).run();
    return c.json({ ok: true, ignored: true, idempotent: false });
  }
  if (inv.id !== remoteId) {
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.correlation_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, remoteId }), createdAt: new Date() }).run();
    return c.json({ ok: false, error: "invoice_correlation_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  if (status === "paid" && inv.status === "canceled") {
    const recorded = recordQvaPayEventSqlite(state.sqlite, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "rejected_after_cancellation" });
    if (!recorded) return c.json({ ok: false, error: "webhook_event_replay_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.out_of_order_paid", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, status }), createdAt: new Date() }).run();
    return c.json({ ok: false, error: "paid_webhook_after_cancellation_requires_reconciliation", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  if (inv.status === "paid") {
    const paidMeta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    if (status === "paid" && !matchesPaidWebhookReplay(Number(inv.amountCents), paidMeta, body)) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.replay_conflict", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, receivedAmount: body.amount, receivedTxId: body.tx_id ?? null }), createdAt: new Date() }).run();
      return c.json({ ok: false, error: "paid_webhook_replay_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (status === "cancelled" && !recordQvaPayEventSqlite(state.sqlite, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "ignored_after_paid" })) {
      return c.json({ ok: false, error: "webhook_event_replay_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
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
        return c.json({ ok: false, error: "paid_invoice_ledger_invariant_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
      }
    }
    if (status === "paid" && !recordQvaPayEventSqlite(state.sqlite, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(inv.id), outcome: "replay_verified" })) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.event_conflict", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, status }), createdAt: new Date() }).run();
      return c.json({ ok: false, error: "webhook_event_replay_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    return c.json({ ok: true, idempotent: true });
  }
  if (status === "paid") {
    const paidAmount = Number(body.amount);
    const expectedAmountCents = Number(inv.amountCents);
    const meta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    const credits = Number(meta.credits ?? meta.expectedCredits ?? 0);
    if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== expectedAmountCents) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.amount_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ expectedAmountCents, receivedAmount: body.amount }), createdAt: new Date() }).run();
      return c.json({ ok: false, error: "amount_mismatch" });
    }
    if (!Number.isSafeInteger(credits) || credits < 0 || (inv.kind === "credits" && credits === 0) ||
        (inv.kind !== "credits" && inv.kind !== "subscription")) {
      return c.json({ ok: false, error: "invalid_invoice_credit_metadata" });
    }
    // Keep invoice transition, credit grant, and audit record in one SQLite transaction.
    // A failure at any point rolls back the payment transition as well as the ledger grant.
    let idempotent = false;
    let settlementError: string | null = null;
    state.sqlite.transaction(() => {
      // Re-read after acquiring the write lock: the earlier lookup is not authoritative
      // when two provider callbacks arrive concurrently.
      const current = state.db.select().from(invoices).where(eq(invoices.id, inv.id)).get();
      if (!current) throw new Error("invoice_not_found");
      if (current.status === "paid") { idempotent = true; return; }
      if (current.status !== "pending") throw new Error("invoice_not_payable");
      const currentMeta = current.metaJson ? JSON.parse(current.metaJson) : {};
      const currentCredits = Number(currentMeta.credits ?? currentMeta.expectedCredits ?? 0);
      if (!Number.isSafeInteger(currentCredits) || currentCredits < 0 ||
          (current.kind === "credits" && currentCredits === 0) ||
          (current.kind !== "credits" && current.kind !== "subscription")) {
        throw new Error("invalid_invoice_credit_metadata");
      }
      let currentSubscriptionId: string | null = null;
      let currentPeriodStart: Date | null = null;
      let currentPeriodEnd: Date | null = null;
      const settlementAt = new Date();
      const periodDays = Number(currentMeta.periodDays ?? 30);
      if (current.kind === "subscription") {
        if (!["new", "renewal"].includes(String(currentMeta.subscriptionAction)) || !currentMeta.planId ||
            !Number.isSafeInteger(periodDays) || periodDays < 1 || periodDays > 366) throw new Error("invalid_subscription_invoice_metadata");
        if (currentMeta.subscriptionAction === "renewal") {
          const sub = state.db.select().from(subscriptions).where(and(eq(subscriptions.id, String(currentMeta.subscriptionId || "")), eq(subscriptions.userId, current.userId))).get();
          if (!sub || !["active", "past_due"].includes(sub.status)) throw new Error("subscription_not_renewable");
          // Keep SQLite settlement aligned with PostgreSQL: never settle a
          // renewal invoice against a subscription whose plan has changed.
          if (String(sub.planId) !== String(currentMeta.planId)) {
            settlementError = "subscription_plan_changed";
            return;
          }
          currentSubscriptionId = sub.id;
          const priorEnd = new Date(sub.currentPeriodEnd);
          currentPeriodStart = Number.isFinite(priorEnd.getTime()) && priorEnd > settlementAt ? priorEnd : settlementAt;
          currentPeriodEnd = new Date(currentPeriodStart.getTime() + periodDays * 86400_000);
        } else {
          const plan = state.db.select().from(plans).where(eq(plans.id, String(currentMeta.planId))).get();
          if (!plan) throw new Error("subscription_plan_missing");
          const active = state.db.select().from(subscriptions).where(eq(subscriptions.userId, current.userId)).all()
            .find((item: any) => (item.status === "active" || item.status === "past_due") && item.planId !== FREE_PLAN_ID && new Date(item.currentPeriodEnd).getTime() > Date.now());
          if (active) throw new Error("active_subscription_exists");
          currentSubscriptionId = randomUUID();
          currentPeriodStart = settlementAt;
          currentPeriodEnd = new Date(settlementAt.getTime() + periodDays * 86400_000);
        }
      }
      if (Number(current.amountCents) !== expectedAmountCents) throw new Error("invoice_amount_changed");
      const updated = state.db.update(invoices)
        .set({ status: "paid", paidAt: settlementAt, metaJson: JSON.stringify({ ...currentMeta, webhookStatus: status, txId: body.tx_id ?? null,
          ...(currentPeriodStart && currentPeriodEnd ? { periodStart: currentPeriodStart.toISOString(), periodEnd: currentPeriodEnd.toISOString(), subscriptionId: currentSubscriptionId } : {}) }) })
        .where(and(eq(invoices.id, current.id), eq(invoices.status, "pending"))).run();
      const changes = Number((updated as any)?.changes ?? 0);
      if (changes !== 1) throw new Error("invoice_payment_state_conflict");
      if (current.kind === "subscription" && currentSubscriptionId) {
        if (currentMeta.subscriptionAction === "renewal") {
          const sub = state.db.select().from(subscriptions).where(eq(subscriptions.id, currentSubscriptionId)).get();
          if (!sub) throw new Error("subscription_not_found");
          if (!currentPeriodEnd) throw new Error("subscription_period_not_resolved");
          state.db.update(subscriptions).set({ status: "active", currentPeriodEnd: currentPeriodEnd }).where(eq(subscriptions.id, currentSubscriptionId)).run();
        } else {
          state.db.update(subscriptions).set({ status: "expired" })
            .where(and(eq(subscriptions.userId, current.userId), eq(subscriptions.planId, FREE_PLAN_ID), eq(subscriptions.status, "active"))).run();
          state.db.insert(subscriptions).values({
            id: currentSubscriptionId, userId: current.userId, planId: String(currentMeta.planId),
            status: "active", currentPeriodEnd: currentPeriodEnd!, createdAt: settlementAt,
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
      if (!recordQvaPayEventSqlite(state.sqlite, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(current.id), outcome: currentMeta.qvapayLatePaymentAuthorization ? "settled_after_admin_authorization" : "settled" })) {
        throw new Error("webhook_event_replay_mismatch");
      }
    }).immediate();
    if (settlementError) return c.json({ ok: false, error: settlementError }, 409);
    if (idempotent) return c.json({ ok: true, idempotent: true });
    await notifyInvoiceEvent({ invoiceId: inv.id, userId: inv.userId, providerInvoiceId, kind: inv.kind, status: "paid", credits });
  } else if (status === "cancelled") {
    const cancellation = state.sqlite.transaction(() => {
      const current = state.db.select().from(invoices).where(eq(invoices.id, inv.id)).get();
      if (!current || current.providerInvoiceId !== providerInvoiceId || current.id !== remoteId) {
        throw new Error("invoice_correlation_changed");
      }
      if (current.status !== "pending") {
        if (!recordQvaPayEventSqlite(state.sqlite, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(current.id), outcome: `terminal_${current.status}` })) {
          throw new Error("webhook_event_replay_mismatch");
        }
        return current.status;
      }
      const updated = state.db.update(invoices).set({ status: "canceled" })
        .where(and(eq(invoices.id, current.id), eq(invoices.status, "pending"))).run();
      if (Number((updated as any)?.changes ?? 0) !== 1) throw new Error("invoice_cancellation_state_conflict");
      state.db.insert(auditLog).values({
        id: randomUUID(), action: "webhook.qvapay.status", targetType: "invoice",
        targetId: current.id, metaJson: JSON.stringify({ status, providerInvoiceId }), createdAt: new Date(),
      }).run();
      if (!recordQvaPayEventSqlite(state.sqlite, { providerInvoiceId, status, payloadHash: eventPayloadHash, invoiceId: String(current.id), outcome: "cancelled" })) {
        throw new Error("webhook_event_replay_mismatch");
      }
      return "canceled";
    }).immediate();
    if (cancellation === "paid") return c.json({ ok: true, idempotent: true });
    if (cancellation === "canceled") await notifyInvoiceEvent({ invoiceId: inv.id, userId: inv.userId, providerInvoiceId, kind: inv.kind, status: "cancelled" });
  }
  return c.json({ ok: true });
});
