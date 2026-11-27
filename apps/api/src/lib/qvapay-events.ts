import { randomUUID } from "node:crypto";
import { tx } from "./db.ts";

export type QvaPayInvoiceEvent = {
  providerInvoiceId: string;
  remoteId: string;
  status: "pending" | "paid" | "cancelled";
  amount?: unknown;
  txId?: unknown;
};

export type QvaPayApplyResult = { status: number; body: Record<string, unknown> };

const accepted = (body: Record<string, unknown> = { ok: true }): QvaPayApplyResult => ({ status: 200, body });
const rejected = (reason: string, details: Record<string, unknown> = {}): QvaPayApplyResult =>
  ({ status: 409, body: { ok: false, error: reason, ...details } });

/**
 * Apply a verified QvaPay merchant-invoice event to the PostgreSQL ledger.
 * Shared by the HTTP webhook and the reconciliation script so both use exactly
 * the same locking, idempotency and audit rules.
 */
export type PgTransactionRunner = <T>(fn: (cx: import("pg").PoolClient) => Promise<T>) => Promise<T>;

export async function applyQvaPayInvoiceEventPg(event: QvaPayInvoiceEvent, runInTransaction: PgTransactionRunner = tx): Promise<QvaPayApplyResult> {
  const { providerInvoiceId, remoteId, status, amount, txId } = event;
  const unfulfilledDetails = (reason: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ reason, providerInvoiceId, remoteId, amount, ...extra });
  const logUnfulfilled = (invoiceId: string, reason: string) => {
    console.error(JSON.stringify({ level: "error", event: "billing.paid_unfulfilled", invoiceId, reason }));
  };

  return runInTransaction(async (cx): Promise<QvaPayApplyResult> => {
    const auditUnfulfilled = async (invoiceId: string, reason: string, extra: Record<string, unknown> = {}) => {
      await cx.query(
        `INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'billing.paid_unfulfilled','invoice',$2,$3::jsonb,$4)`,
        [randomUUID(), invoiceId, unfulfilledDetails(reason, extra), new Date()],
      );
      logUnfulfilled(invoiceId, reason);
    };

    let r = await cx.query(`SELECT * FROM invoices WHERE provider_invoice_id=$1 FOR UPDATE`, [providerInvoiceId]);
    let inv = r.rows[0];
    if (!inv) {
      // The createInvoice response may have been lost. remote_id is our own immutable
      // local invoice id, so it is safe to bind the provider uuid to it exactly once.
      r = await cx.query(
        `SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' AND provider_invoice_id IS NULL FOR UPDATE`,
        [remoteId],
      );
      inv = r.rows[0];
      if (inv) {
        const bound = await cx.query(
          `UPDATE invoices SET provider_invoice_id=$1 WHERE id=$2 AND provider_invoice_id IS NULL RETURNING id`,
          [providerInvoiceId, inv.id],
        );
        if (bound.rowCount === 1) {
          inv.provider_invoice_id = providerInvoiceId;
          await cx.query(
            `INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.bound_by_remote_id','invoice',$2,$3::jsonb,$4)`,
            [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, remoteId }), new Date()],
          );
        } else {
          // Another transaction bound it between our SELECT and UPDATE.
          r = await cx.query(`SELECT * FROM invoices WHERE provider_invoice_id=$1 FOR UPDATE`, [providerInvoiceId]);
          inv = r.rows[0];
          if (!inv) throw new Error("invoice_provider_binding_conflict");
        }
      }
    }
    if (!inv) {
      // remote_id points at a local invoice that already belongs to another
      // provider uuid: never rebind it, and never credit the wrong order.
      const existingLocal = await cx.query(`SELECT * FROM invoices WHERE id=$1 FOR UPDATE`, [remoteId]);
      if (existingLocal.rows[0]) {
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.correlation_mismatch','invoice',$2,$3::jsonb,$4)`, [randomUUID(), remoteId, JSON.stringify({ providerInvoiceId, remoteId }), new Date()]);
        if (status === "paid") await auditUnfulfilled(remoteId, "invoice_correlation_mismatch");
        return rejected("invoice_correlation_mismatch");
      }
      await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.ignored','provider_invoice',$2,$3::jsonb,$4)`, [randomUUID(), providerInvoiceId, JSON.stringify({ status, remoteId }), new Date()]);
      return accepted({ ok: true, ignored: true, idempotent: false });
    }
    if (String(inv.id) !== remoteId) {
      await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.correlation_mismatch','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, remoteId }), new Date()]);
      if (status === "paid") await auditUnfulfilled(inv.id, "invoice_correlation_mismatch");
      return rejected("invoice_correlation_mismatch");
    }
    if (inv.status === "paid") {
      const paidMeta = inv.meta_json && typeof inv.meta_json === "object" ? inv.meta_json
        : inv.meta_json ? JSON.parse(String(inv.meta_json)) : {};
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
          if (status === "paid") await auditUnfulfilled(inv.id, "paid_invoice_ledger_invariant_failed");
          return rejected("paid_invoice_ledger_invariant_failed");
        }
      }
      return accepted({ ok: true, idempotent: true });
    }
    if (status === "paid") {
      if (inv.status !== "pending") {
        await auditUnfulfilled(inv.id, "invoice_not_payable", { invoiceStatus: inv.status });
        return rejected("invoice_not_payable");
      }
      const lockedUser = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [inv.user_id]);
      if (lockedUser.rowCount !== 1) {
        await auditUnfulfilled(inv.id, "invoice_user_missing");
        return rejected("invoice_user_missing");
      }
      const paidAmount = Number(amount);
      const expectedAmountCents = Number(inv.amount_cents);
      const meta = inv.meta_json && typeof inv.meta_json === "object" ? inv.meta_json : inv.meta_json ? JSON.parse(String(inv.meta_json)) : {};
      const credits = Number(meta.credits ?? meta.expectedCredits ?? 0);
      if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== expectedAmountCents) {
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.amount_mismatch','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ expectedAmountCents, receivedAmount: amount }), new Date()]);
        await auditUnfulfilled(inv.id, "amount_mismatch", { expectedAmountCents, receivedAmount: amount });
        return rejected("amount_mismatch");
      }
      if (!Number.isSafeInteger(credits) || credits < 0 || (inv.kind === "credits" && credits === 0)) {
        await auditUnfulfilled(inv.id, "invalid_invoice_credit_metadata");
        return rejected("invalid_invoice_credit_metadata");
      }
      let subscriptionId: string | null = null;
      const periodDays = Number(meta.periodDays ?? 30);
      if (inv.kind === "subscription") {
        if (!["new", "renewal"].includes(String(meta.subscriptionAction)) || !meta.planId ||
            !Number.isSafeInteger(periodDays) || periodDays < 1 || periodDays > 366) {
          await auditUnfulfilled(inv.id, "invalid_subscription_invoice_metadata");
          return rejected("invalid_subscription_invoice_metadata");
        }
        if (meta.subscriptionAction === "renewal") {
          const sub = (await cx.query(`SELECT id,status FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE`, [String(meta.subscriptionId || ""), inv.user_id])).rows[0];
          if (!sub || !["active", "past_due"].includes(String(sub.status))) {
            await auditUnfulfilled(inv.id, "subscription_not_renewable");
            return rejected("subscription_not_renewable");
          }
          subscriptionId = String(sub.id);
        } else {
          const plan = (await cx.query(`SELECT id FROM plans WHERE id=$1 LIMIT 1`, [String(meta.planId)])).rows[0];
          if (!plan) {
            await auditUnfulfilled(inv.id, "subscription_plan_missing");
            return rejected("subscription_plan_missing");
          }
          const active = await cx.query(
            "SELECT id FROM subscriptions WHERE user_id=$1 AND status IN ('active','past_due') LIMIT 1",
            [inv.user_id],
          );
          if (active.rowCount) {
            await auditUnfulfilled(inv.id, "active_subscription_exists");
            return rejected("active_subscription_exists");
          }
          subscriptionId = randomUUID();
        }
      } else if (inv.kind !== "credits") {
        await auditUnfulfilled(inv.id, "unsupported_invoice_kind");
        return rejected("unsupported_invoice_kind");
      }
      const transitioned = await cx.query(`UPDATE invoices SET status='paid', paid_at=$1, meta_json=$2::jsonb WHERE id=$3 AND status='pending' RETURNING id`, [new Date(), JSON.stringify({ ...meta, webhookStatus: status, txId: txId ?? null }), inv.id]);
      if (transitioned.rowCount !== 1) throw new Error("invoice_payment_state_conflict");
      if (inv.kind === "subscription" && subscriptionId) {
        if (meta.subscriptionAction === "renewal") {
          await cx.query(`UPDATE subscriptions SET status='active', current_period_end=GREATEST(current_period_end,$1) + ($2::int * interval '1 day') WHERE id=$3 AND user_id=$4`, [new Date(), periodDays, subscriptionId, inv.user_id]);
        } else {
          await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,'active',$4,$5)`, [subscriptionId, inv.user_id, String(meta.planId), new Date(Date.now() + periodDays * 86400_000), new Date()]);
        }
      }
      if (credits > 0) {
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
               WHEN type = 'reserve' THEN -amount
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
      await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice',$3,$4::jsonb,$5)`, [randomUUID(), inv.kind === "subscription" ? (meta.subscriptionAction === "renewal" ? "subscription.renewed" : "subscription.activated") : "webhook.qvapay.paid", inv.id, JSON.stringify({ providerInvoiceId, credits, subscriptionId }), new Date()]);
    } else if (status === "cancelled") {
      await cx.query(`UPDATE invoices SET status='canceled' WHERE id=$1 AND status='pending'`, [inv.id]);
      await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.status','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ status, providerInvoiceId }), new Date()]);
    }
    return accepted();
  });
}
