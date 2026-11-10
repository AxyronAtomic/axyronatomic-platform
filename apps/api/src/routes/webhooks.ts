import { Hono } from "hono";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { auditLog, invoices } from "@axyron/db";
import { state } from "../lib/state.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";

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
  const secret = process.env.QVPAY_WEBHOOK_SECRET || process.env.QVPAY_APP_SECRET;
  if (!secret || secret.startsWith("replace-")) return c.json({ ok: false, error: "webhook_not_configured" }, 503);
  const raw = await c.req.text();
  if (!verifyQvaPayWebhookSignature(secret, raw, c.req.raw.headers)) return c.json({ ok: false, error: "invalid_signature" }, 401);
  let body: any = {};
  try { body = JSON.parse(raw || "{}"); } catch { return c.json({ ok: false, error: "invalid_json" }, 400); }
  // Merchant invoice contract only: TopUp's "uuid" payload is intentionally rejected.
  const providerInvoiceId = typeof body.transaction_uuid === "string" ? body.transaction_uuid.trim() : "";
  const remoteId = typeof body.remote_id === "string" ? body.remote_id.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim().toLowerCase() : "";
  if (!providerInvoiceId || !remoteId || !["pending", "paid", "cancelled"].includes(status)) {
    return c.json({ ok: false, error: "invalid_merchant_invoice_payload" }, 400);
  }

  if (isPg()) {
    return c.json(await tx(async (cx) => {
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
      if (inv.status === "paid") return { ok: true, idempotent: true };
      if (status === "paid") {
        if (inv.status !== "pending") return { ok: false, error: "invoice_not_payable" };
        const paidAmount = Number(body.amount);
        const expectedAmountCents = Number(inv.amount_cents);
        const meta = inv.meta_json && typeof inv.meta_json === "object" ? inv.meta_json : inv.meta_json ? JSON.parse(String(inv.meta_json)) : {};
        const credits = Number(meta.credits ?? meta.expectedCredits ?? 0);
        if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== expectedAmountCents) {
          await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.amount_mismatch','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ expectedAmountCents, receivedAmount: body.amount }), new Date()]);
          return { ok: false, error: "amount_mismatch" };
        }
        if (!Number.isSafeInteger(credits) || credits <= 0 || inv.kind !== "credits") {
          return { ok: false, error: "invalid_invoice_credit_metadata" };
        }
        const transitioned = await cx.query(`UPDATE invoices SET status='paid', paid_at=$1, meta_json=$2::jsonb WHERE id=$3 AND status='pending' RETURNING id`, [new Date(), JSON.stringify({ ...meta, webhookStatus: status, txId: body.tx_id ?? null }), inv.id]);
        if (transitioned.rowCount !== 1) throw new Error("invoice_payment_state_conflict");
        // grant via SQL idempotent ledger insert under same tx
        if (credits > 0) {
          await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at)
            VALUES($1,$2,'grant_purchase','purchase',$3,'invoice',$4,$5,$6)
            ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
            [randomUUID(), inv.user_id, Math.trunc(credits), inv.id, `qvapay:${providerInvoiceId}`, new Date()]);
        }
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.paid','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ providerInvoiceId, credits }), new Date()]);
      } else if (status === "cancelled") {
        await cx.query(`UPDATE invoices SET status='canceled' WHERE id=$1 AND status='pending'`, [inv.id]);
        await cx.query(`INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'webhook.qvapay.status','invoice',$2,$3::jsonb,$4)`, [randomUUID(), inv.id, JSON.stringify({ status, providerInvoiceId }), new Date()]);
      }
      return { ok: true };
    }));
  }

  const inv = state.db.select().from(invoices).where(eq(invoices.providerInvoiceId, providerInvoiceId)).get();
  if (!inv) {
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.ignored", targetType: "provider_invoice", targetId: providerInvoiceId, metaJson: JSON.stringify({ status, remoteId }), createdAt: new Date() }).run();
    return c.json({ ok: true, ignored: true, idempotent: false });
  }
  if (inv.id !== remoteId) {
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.correlation_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ providerInvoiceId, remoteId }), createdAt: new Date() }).run();
    return c.json({ ok: false, error: "invoice_correlation_mismatch" }, 409);
  }
  if (inv.status === "paid") return c.json({ ok: true, idempotent: true });
  if (status === "paid") {
    const paidAmount = Number(body.amount);
    const expectedAmountCents = Number(inv.amountCents);
    const meta = inv.metaJson ? JSON.parse(inv.metaJson) : {};
    const credits = Number(meta.credits ?? meta.expectedCredits ?? 0);
    if (!Number.isFinite(paidAmount) || Math.round(paidAmount * 100) !== expectedAmountCents) {
      state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.amount_mismatch", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ expectedAmountCents, receivedAmount: body.amount }), createdAt: new Date() }).run();
      return c.json({ ok: false, error: "amount_mismatch" });
    }
    if (!Number.isSafeInteger(credits) || credits <= 0 || inv.kind !== "credits") {
      return c.json({ ok: false, error: "invalid_invoice_credit_metadata" });
    }
    // Keep invoice transition, credit grant, and audit record in one SQLite transaction.
    // A failure at any point rolls back the payment transition as well as the ledger grant.
    let idempotent = false;
    state.sqlite.transaction(() => {
      // Re-read after acquiring the write lock: the earlier lookup is not authoritative
      // when two provider callbacks arrive concurrently.
      const current = state.db.select().from(invoices).where(eq(invoices.id, inv.id)).get();
      if (!current) throw new Error("invoice_not_found");
      if (current.status === "paid") { idempotent = true; return; }
      if (current.status !== "pending") throw new Error("invoice_not_payable");
      const currentMeta = current.metaJson ? JSON.parse(current.metaJson) : {};
      const currentCredits = Number(currentMeta.credits ?? currentMeta.expectedCredits ?? 0);
      if (!Number.isSafeInteger(currentCredits) || currentCredits <= 0 || current.kind !== "credits") {
        throw new Error("invalid_invoice_credit_metadata");
      }
      if (Number(current.amountCents) !== expectedAmountCents) throw new Error("invoice_amount_changed");
      const updated = state.db.update(invoices)
        .set({ status: "paid", paidAt: new Date(), metaJson: JSON.stringify({ ...currentMeta, webhookStatus: status, txId: body.tx_id ?? null }) })
        .where(and(eq(invoices.id, current.id), eq(invoices.status, "pending"))).run();
      const changes = Number((updated as any)?.changes ?? 0);
      if (changes !== 1) throw new Error("invoice_payment_state_conflict");
      ledger().addLedger({
        userId: current.userId, type: "grant_purchase", source: "purchase",
        amount: currentCredits, refType: "invoice", refId: current.id,
        idempotencyKey: `qvapay:${providerInvoiceId}`,
      } as any);
      state.db.insert(auditLog).values({
        id: randomUUID(), action: "webhook.qvapay.paid", targetType: "invoice",
        targetId: current.id, metaJson: JSON.stringify({ providerInvoiceId, credits: currentCredits }), createdAt: new Date(),
      }).run();
    }).immediate();
    if (idempotent) return c.json({ ok: true, idempotent: true });
  } else if (status === "cancelled") {
    state.db.update(invoices).set({ status: "canceled" }).where(and(eq(invoices.id, inv.id), eq(invoices.status, "pending"))).run();
    state.db.insert(auditLog).values({ id: randomUUID(), action: "webhook.qvapay.status", targetType: "invoice", targetId: inv.id, metaJson: JSON.stringify({ status, providerInvoiceId }), createdAt: new Date() }).run();
  }
  return c.json({ ok: true });
});
