import { Hono } from "hono";
import { z } from "zod/v3";
import { and, desc, eq, isNull } from "drizzle-orm";
import { createHmac, randomUUID } from "node:crypto";
import { auditLog, creditLedger, gpuJobs, invoices, plans, sessions, subscriptions, users, addLedger } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAdmin, requireAuth, requirePermission, type Authed } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";
import { gpuOrchestrator } from "../lib/gpu.ts";
import { recoverInferenceJobsPg } from "../lib/inference-jobs-pg.ts";
import { recoverInferenceJobs } from "../lib/inference-jobs.ts";
import { recoverStaleInferenceJobsPg, recoverStaleInferenceJobsSqlite } from "@axyron/gpu-bridge";
import { QvaPayClient, qvapayAuthFromEnv } from "@axyron/payments";
import { webhooks } from "./webhooks.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import { annualCreditGrantBlocked } from "../lib/billing-policy.ts";
import { fetchGpuAiUsage } from "../lib/gpuai-billing.ts";

export const admin = new Hono<Authed>();
admin.use("*", requireAuth, requireAdmin, auditAdminAccess);

/**
 * Recover the provider UUID for an invoice whose local order was persisted
 * before the provider response could be stored. Conditional writes and the
 * unique provider-invoice index make this safe under concurrent reconciliation.
 */
export async function attachQvaPayProviderInvoice(invoiceId: string, providerInvoiceId: string) {
  if (!invoiceId || !providerInvoiceId) return "conflict" as const;
  try {
    if (isPg()) {
      const result = await pg().query(
        `UPDATE invoices SET provider_invoice_id=$1
         WHERE id=$2 AND provider='qvapay' AND status='pending' AND provider_invoice_id IS NULL
         RETURNING id`,
        [providerInvoiceId, invoiceId],
      );
      if (result.rowCount === 1) return "attached" as const;
      const current = (await pg().query(
        `SELECT provider_invoice_id,status,provider FROM invoices WHERE id=$1 LIMIT 1`,
        [invoiceId],
      )).rows[0];
      return current?.provider === "qvapay" && current.status === "pending" &&
        current.provider_invoice_id === providerInvoiceId ? "already_attached" as const : "conflict" as const;
    }

    let changed = false;
    state.sqlite.transaction(() => {
      const result = state.db.update(invoices)
        .set({ providerInvoiceId })
        .where(and(
          eq(invoices.id, invoiceId),
          eq(invoices.provider, "qvapay"),
          eq(invoices.status, "pending"),
          isNull(invoices.providerInvoiceId),
        )).run();
      changed = Number((result as any)?.changes ?? 0) === 1;
    }).immediate();
    if (changed) return "attached" as const;
    const current = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
    return current?.provider === "qvapay" && current.status === "pending" &&
      current.providerInvoiceId === providerInvoiceId ? "already_attached" as const : "conflict" as const;
  } catch (error: any) {
    // Only a uniqueness conflict is an expected reconciliation outcome.
    // Database/network failures must propagate so operators can distinguish them.
    const code = String(error?.code ?? error?.cause?.code ?? "");
    const message = String(error?.message ?? error?.cause?.message ?? "").toLowerCase();
    if (code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE" ||
        (code === "SQLITE_CONSTRAINT" && message.includes("unique"))) {
      return "conflict" as const;
    }
    throw error;
  }
}

const ADMIN_SUMMARY_TABLES = new Set(["plans","subscriptions","invoices","gpu_jobs","audit_log"]);
async function list(table: string, order = "created_at DESC", limit = 100) {
  if (!ADMIN_SUMMARY_TABLES.has(table)) throw new Error("invalid_admin_summary_table");
  const safeOrder = ["created_at DESC", "created_at ASC"].includes(order) ? order : "created_at DESC";
  const safeLimit = Number.isSafeInteger(limit) && limit > 0 && limit <= 200 ? limit : 100;
  return (await pg().query(`SELECT * FROM ${table} ORDER BY ${safeOrder} LIMIT $1`, [safeLimit])).rows;
}



// Read-only provider metering. This is the source of truth for GPU.ai instance
// Deployment guard: keep this route and its validated usage parser in the API build graph.
// spend; estimated worker credits must never be substituted for provider cost.
admin.get("/provider-usage/gpuai", requirePermission("billing:manage"), async (c) => {
  const apiKey = process.env.GPUAI_API_KEY?.trim();
  if (!apiKey) return c.json({ ok: false, error: "gpuai_api_key_not_configured" }, 503);
  const rawDays = c.req.query("days") ?? "30";
  if (!/^(?:[1-9]|[1-8][0-9]|90)$/.test(rawDays)) {
    return c.json({ ok: false, error: "invalid_days_range" }, 400);
  }
  try {
    const usage = await fetchGpuAiUsage(apiKey, Number(rawDays));
    return c.json({ ok: true, provider: "gpu.ai", source: "GET /v1/usage", ...usage });
  } catch (error) {
    const code = error instanceof Error ? error.message : "provider_usage_unavailable";
    const allowed = new Set(["gpuai_usage_http_401", "gpuai_usage_http_403", "gpuai_usage_http_429", "gpuai_usage_http_5xx", "gpuai_usage_schema_invalid", "gpuai_usage_timeout", "gpuai_usage_unavailable"]);
    return c.json({ ok: false, error: allowed.has(code) ? code : "gpuai_usage_unavailable" }, 502);
  }
});

admin.get("/credits/ledger", requirePermission("credits:adjust"), async (c) => {
  const limitRaw = c.req.query("limit") ?? "100";
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  if (isPg()) {
    const rows = await pg().query(
      `SELECT l.id,l.created_at,l.user_id,u.email,l.type,l.source,l.amount,l.ref_type,l.ref_id,l.meta_json
       FROM credit_ledger l JOIN users u ON u.id=l.user_id
       ORDER BY l.created_at DESC,l.id DESC LIMIT $1`,
      [limit],
    );
    return c.json({ ok: true, entries: rows.rows });
  }
  const rows = state.sqlite.prepare(
    `SELECT l.id,l.created_at AS createdAt,l.user_id AS userId,u.email,l.type,l.source,l.amount,
      l.ref_type AS refType,l.ref_id AS refId,l.meta_json AS metaJson
     FROM credit_ledger l JOIN users u ON u.id=l.user_id
     ORDER BY l.created_at DESC,l.id DESC LIMIT ?`,
  ).all(limit);
  return c.json({ ok: true, entries: rows });
});

admin.get("/crypto-receipts", requirePermission("billing:manage"), async (c) => {
  const limitRaw = c.req.query("limit") ?? "50";
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    return c.json({ ok: false, error: "invalid_limit" }, 400);
  }
  if (isPg()) {
    const result = await pg().query(
      `SELECT r.id,r.invoice_id AS "invoiceId",r.user_id AS "userId",u.email,
        i.status AS "invoiceStatus",i.kind AS "invoiceKind",r.network,r.asset,r.tx_hash AS "txHash",
        r.amount_usd_cents AS "amountCents",r.status,r.confirmations,r.block_number AS "blockNumber",
        r.verified_at AS "verifiedAt",r.created_at AS "createdAt",r.updated_at AS "updatedAt"
       FROM crypto_payment_receipts r
       JOIN users u ON u.id=r.user_id
       JOIN invoices i ON i.id=r.invoice_id
       ORDER BY r.created_at DESC,r.id DESC LIMIT $1`,
      [limit],
    );
    return c.json({ ok: true, receipts: result.rows });
  }
  const rows = state.sqlite.prepare(
    `SELECT r.id,r.invoice_id AS invoiceId,r.user_id AS userId,u.email,
      i.status AS invoiceStatus,i.kind AS invoiceKind,r.network,r.asset,r.tx_hash AS txHash,
      r.amount_usd_cents AS amountCents,r.status,r.confirmations,r.block_number AS blockNumber,
      r.verified_at AS verifiedAt,r.created_at AS createdAt,r.updated_at AS updatedAt
     FROM crypto_payment_receipts r
     JOIN users u ON u.id=r.user_id
     JOIN invoices i ON i.id=r.invoice_id
     ORDER BY r.created_at DESC,r.id DESC LIMIT ?`,
  ).all(limit);
  return c.json({ ok: true, receipts: rows });
});

admin.get("/crypto-reconciliation", requirePermission("billing:manage"), async (c) => {
  const limitRaw = c.req.query("limit") ?? "100";
  const limit = Number(limitRaw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  if (!isPg()) return c.json({ ok: false, error: "crypto_reconciliation_requires_postgres" }, 503);

  // Read-only comparison; this route never changes invoice or ledger state.
  const rows = (await pg().query(
    `SELECT
      i.id AS "invoiceId", i.user_id AS "userId", u.email,
      i.kind AS "invoiceKind", i.status AS "invoiceStatus",
      i.amount_cents AS "invoiceAmountCents", i.currency,
      i.created_at AS "invoiceCreatedAt", i.paid_at AS "paidAt",
      i.meta_json->>'subscriptionId' AS "subscriptionId",
      CASE WHEN COALESCE(i.meta_json->>'credits', '') ~ '^[0-9]+$'
        THEN (i.meta_json->>'credits')::bigint ELSE NULL END AS credits,
      r.id AS "receiptId", r.status AS "receiptStatus", r.network, r.asset,
      r.tx_hash AS "txHash", r.amount_usd_cents AS "receiptAmountCents",
      r.confirmations, r.block_number AS "blockNumber", r.verified_at AS "verifiedAt",
      CASE
        WHEN r.id IS NULL THEN 'missing_receipt'
        WHEN i.amount_cents <> r.amount_usd_cents THEN 'amount_mismatch'
        WHEN i.status = 'paid' AND r.status <> 'confirmed' THEN 'invoice_receipt_status_mismatch'
        WHEN i.status <> 'paid' AND r.status = 'confirmed' THEN 'receipt_confirmed_invoice_unpaid'
        ELSE 'consistent'
      END AS "reconciliationStatus"
    FROM invoices i
    JOIN users u ON u.id = i.user_id
    LEFT JOIN crypto_payment_receipts r ON r.invoice_id = i.id
    WHERE i.provider = 'trust_wallet'
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT $1`,
    [limit],
  )).rows;
  const summary = rows.reduce((acc: Record<string, number>, row: any) => {
    const key = String(row.reconciliationStatus);
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  return c.json({ ok: true, readOnly: true, count: rows.length, summary, reconciliations: rows });
});

admin.get("/summary", async (c) => {
  const rawDays = c.req.query("days") ?? "30";
  if (!["7", "30", "90"].includes(rawDays)) return c.json({ ok: false, error: "invalid_days_range" }, 400);
  const days = Number(rawDays);
  if (isPg()) {
    const stats = (await pg().query(
      `SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM users WHERE status='active') AS active,
        (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "newUsers",
        (SELECT COALESCE(SUM(amount_cents),0)::bigint FROM invoices WHERE status='paid' AND paid_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "revenueCents",
        (SELECT COUNT(*)::int FROM gpu_jobs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS inferences,
        (SELECT COALESCE(SUM(consumed_credits),0)::bigint FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day')) AS credits,
        (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)::bigint
          FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS "mrrCents"`,
      [days],
    )).rows[0];
    return c.json({
      ok: true, stats,
      users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
      plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= ?1) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= ?1) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= ?1) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get(cutoff);
  return c.json({
    ok: true, stats,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});



admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "invoice_not_pending", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let response: any;
  try {
    response = await client.getTransactionV2(String(providerInvoiceId));
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!response.ok) return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", providerStatus: response.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  // Official merchant detail response nests the transaction under "transaction".
  const transaction = response.data?.transaction;
  if (!transaction || String(transaction.uuid) !== String(providerInvoiceId) ||
      String(transaction.remote_id) !== String(invoice.id) ||
      !["pending", "paid", "cancelled"].includes(String(transaction.status))) {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), new Date()],
      );
    } else {
      state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), createdAt: new Date(),
      }).run();
    }
    return c.json({ ok: false, error: "qvapay_invoice_identity_or_state_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const amount = Number(transaction.amount);
  const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
    return c.json({ ok: false, error: "qvapay_amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // Re-enter the same signed webhook processor after server-side provider verification;
  // this preserves one atomic invoice/ledger/subscription code path.
  const payload = JSON.stringify({
    transaction_uuid: String(transaction.uuid),
    remote_id: String(transaction.remote_id),
    status: String(transaction.status),
    amount: String(transaction.amount),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
  const applied = await webhooks.request("/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
    body: payload,
  });
  const appliedBody = await applied.json().catch(() => ({}));
  if (!applied.ok || !appliedBody.ok) return c.json({ ok: false, error: "reconciliation_apply_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.invoice_reconciled','invoice',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.invoice_reconciled",
      targetType: "invoice", targetId: invoice.id,
      metaJson: JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, invoiceId: invoice.id, providerStatus: transaction.status, result: appliedBody });
});



admin.post("/qvapay/reconcile-page", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ page: z.number().int().min(1).max(100000).default(1), take: z.number().int().min(1).max(100).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let providerPage: any;
  try {
    providerPage = await client.request<{ transactions?: any[] }>("POST", "/v2/transactions", parsed.data);
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_page_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!providerPage.ok) return c.json({ ok: false, error: "qvapay_transaction_page_failed", providerStatus: providerPage.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  const rows = Array.isArray(providerPage.data?.transactions) ? providerPage.data.transactions : [];
  let matched = 0, applied = 0, mismatched = 0, ignored = 0;
  const details: Array<{ remoteId: string; status: string; result: string }> = [];
  for (const transaction of rows) {
    const remoteId = typeof transaction.remote_id === "string" ? transaction.remote_id : "";
    const providerId = typeof transaction.uuid === "string" ? transaction.uuid : "";
    if (!remoteId || !providerId) { ignored++; continue; }
    let invoice: any;
    if (isPg()) invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' LIMIT 1`, [remoteId])).rows[0];
    else invoice = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!invoice || invoice.provider !== "qvapay") { ignored++; continue; }
    matched++;
    let savedProviderId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
    const amount = Number(transaction.amount);
    const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
    if ((savedProviderId && String(savedProviderId) !== providerId) ||
        !["pending", "paid", "cancelled"].includes(String(transaction.status)) ||
        !Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
      mismatched++;
      if (isPg()) await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), new Date()],
      );
      else state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), createdAt: new Date(),
      }).run();
      details.push({ remoteId, status: String(transaction.status), result: "mismatch" });
      continue;
    }
    if (!savedProviderId) {
      const association = await attachQvaPayProviderInvoice(remoteId, providerId);
      if (association === "conflict") {
        mismatched++;
        details.push({ remoteId, status: String(transaction.status), result: "provider_reference_conflict" });
        continue;
      }
      savedProviderId = providerId;
      if (association === "attached") {
        if (isPg()) await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.provider_reference_recovered','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, remoteId, JSON.stringify({ providerId, source: "provider_reconciliation" }), new Date()],
        );
        else state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.provider_reference_recovered",
          targetType: "invoice", targetId: remoteId,
          metaJson: JSON.stringify({ providerId, source: "provider_reconciliation" }), createdAt: new Date(),
        }).run();
      }
    }
    if (invoice.status !== "pending" || transaction.status === "pending") { ignored++; details.push({ remoteId, status: String(transaction.status), result: "no_state_change" }); continue; }
    const payload = JSON.stringify({ transaction_uuid: providerId, remote_id: remoteId, status: String(transaction.status), amount: String(transaction.amount) });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
    const appliedResponse = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await appliedResponse.json().catch(() => ({}));
    if (appliedResponse.ok && result.ok) {
      applied++;
      details.push({ remoteId, status: String(transaction.status), result: result.idempotent ? "idempotent" : "applied" });
    } else {
      mismatched++;
      details.push({ remoteId, status: String(transaction.status), result: "apply_failed" });
    }
  }
  if (isPg()) await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_page','provider_page',$3,$4::jsonb,$5)`,
    [randomUUID(), c.get("user").id, String(parsed.data.page), JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), new Date()],
  );
  else state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_page",
    targetType: "provider_page", targetId: String(parsed.data.page),
    metaJson: JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), createdAt: new Date(),
  }).run();
  return c.json({ ok: true, page: parsed.data.page, received: rows.length, matched, applied, mismatched, ignored, nextPage: rows.length === parsed.data.take ? parsed.data.page + 1 : null, details });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const workerRecovery = isPg()
    ? await recoverStaleInferenceJobsPg(pg(), { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit })
    : recoverStaleInferenceJobsSqlite(state.db, { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit });
  const summary = isPg()
    ? await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data)
    : await recoverInferenceJobs({ db: state.db, orchestrator: gpuOrchestrator }, parsed.data);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
      [randomUUID(), c.get("user").id, JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "inference.recovery_run",
      targetType: "system", targetId: null, metaJson: JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, workerRecovery, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(1).max(10000000), currency: z.enum(["USD"]).default("USD"), interval: z.enum(["month", "year"]).default("month"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(false) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.active && annualCreditGrantBlocked(parsed.data.interval, parsed.data.includedCredits)) {
    return c.json({ ok: false, error: "annual_credit_allocation_not_implemented", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval, includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.included_credits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.includedCredits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    state.sqlite.transaction(() => {
      state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
      if (parsed.data.status === "active" && plan.includedCredits > 0) {
        // Synchronous ledger write is nested in this SQLite transaction; subscription,
        // included credits, and audit record either all commit or all roll back.
        addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.get("/users/lookup", requirePermission("credits:adjust"), async (c) => {
  const query = (c.req.query("q") || "").trim();
  if (query.length < 3 || query.length > 254) {
    return c.json({ ok: false, error: "invalid_lookup_query" }, 400);
  }
  const user = isPg()
    ? (await pg().query(
        "SELECT id,email FROM users WHERE id=$1 OR lower(email)=lower($1) LIMIT 1",
        [query],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id,email FROM users WHERE id=? OR lower(email)=lower(?) LIMIT 1",
      ).get(query, query);
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  return c.json({ ok: true, user });
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    userId: z.string().uuid(), amount: z.number().int().min(-1000000).max(1000000).refine((value) => value !== 0),
    reason: z.string().min(3).max(500),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const suppliedKey = c.req.header("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "idempotency_key_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const actorId = c.get("user").id;
  const now = new Date();
  const adjustmentId = randomUUID();
  const idempotencyKey = `admin-adjust:${actorId}:${suppliedKey}`;
  const metadata = { reason: parsed.data.reason, actor: actorId, direction: parsed.data.amount < 0 ? "debit" : "credit" };
  let deduped = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [idempotencyKey]);
        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = typeof existing.meta_json === "string" ? JSON.parse(existing.meta_json) : existing.meta_json ?? {};
          if (String(existing.user_id) !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== parsed.data.amount
            || existing.ref_type !== "admin_adjustment" || String(existing.ref_id) !== String(existing.id) || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason || oldMeta.direction !== metadata.direction) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        const target = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (target.rowCount !== 1) throw new Error("user_not_found");
        await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'admin_adjustment',$4,$5,$6::jsonb,$7)`,
          [adjustmentId, parsed.data.userId, parsed.data.amount, adjustmentId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify(parsed.data), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || existing.refId !== existing.id || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        addLedger(state.db, {
          userId: parsed.data.userId, type: "adjust_admin", source: "admin",
          amount: parsed.data.amount, refType: "admin_adjustment", refId: adjustmentId,
          idempotencyKey, meta: metadata,
        });
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actorId, action: "credits.adjusted",
          targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    if (String((error as Error)?.message ?? "") === "idempotency_key_payload_mismatch") {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (String((error as Error)?.message ?? "") === "user_not_found") {
      return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    throw error;
  }
  return c.json({ ok: true, idempotent: deduped });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]), reason: z.string().trim().min(3).max(500).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const actor = c.get("user");
  if (id === actor.id && parsed.data.status !== "active") {
    return c.json({ ok: false, error: "cannot_self_demote", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
  }
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const target = (await cx.query(`SELECT id, role FROM users WHERE id=$1 LIMIT 1 FOR UPDATE`, [id])).rows[0];
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const admins = await cx.query(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'`);
          if (Number(admins.rows[0]?.n ?? 0) <= 1) throw new Error("cannot_disable_last_admin");
        }
        await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
        if (parsed.data.status !== "active") {
          await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, id]);
        }
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), actor.id, id, JSON.stringify(parsed.data), now]);
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const activeAdmins = state.db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.status, "active"))).all();
          if (activeAdmins.length <= 1) throw new Error("cannot_disable_last_admin");
        }
        state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
        if (parsed.data.status !== "active") {
          state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt))).run();
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor.id, action: "user.status_changed",
          targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
    return c.json({ ok: true });
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "user_not_found") return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (reason === "cannot_disable_last_admin") return c.json({ ok: false, error: "cannot_disable_last_admin", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    throw error;
  }
});

// Read-only administrator directory. Privilege changes are intentionally not
// exposed until the platform has a separate super-admin authorization model.
admin.get("/roles", requirePermission("admin:read"), async (c) => {
  const rows = isPg()
    ? (await pg().query("SELECT id,email,role,status,created_at AS \"createdAt\" FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200")).rows
    : state.sqlite.prepare("SELECT id,email,role,status,created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200").all();
  return c.json({ ok: true, administrators: rows });
});

// Recent failed sign-in attempts for security review; this endpoint is read-only.
admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});


admin.get("/summary", async (c) => {
  const rawDays = c.req.query("days") ?? "30";
  if (!["7", "30", "90"].includes(rawDays)) return c.json({ ok: false, error: "invalid_days_range" }, 400);
  const days = Number(rawDays);
  if (isPg()) {
    const stats = (await pg().query(
      `SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM users WHERE status='active') AS active,
        (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "newUsers",
        (SELECT COALESCE(SUM(amount_cents),0)::bigint FROM invoices WHERE status='paid' AND paid_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "revenueCents",
        (SELECT COUNT(*)::int FROM gpu_jobs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS inferences,
        (SELECT COALESCE(SUM(consumed_credits),0)::bigint FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day')) AS credits,
        (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)::bigint
          FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS "mrrCents"`,
      [days],
    )).rows[0];
    return c.json({
      ok: true, stats,
      users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
      plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= ?1) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= ?1) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= ?1) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get(cutoff);
  return c.json({
    ok: true, stats,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});



admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "invoice_not_pending", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let response: any;
  try {
    response = await client.getTransactionV2(String(providerInvoiceId));
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!response.ok) return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", providerStatus: response.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  // Official merchant detail response nests the transaction under "transaction".
  const transaction = response.data?.transaction;
  if (!transaction || String(transaction.uuid) !== String(providerInvoiceId) ||
      String(transaction.remote_id) !== String(invoice.id) ||
      !["pending", "paid", "cancelled"].includes(String(transaction.status))) {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), new Date()],
      );
    } else {
      state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), createdAt: new Date(),
      }).run();
    }
    return c.json({ ok: false, error: "qvapay_invoice_identity_or_state_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const amount = Number(transaction.amount);
  const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
    return c.json({ ok: false, error: "qvapay_amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // Re-enter the same signed webhook processor after server-side provider verification;
  // this preserves one atomic invoice/ledger/subscription code path.
  const payload = JSON.stringify({
    transaction_uuid: String(transaction.uuid),
    remote_id: String(transaction.remote_id),
    status: String(transaction.status),
    amount: String(transaction.amount),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
  const applied = await webhooks.request("/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
    body: payload,
  });
  const appliedBody = await applied.json().catch(() => ({}));
  if (!applied.ok || !appliedBody.ok) return c.json({ ok: false, error: "reconciliation_apply_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.invoice_reconciled','invoice',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.invoice_reconciled",
      targetType: "invoice", targetId: invoice.id,
      metaJson: JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, invoiceId: invoice.id, providerStatus: transaction.status, result: appliedBody });
});



admin.post("/qvapay/reconcile-page", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ page: z.number().int().min(1).max(100000).default(1), take: z.number().int().min(1).max(100).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let providerPage: any;
  try {
    providerPage = await client.request<{ transactions?: any[] }>("POST", "/v2/transactions", parsed.data);
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_page_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!providerPage.ok) return c.json({ ok: false, error: "qvapay_transaction_page_failed", providerStatus: providerPage.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  const rows = Array.isArray(providerPage.data?.transactions) ? providerPage.data.transactions : [];
  let matched = 0, applied = 0, mismatched = 0, ignored = 0;
  const details: Array<{ remoteId: string; status: string; result: string }> = [];
  for (const transaction of rows) {
    const remoteId = typeof transaction.remote_id === "string" ? transaction.remote_id : "";
    const providerId = typeof transaction.uuid === "string" ? transaction.uuid : "";
    if (!remoteId || !providerId) { ignored++; continue; }
    let invoice: any;
    if (isPg()) invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' LIMIT 1`, [remoteId])).rows[0];
    else invoice = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!invoice || invoice.provider !== "qvapay") { ignored++; continue; }
    matched++;
    let savedProviderId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
    const amount = Number(transaction.amount);
    const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
    if ((savedProviderId && String(savedProviderId) !== providerId) ||
        !["pending", "paid", "cancelled"].includes(String(transaction.status)) ||
        !Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
      mismatched++;
      if (isPg()) await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), new Date()],
      );
      else state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), createdAt: new Date(),
      }).run();
      details.push({ remoteId, status: String(transaction.status), result: "mismatch" });
      continue;
    }
    if (!savedProviderId) {
      const association = await attachQvaPayProviderInvoice(remoteId, providerId);
      if (association === "conflict") {
        mismatched++;
        details.push({ remoteId, status: String(transaction.status), result: "provider_reference_conflict" });
        continue;
      }
      savedProviderId = providerId;
      if (association === "attached") {
        if (isPg()) await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.provider_reference_recovered','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, remoteId, JSON.stringify({ providerId, source: "provider_reconciliation" }), new Date()],
        );
        else state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.provider_reference_recovered",
          targetType: "invoice", targetId: remoteId,
          metaJson: JSON.stringify({ providerId, source: "provider_reconciliation" }), createdAt: new Date(),
        }).run();
      }
    }
    if (invoice.status !== "pending" || transaction.status === "pending") { ignored++; details.push({ remoteId, status: String(transaction.status), result: "no_state_change" }); continue; }
    const payload = JSON.stringify({ transaction_uuid: providerId, remote_id: remoteId, status: String(transaction.status), amount: String(transaction.amount) });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
    const appliedResponse = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await appliedResponse.json().catch(() => ({}));
    if (appliedResponse.ok && result.ok) {
      applied++;
      details.push({ remoteId, status: String(transaction.status), result: result.idempotent ? "idempotent" : "applied" });
    } else {
      mismatched++;
      details.push({ remoteId, status: String(transaction.status), result: "apply_failed" });
    }
  }
  if (isPg()) await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_page','provider_page',$3,$4::jsonb,$5)`,
    [randomUUID(), c.get("user").id, String(parsed.data.page), JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), new Date()],
  );
  else state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_page",
    targetType: "provider_page", targetId: String(parsed.data.page),
    metaJson: JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), createdAt: new Date(),
  }).run();
  return c.json({ ok: true, page: parsed.data.page, received: rows.length, matched, applied, mismatched, ignored, nextPage: rows.length === parsed.data.take ? parsed.data.page + 1 : null, details });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const workerRecovery = isPg()
    ? await recoverStaleInferenceJobsPg(pg(), { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit })
    : recoverStaleInferenceJobsSqlite(state.db, { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit });
  const summary = isPg()
    ? await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data)
    : await recoverInferenceJobs({ db: state.db, orchestrator: gpuOrchestrator }, parsed.data);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
      [randomUUID(), c.get("user").id, JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "inference.recovery_run",
      targetType: "system", targetId: null, metaJson: JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, workerRecovery, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(1).max(10000000), currency: z.enum(["USD"]).default("USD"), interval: z.enum(["month", "year"]).default("month"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(false) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.active && annualCreditGrantBlocked(parsed.data.interval, parsed.data.includedCredits)) {
    return c.json({ ok: false, error: "annual_credit_allocation_not_implemented", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval, includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.included_credits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.includedCredits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    state.sqlite.transaction(() => {
      state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
      if (parsed.data.status === "active" && plan.includedCredits > 0) {
        // Synchronous ledger write is nested in this SQLite transaction; subscription,
        // included credits, and audit record either all commit or all roll back.
        addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.get("/users/lookup", requirePermission("credits:adjust"), async (c) => {
  const query = (c.req.query("q") || "").trim();
  if (query.length < 3 || query.length > 254) {
    return c.json({ ok: false, error: "invalid_lookup_query" }, 400);
  }
  const user = isPg()
    ? (await pg().query(
        "SELECT id,email FROM users WHERE id=$1 OR lower(email)=lower($1) LIMIT 1",
        [query],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id,email FROM users WHERE id=? OR lower(email)=lower(?) LIMIT 1",
      ).get(query, query);
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  return c.json({ ok: true, user });
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    userId: z.string().uuid(), amount: z.number().int().min(-1000000).max(1000000).refine((value) => value !== 0),
    reason: z.string().min(3).max(500),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const suppliedKey = c.req.header("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "idempotency_key_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const actorId = c.get("user").id;
  const now = new Date();
  const adjustmentId = randomUUID();
  const idempotencyKey = `admin-adjust:${actorId}:${suppliedKey}`;
  const metadata = { reason: parsed.data.reason, actor: actorId, direction: parsed.data.amount < 0 ? "debit" : "credit" };
  let deduped = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [idempotencyKey]);
        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = typeof existing.meta_json === "string" ? JSON.parse(existing.meta_json) : existing.meta_json ?? {};
          if (String(existing.user_id) !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== parsed.data.amount
            || existing.ref_type !== "admin_adjustment" || String(existing.ref_id) !== String(existing.id) || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason || oldMeta.direction !== metadata.direction) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        const target = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (target.rowCount !== 1) throw new Error("user_not_found");
        await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'admin_adjustment',$4,$5,$6::jsonb,$7)`,
          [adjustmentId, parsed.data.userId, parsed.data.amount, adjustmentId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify(parsed.data), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || existing.refId !== existing.id || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        addLedger(state.db, {
          userId: parsed.data.userId, type: "adjust_admin", source: "admin",
          amount: parsed.data.amount, refType: "admin_adjustment", refId: adjustmentId,
          idempotencyKey, meta: metadata,
        });
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actorId, action: "credits.adjusted",
          targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    if (String((error as Error)?.message ?? "") === "idempotency_key_payload_mismatch") {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (String((error as Error)?.message ?? "") === "user_not_found") {
      return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    throw error;
  }
  return c.json({ ok: true, idempotent: deduped });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]), reason: z.string().trim().min(3).max(500).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const actor = c.get("user");
  if (id === actor.id && parsed.data.status !== "active") {
    return c.json({ ok: false, error: "cannot_self_demote", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
  }
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const target = (await cx.query(`SELECT id, role FROM users WHERE id=$1 LIMIT 1 FOR UPDATE`, [id])).rows[0];
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const admins = await cx.query(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'`);
          if (Number(admins.rows[0]?.n ?? 0) <= 1) throw new Error("cannot_disable_last_admin");
        }
        await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
        if (parsed.data.status !== "active") {
          await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, id]);
        }
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), actor.id, id, JSON.stringify(parsed.data), now]);
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const activeAdmins = state.db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.status, "active"))).all();
          if (activeAdmins.length <= 1) throw new Error("cannot_disable_last_admin");
        }
        state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
        if (parsed.data.status !== "active") {
          state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt))).run();
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor.id, action: "user.status_changed",
          targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
    return c.json({ ok: true });
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "user_not_found") return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (reason === "cannot_disable_last_admin") return c.json({ ok: false, error: "cannot_disable_last_admin", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    throw error;
  }
});

// Read-only administrator directory. Privilege changes are intentionally not
// exposed until the platform has a separate super-admin authorization model.
admin.get("/roles", requirePermission("admin:read"), async (c) => {
  const rows = isPg()
    ? (await pg().query("SELECT id,email,role,status,created_at AS \"createdAt\" FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200")).rows
    : state.sqlite.prepare("SELECT id,email,role,status,created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200").all();
  return c.json({ ok: true, administrators: rows });
});

// Recent failed sign-in attempts for security review; this endpoint is read-only.
admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});


        THEN (i.meta_json->>'credits')::bigint
        ELSE NULL
      END AS "expectedCredits",
      r.id AS "receiptId",
      r.status AS "receiptStatus",
      r.network,
      r.asset,
      r.tx_hash AS "txHash",
      r.amount_usd_cents AS "receiptAmountCents",
      r.confirmations,
      r.block_number AS "blockNumber",
      r.verified_at AS "verifiedAt",
      s.status AS "subscriptionStatus",
      s.current_period_end AS "subscriptionPeriodEnd",
      COALESCE(g.grant_count, 0)::int AS "subscriptionGrantCount",
      COALESCE(g.granted_credits, 0)::bigint AS "grantedCredits",
      CASE
        WHEN i.status = 'pending' AND r.id IS NULL THEN 'awaiting_receipt'
        WHEN i.status = 'pending' AND r.status = 'pending' THEN 'awaiting_confirmations'
        WHEN i.status = 'paid' AND r.id IS NULL THEN 'paid_invoice_missing_receipt'
        WHEN r.id IS NOT NULL AND i.currency <> 'USD' THEN 'unsupported_invoice_currency'
        WHEN r.id IS NOT NULL AND i.amount_cents <> r.amount_usd_cents THEN 'amount_mismatch'
        WHEN r.status = 'confirmed' AND i.status <> 'paid' THEN 'receipt_confirmed_invoice_unpaid'
        WHEN i.status = 'paid' AND r.status <> 'confirmed' THEN 'paid_invoice_receipt_not_confirmed'
        WHEN i.status = 'paid' AND (s.id IS NULL OR s.user_id <> i.user_id) THEN 'paid_subscription_missing'
        WHEN i.status = 'paid' AND (
          CASE WHEN COALESCE(i.meta_json->>'credits', '') ~ '^[0-9]+

  const summary = rows.reduce((acc: Record<string, number>, row: any) => {
    const key = String(row.reconciliationStatus);
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  return c.json({ ok: true, readOnly: true, count: rows.length, summary, reconciliations: rows });
});

admin.get("/summary", async (c) => {
  const rawDays = c.req.query("days") ?? "30";
  if (!["7", "30", "90"].includes(rawDays)) return c.json({ ok: false, error: "invalid_days_range" }, 400);
  const days = Number(rawDays);
  if (isPg()) {
    const stats = (await pg().query(
      `SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM users WHERE status='active') AS active,
        (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "newUsers",
        (SELECT COALESCE(SUM(amount_cents),0)::bigint FROM invoices WHERE status='paid' AND paid_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "revenueCents",
        (SELECT COUNT(*)::int FROM gpu_jobs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS inferences,
        (SELECT COALESCE(SUM(consumed_credits),0)::bigint FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day')) AS credits,
        (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)::bigint
          FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS "mrrCents"`,
      [days],
    )).rows[0];
    return c.json({
      ok: true, stats,
      users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
      plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= ?1) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= ?1) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= ?1) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get(cutoff);
  return c.json({
    ok: true, stats,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});



admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "invoice_not_pending", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let response: any;
  try {
    response = await client.getTransactionV2(String(providerInvoiceId));
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!response.ok) return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", providerStatus: response.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  // Official merchant detail response nests the transaction under "transaction".
  const transaction = response.data?.transaction;
  if (!transaction || String(transaction.uuid) !== String(providerInvoiceId) ||
      String(transaction.remote_id) !== String(invoice.id) ||
      !["pending", "paid", "cancelled"].includes(String(transaction.status))) {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), new Date()],
      );
    } else {
      state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), createdAt: new Date(),
      }).run();
    }
    return c.json({ ok: false, error: "qvapay_invoice_identity_or_state_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const amount = Number(transaction.amount);
  const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
    return c.json({ ok: false, error: "qvapay_amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // Re-enter the same signed webhook processor after server-side provider verification;
  // this preserves one atomic invoice/ledger/subscription code path.
  const payload = JSON.stringify({
    transaction_uuid: String(transaction.uuid),
    remote_id: String(transaction.remote_id),
    status: String(transaction.status),
    amount: String(transaction.amount),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
  const applied = await webhooks.request("/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
    body: payload,
  });
  const appliedBody = await applied.json().catch(() => ({}));
  if (!applied.ok || !appliedBody.ok) return c.json({ ok: false, error: "reconciliation_apply_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.invoice_reconciled','invoice',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.invoice_reconciled",
      targetType: "invoice", targetId: invoice.id,
      metaJson: JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, invoiceId: invoice.id, providerStatus: transaction.status, result: appliedBody });
});



admin.post("/qvapay/reconcile-page", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ page: z.number().int().min(1).max(100000).default(1), take: z.number().int().min(1).max(100).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let providerPage: any;
  try {
    providerPage = await client.request<{ transactions?: any[] }>("POST", "/v2/transactions", parsed.data);
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_page_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!providerPage.ok) return c.json({ ok: false, error: "qvapay_transaction_page_failed", providerStatus: providerPage.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  const rows = Array.isArray(providerPage.data?.transactions) ? providerPage.data.transactions : [];
  let matched = 0, applied = 0, mismatched = 0, ignored = 0;
  const details: Array<{ remoteId: string; status: string; result: string }> = [];
  for (const transaction of rows) {
    const remoteId = typeof transaction.remote_id === "string" ? transaction.remote_id : "";
    const providerId = typeof transaction.uuid === "string" ? transaction.uuid : "";
    if (!remoteId || !providerId) { ignored++; continue; }
    let invoice: any;
    if (isPg()) invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' LIMIT 1`, [remoteId])).rows[0];
    else invoice = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!invoice || invoice.provider !== "qvapay") { ignored++; continue; }
    matched++;
    let savedProviderId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
    const amount = Number(transaction.amount);
    const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
    if ((savedProviderId && String(savedProviderId) !== providerId) ||
        !["pending", "paid", "cancelled"].includes(String(transaction.status)) ||
        !Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
      mismatched++;
      if (isPg()) await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), new Date()],
      );
      else state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), createdAt: new Date(),
      }).run();
      details.push({ remoteId, status: String(transaction.status), result: "mismatch" });
      continue;
    }
    if (!savedProviderId) {
      const association = await attachQvaPayProviderInvoice(remoteId, providerId);
      if (association === "conflict") {
        mismatched++;
        details.push({ remoteId, status: String(transaction.status), result: "provider_reference_conflict" });
        continue;
      }
      savedProviderId = providerId;
      if (association === "attached") {
        if (isPg()) await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.provider_reference_recovered','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, remoteId, JSON.stringify({ providerId, source: "provider_reconciliation" }), new Date()],
        );
        else state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.provider_reference_recovered",
          targetType: "invoice", targetId: remoteId,
          metaJson: JSON.stringify({ providerId, source: "provider_reconciliation" }), createdAt: new Date(),
        }).run();
      }
    }
    if (invoice.status !== "pending" || transaction.status === "pending") { ignored++; details.push({ remoteId, status: String(transaction.status), result: "no_state_change" }); continue; }
    const payload = JSON.stringify({ transaction_uuid: providerId, remote_id: remoteId, status: String(transaction.status), amount: String(transaction.amount) });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
    const appliedResponse = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await appliedResponse.json().catch(() => ({}));
    if (appliedResponse.ok && result.ok) {
      applied++;
      details.push({ remoteId, status: String(transaction.status), result: result.idempotent ? "idempotent" : "applied" });
    } else {
      mismatched++;
      details.push({ remoteId, status: String(transaction.status), result: "apply_failed" });
    }
  }
  if (isPg()) await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_page','provider_page',$3,$4::jsonb,$5)`,
    [randomUUID(), c.get("user").id, String(parsed.data.page), JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), new Date()],
  );
  else state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_page",
    targetType: "provider_page", targetId: String(parsed.data.page),
    metaJson: JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), createdAt: new Date(),
  }).run();
  return c.json({ ok: true, page: parsed.data.page, received: rows.length, matched, applied, mismatched, ignored, nextPage: rows.length === parsed.data.take ? parsed.data.page + 1 : null, details });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const workerRecovery = isPg()
    ? await recoverStaleInferenceJobsPg(pg(), { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit })
    : recoverStaleInferenceJobsSqlite(state.db, { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit });
  const summary = isPg()
    ? await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data)
    : await recoverInferenceJobs({ db: state.db, orchestrator: gpuOrchestrator }, parsed.data);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
      [randomUUID(), c.get("user").id, JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "inference.recovery_run",
      targetType: "system", targetId: null, metaJson: JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, workerRecovery, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(1).max(10000000), currency: z.enum(["USD"]).default("USD"), interval: z.enum(["month", "year"]).default("month"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(false) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.active && annualCreditGrantBlocked(parsed.data.interval, parsed.data.includedCredits)) {
    return c.json({ ok: false, error: "annual_credit_allocation_not_implemented", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval, includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.included_credits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.includedCredits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    state.sqlite.transaction(() => {
      state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
      if (parsed.data.status === "active" && plan.includedCredits > 0) {
        // Synchronous ledger write is nested in this SQLite transaction; subscription,
        // included credits, and audit record either all commit or all roll back.
        addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.get("/users/lookup", requirePermission("credits:adjust"), async (c) => {
  const query = (c.req.query("q") || "").trim();
  if (query.length < 3 || query.length > 254) {
    return c.json({ ok: false, error: "invalid_lookup_query" }, 400);
  }
  const user = isPg()
    ? (await pg().query(
        "SELECT id,email FROM users WHERE id=$1 OR lower(email)=lower($1) LIMIT 1",
        [query],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id,email FROM users WHERE id=? OR lower(email)=lower(?) LIMIT 1",
      ).get(query, query);
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  return c.json({ ok: true, user });
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    userId: z.string().uuid(), amount: z.number().int().min(-1000000).max(1000000).refine((value) => value !== 0),
    reason: z.string().min(3).max(500),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const suppliedKey = c.req.header("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "idempotency_key_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const actorId = c.get("user").id;
  const now = new Date();
  const adjustmentId = randomUUID();
  const idempotencyKey = `admin-adjust:${actorId}:${suppliedKey}`;
  const metadata = { reason: parsed.data.reason, actor: actorId, direction: parsed.data.amount < 0 ? "debit" : "credit" };
  let deduped = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [idempotencyKey]);
        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = typeof existing.meta_json === "string" ? JSON.parse(existing.meta_json) : existing.meta_json ?? {};
          if (String(existing.user_id) !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== parsed.data.amount
            || existing.ref_type !== "admin_adjustment" || String(existing.ref_id) !== String(existing.id) || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason || oldMeta.direction !== metadata.direction) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        const target = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (target.rowCount !== 1) throw new Error("user_not_found");
        await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'admin_adjustment',$4,$5,$6::jsonb,$7)`,
          [adjustmentId, parsed.data.userId, parsed.data.amount, adjustmentId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify(parsed.data), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || existing.refId !== existing.id || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        addLedger(state.db, {
          userId: parsed.data.userId, type: "adjust_admin", source: "admin",
          amount: parsed.data.amount, refType: "admin_adjustment", refId: adjustmentId,
          idempotencyKey, meta: metadata,
        });
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actorId, action: "credits.adjusted",
          targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    if (String((error as Error)?.message ?? "") === "idempotency_key_payload_mismatch") {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (String((error as Error)?.message ?? "") === "user_not_found") {
      return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    throw error;
  }
  return c.json({ ok: true, idempotent: deduped });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]), reason: z.string().trim().min(3).max(500).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const actor = c.get("user");
  if (id === actor.id && parsed.data.status !== "active") {
    return c.json({ ok: false, error: "cannot_self_demote", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
  }
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const target = (await cx.query(`SELECT id, role FROM users WHERE id=$1 LIMIT 1 FOR UPDATE`, [id])).rows[0];
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const admins = await cx.query(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'`);
          if (Number(admins.rows[0]?.n ?? 0) <= 1) throw new Error("cannot_disable_last_admin");
        }
        await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
        if (parsed.data.status !== "active") {
          await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, id]);
        }
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), actor.id, id, JSON.stringify(parsed.data), now]);
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const activeAdmins = state.db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.status, "active"))).all();
          if (activeAdmins.length <= 1) throw new Error("cannot_disable_last_admin");
        }
        state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
        if (parsed.data.status !== "active") {
          state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt))).run();
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor.id, action: "user.status_changed",
          targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
    return c.json({ ok: true });
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "user_not_found") return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (reason === "cannot_disable_last_admin") return c.json({ ok: false, error: "cannot_disable_last_admin", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    throw error;
  }
});

// Read-only administrator directory. Privilege changes are intentionally not
// exposed until the platform has a separate super-admin authorization model.
admin.get("/roles", requirePermission("admin:read"), async (c) => {
  const rows = isPg()
    ? (await pg().query("SELECT id,email,role,status,created_at AS \"createdAt\" FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200")).rows
    : state.sqlite.prepare("SELECT id,email,role,status,created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200").all();
  return c.json({ ok: true, administrators: rows });
});

// Recent failed sign-in attempts for security review; this endpoint is read-only.
admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});


admin.get("/summary", async (c) => {
  const rawDays = c.req.query("days") ?? "30";
  if (!["7", "30", "90"].includes(rawDays)) return c.json({ ok: false, error: "invalid_days_range" }, 400);
  const days = Number(rawDays);
  if (isPg()) {
    const stats = (await pg().query(
      `SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM users WHERE status='active') AS active,
        (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "newUsers",
        (SELECT COALESCE(SUM(amount_cents),0)::bigint FROM invoices WHERE status='paid' AND paid_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "revenueCents",
        (SELECT COUNT(*)::int FROM gpu_jobs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS inferences,
        (SELECT COALESCE(SUM(consumed_credits),0)::bigint FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day')) AS credits,
        (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)::bigint
          FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS "mrrCents"`,
      [days],
    )).rows[0];
    return c.json({
      ok: true, stats,
      users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
      plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= ?1) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= ?1) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= ?1) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get(cutoff);
  return c.json({
    ok: true, stats,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});



admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "invoice_not_pending", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let response: any;
  try {
    response = await client.getTransactionV2(String(providerInvoiceId));
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!response.ok) return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", providerStatus: response.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  // Official merchant detail response nests the transaction under "transaction".
  const transaction = response.data?.transaction;
  if (!transaction || String(transaction.uuid) !== String(providerInvoiceId) ||
      String(transaction.remote_id) !== String(invoice.id) ||
      !["pending", "paid", "cancelled"].includes(String(transaction.status))) {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), new Date()],
      );
    } else {
      state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), createdAt: new Date(),
      }).run();
    }
    return c.json({ ok: false, error: "qvapay_invoice_identity_or_state_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const amount = Number(transaction.amount);
  const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
    return c.json({ ok: false, error: "qvapay_amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // Re-enter the same signed webhook processor after server-side provider verification;
  // this preserves one atomic invoice/ledger/subscription code path.
  const payload = JSON.stringify({
    transaction_uuid: String(transaction.uuid),
    remote_id: String(transaction.remote_id),
    status: String(transaction.status),
    amount: String(transaction.amount),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
  const applied = await webhooks.request("/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
    body: payload,
  });
  const appliedBody = await applied.json().catch(() => ({}));
  if (!applied.ok || !appliedBody.ok) return c.json({ ok: false, error: "reconciliation_apply_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.invoice_reconciled','invoice',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.invoice_reconciled",
      targetType: "invoice", targetId: invoice.id,
      metaJson: JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, invoiceId: invoice.id, providerStatus: transaction.status, result: appliedBody });
});



admin.post("/qvapay/reconcile-page", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ page: z.number().int().min(1).max(100000).default(1), take: z.number().int().min(1).max(100).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let providerPage: any;
  try {
    providerPage = await client.request<{ transactions?: any[] }>("POST", "/v2/transactions", parsed.data);
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_page_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!providerPage.ok) return c.json({ ok: false, error: "qvapay_transaction_page_failed", providerStatus: providerPage.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  const rows = Array.isArray(providerPage.data?.transactions) ? providerPage.data.transactions : [];
  let matched = 0, applied = 0, mismatched = 0, ignored = 0;
  const details: Array<{ remoteId: string; status: string; result: string }> = [];
  for (const transaction of rows) {
    const remoteId = typeof transaction.remote_id === "string" ? transaction.remote_id : "";
    const providerId = typeof transaction.uuid === "string" ? transaction.uuid : "";
    if (!remoteId || !providerId) { ignored++; continue; }
    let invoice: any;
    if (isPg()) invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' LIMIT 1`, [remoteId])).rows[0];
    else invoice = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!invoice || invoice.provider !== "qvapay") { ignored++; continue; }
    matched++;
    let savedProviderId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
    const amount = Number(transaction.amount);
    const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
    if ((savedProviderId && String(savedProviderId) !== providerId) ||
        !["pending", "paid", "cancelled"].includes(String(transaction.status)) ||
        !Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
      mismatched++;
      if (isPg()) await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), new Date()],
      );
      else state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), createdAt: new Date(),
      }).run();
      details.push({ remoteId, status: String(transaction.status), result: "mismatch" });
      continue;
    }
    if (!savedProviderId) {
      const association = await attachQvaPayProviderInvoice(remoteId, providerId);
      if (association === "conflict") {
        mismatched++;
        details.push({ remoteId, status: String(transaction.status), result: "provider_reference_conflict" });
        continue;
      }
      savedProviderId = providerId;
      if (association === "attached") {
        if (isPg()) await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.provider_reference_recovered','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, remoteId, JSON.stringify({ providerId, source: "provider_reconciliation" }), new Date()],
        );
        else state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.provider_reference_recovered",
          targetType: "invoice", targetId: remoteId,
          metaJson: JSON.stringify({ providerId, source: "provider_reconciliation" }), createdAt: new Date(),
        }).run();
      }
    }
    if (invoice.status !== "pending" || transaction.status === "pending") { ignored++; details.push({ remoteId, status: String(transaction.status), result: "no_state_change" }); continue; }
    const payload = JSON.stringify({ transaction_uuid: providerId, remote_id: remoteId, status: String(transaction.status), amount: String(transaction.amount) });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
    const appliedResponse = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await appliedResponse.json().catch(() => ({}));
    if (appliedResponse.ok && result.ok) {
      applied++;
      details.push({ remoteId, status: String(transaction.status), result: result.idempotent ? "idempotent" : "applied" });
    } else {
      mismatched++;
      details.push({ remoteId, status: String(transaction.status), result: "apply_failed" });
    }
  }
  if (isPg()) await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_page','provider_page',$3,$4::jsonb,$5)`,
    [randomUUID(), c.get("user").id, String(parsed.data.page), JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), new Date()],
  );
  else state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_page",
    targetType: "provider_page", targetId: String(parsed.data.page),
    metaJson: JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), createdAt: new Date(),
  }).run();
  return c.json({ ok: true, page: parsed.data.page, received: rows.length, matched, applied, mismatched, ignored, nextPage: rows.length === parsed.data.take ? parsed.data.page + 1 : null, details });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const workerRecovery = isPg()
    ? await recoverStaleInferenceJobsPg(pg(), { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit })
    : recoverStaleInferenceJobsSqlite(state.db, { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit });
  const summary = isPg()
    ? await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data)
    : await recoverInferenceJobs({ db: state.db, orchestrator: gpuOrchestrator }, parsed.data);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
      [randomUUID(), c.get("user").id, JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "inference.recovery_run",
      targetType: "system", targetId: null, metaJson: JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, workerRecovery, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(1).max(10000000), currency: z.enum(["USD"]).default("USD"), interval: z.enum(["month", "year"]).default("month"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(false) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.active && annualCreditGrantBlocked(parsed.data.interval, parsed.data.includedCredits)) {
    return c.json({ ok: false, error: "annual_credit_allocation_not_implemented", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval, includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.included_credits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.includedCredits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    state.sqlite.transaction(() => {
      state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
      if (parsed.data.status === "active" && plan.includedCredits > 0) {
        // Synchronous ledger write is nested in this SQLite transaction; subscription,
        // included credits, and audit record either all commit or all roll back.
        addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.get("/users/lookup", requirePermission("credits:adjust"), async (c) => {
  const query = (c.req.query("q") || "").trim();
  if (query.length < 3 || query.length > 254) {
    return c.json({ ok: false, error: "invalid_lookup_query" }, 400);
  }
  const user = isPg()
    ? (await pg().query(
        "SELECT id,email FROM users WHERE id=$1 OR lower(email)=lower($1) LIMIT 1",
        [query],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id,email FROM users WHERE id=? OR lower(email)=lower(?) LIMIT 1",
      ).get(query, query);
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  return c.json({ ok: true, user });
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    userId: z.string().uuid(), amount: z.number().int().min(-1000000).max(1000000).refine((value) => value !== 0),
    reason: z.string().min(3).max(500),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const suppliedKey = c.req.header("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "idempotency_key_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const actorId = c.get("user").id;
  const now = new Date();
  const adjustmentId = randomUUID();
  const idempotencyKey = `admin-adjust:${actorId}:${suppliedKey}`;
  const metadata = { reason: parsed.data.reason, actor: actorId, direction: parsed.data.amount < 0 ? "debit" : "credit" };
  let deduped = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [idempotencyKey]);
        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = typeof existing.meta_json === "string" ? JSON.parse(existing.meta_json) : existing.meta_json ?? {};
          if (String(existing.user_id) !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== parsed.data.amount
            || existing.ref_type !== "admin_adjustment" || String(existing.ref_id) !== String(existing.id) || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason || oldMeta.direction !== metadata.direction) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        const target = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (target.rowCount !== 1) throw new Error("user_not_found");
        await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'admin_adjustment',$4,$5,$6::jsonb,$7)`,
          [adjustmentId, parsed.data.userId, parsed.data.amount, adjustmentId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify(parsed.data), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || existing.refId !== existing.id || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        addLedger(state.db, {
          userId: parsed.data.userId, type: "adjust_admin", source: "admin",
          amount: parsed.data.amount, refType: "admin_adjustment", refId: adjustmentId,
          idempotencyKey, meta: metadata,
        });
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actorId, action: "credits.adjusted",
          targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    if (String((error as Error)?.message ?? "") === "idempotency_key_payload_mismatch") {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (String((error as Error)?.message ?? "") === "user_not_found") {
      return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    throw error;
  }
  return c.json({ ok: true, idempotent: deduped });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]), reason: z.string().trim().min(3).max(500).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const actor = c.get("user");
  if (id === actor.id && parsed.data.status !== "active") {
    return c.json({ ok: false, error: "cannot_self_demote", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
  }
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const target = (await cx.query(`SELECT id, role FROM users WHERE id=$1 LIMIT 1 FOR UPDATE`, [id])).rows[0];
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const admins = await cx.query(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'`);
          if (Number(admins.rows[0]?.n ?? 0) <= 1) throw new Error("cannot_disable_last_admin");
        }
        await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
        if (parsed.data.status !== "active") {
          await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, id]);
        }
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), actor.id, id, JSON.stringify(parsed.data), now]);
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const activeAdmins = state.db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.status, "active"))).all();
          if (activeAdmins.length <= 1) throw new Error("cannot_disable_last_admin");
        }
        state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
        if (parsed.data.status !== "active") {
          state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt))).run();
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor.id, action: "user.status_changed",
          targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
    return c.json({ ok: true });
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "user_not_found") return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (reason === "cannot_disable_last_admin") return c.json({ ok: false, error: "cannot_disable_last_admin", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    throw error;
  }
});

// Read-only administrator directory. Privilege changes are intentionally not
// exposed until the platform has a separate super-admin authorization model.
admin.get("/roles", requirePermission("admin:read"), async (c) => {
  const rows = isPg()
    ? (await pg().query("SELECT id,email,role,status,created_at AS \"createdAt\" FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200")).rows
    : state.sqlite.prepare("SELECT id,email,role,status,created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200").all();
  return c.json({ ok: true, administrators: rows });
});

// Recent failed sign-in attempts for security review; this endpoint is read-only.
admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});


            THEN (i.meta_json->>'credits')::bigint ELSE NULL END
        ) IS NULL THEN 'invalid_credit_metadata'
        WHEN i.status = 'paid' AND COALESCE(g.granted_credits, 0) <>
          (i.meta_json->>'credits')::bigint THEN 'subscription_credit_grant_mismatch'
        ELSE 'consistent'
      END AS "reconciliationStatus"
    FROM invoices i
    JOIN users u ON u.id = i.user_id
    LEFT JOIN crypto_payment_receipts r ON r.invoice_id = i.id
    LEFT JOIN subscriptions s
      ON s.id = i.meta_json->>'subscriptionId' AND s.user_id = i.user_id
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS grant_count, COALESCE(SUM(l.amount), 0) AS granted_credits
      FROM credit_ledger l
      WHERE l.user_id = i.user_id
        AND l.type = 'grant_subscription'
        AND l.source = 'subscription'
        AND l.ref_type = 'subscription'
        AND l.ref_id = i.meta_json->>'subscriptionId'
        AND l.idempotency_key = 'trust_wallet:' || r.network || ':' || r.tx_hash
    ) g ON TRUE
    WHERE i.provider = 'trust_wallet'
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT $1`,
    [limit],
  )).rows;

  const summary = rows.reduce((acc: Record<string, number>, row: any) => {
    const key = String(row.reconciliationStatus);
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  return c.json({ ok: true, readOnly: true, count: rows.length, summary, reconciliations: rows });
});

admin.get("/summary", async (c) => {
  const rawDays = c.req.query("days") ?? "30";
  if (!["7", "30", "90"].includes(rawDays)) return c.json({ ok: false, error: "invalid_days_range" }, 400);
  const days = Number(rawDays);
  if (isPg()) {
    const stats = (await pg().query(
      `SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM users WHERE status='active') AS active,
        (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "newUsers",
        (SELECT COALESCE(SUM(amount_cents),0)::bigint FROM invoices WHERE status='paid' AND paid_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "revenueCents",
        (SELECT COUNT(*)::int FROM gpu_jobs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS inferences,
        (SELECT COALESCE(SUM(consumed_credits),0)::bigint FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day')) AS credits,
        (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)::bigint
          FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS "mrrCents"`,
      [days],
    )).rows[0];
    return c.json({
      ok: true, stats,
      users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
      plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= ?1) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= ?1) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= ?1) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get(cutoff);
  return c.json({
    ok: true, stats,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});



admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "invoice_not_pending", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let response: any;
  try {
    response = await client.getTransactionV2(String(providerInvoiceId));
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!response.ok) return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", providerStatus: response.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  // Official merchant detail response nests the transaction under "transaction".
  const transaction = response.data?.transaction;
  if (!transaction || String(transaction.uuid) !== String(providerInvoiceId) ||
      String(transaction.remote_id) !== String(invoice.id) ||
      !["pending", "paid", "cancelled"].includes(String(transaction.status))) {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), new Date()],
      );
    } else {
      state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), createdAt: new Date(),
      }).run();
    }
    return c.json({ ok: false, error: "qvapay_invoice_identity_or_state_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const amount = Number(transaction.amount);
  const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
    return c.json({ ok: false, error: "qvapay_amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // Re-enter the same signed webhook processor after server-side provider verification;
  // this preserves one atomic invoice/ledger/subscription code path.
  const payload = JSON.stringify({
    transaction_uuid: String(transaction.uuid),
    remote_id: String(transaction.remote_id),
    status: String(transaction.status),
    amount: String(transaction.amount),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
  const applied = await webhooks.request("/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
    body: payload,
  });
  const appliedBody = await applied.json().catch(() => ({}));
  if (!applied.ok || !appliedBody.ok) return c.json({ ok: false, error: "reconciliation_apply_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.invoice_reconciled','invoice',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.invoice_reconciled",
      targetType: "invoice", targetId: invoice.id,
      metaJson: JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, invoiceId: invoice.id, providerStatus: transaction.status, result: appliedBody });
});



admin.post("/qvapay/reconcile-page", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ page: z.number().int().min(1).max(100000).default(1), take: z.number().int().min(1).max(100).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let providerPage: any;
  try {
    providerPage = await client.request<{ transactions?: any[] }>("POST", "/v2/transactions", parsed.data);
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_page_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!providerPage.ok) return c.json({ ok: false, error: "qvapay_transaction_page_failed", providerStatus: providerPage.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  const rows = Array.isArray(providerPage.data?.transactions) ? providerPage.data.transactions : [];
  let matched = 0, applied = 0, mismatched = 0, ignored = 0;
  const details: Array<{ remoteId: string; status: string; result: string }> = [];
  for (const transaction of rows) {
    const remoteId = typeof transaction.remote_id === "string" ? transaction.remote_id : "";
    const providerId = typeof transaction.uuid === "string" ? transaction.uuid : "";
    if (!remoteId || !providerId) { ignored++; continue; }
    let invoice: any;
    if (isPg()) invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' LIMIT 1`, [remoteId])).rows[0];
    else invoice = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!invoice || invoice.provider !== "qvapay") { ignored++; continue; }
    matched++;
    let savedProviderId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
    const amount = Number(transaction.amount);
    const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
    if ((savedProviderId && String(savedProviderId) !== providerId) ||
        !["pending", "paid", "cancelled"].includes(String(transaction.status)) ||
        !Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
      mismatched++;
      if (isPg()) await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), new Date()],
      );
      else state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), createdAt: new Date(),
      }).run();
      details.push({ remoteId, status: String(transaction.status), result: "mismatch" });
      continue;
    }
    if (!savedProviderId) {
      const association = await attachQvaPayProviderInvoice(remoteId, providerId);
      if (association === "conflict") {
        mismatched++;
        details.push({ remoteId, status: String(transaction.status), result: "provider_reference_conflict" });
        continue;
      }
      savedProviderId = providerId;
      if (association === "attached") {
        if (isPg()) await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.provider_reference_recovered','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, remoteId, JSON.stringify({ providerId, source: "provider_reconciliation" }), new Date()],
        );
        else state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.provider_reference_recovered",
          targetType: "invoice", targetId: remoteId,
          metaJson: JSON.stringify({ providerId, source: "provider_reconciliation" }), createdAt: new Date(),
        }).run();
      }
    }
    if (invoice.status !== "pending" || transaction.status === "pending") { ignored++; details.push({ remoteId, status: String(transaction.status), result: "no_state_change" }); continue; }
    const payload = JSON.stringify({ transaction_uuid: providerId, remote_id: remoteId, status: String(transaction.status), amount: String(transaction.amount) });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
    const appliedResponse = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await appliedResponse.json().catch(() => ({}));
    if (appliedResponse.ok && result.ok) {
      applied++;
      details.push({ remoteId, status: String(transaction.status), result: result.idempotent ? "idempotent" : "applied" });
    } else {
      mismatched++;
      details.push({ remoteId, status: String(transaction.status), result: "apply_failed" });
    }
  }
  if (isPg()) await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_page','provider_page',$3,$4::jsonb,$5)`,
    [randomUUID(), c.get("user").id, String(parsed.data.page), JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), new Date()],
  );
  else state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_page",
    targetType: "provider_page", targetId: String(parsed.data.page),
    metaJson: JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), createdAt: new Date(),
  }).run();
  return c.json({ ok: true, page: parsed.data.page, received: rows.length, matched, applied, mismatched, ignored, nextPage: rows.length === parsed.data.take ? parsed.data.page + 1 : null, details });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const workerRecovery = isPg()
    ? await recoverStaleInferenceJobsPg(pg(), { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit })
    : recoverStaleInferenceJobsSqlite(state.db, { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit });
  const summary = isPg()
    ? await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data)
    : await recoverInferenceJobs({ db: state.db, orchestrator: gpuOrchestrator }, parsed.data);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
      [randomUUID(), c.get("user").id, JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "inference.recovery_run",
      targetType: "system", targetId: null, metaJson: JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, workerRecovery, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(1).max(10000000), currency: z.enum(["USD"]).default("USD"), interval: z.enum(["month", "year"]).default("month"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(false) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.active && annualCreditGrantBlocked(parsed.data.interval, parsed.data.includedCredits)) {
    return c.json({ ok: false, error: "annual_credit_allocation_not_implemented", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval, includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.included_credits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.includedCredits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    state.sqlite.transaction(() => {
      state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
      if (parsed.data.status === "active" && plan.includedCredits > 0) {
        // Synchronous ledger write is nested in this SQLite transaction; subscription,
        // included credits, and audit record either all commit or all roll back.
        addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.get("/users/lookup", requirePermission("credits:adjust"), async (c) => {
  const query = (c.req.query("q") || "").trim();
  if (query.length < 3 || query.length > 254) {
    return c.json({ ok: false, error: "invalid_lookup_query" }, 400);
  }
  const user = isPg()
    ? (await pg().query(
        "SELECT id,email FROM users WHERE id=$1 OR lower(email)=lower($1) LIMIT 1",
        [query],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id,email FROM users WHERE id=? OR lower(email)=lower(?) LIMIT 1",
      ).get(query, query);
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  return c.json({ ok: true, user });
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    userId: z.string().uuid(), amount: z.number().int().min(-1000000).max(1000000).refine((value) => value !== 0),
    reason: z.string().min(3).max(500),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const suppliedKey = c.req.header("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "idempotency_key_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const actorId = c.get("user").id;
  const now = new Date();
  const adjustmentId = randomUUID();
  const idempotencyKey = `admin-adjust:${actorId}:${suppliedKey}`;
  const metadata = { reason: parsed.data.reason, actor: actorId, direction: parsed.data.amount < 0 ? "debit" : "credit" };
  let deduped = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [idempotencyKey]);
        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = typeof existing.meta_json === "string" ? JSON.parse(existing.meta_json) : existing.meta_json ?? {};
          if (String(existing.user_id) !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== parsed.data.amount
            || existing.ref_type !== "admin_adjustment" || String(existing.ref_id) !== String(existing.id) || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason || oldMeta.direction !== metadata.direction) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        const target = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (target.rowCount !== 1) throw new Error("user_not_found");
        await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'admin_adjustment',$4,$5,$6::jsonb,$7)`,
          [adjustmentId, parsed.data.userId, parsed.data.amount, adjustmentId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify(parsed.data), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || existing.refId !== existing.id || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        addLedger(state.db, {
          userId: parsed.data.userId, type: "adjust_admin", source: "admin",
          amount: parsed.data.amount, refType: "admin_adjustment", refId: adjustmentId,
          idempotencyKey, meta: metadata,
        });
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actorId, action: "credits.adjusted",
          targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    if (String((error as Error)?.message ?? "") === "idempotency_key_payload_mismatch") {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (String((error as Error)?.message ?? "") === "user_not_found") {
      return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    throw error;
  }
  return c.json({ ok: true, idempotent: deduped });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]), reason: z.string().trim().min(3).max(500).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const actor = c.get("user");
  if (id === actor.id && parsed.data.status !== "active") {
    return c.json({ ok: false, error: "cannot_self_demote", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
  }
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const target = (await cx.query(`SELECT id, role FROM users WHERE id=$1 LIMIT 1 FOR UPDATE`, [id])).rows[0];
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const admins = await cx.query(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'`);
          if (Number(admins.rows[0]?.n ?? 0) <= 1) throw new Error("cannot_disable_last_admin");
        }
        await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
        if (parsed.data.status !== "active") {
          await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, id]);
        }
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), actor.id, id, JSON.stringify(parsed.data), now]);
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const activeAdmins = state.db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.status, "active"))).all();
          if (activeAdmins.length <= 1) throw new Error("cannot_disable_last_admin");
        }
        state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
        if (parsed.data.status !== "active") {
          state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt))).run();
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor.id, action: "user.status_changed",
          targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
    return c.json({ ok: true });
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "user_not_found") return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (reason === "cannot_disable_last_admin") return c.json({ ok: false, error: "cannot_disable_last_admin", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    throw error;
  }
});

// Read-only administrator directory. Privilege changes are intentionally not
// exposed until the platform has a separate super-admin authorization model.
admin.get("/roles", requirePermission("admin:read"), async (c) => {
  const rows = isPg()
    ? (await pg().query("SELECT id,email,role,status,created_at AS \"createdAt\" FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200")).rows
    : state.sqlite.prepare("SELECT id,email,role,status,created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200").all();
  return c.json({ ok: true, administrators: rows });
});

// Recent failed sign-in attempts for security review; this endpoint is read-only.
admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});


admin.get("/summary", async (c) => {
  const rawDays = c.req.query("days") ?? "30";
  if (!["7", "30", "90"].includes(rawDays)) return c.json({ ok: false, error: "invalid_days_range" }, 400);
  const days = Number(rawDays);
  if (isPg()) {
    const stats = (await pg().query(
      `SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM users WHERE status='active') AS active,
        (SELECT COUNT(*)::int FROM users WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "newUsers",
        (SELECT COALESCE(SUM(amount_cents),0)::bigint FROM invoices WHERE status='paid' AND paid_at >= NOW() - ($1::int * INTERVAL '1 day')) AS "revenueCents",
        (SELECT COUNT(*)::int FROM gpu_jobs WHERE created_at >= NOW() - ($1::int * INTERVAL '1 day')) AS inferences,
        (SELECT COALESCE(SUM(consumed_credits),0)::bigint FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day')) AS credits,
        (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)::bigint
          FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS "mrrCents"`,
      [days],
    )).rows[0];
    return c.json({
      ok: true, stats,
      users: (await pg().query(`SELECT id,email,role,status,email_verified_at,created_at FROM users ORDER BY created_at DESC LIMIT 100`)).rows,
      plans: await list("plans"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: await list("audit_log"),
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= ?1) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= ?1) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= ?1) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= ?1) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get(cutoff);
  return c.json({
    ok: true, stats,
    users: state.db.select().from(users).orderBy(desc(users.createdAt)).limit(100).all().map((u: any) => ({ id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt })),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.db.select().from(auditLog).orderBy(desc(auditLog.createdAt)).limit(100).all(),
  });
});



admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (invoice.status !== "pending") return c.json({ ok: false, error: "invoice_not_pending", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);

  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let response: any;
  try {
    response = await client.getTransactionV2(String(providerInvoiceId));
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!response.ok) return c.json({ ok: false, error: "qvapay_transaction_lookup_failed", providerStatus: response.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  // Official merchant detail response nests the transaction under "transaction".
  const transaction = response.data?.transaction;
  if (!transaction || String(transaction.uuid) !== String(providerInvoiceId) ||
      String(transaction.remote_id) !== String(invoice.id) ||
      !["pending", "paid", "cancelled"].includes(String(transaction.status))) {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), new Date()],
      );
    } else {
      state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerInvoiceId, reason: "provider_identity_or_state_mismatch" }), createdAt: new Date(),
      }).run();
    }
    return c.json({ ok: false, error: "qvapay_invoice_identity_or_state_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const amount = Number(transaction.amount);
  const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
  if (!Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
    return c.json({ ok: false, error: "qvapay_amount_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // Re-enter the same signed webhook processor after server-side provider verification;
  // this preserves one atomic invoice/ledger/subscription code path.
  const payload = JSON.stringify({
    transaction_uuid: String(transaction.uuid),
    remote_id: String(transaction.remote_id),
    status: String(transaction.status),
    amount: String(transaction.amount),
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
  const applied = await webhooks.request("/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
    body: payload,
  });
  const appliedBody = await applied.json().catch(() => ({}));
  if (!applied.ok || !appliedBody.ok) return c.json({ ok: false, error: "reconciliation_apply_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.invoice_reconciled','invoice',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.invoice_reconciled",
      targetType: "invoice", targetId: invoice.id,
      metaJson: JSON.stringify({ providerInvoiceId, providerStatus: transaction.status }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, invoiceId: invoice.id, providerStatus: transaction.status, result: appliedBody });
});



admin.post("/qvapay/reconcile-page", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ page: z.number().int().min(1).max(100000).default(1), take: z.number().int().min(1).max(100).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
  if (!auth || auth.mode !== "app") return c.json({ ok: false, error: "qvapay_app_credentials_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  const client = new QvaPayClient({ baseUrl: process.env.QVPAY_API_BASE, auth });
  let providerPage: any;
  try {
    providerPage = await client.request<{ transactions?: any[] }>("POST", "/v2/transactions", parsed.data);
  } catch {
    return c.json({ ok: false, error: "qvapay_transaction_page_failed", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (!providerPage.ok) return c.json({ ok: false, error: "qvapay_transaction_page_failed", providerStatus: providerPage.status, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  const rows = Array.isArray(providerPage.data?.transactions) ? providerPage.data.transactions : [];
  let matched = 0, applied = 0, mismatched = 0, ignored = 0;
  const details: Array<{ remoteId: string; status: string; result: string }> = [];
  for (const transaction of rows) {
    const remoteId = typeof transaction.remote_id === "string" ? transaction.remote_id : "";
    const providerId = typeof transaction.uuid === "string" ? transaction.uuid : "";
    if (!remoteId || !providerId) { ignored++; continue; }
    let invoice: any;
    if (isPg()) invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 AND provider='qvapay' LIMIT 1`, [remoteId])).rows[0];
    else invoice = state.db.select().from(invoices).where(eq(invoices.id, remoteId)).get();
    if (!invoice || invoice.provider !== "qvapay") { ignored++; continue; }
    matched++;
    let savedProviderId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
    const amount = Number(transaction.amount);
    const expectedCents = Number(invoice.amount_cents ?? invoice.amountCents);
    if ((savedProviderId && String(savedProviderId) !== providerId) ||
        !["pending", "paid", "cancelled"].includes(String(transaction.status)) ||
        !Number.isFinite(amount) || Math.round(amount * 100) !== expectedCents) {
      mismatched++;
      if (isPg()) await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_mismatch','invoice',$3,$4::jsonb,$5)`,
        [randomUUID(), c.get("user").id, invoice.id, JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), new Date()],
      );
      else state.db.insert(auditLog).values({
        id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_mismatch",
        targetType: "invoice", targetId: invoice.id,
        metaJson: JSON.stringify({ providerId, remoteId, providerStatus: transaction.status, amount: transaction.amount }), createdAt: new Date(),
      }).run();
      details.push({ remoteId, status: String(transaction.status), result: "mismatch" });
      continue;
    }
    if (!savedProviderId) {
      const association = await attachQvaPayProviderInvoice(remoteId, providerId);
      if (association === "conflict") {
        mismatched++;
        details.push({ remoteId, status: String(transaction.status), result: "provider_reference_conflict" });
        continue;
      }
      savedProviderId = providerId;
      if (association === "attached") {
        if (isPg()) await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.provider_reference_recovered','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, remoteId, JSON.stringify({ providerId, source: "provider_reconciliation" }), new Date()],
        );
        else state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.provider_reference_recovered",
          targetType: "invoice", targetId: remoteId,
          metaJson: JSON.stringify({ providerId, source: "provider_reconciliation" }), createdAt: new Date(),
        }).run();
      }
    }
    if (invoice.status !== "pending" || transaction.status === "pending") { ignored++; details.push({ remoteId, status: String(transaction.status), result: "no_state_change" }); continue; }
    const payload = JSON.stringify({ transaction_uuid: providerId, remote_id: remoteId, status: String(transaction.status), amount: String(transaction.amount) });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", auth.appSecret).update(payload).digest("hex");
    const appliedResponse = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await appliedResponse.json().catch(() => ({}));
    if (appliedResponse.ok && result.ok) {
      applied++;
      details.push({ remoteId, status: String(transaction.status), result: result.idempotent ? "idempotent" : "applied" });
    } else {
      mismatched++;
      details.push({ remoteId, status: String(transaction.status), result: "apply_failed" });
    }
  }
  if (isPg()) await pg().query(
    `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'qvapay.reconcile_page','provider_page',$3,$4::jsonb,$5)`,
    [randomUUID(), c.get("user").id, String(parsed.data.page), JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), new Date()],
  );
  else state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: c.get("user").id, action: "qvapay.reconcile_page",
    targetType: "provider_page", targetId: String(parsed.data.page),
    metaJson: JSON.stringify({ take: parsed.data.take, received: rows.length, matched, applied, mismatched, ignored }), createdAt: new Date(),
  }).run();
  return c.json({ ok: true, page: parsed.data.page, received: rows.length, matched, applied, mismatched, ignored, nextPage: rows.length === parsed.data.take ? parsed.data.page + 1 : null, details });
});

admin.post("/inference/recover", requirePermission("inference:recover"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ olderThanMinutes: z.number().int().min(1).max(10080).default(30), limit: z.number().int().min(1).max(500).default(50) }).safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const workerRecovery = isPg()
    ? await recoverStaleInferenceJobsPg(pg(), { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit })
    : recoverStaleInferenceJobsSqlite(state.db, { heartbeatTimeoutMinutes: Math.min(parsed.data.olderThanMinutes, 30), limit: parsed.data.limit });
  const summary = isPg()
    ? await recoverInferenceJobsPg(pg(), gpuOrchestrator, parsed.data)
    : await recoverInferenceJobs({ db: state.db, orchestrator: gpuOrchestrator }, parsed.data);
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'inference.recovery_run','system',NULL,$3::jsonb,$4)`,
      [randomUUID(), c.get("user").id, JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: c.get("user").id, action: "inference.recovery_run",
      targetType: "system", targetId: null, metaJson: JSON.stringify({ ...parsed.data, workerRecovery, recovery: summary }), createdAt: new Date(),
    }).run();
  }
  return c.json({ ok: true, workerRecovery, recovery: summary });
});

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ name: z.string().min(2).max(120), priceCents: z.number().int().min(1).max(10000000), currency: z.enum(["USD"]).default("USD"), interval: z.enum(["month", "year"]).default("month"), includedCredits: z.number().int().min(0).max(1000000).default(0), active: z.boolean().default(false) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (parsed.data.active && annualCreditGrantBlocked(parsed.data.interval, parsed.data.includedCredits)) {
    return c.json({ ok: false, error: "annual_credit_allocation_not_implemented", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const id = randomUUID(); const now = new Date();
  if (isPg()) await tx(async (cx) => {
    await cx.query(`INSERT INTO plans(id,name,price_cents,currency,interval,included_credits,active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [id, parsed.data.name, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, now]);
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify(parsed.data), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({ id, name: parsed.data.name, priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval, includedCredits: parsed.data.includedCredits, active: parsed.data.active, createdAt: now }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const plan = (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0];
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.included_credits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    await tx(async (cx) => {
      await cx.query(`INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)`, [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now]);
      if (parsed.data.status === "active" && Number(plan.included_credits) > 0) {
        await cx.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
          [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now]);
      }
    });
  } else {
    const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
    if (!plan) return c.json({ ok: false, error: "plan_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (annualCreditGrantBlocked(String(plan.interval ?? "month"), Number(plan.includedCredits ?? 0))) {
      return c.json({ ok: false, error: "annual_credit_allocation_not_implemented" }, 409);
    }
    state.sqlite.transaction(() => {
      state.db.insert(subscriptions).values({ id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status, currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now }).run();
      if (parsed.data.status === "active" && plan.includedCredits > 0) {
        // Synchronous ledger write is nested in this SQLite transaction; subscription,
        // included credits, and audit record either all commit or all roll back.
        addLedger(state.db, { userId: parsed.data.userId, type: "grant_subscription", source: "subscription", amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}` });
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned", targetType: "subscription", targetId: id, metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

admin.get("/users/lookup", requirePermission("credits:adjust"), async (c) => {
  const query = (c.req.query("q") || "").trim();
  if (query.length < 3 || query.length > 254) {
    return c.json({ ok: false, error: "invalid_lookup_query" }, 400);
  }
  const user = isPg()
    ? (await pg().query(
        "SELECT id,email FROM users WHERE id=$1 OR lower(email)=lower($1) LIMIT 1",
        [query],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id,email FROM users WHERE id=? OR lower(email)=lower(?) LIMIT 1",
      ).get(query, query);
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  return c.json({ ok: true, user });
});

admin.post("/credits/adjust", requirePermission("credits:adjust"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({
    userId: z.string().uuid(), amount: z.number().int().min(-1000000).max(1000000).refine((value) => value !== 0),
    reason: z.string().min(3).max(500),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const suppliedKey = c.req.header("Idempotency-Key") ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(suppliedKey)) {
    return c.json({ ok: false, error: "idempotency_key_required", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }
  const actorId = c.get("user").id;
  const now = new Date();
  const adjustmentId = randomUUID();
  const idempotencyKey = `admin-adjust:${actorId}:${suppliedKey}`;
  const metadata = { reason: parsed.data.reason, actor: actorId, direction: parsed.data.amount < 0 ? "debit" : "credit" };
  let deduped = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [idempotencyKey]);
        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = typeof existing.meta_json === "string" ? JSON.parse(existing.meta_json) : existing.meta_json ?? {};
          if (String(existing.user_id) !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== parsed.data.amount
            || existing.ref_type !== "admin_adjustment" || String(existing.ref_id) !== String(existing.id) || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason || oldMeta.direction !== metadata.direction) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        const target = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (target.rowCount !== 1) throw new Error("user_not_found");
        await cx.query(
          `INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'admin_adjustment',$4,$5,$6::jsonb,$7)`,
          [adjustmentId, parsed.data.userId, parsed.data.amount, adjustmentId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type='reserve' THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify(parsed.data), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || existing.refId !== existing.id || oldMeta.actor !== actorId
            || oldMeta.reason !== parsed.data.reason) throw new Error("idempotency_key_payload_mismatch");
          deduped = true;
          return;
        }
        addLedger(state.db, {
          userId: parsed.data.userId, type: "adjust_admin", source: "admin",
          amount: parsed.data.amount, refType: "admin_adjustment", refId: adjustmentId,
          idempotencyKey, meta: metadata,
        });
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actorId, action: "credits.adjusted",
          targetType: "user", targetId: parsed.data.userId, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    if (String((error as Error)?.message ?? "") === "idempotency_key_payload_mismatch") {
      return c.json({ ok: false, error: "idempotency_key_payload_mismatch", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    if (String((error as Error)?.message ?? "") === "user_not_found") {
      return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    throw error;
  }
  return c.json({ ok: true, idempotent: deduped });
});

admin.post("/users/:id/status", requirePermission("users:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ status: z.enum(["active", "suspended", "blocked"]), reason: z.string().trim().min(3).max(500).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const id = c.req.param("id"); const now = new Date();
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const actor = c.get("user");
  if (id === actor.id && parsed.data.status !== "active") {
    return c.json({ ok: false, error: "cannot_self_demote", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 403);
  }
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const target = (await cx.query(`SELECT id, role FROM users WHERE id=$1 LIMIT 1 FOR UPDATE`, [id])).rows[0];
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const admins = await cx.query(`SELECT count(*)::int AS n FROM users WHERE role='admin' AND status='active'`);
          if (Number(admins.rows[0]?.n ?? 0) <= 1) throw new Error("cannot_disable_last_admin");
        }
        await cx.query(`UPDATE users SET status=$1, updated_at=$2 WHERE id=$3`, [parsed.data.status, now, id]);
        if (parsed.data.status !== "active") {
          await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, id]);
        }
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.status_changed','user',$3,$4::jsonb,$5)`, [randomUUID(), actor.id, id, JSON.stringify(parsed.data), now]);
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id, role: users.role, status: users.status }).from(users).where(eq(users.id, id)).get();
        if (!target) throw new Error("user_not_found");
        if (target.role === "admin" && parsed.data.status !== "active") {
          const activeAdmins = state.db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.status, "active"))).all();
          if (activeAdmins.length <= 1) throw new Error("cannot_disable_last_admin");
        }
        state.db.update(users).set({ status: parsed.data.status, updatedAt: now }).where(eq(users.id, id)).run();
        if (parsed.data.status !== "active") {
          state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, id), isNull(sessions.revokedAt))).run();
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor.id, action: "user.status_changed",
          targetType: "user", targetId: id, metaJson: JSON.stringify(parsed.data), createdAt: now,
        }).run();
      }).immediate();
    }
    return c.json({ ok: true });
  } catch (error) {
    const reason = String((error as Error)?.message ?? "");
    if (reason === "user_not_found") return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    if (reason === "cannot_disable_last_admin") return c.json({ ok: false, error: "cannot_disable_last_admin", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    throw error;
  }
});

// Read-only administrator directory. Privilege changes are intentionally not
// exposed until the platform has a separate super-admin authorization model.
admin.get("/roles", requirePermission("admin:read"), async (c) => {
  const rows = isPg()
    ? (await pg().query("SELECT id,email,role,status,created_at AS \"createdAt\" FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200")).rows
    : state.sqlite.prepare("SELECT id,email,role,status,created_at AS createdAt FROM users WHERE role='admin' ORDER BY created_at DESC LIMIT 200").all();
  return c.json({ ok: true, administrators: rows });
});

// Recent failed sign-in attempts for security review; this endpoint is read-only.
admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});

