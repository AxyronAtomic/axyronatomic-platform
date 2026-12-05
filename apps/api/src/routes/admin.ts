import { Hono } from "hono";
import { z } from "zod/v3";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { createHmac, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { auditLog, creditLedger, gpuJobs, invoices, planOffers, plans, sessions, subscriptions, users, addLedger } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAdmin, requireAuth, requirePermission, type Authed } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";
import { getNanoGptModelCatalog, gpuOrchestrator } from "../lib/gpu.ts";
import { AUTO_MODEL_ID, listModelOverrides } from "../lib/model-overrides.ts";
import { recoverInferenceJobsPg } from "../lib/inference-jobs-pg.ts";
import { recoverInferenceJobs } from "../lib/inference-jobs.ts";
import { recoverStaleInferenceJobsPg, recoverStaleInferenceJobsSqlite } from "@axyron/gpu-bridge";
import { QvaPayClient, qvapayAuthFromEnv } from "@axyron/payments";
import { webhooks } from "./webhooks.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import { isPlanContractable, num, parseFeatures } from "../lib/pricing.ts";
import { fetchGpuAiUsage } from "../lib/gpuai-billing.ts";
import { buildInferenceOverview } from "../lib/inference-observability.ts";
import { invalidateAdminRuntimeSettingsCache } from "../lib/admin-settings.ts";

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

const ADMIN_SUMMARY_TABLES = new Set(["plans","plan_offers","subscriptions","invoices","gpu_jobs","audit_log"]);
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
      `SELECT l.id,l.created_at,l.user_id,u.email,l.type,l.source,l.amount,l.ref_type,l.ref_id,l.meta_json,
        audit.action AS "auditAction", audit.actor_email AS "auditActorEmail",
        audit.created_at AS "auditCreatedAt", audit.meta_json AS "auditMetaJson"
       FROM credit_ledger l JOIN users u ON u.id=l.user_id
       LEFT JOIN LATERAL (
         SELECT a.action, actor.email AS actor_email, a.created_at, a.meta_json
         FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id
         WHERE a.action='credits.adjusted' AND a.target_type='user' AND a.target_id=l.user_id
           AND a.meta_json->>'ledgerId'=l.id
         ORDER BY a.created_at DESC,a.id DESC LIMIT 1
       ) audit ON TRUE
       ORDER BY l.created_at DESC,l.id DESC LIMIT $1`,
      [limit],
    );
    return c.json({ ok: true, entries: rows.rows });
  }
  const rows = state.sqlite.prepare(
    `SELECT l.id,l.created_at AS createdAt,l.user_id AS userId,u.email,l.type,l.source,l.amount,
      l.ref_type AS refType,l.ref_id AS refId,l.meta_json AS metaJson,
      (SELECT a.action FROM audit_log a WHERE a.action='credits.adjusted' AND a.target_type='user'
        AND a.target_id=l.user_id AND json_extract(a.meta_json,'$.ledgerId')=l.id
        ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS auditAction,
      (SELECT actor.email FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id
        WHERE a.action='credits.adjusted' AND a.target_type='user' AND a.target_id=l.user_id
          AND json_extract(a.meta_json,'$.ledgerId')=l.id
        ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS auditActorEmail,
      (SELECT a.created_at FROM audit_log a WHERE a.action='credits.adjusted' AND a.target_type='user'
        AND a.target_id=l.user_id AND json_extract(a.meta_json,'$.ledgerId')=l.id
        ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS auditCreatedAt,
      (SELECT a.meta_json FROM audit_log a WHERE a.action='credits.adjusted' AND a.target_type='user'
        AND a.target_id=l.user_id AND json_extract(a.meta_json,'$.ledgerId')=l.id
        ORDER BY a.created_at DESC,a.id DESC LIMIT 1) AS auditMetaJson
     FROM credit_ledger l JOIN users u ON u.id=l.user_id
     ORDER BY l.created_at DESC,l.id DESC LIMIT ?`,
  ).all(limit);
  return c.json({ ok: true, entries: rows });
});

admin.get("/credits/reconciliation", requirePermission("credits:adjust"), async (c) => {
  // Full-ledger aggregate only. Per-entry balance_after is intentionally not replayed:
  // PostgreSQL now() is transaction-start time, so timestamp ordering cannot prove commit order.
  const summarySql = `WITH per_user AS (
    SELECT user_id,
      SUM(CASE
        WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
        WHEN type IN ('reserve','purchase_plan') THEN -amount
        ELSE 0
      END)::bigint AS balance
    FROM credit_ledger
    GROUP BY user_id
  )
  SELECT
    (SELECT COUNT(*) FROM credit_ledger)::bigint AS "totalEntries",
    (SELECT COUNT(*) FROM users)::bigint AS "totalUsers",
    (SELECT COUNT(*) FROM per_user WHERE balance < 0)::bigint AS "negativeBalanceUsers",
    (SELECT COUNT(*) FROM credit_ledger WHERE amount < 0 AND type <> 'adjust_admin')::bigint AS "invalidNegativeEntries",
    (SELECT COUNT(*) FROM credit_ledger WHERE type NOT IN ('grant_subscription','grant_purchase','reserve','consume','release','refund','adjust_admin','purchase_plan'))::bigint AS "unknownTypes",
    (SELECT COUNT(*) FROM credit_ledger WHERE type='adjust_admin')::bigint AS "adminAdjustments",
    (SELECT COUNT(*) FROM credit_ledger l WHERE l.type='adjust_admin' AND NOT EXISTS (
      SELECT 1 FROM audit_log a
      WHERE a.action='credits.adjusted' AND a.target_type='user' AND a.target_id=l.user_id
        AND a.meta_json->>'ledgerId'=l.id
    ))::bigint AS "adjustmentsMissingAudit"`;
  const sampleSql = `SELECT l.id,l.user_id AS "userId",u.email,l.amount,l.created_at AS "createdAt",
      l.meta_json AS "metaJson"
    FROM credit_ledger l JOIN users u ON u.id=l.user_id
    WHERE l.type='adjust_admin' AND NOT EXISTS (
      SELECT 1 FROM audit_log a
      WHERE a.action='credits.adjusted' AND a.target_type='user' AND a.target_id=l.user_id
        AND a.meta_json->>'ledgerId'=l.id
    )
    ORDER BY l.created_at DESC,l.id DESC LIMIT 100`;
  const negativeSql = `SELECT l.user_id AS "userId",u.email,
      SUM(CASE
        WHEN l.type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN l.amount
        WHEN l.type IN ('reserve','purchase_plan') THEN -l.amount
        ELSE 0
      END)::bigint AS balance
    FROM credit_ledger l JOIN users u ON u.id=l.user_id
    GROUP BY l.user_id,u.email
    HAVING SUM(CASE
      WHEN l.type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN l.amount
      WHEN l.type IN ('reserve','purchase_plan') THEN -l.amount
      ELSE 0
    END) < 0
    ORDER BY balance ASC,l.user_id ASC LIMIT 100`;
  if (isPg()) {
    const [summaryResult, missingResult, negativeResult] = await Promise.all([
      pg().query(summarySql),
      pg().query(sampleSql),
      pg().query(negativeSql),
    ]);
    const raw = summaryResult.rows[0] ?? {};
    const summary = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, Number(value ?? 0)]));
    return c.json({
      ok: true, readOnly: true, scope: "all_ledger_entries",
      summary, missingAuditSamples: missingResult.rows, negativeBalanceSamples: negativeResult.rows,
      balanceAfterReplay: "not_performed",
      balanceAfterNote: "No se reconstruye el orden histórico por created_at: PostgreSQL asigna now() al inicio de la transacción y ese orden no demuestra el orden de commit.",
    });
  }
  const summarySqlite = `WITH per_user AS (
    SELECT user_id,
      SUM(CASE
        WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
        WHEN type IN ('reserve','purchase_plan') THEN -amount
        ELSE 0
      END) AS balance
    FROM credit_ledger GROUP BY user_id
  )
  SELECT
    (SELECT COUNT(*) FROM credit_ledger) AS totalEntries,
    (SELECT COUNT(*) FROM users) AS totalUsers,
    (SELECT COUNT(*) FROM per_user WHERE balance < 0) AS negativeBalanceUsers,
    (SELECT COUNT(*) FROM credit_ledger WHERE amount < 0 AND type <> 'adjust_admin') AS invalidNegativeEntries,
    (SELECT COUNT(*) FROM credit_ledger WHERE type NOT IN ('grant_subscription','grant_purchase','reserve','consume','release','refund','adjust_admin','purchase_plan')) AS unknownTypes,
    (SELECT COUNT(*) FROM credit_ledger WHERE type='adjust_admin') AS adminAdjustments,
    (SELECT COUNT(*) FROM credit_ledger l WHERE l.type='adjust_admin' AND NOT EXISTS (
      SELECT 1 FROM audit_log a
      WHERE a.action='credits.adjusted' AND a.target_type='user' AND a.target_id=l.user_id
        AND json_extract(a.meta_json,'$.ledgerId')=l.id
    )) AS adjustmentsMissingAudit`;
  const sampleSqlite = `SELECT l.id,l.user_id AS userId,u.email,l.amount,l.created_at AS createdAt,l.meta_json AS metaJson
    FROM credit_ledger l JOIN users u ON u.id=l.user_id
    WHERE l.type='adjust_admin' AND NOT EXISTS (
      SELECT 1 FROM audit_log a
      WHERE a.action='credits.adjusted' AND a.target_type='user' AND a.target_id=l.user_id
        AND json_extract(a.meta_json,'$.ledgerId')=l.id
    )
    ORDER BY l.created_at DESC,l.id DESC LIMIT 100`;
  const negativeSqlite = `SELECT l.user_id AS userId,u.email,
      SUM(CASE
        WHEN l.type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN l.amount
        WHEN l.type IN ('reserve','purchase_plan') THEN -l.amount
        ELSE 0
      END) AS balance
    FROM credit_ledger l JOIN users u ON u.id=l.user_id
    GROUP BY l.user_id,u.email
    HAVING SUM(CASE
      WHEN l.type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN l.amount
      WHEN l.type IN ('reserve','purchase_plan') THEN -l.amount
      ELSE 0
    END) < 0
    ORDER BY balance ASC,l.user_id ASC LIMIT 100`;
  const summary = state.sqlite.prepare(summarySqlite).get();
  const missingAuditSamples = state.sqlite.prepare(sampleSqlite).all();
  const negativeBalanceSamples = state.sqlite.prepare(negativeSqlite).all();
  return c.json({
    ok: true, readOnly: true, scope: "all_ledger_entries",
    summary: Object.fromEntries(Object.entries(summary ?? {}).map(([key, value]) => [key, Number(value ?? 0)])),
    missingAuditSamples, negativeBalanceSamples,
    balanceAfterReplay: "not_performed",
    balanceAfterNote: "No se reconstruye el orden histórico por created_at porque no prueba el orden de commit.",
  });
});

admin.get("/credits/inference-reconciliation", requirePermission("credits:adjust"), async (c) => {
  // Reconcile inference-job state against its reservation/settlement ledger entries.
  // All queries are read-only and sample output is bounded to 100 rows.
  const checksSql = `WITH ledger_by_job AS (
    SELECT ref_id, user_id,
      COUNT(CASE WHEN type='reserve' THEN 1 END) AS reserve_count,
      MAX(CASE WHEN type='reserve' THEN amount END) AS reserved_amount,
      COUNT(CASE WHEN type='consume' THEN 1 END) AS consume_count,
      MAX(CASE WHEN type='consume' THEN amount END) AS consumed_amount,
      COUNT(CASE WHEN type='release' THEN 1 END) AS release_count,
      MAX(CASE WHEN type='release' THEN amount END) AS released_amount,
      SUM(CASE WHEN type IN ('reserve','consume','release') AND source <> 'system' THEN 1 ELSE 0 END) AS invalid_source_count
    FROM credit_ledger
    WHERE ref_type='gpu_job' AND type IN ('reserve','consume','release')
    GROUP BY ref_id,user_id
  ), job_checks AS (
    SELECT j.id AS job_id,j.user_id,j.status,j.reserved_credits,j.consumed_credits,
      COALESCE(l.reserve_count,0) AS reserve_count,l.reserved_amount,
      COALESCE(l.consume_count,0) AS consume_count,l.consumed_amount,
      COALESCE(l.release_count,0) AS release_count,l.released_amount,
      COALESCE(l.invalid_source_count,0) AS invalid_source_count,
      CASE
        WHEN COALESCE(l.reserve_count,0) <> 1 OR l.reserved_amount <> j.reserved_credits THEN 'reservation_missing_or_mismatch'
        WHEN COALESCE(l.invalid_source_count,0) > 0 THEN 'lifecycle_entry_wrong_source'
        WHEN j.status='succeeded' AND (
          COALESCE(j.consumed_credits,0) < 0 OR COALESCE(j.consumed_credits,0) > j.reserved_credits OR
          COALESCE(l.consume_count,0) <> CASE WHEN COALESCE(j.consumed_credits,0)>0 THEN 1 ELSE 0 END OR
          COALESCE(l.consumed_amount,0) <> COALESCE(j.consumed_credits,0) OR
          COALESCE(l.release_count,0) <> CASE WHEN j.reserved_credits-COALESCE(j.consumed_credits,0)>0 THEN 1 ELSE 0 END OR
          COALESCE(l.released_amount,0) <> j.reserved_credits-COALESCE(j.consumed_credits,0)
        ) THEN 'successful_job_settlement_mismatch'
        WHEN j.status IN ('failed','canceled') AND (
          COALESCE(l.consume_count,0) <> 0 OR COALESCE(l.release_count,0) <> 1 OR
          COALESCE(l.released_amount,0) <> j.reserved_credits
        ) THEN 'failed_or_canceled_release_mismatch'
        WHEN j.status IN ('reserved','queued','running') AND (
          COALESCE(l.consume_count,0) <> 0 OR COALESCE(l.release_count,0) <> 0
        ) THEN 'active_job_has_settlement'
        WHEN j.status NOT IN ('reserved','queued','running','succeeded','failed','canceled') THEN 'unknown_job_status'
        ELSE NULL
      END AS issue
    FROM gpu_jobs j
    LEFT JOIN ledger_by_job l ON l.ref_id=j.id AND l.user_id=j.user_id
  )
  SELECT job_id AS "jobId",user_id AS "userId",status,
    reserved_credits AS "reservedCredits",consumed_credits AS "consumedCredits",
    reserve_count AS "reserveCount",reserved_amount AS "ledgerReserved",
    consume_count AS "consumeCount",consumed_amount AS "ledgerConsumed",
    release_count AS "releaseCount",released_amount AS "ledgerReleased",
    invalid_source_count AS "invalidSourceCount",issue
  FROM job_checks`;
  const summarySql = `WITH job_checks AS (${checksSql})
    SELECT COUNT(*) AS "totalJobs",
      SUM(CASE WHEN issue IS NOT NULL THEN 1 ELSE 0 END) AS "jobsWithIssues",
      SUM(CASE WHEN issue='reservation_missing_or_mismatch' THEN 1 ELSE 0 END) AS "reservationIssues",
      SUM(CASE WHEN issue='successful_job_settlement_mismatch' THEN 1 ELSE 0 END) AS "successfulSettlementIssues",
      SUM(CASE WHEN issue='failed_or_canceled_release_mismatch' THEN 1 ELSE 0 END) AS "failedReleaseIssues",
      SUM(CASE WHEN issue='active_job_has_settlement' THEN 1 ELSE 0 END) AS "activeSettlementIssues",
      SUM(CASE WHEN issue='lifecycle_entry_wrong_source' THEN 1 ELSE 0 END) AS "wrongSourceIssues",
      SUM(CASE WHEN issue='unknown_job_status' THEN 1 ELSE 0 END) AS "unknownStatusIssues"
    FROM job_checks`;
  const sampleSql = `WITH job_checks AS (${checksSql})
    SELECT * FROM job_checks WHERE issue IS NOT NULL ORDER BY job_id LIMIT 100`;
  const orphanSql = `SELECT COUNT(*) AS "orphanLifecycleEntries"
    FROM credit_ledger l
    WHERE l.ref_type='gpu_job' AND l.type IN ('reserve','consume','release')
      AND NOT EXISTS (SELECT 1 FROM gpu_jobs j WHERE j.id=l.ref_id AND j.user_id=l.user_id)`;
  // Real provider cost captured from the settlement result (worker-measured or
  // provider-reported). It is informational: customer credits stay the quote.
  const billingSql = isPg()
    ? `SELECT COUNT(CASE WHEN jsonb_typeof(meta_json->'billing'->'providerCostUsd')='number' THEN 1 END) AS "measuredJobs",
         COALESCE(SUM(CASE WHEN jsonb_typeof(meta_json->'billing'->'providerCostUsd')='number'
           THEN (meta_json->'billing'->>'providerCostUsd')::numeric ELSE 0 END),0) AS "providerCostUsd"
       FROM credit_ledger WHERE type='consume' AND ref_type='gpu_job'`
    : `SELECT COUNT(json_extract(meta_json,'$.billing.providerCostUsd')) AS "measuredJobs",
         COALESCE(SUM(CAST(json_extract(meta_json,'$.billing.providerCostUsd') AS REAL)),0) AS "providerCostUsd"
       FROM credit_ledger WHERE type='consume' AND ref_type='gpu_job'
         AND json_extract(meta_json,'$.billing.providerCostUsd') IS NOT NULL`;
  if (isPg()) {
    const [summaryResult, sampleResult, orphanResult, billingResult] = await Promise.all([
      pg().query(summarySql), pg().query(sampleSql), pg().query(orphanSql), pg().query(billingSql),
    ]);
    const summary = Object.fromEntries(Object.entries(summaryResult.rows[0] ?? {}).map(([key,value]) => [key, Number(value ?? 0)]));
    summary.orphanLifecycleEntries = Number(orphanResult.rows[0]?.orphanLifecycleEntries ?? 0);
    summary.providerMeasuredJobs = Number(billingResult.rows[0]?.measuredJobs ?? 0);
    summary.providerCostUsd = Number(billingResult.rows[0]?.providerCostUsd ?? 0);
    return c.json({ ok:true, readOnly:true, scope:"all_inference_jobs", summary, issueSamples:sampleResult.rows, sampleLimit:100 });
  }
  const summaryRow = state.sqlite.prepare(summarySql).get();
  const issueSamples = state.sqlite.prepare(sampleSql).all();
  const orphanRow = state.sqlite.prepare(orphanSql).get();
  const billingRow = state.sqlite.prepare(billingSql).get();
  const summary = Object.fromEntries(Object.entries(summaryRow ?? {}).map(([key,value]) => [key, Number(value ?? 0)]));
  summary.orphanLifecycleEntries = Number(orphanRow?.orphanLifecycleEntries ?? 0);
  summary.providerMeasuredJobs = Number(billingRow?.measuredJobs ?? 0);
  summary.providerCostUsd = Number(billingRow?.providerCostUsd ?? 0);
  return c.json({ ok:true, readOnly:true, scope:"all_inference_jobs", summary, issueSamples, sampleLimit:100 });
});

admin.get("/inference/overview", requirePermission("admin:read"), async (c) => {
  const limitRaw = Number(c.req.query("limit") ?? 100);
  if (!Number.isFinite(limitRaw) || limitRaw < 1 || limitRaw > 500) {
    return c.json({ ok: false, error: "invalid_limit", ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}) }, 400);
  }
  const status = c.req.query("status");
  const overview = await buildInferenceOverview({ limit: limitRaw, status });
  return c.json({ ...overview, ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}) });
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
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    return c.json({ ok: false, error: "invalid_limit" }, 400);
  }
  if (!isPg()) return c.json({ ok: false, error: "crypto_reconciliation_requires_postgres" }, 503);

  // Read-only: match each subscription grant to this invoice's exact on-chain tx idempotency key.
  // amount_usd_cents is copied from the invoice at receipt creation; it is not an independent
  // chain amount measurement, so this diagnostic deliberately does not compare those values.
  const rows = (await pg().query(
    `SELECT
      i.id AS "invoiceId",
      i.user_id AS "userId",
      u.email,
      i.kind AS "invoiceKind",
      i.status AS "invoiceStatus",
      i.amount_cents AS "invoiceAmountCents",
      i.currency,
      i.created_at AS "invoiceCreatedAt",
      i.paid_at AS "paidAt",
      i.meta_json->>'subscriptionId' AS "subscriptionId",
      CASE
        WHEN COALESCE(i.meta_json->>'credits', '') ~ '^[0-9]+$'
        THEN (i.meta_json->>'credits')::bigint
        ELSE NULL
      END AS "expectedCredits",
      (COALESCE(i.meta_json->>'credits', '') ~ '^[0-9]+$') AS "creditsMetadataValid",
      r.id AS "receiptId",
      r.status AS "receiptStatus",
      r.network,
      r.asset,
      r.tx_hash AS "txHash",
      r.confirmations,
      r.block_number AS "blockNumber",
      r.verified_at AS "verifiedAt",
      s.status AS "subscriptionStatus",
      s.current_period_end AS "subscriptionPeriodEnd",
      COALESCE(g.grant_count, 0)::int AS "subscriptionGrantCount",
      COALESCE(g.granted_credits, 0)::bigint AS "grantedCredits",
      COALESCE(audit.events, '[]'::jsonb) AS "auditEvents"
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
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(
        jsonb_build_object(
          'action', a.action,
          'actorEmail', actor.email,
          'createdAt', a.created_at,
          'network', a.meta_json->>'network',
          'asset', a.meta_json->>'asset',
          'confirmations', a.meta_json->>'confirmations',
          'providerStatus', a.meta_json->>'providerStatus',
          'reason', a.meta_json->>'reason'
        ) ORDER BY a.created_at ASC, a.id ASC
      ) AS events
      FROM (
        SELECT id, actor_user_id, action, meta_json, created_at
        FROM audit_log
        WHERE target_type = 'invoice' AND target_id = i.id
        ORDER BY created_at ASC, id ASC
        LIMIT 20
      ) a
      LEFT JOIN users actor ON actor.id = a.actor_user_id
    ) audit ON TRUE
    WHERE i.provider = 'trust_wallet'
      AND i.kind = 'subscription'
      AND i.status IN ('pending', 'paid')
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT $1`,
    [limit],
  )).rows;

  const items = rows.map((row: any) => {
    const issues: string[] = [];
    const invoiceStatus = String(row.invoiceStatus);
    const receiptStatus = row.receiptStatus == null ? null : String(row.receiptStatus);
    const expectedCredits = row.expectedCredits == null ? null : Number(row.expectedCredits);

    if (row.receiptId && String(row.currency).toUpperCase() !== "USD") issues.push("unsupported_invoice_currency");
    if (receiptStatus === "rejected") issues.push("receipt_rejected");
    if (receiptStatus === "confirmed" && invoiceStatus !== "paid") issues.push("receipt_confirmed_invoice_unpaid");
    if (invoiceStatus === "paid" && !row.receiptId) issues.push("paid_invoice_missing_receipt");
    if (invoiceStatus === "paid" && row.receiptId && receiptStatus !== "confirmed") issues.push("paid_invoice_receipt_not_confirmed");
    if (invoiceStatus === "paid" && !row.subscriptionStatus) issues.push("paid_subscription_missing");
    if (invoiceStatus === "paid" && row.creditsMetadataValid !== true) issues.push("invalid_credit_metadata");
    if (invoiceStatus === "paid" && row.creditsMetadataValid === true &&
        (expectedCredits! > 0
          ? Number(row.subscriptionGrantCount ?? 0) !== 1 || Number(row.grantedCredits ?? 0) !== expectedCredits
          : Number(row.subscriptionGrantCount ?? 0) !== 0 || Number(row.grantedCredits ?? 0) !== 0)) {
      issues.push("subscription_credit_grant_mismatch");
    }

    const reconciliationStatus = issues.length ? issues[0]
      : invoiceStatus === "pending" && !receiptStatus ? "awaiting_receipt"
      : invoiceStatus === "pending" && receiptStatus === "pending" ? "awaiting_confirmations"
      : "consistent";
    return { ...row, issues, reconciliationStatus };
  });

  const summary = items.reduce((acc: Record<string, number>, row: any) => {
    const key = row.issues.length ? "attention" : row.reconciliationStatus;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  return c.json({ ok: true, readOnly: true, count: items.length, summary, reconciliations: items });
});

admin.post("/invoices/:id/reconcile", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  if (!z.string().uuid().safeParse(invoiceId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const authorization = z.object({
    authorizeLatePayment: z.boolean().optional(),
    reason: z.string().trim().min(3).max(500).optional(),
  }).strict().safeParse(bodyRes.data ?? {});
  if (!authorization.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  let invoice: any;
  if (isPg()) {
    invoice = (await pg().query(`SELECT * FROM invoices WHERE id=$1 LIMIT 1`, [invoiceId])).rows[0];
  } else {
    invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  }
  if (!invoice) return c.json({ ok: false, error: "invoice_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const providerInvoiceId = invoice.provider_invoice_id ?? invoice.providerInvoiceId;
  if (invoice.provider !== "qvapay" || !providerInvoiceId) return c.json({ ok: false, error: "invoice_provider_reference_missing", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  const latePayment = invoice.status === "canceled";
  if (invoice.status !== "pending" && !latePayment) return c.json({ ok: false, error: "invoice_not_reconcilable", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  if (latePayment && (authorization.data.authorizeLatePayment !== true || !authorization.data.reason)) {
    return c.json({ ok: false, error: "late_payment_requires_explicit_authorization_and_reason", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  }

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
  if (latePayment && String(transaction.status).trim().toLowerCase() !== "paid") {
    return c.json({ ok: false, error: "late_payment_provider_status_not_paid", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }

  // A canceled invoice can be reopened only after an administrator explicitly
  // authorizes it and the authenticated provider lookup proves a matching payment.
  // Persist the authorization and its reason before entering the shared settlement
  // processor; the invoice/ledger transition itself remains atomic in the webhook.
  if (latePayment) {
    const actorId = c.get("user").id;
    const reason = authorization.data.reason!;
    const authorizedAt = new Date();
    if (isPg()) {
      const transition = await tx(async (cx) => {
        const current = (await cx.query("SELECT id,status,meta_json FROM invoices WHERE id=$1 FOR UPDATE", [invoiceId])).rows[0];
        if (!current) return "not_found" as const;
        if (String(current.status) === "pending") return "already_authorized" as const;
        if (String(current.status) !== "canceled") return "state_conflict" as const;
        const currentMeta = current.meta_json && typeof current.meta_json === "object" ? current.meta_json
          : current.meta_json ? JSON.parse(String(current.meta_json)) : {};
        const authorizationMeta = {
          ...currentMeta,
          qvapayLatePaymentAuthorization: {
            actorId, reason, authorizedAt: authorizedAt.toISOString(),
            providerInvoiceId: String(transaction.uuid), providerStatus: "paid",
            verifiedAmountCents: expectedCents,
          },
        };
        await cx.query("UPDATE invoices SET status='pending',meta_json=$1::jsonb WHERE id=$2 AND status='canceled'",
          [JSON.stringify(authorizationMeta), invoiceId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'qvapay.late_payment_authorized','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, invoiceId, JSON.stringify({
            providerInvoiceId: String(transaction.uuid), providerStatus: "paid",
            verifiedAmountCents: expectedCents, reason,
          }), authorizedAt],
        );
        return "authorized" as const;
      });
      if (transition === "not_found") return c.json({ ok: false, error: "invoice_not_found" }, 404);
      if (transition === "state_conflict") return c.json({ ok: false, error: "invoice_state_conflict" }, 409);
    } else {
      const transition = state.sqlite.transaction(() => {
        const current = state.sqlite.prepare("SELECT id,status,meta_json FROM invoices WHERE id=?").get(invoiceId) as any;
        if (!current) return "not_found" as const;
        if (String(current.status) === "pending") return "already_authorized" as const;
        if (String(current.status) !== "canceled") return "state_conflict" as const;
        const currentMeta = current.meta_json ? JSON.parse(String(current.meta_json)) : {};
        const authorizationMeta = {
          ...currentMeta,
          qvapayLatePaymentAuthorization: {
            actorId, reason, authorizedAt: authorizedAt.toISOString(),
            providerInvoiceId: String(transaction.uuid), providerStatus: "paid",
            verifiedAmountCents: expectedCents,
          },
        };
        state.sqlite.prepare("UPDATE invoices SET status='pending',meta_json=? WHERE id=? AND status='canceled'")
          .run(JSON.stringify(authorizationMeta), invoiceId);
        state.sqlite.prepare(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES(?,?,?,?,?,?,?)`,
        ).run(randomUUID(), actorId, "qvapay.late_payment_authorized", "invoice", invoiceId,
          JSON.stringify({ providerInvoiceId: String(transaction.uuid), providerStatus: "paid", verifiedAmountCents: expectedCents, reason }),
          authorizedAt.getTime());
        return "authorized" as const;
      }).immediate();
      if (transition === "not_found") return c.json({ ok: false, error: "invoice_not_found" }, 404);
      if (transition === "state_conflict") return c.json({ ok: false, error: "invoice_state_conflict" }, 409);
    }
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

admin.get("/qvapay/reconciliation-state", requirePermission("billing:manage"), async (c) => {
  const enabled = /^(1|true|yes)$/i.test(process.env.AXYRON_QVAPAY_RECONCILIATION_ENABLED ?? "");
  const configured = Boolean(process.env.QVPAY_APP_ID?.trim() && process.env.QVPAY_APP_SECRET?.trim());
  if (isPg()) {
    const summary = (await pg().query(
      "SELECT status,COUNT(*)::int AS count FROM qvapay_reconciliation_state GROUP BY status ORDER BY status",
    )).rows;
    const items = (await pg().query(
      `SELECT s.invoice_id AS "invoiceId",s.status,s.provider_status AS "providerStatus",
              s.attempts,s.next_attempt_at AS "nextAttemptAt",s.last_checked_at AS "lastCheckedAt",
              s.reconciled_at AS "reconciledAt",s.last_error AS "lastError",s.updated_at AS "updatedAt"
       FROM qvapay_reconciliation_state s
       ORDER BY s.updated_at DESC,s.invoice_id ASC LIMIT 100`,
    )).rows;
    return c.json({ ok: true, enabled, credentialsConfigured: configured, summary, items });
  }
  const summary = state.sqlite.prepare(
    "SELECT status,COUNT(*) AS count FROM qvapay_reconciliation_state GROUP BY status ORDER BY status",
  ).all();
  const items = state.sqlite.prepare(
    `SELECT invoice_id AS invoiceId,status,provider_status AS providerStatus,
            attempts,next_attempt_at AS nextAttemptAt,last_checked_at AS lastCheckedAt,
            reconciled_at AS reconciledAt,last_error AS lastError,updated_at AS updatedAt
     FROM qvapay_reconciliation_state ORDER BY updated_at DESC,invoice_id ASC LIMIT 100`,
  ).all();
  return c.json({ ok: true, enabled, credentialsConfigured: configured, summary, items });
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

const planFeaturesSchema = z.array(z.string().trim().min(1).max(200)).max(50);
const planDateSchema = z.union([z.string().min(1), z.number()]);

function parseOfferDate(value: string | number): Date | null {
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function normalizePlanRow(row: any) {
  return {
    name: String(row.name),
    description: row.description ?? null,
    priceCents: num(row.price_cents ?? row.priceCents),
    currency: String(row.currency ?? "USD"),
    interval: String(row.interval ?? "month"),
    includedCredits: num(row.included_credits ?? row.includedCredits),
    active: row.active === true || row.active === 1,
    contractable: row.contractable === true || row.contractable === 1,
    sortOrder: num(row.sort_order ?? row.sortOrder),
    productKey: row.product_key ?? row.productKey ?? null,
    features: parseFeatures(row.features_json ?? row.featuresJson),
  };
}

function planChanges(before: ReturnType<typeof normalizePlanRow>, after: ReturnType<typeof normalizePlanRow>) {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after) as Array<keyof ReturnType<typeof normalizePlanRow>>) {
    const a = JSON.stringify(before[key]);
    const b = JSON.stringify(after[key]);
    if (a !== b) changes[key] = { from: before[key], to: after[key] };
  }
  return changes;
}

function planSellabilityError(merged: { active: boolean; contractable: boolean; includedCredits: number; interval: string }): string | null {
  if (!merged.contractable) return null;
  if (!merged.active) return "plan_contractable_requires_published";
  if (merged.includedCredits <= 0) return "plan_contractable_requires_credits";
  return null;
}

admin.post("/plans", requirePermission("billing:manage"), async (c) => {
  const rid = c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {};
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const parsed = z.object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(2000).nullable().optional(),
    priceCents: z.number().int().min(1).max(10000000),
    currency: z.enum(["USD"]).default("USD"),
    interval: z.enum(["month", "year"]).default("month"),
    includedCredits: z.number().int().min(0).max(1000000).default(0),
    active: z.boolean().default(false),
    contractable: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(100000).default(0),
    productKey: z.string().trim().max(120).nullable().optional(),
    features: planFeaturesSchema.optional(),
    reason: z.string().trim().min(3).max(500).optional(),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const sellability = planSellabilityError(parsed.data);
  if (sellability) return c.json({ ok: false, error: sellability, ...rid }, 409);
  const id = randomUUID(); const now = new Date();
  const productKey = parsed.data.productKey ?? parsed.data.name.toLowerCase();
  const featuresJson = parsed.data.features ? JSON.stringify(parsed.data.features) : null;
  if (isPg()) await tx(async (cx) => {
    await cx.query(
      `INSERT INTO plans(id,name,description,price_cents,currency,interval,included_credits,active,contractable,sort_order,product_key,features_json,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)`,
      [id, parsed.data.name, parsed.data.description ?? null, parsed.data.priceCents, parsed.data.currency, parsed.data.interval, parsed.data.includedCredits, parsed.data.active, parsed.data.contractable, parsed.data.sortOrder, productKey, featuresJson, now],
    );
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.created','plan',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, id, JSON.stringify({ ...parsed.data, productKey }), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(plans).values({
        id, name: parsed.data.name, description: parsed.data.description ?? null,
        priceCents: parsed.data.priceCents, currency: parsed.data.currency, interval: parsed.data.interval,
        includedCredits: parsed.data.includedCredits, active: parsed.data.active,
        contractable: parsed.data.contractable, sortOrder: parsed.data.sortOrder,
        productKey, featuresJson, createdAt: now,
      }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan.created", targetType: "plan", targetId: id, metaJson: JSON.stringify({ ...parsed.data, productKey }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...rid }, 201);
});

admin.post("/subscriptions/assign", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ userId: z.string().uuid(), planId: z.string().min(1), status: z.enum(["active", "past_due", "canceled", "expired"]).default("active"), periodDays: z.number().int().min(1).max(366).default(30) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const now = new Date(); const id = randomUUID();
  try {
    if (isPg()) {
      await tx(async (cx) => {
        // Keep the same account-first lock order used by checkout and settlement.
        const accountLock = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [parsed.data.userId]);
        if (accountLock.rowCount !== 1) throw new Error("subscription_user_not_found");
        // Lock the plan while validating and assigning it. This closes the race
        // where another admin unpublishes a plan after validation but before insert.
        const plan = (await cx.query("SELECT * FROM plans WHERE id=$1 LIMIT 1 FOR UPDATE", [parsed.data.planId])).rows[0];
        if (!plan) throw new Error("plan_not_found");
        if (plan.active !== true || plan.contractable !== true || Number(plan.included_credits) <= 0) {
          throw new Error("plan_not_assignable");
        }
        if (String(plan.interval).toLowerCase() === "year") throw new Error("annual_subscription_requires_paid_invoice");
        if (String(plan.interval).toLowerCase() === "year" && parsed.data.periodDays !== 365) {
          throw new Error("annual_subscription_requires_365_days");
        }
        if (parsed.data.status === "active") {
          await cx.query(
            "UPDATE subscriptions SET status='expired' WHERE user_id=$1 AND status IN ('active','past_due')",
            [parsed.data.userId],
          );
        }
        await cx.query(
          "INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at) VALUES($1,$2,$3,$4,$5,$6)",
          [id, parsed.data.userId, plan.id, parsed.data.status, new Date(now.getTime() + parsed.data.periodDays * 86400_000), now],
        );
        await cx.query(
          "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.assigned','subscription',$3,$4::jsonb,$5)",
          [randomUUID(), c.get("user").id, id, JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), now],
        );
        if (parsed.data.status === "active") {
          await cx.query(
            "INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_subscription','subscription',$3,'subscription',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING",
            [randomUUID(), parsed.data.userId, Number(plan.included_credits), id, `sub-grant:${id}`, now],
          );
        }
      });
    } else {
      state.sqlite.transaction(() => {
        // BEGIN IMMEDIATE serializes the plan check with competing admin edits.
        const plan = state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
        if (!plan) throw new Error("plan_not_found");
        if (!(plan.active === true || plan.active === 1) || !(plan.contractable === true || plan.contractable === 1) || Number(plan.includedCredits) <= 0) {
          throw new Error("plan_not_assignable");
        }
        if (String(plan.interval).toLowerCase() === "year") throw new Error("annual_subscription_requires_paid_invoice");
        if (String(plan.interval).toLowerCase() === "year" && parsed.data.periodDays !== 365) {
          throw new Error("annual_subscription_requires_365_days");
        }
        const targetUser = state.db.select({ id: users.id }).from(users).where(eq(users.id, parsed.data.userId)).get();
        if (!targetUser) throw new Error("subscription_user_not_found");
        if (parsed.data.status === "active") {
          state.db.update(subscriptions).set({ status: "expired" })
            .where(and(eq(subscriptions.userId, parsed.data.userId), inArray(subscriptions.status, ["active", "past_due"]))).run();
        }
        state.db.insert(subscriptions).values({
          id, userId: parsed.data.userId, planId: plan.id, status: parsed.data.status,
          currentPeriodEnd: new Date(now.getTime() + parsed.data.periodDays * 86400_000), createdAt: now,
        }).run();
        if (parsed.data.status === "active") {
          addLedger(state.db, {
            userId: parsed.data.userId, type: "grant_subscription", source: "subscription",
            amount: plan.includedCredits, refType: "subscription", refId: id, idempotencyKey: `sub-grant:${id}`,
          });
        }
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: c.get("user").id, action: "subscription.assigned",
          targetType: "subscription", targetId: id,
          metaJson: JSON.stringify({ planId: plan.id, userId: parsed.data.userId, status: parsed.data.status }), createdAt: now,
        }).run();
      }).immediate();
    }
  } catch (error) {
    const code = String((error as Error)?.message ?? "");
    if (code === "plan_not_found" || code === "subscription_user_not_found") {
      return c.json({ ok: false, error: code, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    }
    if (code === "plan_not_assignable" || code === "annual_subscription_requires_365_days" || code === "annual_subscription_requires_paid_invoice") {
      return c.json({ ok: false, error: code, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    }
    throw error;
  }
  return c.json({ ok: true, id, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

// Edit a catalog plan. Prices/metadata are admin-editable; existing invoices keep
// their own amount snapshot, so historical charges are never rewritten.
admin.patch("/plans/:id", requirePermission("billing:manage"), async (c) => {
  const rid = c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {};
  const planId = c.req.param("id");
  if (!planId || planId.length > 128) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const parsed = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    priceCents: z.number().int().min(1).max(10000000).optional(),
    currency: z.enum(["USD"]).optional(),
    interval: z.enum(["month", "year"]).optional(),
    includedCredits: z.number().int().min(0).max(1000000).optional(),
    active: z.boolean().optional(),
    contractable: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
    productKey: z.string().trim().max(120).nullable().optional(),
    features: planFeaturesSchema.optional(),
    reason: z.string().trim().min(3).max(500).optional(),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const { reason, ...provided } = parsed.data;
  if (Object.keys(provided).length === 0) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const actor = c.get("user"); const now = new Date();
  try {
    let changes: Record<string, { from: unknown; to: unknown }> = {};
    const apply = (row: any) => {
      const before = normalizePlanRow(row);
      const after = { ...before, ...provided } as ReturnType<typeof normalizePlanRow>;
      if (after.description === undefined) after.description = before.description;
      if (after.productKey === undefined) after.productKey = before.productKey;
      if (after.features === undefined) after.features = before.features;
      // Unpublishing a plan always removes the sell gate; re-enabling requires an explicit set.
      if (!after.active) after.contractable = false;
      const sellability = planSellabilityError(after);
      if (sellability) throw new Error(sellability);
      changes = planChanges(before, after);
      return { before, after };
    };
    let result: any = null;
    if (isPg()) {
      result = await tx(async (cx) => {
        const row = (await cx.query(`SELECT * FROM plans WHERE id=$1 LIMIT 1 FOR UPDATE`, [planId])).rows[0];
        if (!row) throw new Error("plan_not_found");
        const { before, after } = apply(row);
        if (!Object.keys(changes).length) return { changed: false, plan: row };
        await cx.query(
          `UPDATE plans SET name=$1,description=$2,price_cents=$3,currency=$4,interval=$5,included_credits=$6,active=$7,contractable=$8,sort_order=$9,product_key=$10,features_json=$11::jsonb WHERE id=$12`,
          [after.name, after.description, after.priceCents, after.currency, after.interval, after.includedCredits, after.active, after.contractable, after.sortOrder, after.productKey, JSON.stringify(after.features), planId],
        );
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan.updated','plan',$3,$4::jsonb,$5)`,
          [randomUUID(), actor.id, planId, JSON.stringify({ changes, before, after, ...(reason ? { reason } : {}) }), now]);
        return { changed: true, before, after };
      });
    } else {
      result = state.sqlite.transaction(() => {
        const row = state.db.select().from(plans).where(eq(plans.id, planId)).get();
        if (!row) throw new Error("plan_not_found");
        const { before, after } = apply(row);
        if (!Object.keys(changes).length) return { changed: false, plan: row };
        state.db.update(plans).set({
          name: after.name, description: after.description, priceCents: after.priceCents, currency: after.currency,
          interval: after.interval as "month" | "year", includedCredits: after.includedCredits, active: after.active,
          contractable: after.contractable, sortOrder: after.sortOrder, productKey: after.productKey,
          featuresJson: JSON.stringify(after.features),
        }).where(eq(plans.id, planId)).run();
        state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: actor.id, action: "plan.updated", targetType: "plan", targetId: planId,
          metaJson: JSON.stringify({ changes, before, after, ...(reason ? { reason } : {}) }), createdAt: now }).run();
        return { changed: true, before, after };
      }).immediate();
    }
    return c.json({ ok: true, id: planId, changed: result.changed, changes, plan: result.after ?? result.plan, ...rid });
  } catch (error) {
    const code = String((error as Error)?.message ?? "");
    if (code === "plan_not_found") return c.json({ ok: false, error: code, ...rid }, 404);
    if (["plan_contractable_requires_published", "plan_contractable_requires_credits"].includes(code)) {
      return c.json({ ok: false, error: code, ...rid }, 409);
    }
    throw error;
  }
});

// --- Offers / promotions ---------------------------------------------------
// Offers are admin-managed, time-boxed discounts. The backend resolver applies
// the promotion; the client never sends an authoritative price.

admin.get("/offers", requirePermission("billing:manage"), async (c) => {
  if (isPg()) {
    const r = await pg().query(
      `SELECT o.*, p.name AS plan_name, p.price_cents AS plan_price_cents, p.currency AS plan_currency, p.interval AS plan_interval
       FROM plan_offers o JOIN plans p ON p.id=o.plan_id ORDER BY o.created_at DESC`,
    );
    return c.json({ ok: true, offers: r.rows });
  }
  const rows = state.db.select().from(planOffers).orderBy(desc(planOffers.createdAt)).all();
  const planRows = state.db.select().from(plans).all();
  return c.json({
    ok: true,
    offers: rows.map((o: any) => {
      const p = planRows.find((plan: any) => plan.id === o.planId);
      return { ...o, planName: p?.name ?? null, planPriceCents: p?.priceCents ?? null, planCurrency: p?.currency ?? null, planInterval: p?.interval ?? null };
    }),
  });
});

const offerPatchShape = {
  label: z.string().trim().min(1).max(160).optional(),
  promoPriceCents: z.number().int().min(1).max(10000000).optional(),
  discountType: z.enum(["percent", "fixed"]).optional(),
  discountValue: z.number().int().min(0).max(10000000).optional(),
  startsAt: planDateSchema.optional(),
  endsAt: planDateSchema.optional(),
  active: z.boolean().optional(),
  code: z.string().trim().min(1).max(64).nullable().optional(),
  maxRedemptions: z.number().int().min(1).max(1000000).nullable().optional(),
  reason: z.string().trim().min(3).max(500).optional(),
} as const;

function validateOfferWindow(startsAt: Date, endsAt: Date, promoPriceCents: number, planPriceCents: number): string | null {
  if (startsAt.getTime() >= endsAt.getTime()) return "offer_window_invalid";
  if (promoPriceCents >= planPriceCents) return "promo_price_must_be_below_plan_price";
  return null;
}

admin.post("/offers", requirePermission("billing:manage"), async (c) => {
  const rid = c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {};
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const parsed = z.object({
    planId: z.string().min(1).max(128),
    label: z.string().trim().min(1).max(160),
    promoPriceCents: z.number().int().min(1).max(10000000),
    discountType: z.enum(["percent", "fixed"]).default("fixed"),
    discountValue: z.number().int().min(0).max(10000000).default(0),
    startsAt: planDateSchema,
    endsAt: planDateSchema,
    active: z.boolean().default(true),
    code: z.string().trim().min(1).max(64).nullable().optional(),
    maxRedemptions: z.number().int().min(1).max(1000000).nullable().optional(),
    reason: z.string().trim().min(3).max(500).optional(),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const startsAt = parseOfferDate(parsed.data.startsAt);
  const endsAt = parseOfferDate(parsed.data.endsAt);
  if (!startsAt || !endsAt) return c.json({ ok: false, error: "invalid_offer_dates", ...rid }, 400);
  const plan = isPg()
    ? (await pg().query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [parsed.data.planId])).rows[0]
    : state.db.select().from(plans).where(eq(plans.id, parsed.data.planId)).get();
  if (!plan) return c.json({ ok: false, error: "plan_not_found", ...rid }, 404);
  const planPriceCents = num(plan.price_cents ?? plan.priceCents);
  const invalid = validateOfferWindow(startsAt, endsAt, parsed.data.promoPriceCents, planPriceCents);
  if (invalid) return c.json({ ok: false, error: invalid, ...rid }, 409);
  const id = randomUUID(); const now = new Date();
  const code = parsed.data.code ?? null;
  const maxRedemptions = parsed.data.maxRedemptions ?? null;
  if (isPg()) await tx(async (cx) => {
    await cx.query(
      `INSERT INTO plan_offers(id,plan_id,label,promo_price_cents,original_price_cents,discount_type,discount_value,starts_at,ends_at,active,code,max_redemptions,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)`,
      [id, parsed.data.planId, parsed.data.label, parsed.data.promoPriceCents, planPriceCents, parsed.data.discountType, parsed.data.discountValue, startsAt, endsAt, parsed.data.active, code, maxRedemptions, now],
    );
    await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan_offer.created','plan_offer',$3,$4::jsonb,$5)`,
      [randomUUID(), c.get("user").id, id, JSON.stringify({ ...parsed.data, originalPriceCents: planPriceCents }), now]);
  });
  else {
    state.sqlite.transaction(() => {
      state.db.insert(planOffers).values({
        id, planId: parsed.data.planId, label: parsed.data.label, promoPriceCents: parsed.data.promoPriceCents,
        originalPriceCents: planPriceCents, discountType: parsed.data.discountType, discountValue: parsed.data.discountValue,
        startsAt, endsAt, active: parsed.data.active, code, maxRedemptions, createdAt: now, updatedAt: now,
      }).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan_offer.created", targetType: "plan_offer", targetId: id,
        metaJson: JSON.stringify({ ...parsed.data, originalPriceCents: planPriceCents }), createdAt: now }).run();
    }).immediate();
  }
  return c.json({ ok: true, id, ...rid }, 201);
});

admin.patch("/offers/:id", requirePermission("billing:manage"), async (c) => {
  const rid = c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {};
  const offerId = c.req.param("id");
  if (!offerId || offerId.length > 128) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const parsed = z.object(offerPatchShape).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const { reason, ...provided } = parsed.data;
  if (Object.keys(provided).length === 0) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const now = new Date();
  try {
    let changes: Record<string, { from: unknown; to: unknown }> = {};
    const apply = (row: any, planRow: any) => {
      const before = {
        label: row.label, promoPriceCents: num(row.promo_price_cents ?? row.promoPriceCents),
        discountType: row.discount_type ?? row.discountType, discountValue: num(row.discount_value ?? row.discountValue),
        startsAt: row.starts_at ?? row.startsAt, endsAt: row.ends_at ?? row.endsAt,
        active: row.active === true || row.active === 1, code: row.code ?? null,
        maxRedemptions: row.max_redemptions ?? row.maxRedemptions ?? null,
      };
      const startsAt = provided.startsAt != null ? parseOfferDate(provided.startsAt) : new Date(before.startsAt);
      const endsAt = provided.endsAt != null ? parseOfferDate(provided.endsAt) : new Date(before.endsAt);
      if (!startsAt || Number.isNaN(startsAt.getTime()) || !endsAt || Number.isNaN(endsAt.getTime())) throw new Error("invalid_offer_dates");
      const after = {
        label: provided.label ?? before.label,
        promoPriceCents: provided.promoPriceCents ?? before.promoPriceCents,
        discountType: provided.discountType ?? before.discountType,
        discountValue: provided.discountValue ?? before.discountValue,
        startsAt, endsAt,
        active: provided.active ?? before.active,
        code: provided.code === undefined ? before.code : provided.code,
        maxRedemptions: provided.maxRedemptions === undefined ? before.maxRedemptions : provided.maxRedemptions,
      };
      const planPriceCents = num(planRow.price_cents ?? planRow.priceCents);
      const invalid = validateOfferWindow(startsAt, endsAt, after.promoPriceCents, planPriceCents);
      if (invalid) throw new Error(invalid);
      changes = {};
      for (const key of Object.keys(after) as Array<keyof typeof after>) {
        const a = key === "startsAt" || key === "endsAt" ? new Date(before[key]).getTime() : before[key];
        const b = key === "startsAt" || key === "endsAt" ? after[key].getTime() : after[key];
        if (JSON.stringify(a) !== JSON.stringify(b)) changes[key] = { from: before[key], to: after[key] };
      }
      return { before, after };
    };
    let result: any = null;
    if (isPg()) {
      result = await tx(async (cx) => {
        const row = (await cx.query(`SELECT * FROM plan_offers WHERE id=$1 LIMIT 1 FOR UPDATE`, [offerId])).rows[0];
        if (!row) throw new Error("offer_not_found");
        const planRow = (await cx.query(`SELECT * FROM plans WHERE id=$1 LIMIT 1`, [row.plan_id])).rows[0];
        if (!planRow) throw new Error("plan_not_found");
        const { after } = apply(row, planRow);
        if (!Object.keys(changes).length) return { changed: false, offer: row };
        await cx.query(
          `UPDATE plan_offers SET label=$1,promo_price_cents=$2,discount_type=$3,discount_value=$4,starts_at=$5,ends_at=$6,active=$7,code=$8,max_redemptions=$9,updated_at=$10 WHERE id=$11`,
          [after.label, after.promoPriceCents, after.discountType, after.discountValue, after.startsAt, after.endsAt, after.active, after.code, after.maxRedemptions, now, offerId],
        );
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'plan_offer.updated','plan_offer',$3,$4::jsonb,$5)`,
          [randomUUID(), c.get("user").id, offerId, JSON.stringify({ changes, ...(reason ? { reason } : {}) }), now]);
        return { changed: true, after };
      });
    } else {
      result = state.sqlite.transaction(() => {
        const row = state.db.select().from(planOffers).where(eq(planOffers.id, offerId)).get();
        if (!row) throw new Error("offer_not_found");
        const planRow = state.db.select().from(plans).where(eq(plans.id, (row as any).planId)).get();
        if (!planRow) throw new Error("plan_not_found");
        const { after } = apply(row, planRow);
        if (!Object.keys(changes).length) return { changed: false, offer: row };
        state.db.update(planOffers).set({
          label: after.label, promoPriceCents: after.promoPriceCents, discountType: after.discountType as "percent" | "fixed",
          discountValue: after.discountValue, startsAt: after.startsAt, endsAt: after.endsAt, active: after.active,
          code: after.code, maxRedemptions: after.maxRedemptions, updatedAt: now,
        }).where(eq(planOffers.id, offerId)).run();
        state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "plan_offer.updated", targetType: "plan_offer", targetId: offerId,
          metaJson: JSON.stringify({ changes, ...(reason ? { reason } : {}) }), createdAt: now }).run();
        return { changed: true, after };
      }).immediate();
    }
    return c.json({ ok: true, id: offerId, changed: result.changed, changes, offer: result.after ?? result.offer, ...rid });
  } catch (error) {
    const code = String((error as Error)?.message ?? "");
    if (code === "offer_not_found" || code === "plan_not_found") return c.json({ ok: false, error: code, ...rid }, 404);
    if (["offer_window_invalid", "promo_price_must_be_below_plan_price", "invalid_offer_dates"].includes(code)) {
      return c.json({ ok: false, error: code, ...rid }, 409);
    }
    throw error;
  }
});

// Administrative cancellation of a subscription. Mirrors the owner-initiated cancel
// guards: a live renewal invoice blocks it so it cannot race a payment settlement.
admin.post("/subscriptions/:id/cancel", requirePermission("billing:manage"), async (c) => {
  const rid = c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {};
  const subscriptionId = c.req.param("id");
  if (!z.string().uuid().safeParse(subscriptionId).success) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const parsed = z.object({ reason: z.string().trim().min(3).max(500) }).strict().safeParse(bodyRes.data ?? {});
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...rid }, 400);
  const actor = c.get("user"); const now = new Date();
  let result: "canceled" | "not_found" | "not_cancellable" | "pending_invoice";
  if (isPg()) {
    result = await tx(async (cx) => {
      const found = (await cx.query(`SELECT user_id FROM subscriptions WHERE id=$1 LIMIT 1`, [subscriptionId])).rows[0];
      if (!found) return "not_found" as const;
      // Same lock order as crypto settlement and owner cancellation: invoice, then subscription.
      const pendingRenewal = await cx.query(
        `SELECT id FROM invoices WHERE user_id=$1 AND kind='subscription' AND status='pending'
         AND meta_json->>'subscriptionAction'='renewal' AND meta_json->>'subscriptionId'=$2
         AND (provider <> 'trust_wallet'
           OR NULLIF(meta_json->'crypto'->>'expiresAt','')::timestamptz > NOW()
           OR EXISTS (SELECT 1 FROM crypto_payment_receipts r WHERE r.invoice_id=invoices.id AND r.status='pending'))
         LIMIT 1 FOR UPDATE`, [found.user_id, subscriptionId]);
      if (pendingRenewal.rowCount) return "pending_invoice" as const;
      const sub = (await cx.query(`SELECT id,user_id,plan_id,status FROM subscriptions WHERE id=$1 FOR UPDATE`, [subscriptionId])).rows[0];
      if (!sub || !["active", "past_due"].includes(String(sub.status))) return "not_cancellable" as const;
      await cx.query(`UPDATE subscriptions SET status='canceled' WHERE id=$1`, [subscriptionId]);
      if (String(sub.plan_id) !== "00000000-0000-4000-8000-000000000011") {
        await cx.query(
          `INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
           SELECT $1,$2,id,'active',$3,$4 FROM plans WHERE id=$5
           ON CONFLICT(id) DO UPDATE SET status='active',current_period_end=EXCLUDED.current_period_end,plan_id=EXCLUDED.plan_id`,
          ["free:" + String(sub.user_id), String(sub.user_id), new Date(4102444800000), now, "00000000-0000-4000-8000-000000000011"],
        );
      }
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'subscription.canceled_by_admin','subscription',$3,$4::jsonb,$5)`,
        [randomUUID(), actor.id, subscriptionId, JSON.stringify({ userId: sub.user_id, planId: sub.plan_id, previousStatus: sub.status, reason: parsed.data.reason }), now]);
      return "canceled" as const;
    });
  } else {
    result = state.sqlite.transaction(() => {
      const sub = state.db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId)).get();
      if (!sub) return "not_found" as const;
      if (!["active", "past_due"].includes(sub.status)) return "not_cancellable" as const;
      const pendingInvoices = state.db.select().from(invoices)
        .where(and(eq(invoices.userId, sub.userId), eq(invoices.kind, "subscription"), eq(invoices.status, "pending"))).all();
      const blocked = pendingInvoices.some((invoice: any) => {
        try {
          const meta = invoice.metaJson ? JSON.parse(invoice.metaJson) : {};
          if (meta.subscriptionAction !== "renewal" || String(meta.subscriptionId) !== subscriptionId) return false;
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
      if (blocked) return "pending_invoice" as const;
      state.db.update(subscriptions).set({ status: "canceled" })
        .where(and(eq(subscriptions.id, subscriptionId), inArray(subscriptions.status, ["active", "past_due"]))).run();
      if (sub.planId !== "00000000-0000-4000-8000-000000000011") {
        state.sqlite.prepare(
          `INSERT OR IGNORE INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
           SELECT ?,?,id,'active',?,? FROM plans WHERE id=?`,
        ).run("free:" + sub.userId, sub.userId, 4102444800000, now.getTime(), "00000000-0000-4000-8000-000000000011");
        state.sqlite.prepare("UPDATE subscriptions SET status='active',current_period_end=?,plan_id=? WHERE id=? AND user_id=?")
          .run(4102444800000, "00000000-0000-4000-8000-000000000011", "free:" + sub.userId, sub.userId);
      }
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: actor.id, action: "subscription.canceled_by_admin", targetType: "subscription", targetId: subscriptionId,
        metaJson: JSON.stringify({ userId: sub.userId, planId: sub.planId, previousStatus: sub.status, reason: parsed.data.reason }), createdAt: now }).run();
      return "canceled" as const;
    }).immediate();
  }
  if (result === "not_found") return c.json({ ok: false, error: "subscription_not_found", ...rid }, 404);
  if (result === "pending_invoice") return c.json({ ok: false, error: "subscription_renewal_invoice_pending", ...rid }, 409);
  if (result === "not_cancellable") return c.json({ ok: false, error: "subscription_not_cancellable", ...rid }, 409);
  return c.json({ ok: true, id: subscriptionId, ...rid });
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
    reason: z.string().trim().min(3).max(500),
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
            || existing.ref_type !== "admin_adjustment" || oldMeta.actor !== actorId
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
          `SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1`,
          [parsed.data.userId],
        );
        const balanceValue = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(balanceValue) || balanceValue < 0) throw new Error("ledger_balance_invariant_failed");
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceValue, adjustmentId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'credits.adjusted','user',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, parsed.data.userId, JSON.stringify({ ...parsed.data, ledgerId: adjustmentId, idempotencyKey }), now],
        );
      });
    } else {
      state.sqlite.transaction(() => {
        const target = state.db.select({ id: users.id }).from(users).where(eq(users.id, parsed.data.userId)).get();
        if (!target) throw new Error("user_not_found");
        const existing = state.db.select().from(creditLedger)
          .where(eq(creditLedger.idempotencyKey, idempotencyKey)).get();
        if (existing) {
          const oldMeta = existing.metaJson ? JSON.parse(existing.metaJson) : {};
          if (existing.userId !== parsed.data.userId || existing.type !== "adjust_admin"
            || existing.source !== "admin" || existing.amount !== parsed.data.amount
            || existing.refType !== "admin_adjustment" || oldMeta.actor !== actorId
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
          targetType: "user", targetId: parsed.data.userId,
          metaJson: JSON.stringify({ ...parsed.data, ledgerId: adjustmentId, idempotencyKey }), createdAt: now,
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



async function recordSubscriptionInvoiceRefundPg(cx: any, invoice: any, ticketId: string, actorId: string, now: Date,
  input: { externalRefundReference: string; reason: string }, parseMeta: (value: unknown) => Record<string, any>) {
  if (invoice.status !== "paid") throw new Error("invoice_not_paid");
  if (String(invoice.currency).toUpperCase() !== "USD" || !Number.isSafeInteger(Number(invoice.amount_cents)) || Number(invoice.amount_cents) <= 0) throw new Error("invoice_refund_amount_not_supported");
  const meta = parseMeta(invoice.meta_json);
  const subscriptionId = String(meta.subscriptionId ?? "");
  const periodStartIso = String(meta.periodStart ?? ""), periodEndIso = String(meta.periodEnd ?? "");
  const periodStart = new Date(periodStartIso), periodEnd = new Date(periodEndIso);
  if (!z.string().uuid().safeParse(subscriptionId).success || !Number.isFinite(periodStart.getTime()) || !Number.isFinite(periodEnd.getTime())
    || periodEnd <= periodStart || periodStart.toISOString() !== periodStartIso || periodEnd.toISOString() !== periodEndIso) throw new Error("subscription_refund_period_unverifiable");
  // Keep the same user -> subscription lock order as the annual credit worker.
  const account = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [invoice.user_id]);
  if (account.rowCount!==1) throw new Error("invoice_user_not_found");
  const sub = (await cx.query("SELECT id FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE", [subscriptionId,invoice.user_id])).rows[0];
  if (!sub) throw new Error("subscription_refund_subscription_mismatch");
  const oldRefund = meta.refund && typeof meta.refund === "object" ? meta.refund : null;
  if (oldRefund && (!["pending_credit_review","recorded_externally"].includes(String(oldRefund.status))
    || oldRefund.reference !== input.externalRefundReference || oldRefund.reason !== input.reason)) throw new Error("invoice_refund_already_recorded");

  let initialGrantKey = "";
  if (invoice.provider === "qvapay" && invoice.provider_invoice_id) initialGrantKey = "qvapay:" + String(invoice.provider_invoice_id);
  else if (invoice.provider === "wallet") initialGrantKey = "wallet-plan-grant:" + String(invoice.id);
  else if (invoice.provider === "trust_wallet") {
    const receipts = await cx.query("SELECT network,tx_hash FROM crypto_payment_receipts WHERE invoice_id=$1 AND user_id=$2 AND status='confirmed' ORDER BY created_at DESC", [invoice.id,invoice.user_id]);
    if (receipts.rowCount !== 1) throw new Error("subscription_refund_payment_receipt_ambiguous");
    initialGrantKey = "trust_wallet:" + String(receipts.rows[0].network) + ":" + String(receipts.rows[0].tx_hash).toLowerCase();
    const cryptoMeta = meta.crypto && typeof meta.crypto === "object" ? meta.crypto : {};
    if (String(cryptoMeta.txHash ?? "").toLowerCase() !== String(receipts.rows[0].tx_hash).toLowerCase()) throw new Error("subscription_refund_payment_receipt_mismatch");
  } else throw new Error("invoice_refund_not_supported");

  const initialCredits = Number(meta.credits ?? meta.expectedCredits ?? 0);
  if (!Number.isSafeInteger(initialCredits) || initialCredits < 0) throw new Error("invoice_credit_metadata_invalid");
  let totalCredits = 0;
  const initialGrant = (await cx.query("SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1", [initialGrantKey])).rows[0];
  if ((initialCredits > 0 && !initialGrant) || (initialGrant && (String(initialGrant.user_id)!==String(invoice.user_id)
    || initialGrant.type!=="grant_subscription" || initialGrant.source!=="subscription" || Number(initialGrant.amount)!==initialCredits
    || initialGrant.ref_type!=="subscription" || String(initialGrant.ref_id)!==subscriptionId))) {
    throw new Error("subscription_refund_initial_grant_mismatch");
  }
  totalCredits += initialCredits;
  const termInvoices = await cx.query("SELECT id FROM invoices WHERE kind='subscription' AND status='paid' AND meta_json->>'subscriptionId'=$1 AND meta_json->>'periodStart'=$2 AND meta_json->>'periodEnd'=$3", [subscriptionId,periodStartIso,periodEndIso]);
  if (termInvoices.rowCount !== 1 || String(termInvoices.rows[0].id)!==String(invoice.id)) throw new Error("subscription_refund_period_invoice_ambiguous");
  const grants = await cx.query("SELECT id,amount,meta_json FROM credit_ledger WHERE user_id=$1 AND type='grant_subscription' AND source='subscription' AND ref_type='subscription' AND ref_id=$2", [invoice.user_id,subscriptionId]);
  for (const grant of grants.rows) {
    const gm = parseMeta(grant.meta_json);
    if (gm.annual !== true) continue;
    const sameTerm = String(gm.annualTermStart ?? "")===periodStartIso && String(gm.annualTermEnd ?? "")===periodEndIso;
    if (gm.sourceInvoiceId===String(invoice.id)) {
      if (!sameTerm || !Number.isSafeInteger(Number(grant.amount)) || Number(grant.amount)<=0) throw new Error("subscription_refund_annual_grant_mismatch");
      totalCredits += Number(grant.amount);
    } else if (sameTerm) throw new Error("subscription_refund_annual_grant_ambiguous");
  }
  if (!Number.isSafeInteger(totalCredits) || totalCredits<0) throw new Error("subscription_refund_credit_total_invalid");
  const financialCase = (await cx.query("SELECT case_type,status,external_reference,reason,support_ticket_id FROM invoice_financial_cases WHERE invoice_id=$1 FOR UPDATE", [invoice.id])).rows[0];
  if (financialCase) {
    if (financialCase.case_type !== "refund" || financialCase.external_reference !== input.externalRefundReference || financialCase.reason !== input.reason
      || String(financialCase.support_ticket_id ?? "") !== ticketId
      || !["approved","pending_credit_review","recorded_externally"].includes(String(financialCase.status))) throw new Error("invoice_financial_case_conflict");
  } else {
    await cx.query("INSERT INTO invoice_financial_cases(invoice_id,case_type,status,external_reference,reason,support_ticket_id,created_by,updated_by,created_at,updated_at) VALUES($1,'refund','approved',$2,$3,$4,$5,$5,$6,$6)",
      [invoice.id,input.externalRefundReference,input.reason,ticketId,actorId,now]);
  }
  const revocation = (await cx.query("SELECT subscription_id,user_id,period_start,period_end,reason,external_refund_reference FROM subscription_period_revocations WHERE invoice_id=$1 FOR UPDATE", [invoice.id])).rows[0];
  if (revocation) {
    if (String(revocation.subscription_id)!==subscriptionId || String(revocation.user_id)!==String(invoice.user_id)
      || new Date(revocation.period_start).getTime()!==periodStart.getTime() || new Date(revocation.period_end).getTime()!==periodEnd.getTime()
      || revocation.reason!==input.reason || revocation.external_refund_reference!==input.externalRefundReference) throw new Error("subscription_refund_revocation_conflict");
  } else {
    await cx.query("INSERT INTO subscription_period_revocations(invoice_id,subscription_id,user_id,period_start,period_end,reason,external_refund_reference,revoked_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [invoice.id,subscriptionId,invoice.user_id,periodStart,periodEnd,input.reason,input.externalRefundReference,actorId,now]);
  }
  const refundKey = "subscription-invoice-refund:" + String(invoice.id);
  const existing = (await cx.query("SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1", [refundKey])).rows[0];
  if (existing) {
    const dm = parseMeta(existing.meta_json);
    if (String(existing.user_id)!==String(invoice.user_id) || existing.type!=="adjust_admin" || existing.source!=="admin"
      || Number(existing.amount)!==-totalCredits || existing.ref_type!=="invoice_refund" || String(existing.ref_id)!==String(invoice.id)
      || dm.actorId!==actorId || dm.reason!==input.reason || dm.externalRefundReference!==input.externalRefundReference) throw new Error("refund_idempotency_payload_mismatch");
    await cx.query("UPDATE support_refund_requests SET status='refunded',external_refund_reference=$1,refunded_by=$2,refunded_at=COALESCE(refunded_at,$3),updated_at=$3 WHERE ticket_id=$4 AND invoice_id=$5",
      [input.externalRefundReference,actorId,now,ticketId,invoice.id]);
    await cx.query("UPDATE support_tickets SET status='resolved',updated_at=$1 WHERE id=$2", [now,ticketId]);
    await cx.query("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=$1,ledger_id=$2,updated_at=$3 WHERE invoice_id=$4", [actorId,existing.id,now,invoice.id]);
    return { idempotent:true,refundedCredits:totalCredits,subscriptionPeriodRevoked:true };
  }
  if (oldRefund?.status === "recorded_externally" && totalCredits === 0) {
    await cx.query("UPDATE support_refund_requests SET status='refunded',external_refund_reference=$1,refunded_by=$2,refunded_at=COALESCE(refunded_at,$3),updated_at=$3 WHERE ticket_id=$4 AND invoice_id=$5",
      [input.externalRefundReference,actorId,now,ticketId,invoice.id]);
    await cx.query("UPDATE support_tickets SET status='resolved',updated_at=$1 WHERE id=$2", [now,ticketId]);
    await cx.query("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=$1,updated_at=$2 WHERE invoice_id=$3", [actorId,now,invoice.id]);
    return { idempotent:true,refundedCredits:0,subscriptionPeriodRevoked:true };
  }
  if (oldRefund?.status === "recorded_externally") throw new Error("subscription_refund_ledger_missing");
  const bal = await cx.query("SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1", [invoice.user_id]);
  const available = Number(bal.rows[0]?.balance ?? 0);
  if (!Number.isSafeInteger(available) || available<0) throw new Error("ledger_balance_invariant_failed");
  if (available<totalCredits) {
    const pendingMeta={...meta,refund:{status:"pending_credit_review",reference:input.externalRefundReference,reason:input.reason,
      createdBy:oldRefund?.createdBy??actorId,recordedAt:oldRefund?.recordedAt??now.toISOString(),requiredCredits:totalCredits,
      availableCredits:available,amountCents:Number(invoice.amount_cents),subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,entitlementRevoked:true}};
    await cx.query("UPDATE invoices SET meta_json=$1::jsonb WHERE id=$2 AND status='paid'", [JSON.stringify(pendingMeta),invoice.id]);
    await cx.query("UPDATE support_refund_requests SET status='refund_pending_credit_review',external_refund_reference=$1,updated_at=$2 WHERE ticket_id=$3 AND invoice_id=$4",
      [input.externalRefundReference,now,ticketId,invoice.id]);
    await cx.query("UPDATE invoice_financial_cases SET status='pending_credit_review',updated_by=$1,updated_at=$2 WHERE invoice_id=$3", [actorId,now,invoice.id]);
    if (!revocation) {
      await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice.subscription_refund_pending_credit_review','invoice',$3,$4::jsonb,$5)",
        [randomUUID(),actorId,invoice.id,JSON.stringify({subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,amountCents:Number(invoice.amount_cents),requiredCredits:totalCredits,availableCredits:available,externalRefundReference:input.externalRefundReference,reason:input.reason}),now]);
    }
    return {idempotent:Boolean(revocation),refundedCredits:0,pendingReview:true,requiredCredits:totalCredits,availableCredits:available,subscriptionPeriodRevoked:true};
  }
  const ledgerId=totalCredits>0?randomUUID():null;
  if(totalCredits>0){
    await cx.query("INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'adjust_admin','admin',$3,'invoice_refund',$4,$5,$6::jsonb,$7)",
      [ledgerId,invoice.user_id,-totalCredits,invoice.id,refundKey,JSON.stringify({actorId,reason:input.reason,externalRefundReference:input.externalRefundReference,invoiceId:String(invoice.id),direction:"subscription_refund_debit"}),now]);
    await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [available-totalCredits,ledgerId]);
  }
  const finalMeta={...meta,refund:{status:"recorded_externally",reference:input.externalRefundReference,reason:input.reason,
    createdBy:oldRefund?.createdBy??actorId,finalizedBy:actorId,recordedAt:now.toISOString(),ledgerId,creditsReversed:totalCredits,
    amountCents:Number(invoice.amount_cents),subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,entitlementRevoked:true}};
  await cx.query("UPDATE invoices SET meta_json=$1::jsonb WHERE id=$2 AND status='paid'", [JSON.stringify(finalMeta),invoice.id]);
  await cx.query("UPDATE support_refund_requests SET status='refunded',external_refund_reference=$1,refunded_by=$2,refunded_at=$3,updated_at=$3 WHERE ticket_id=$4 AND invoice_id=$5",
    [input.externalRefundReference,actorId,now,ticketId,invoice.id]);
  await cx.query("UPDATE support_tickets SET status='resolved',updated_at=$1 WHERE id=$2", [now,ticketId]);
  await cx.query("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=$1,ledger_id=$2,updated_at=$3 WHERE invoice_id=$4", [actorId,ledgerId,now,invoice.id]);
  await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice.subscription_refund_recorded','invoice',$3,$4::jsonb,$5)",
    [randomUUID(),actorId,invoice.id,JSON.stringify({subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,amountCents:Number(invoice.amount_cents),creditsReversed:totalCredits,refundLedgerId:ledgerId,externalRefundReference:input.externalRefundReference,reason:input.reason}),now]);
  return {idempotent:false,refundedCredits:totalCredits,subscriptionPeriodRevoked:true};
}


function recordSubscriptionInvoiceRefundSqlite(db: any, invoice: any, ticketId: string, actorId: string, now: Date,
  input: { externalRefundReference: string; reason: string }, parseMeta: (value: unknown) => Record<string, any>) {
  if (invoice.status !== "paid") throw new Error("invoice_not_paid");
  if (String(invoice.currency).toUpperCase() !== "USD" || !Number.isSafeInteger(Number(invoice.amount_cents)) || Number(invoice.amount_cents)<=0) throw new Error("invoice_refund_amount_not_supported");
  const meta=parseMeta(invoice.meta_json), subscriptionId=String(meta.subscriptionId??"");
  const periodStartIso=String(meta.periodStart??""),periodEndIso=String(meta.periodEnd??"");
  const periodStart=new Date(periodStartIso),periodEnd=new Date(periodEndIso);
  if(!z.string().uuid().safeParse(subscriptionId).success||!Number.isFinite(periodStart.getTime())||!Number.isFinite(periodEnd.getTime())
    ||periodEnd<=periodStart||periodStart.toISOString()!==periodStartIso||periodEnd.toISOString()!==periodEndIso)throw new Error("subscription_refund_period_unverifiable");
  if(!db.prepare("SELECT id FROM subscriptions WHERE id=? AND user_id=?").get(subscriptionId,invoice.user_id))throw new Error("subscription_refund_subscription_mismatch");
  const oldRefund=meta.refund&&typeof meta.refund==="object"?meta.refund:null;
  if(oldRefund&&(!["pending_credit_review","recorded_externally"].includes(String(oldRefund.status))||oldRefund.reference!==input.externalRefundReference||oldRefund.reason!==input.reason))throw new Error("invoice_refund_already_recorded");

  let initialGrantKey="";
  if(invoice.provider==="qvapay"&&invoice.provider_invoice_id)initialGrantKey="qvapay:"+String(invoice.provider_invoice_id);
  else if(invoice.provider==="wallet")initialGrantKey="wallet-plan-grant:"+String(invoice.id);
  else if(invoice.provider==="trust_wallet"){
    const receipt=db.prepare("SELECT network,tx_hash FROM crypto_payment_receipts WHERE invoice_id=? AND user_id=? AND status='confirmed'").get(invoice.id,invoice.user_id) as any;
    if(!receipt)throw new Error("subscription_refund_payment_receipt_ambiguous");
    initialGrantKey="trust_wallet:"+String(receipt.network)+":"+String(receipt.tx_hash).toLowerCase();
    const cryptoMeta=meta.crypto&&typeof meta.crypto==="object"?meta.crypto:{};
    if(String(cryptoMeta.txHash??"").toLowerCase()!==String(receipt.tx_hash).toLowerCase())throw new Error("subscription_refund_payment_receipt_mismatch");
  }else throw new Error("invoice_refund_not_supported");

  const initialCredits=Number(meta.credits??meta.expectedCredits??0);
  if(!Number.isSafeInteger(initialCredits)||initialCredits<0)throw new Error("invoice_credit_metadata_invalid");
  let totalCredits=0;
  const initialGrant=db.prepare("SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=? LIMIT 1").get(initialGrantKey) as any;
  if((initialCredits>0&&!initialGrant)||(initialGrant&&(String(initialGrant.user_id)!==String(invoice.user_id)||initialGrant.type!=="grant_subscription"
    ||initialGrant.source!=="subscription"||Number(initialGrant.amount)!==initialCredits||initialGrant.ref_type!=="subscription"||String(initialGrant.ref_id)!==subscriptionId))) {
    throw new Error("subscription_refund_initial_grant_mismatch");
  }
  totalCredits+=initialCredits;
  const terms=db.prepare("SELECT id FROM invoices WHERE kind='subscription' AND status='paid' AND json_extract(meta_json,'$.subscriptionId')=? AND json_extract(meta_json,'$.periodStart')=? AND json_extract(meta_json,'$.periodEnd')=?").all(subscriptionId,periodStartIso,periodEndIso) as any[];
  if(terms.length!==1||String(terms[0].id)!==String(invoice.id))throw new Error("subscription_refund_period_invoice_ambiguous");
  const grants=db.prepare("SELECT id,amount,meta_json FROM credit_ledger WHERE user_id=? AND type='grant_subscription' AND source='subscription' AND ref_type='subscription' AND ref_id=?").all(invoice.user_id,subscriptionId) as any[];
  for(const grant of grants){
    const gm=parseMeta(grant.meta_json);if(gm.annual!==true)continue;
    const sameTerm=String(gm.annualTermStart??"")===periodStartIso&&String(gm.annualTermEnd??"")===periodEndIso;
    if(gm.sourceInvoiceId===String(invoice.id)){if(!sameTerm||!Number.isSafeInteger(Number(grant.amount))||Number(grant.amount)<=0)throw new Error("subscription_refund_annual_grant_mismatch");totalCredits+=Number(grant.amount);}
    else if(sameTerm)throw new Error("subscription_refund_annual_grant_ambiguous");
  }
  if(!Number.isSafeInteger(totalCredits)||totalCredits<0)throw new Error("subscription_refund_credit_total_invalid");
  const financialCase=db.prepare("SELECT case_type,status,external_reference,reason,support_ticket_id FROM invoice_financial_cases WHERE invoice_id=?").get(invoice.id) as any;
  if(financialCase){
    if(financialCase.case_type!=="refund"||financialCase.external_reference!==input.externalRefundReference||financialCase.reason!==input.reason
      ||String(financialCase.support_ticket_id??"")!==ticketId
      ||!["approved","pending_credit_review","recorded_externally"].includes(String(financialCase.status)))throw new Error("invoice_financial_case_conflict");
  }else db.prepare("INSERT INTO invoice_financial_cases(invoice_id,case_type,status,external_reference,reason,support_ticket_id,created_by,updated_by,created_at,updated_at) VALUES(?,'refund','approved',?,?,?,?,?,?,?)")
    .run(invoice.id,input.externalRefundReference,input.reason,ticketId,actorId,actorId,now.getTime(),now.getTime());
  const revocation=db.prepare("SELECT subscription_id,user_id,period_start,period_end,reason,external_refund_reference FROM subscription_period_revocations WHERE invoice_id=?").get(invoice.id) as any;
  if(revocation){
    if(String(revocation.subscription_id)!==subscriptionId||String(revocation.user_id)!==String(invoice.user_id)||Number(revocation.period_start)!==periodStart.getTime()
      ||Number(revocation.period_end)!==periodEnd.getTime()||revocation.reason!==input.reason||revocation.external_refund_reference!==input.externalRefundReference)throw new Error("subscription_refund_revocation_conflict");
  }else db.prepare("INSERT INTO subscription_period_revocations(invoice_id,subscription_id,user_id,period_start,period_end,reason,external_refund_reference,revoked_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(invoice.id,subscriptionId,invoice.user_id,periodStart.getTime(),periodEnd.getTime(),input.reason,input.externalRefundReference,actorId,now.getTime());

  const refundKey="subscription-invoice-refund:"+String(invoice.id);
  const existing=db.prepare("SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=? LIMIT 1").get(refundKey) as any;
  if(existing){
    const dm=parseMeta(existing.meta_json);
    if(String(existing.user_id)!==String(invoice.user_id)||existing.type!=="adjust_admin"||existing.source!=="admin"||Number(existing.amount)!==-totalCredits
      ||existing.ref_type!=="invoice_refund"||String(existing.ref_id)!==String(invoice.id)||dm.actorId!==actorId||dm.reason!==input.reason||dm.externalRefundReference!==input.externalRefundReference)throw new Error("refund_idempotency_payload_mismatch");
    db.prepare("UPDATE support_refund_requests SET status='refunded',external_refund_reference=?,refunded_by=?,refunded_at=COALESCE(refunded_at,?),updated_at=? WHERE ticket_id=? AND invoice_id=?").run(input.externalRefundReference,actorId,now.getTime(),now.getTime(),ticketId,invoice.id);
    db.prepare("UPDATE support_tickets SET status='resolved',updated_at=? WHERE id=?").run(now.getTime(),ticketId);
    db.prepare("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=?,ledger_id=?,updated_at=? WHERE invoice_id=?").run(actorId,existing.id,now.getTime(),invoice.id);
    return {idempotent:true,refundedCredits:totalCredits,subscriptionPeriodRevoked:true};
  }
  if(oldRefund?.status==="recorded_externally"&&totalCredits===0){
    db.prepare("UPDATE support_refund_requests SET status='refunded',external_refund_reference=?,refunded_by=?,refunded_at=COALESCE(refunded_at,?),updated_at=? WHERE ticket_id=? AND invoice_id=?").run(input.externalRefundReference,actorId,now.getTime(),now.getTime(),ticketId,invoice.id);
    db.prepare("UPDATE support_tickets SET status='resolved',updated_at=? WHERE id=?").run(now.getTime(),ticketId);
    db.prepare("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=?,updated_at=? WHERE invoice_id=?").run(actorId,now.getTime(),invoice.id);
    return {idempotent:true,refundedCredits:0,subscriptionPeriodRevoked:true};
  }
  if(oldRefund?.status==="recorded_externally")throw new Error("subscription_refund_ledger_missing");
  const bal=db.prepare("SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0) AS balance FROM credit_ledger WHERE user_id=?").get(invoice.user_id) as any;
  const available=Number(bal?.balance??0);if(!Number.isSafeInteger(available)||available<0)throw new Error("ledger_balance_invariant_failed");
  if(available<totalCredits){
    const pendingMeta={...meta,refund:{status:"pending_credit_review",reference:input.externalRefundReference,reason:input.reason,createdBy:oldRefund?.createdBy??actorId,
      recordedAt:oldRefund?.recordedAt??now.toISOString(),requiredCredits:totalCredits,availableCredits:available,amountCents:Number(invoice.amount_cents),
      subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,entitlementRevoked:true}};
    db.prepare("UPDATE invoices SET meta_json=? WHERE id=? AND status='paid'").run(JSON.stringify(pendingMeta),invoice.id);
    db.prepare("UPDATE support_refund_requests SET status='refund_pending_credit_review',external_refund_reference=?,updated_at=? WHERE ticket_id=? AND invoice_id=?").run(input.externalRefundReference,now.getTime(),ticketId,invoice.id);
    db.prepare("UPDATE invoice_financial_cases SET status='pending_credit_review',updated_by=?,updated_at=? WHERE invoice_id=?").run(actorId,now.getTime(),invoice.id);
    if(!revocation)db.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'invoice.subscription_refund_pending_credit_review','invoice',?,?,?)")
      .run(randomUUID(),actorId,invoice.id,JSON.stringify({subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,requiredCredits:totalCredits,availableCredits:available,externalRefundReference:input.externalRefundReference,reason:input.reason}),now.getTime());
    return {idempotent:Boolean(revocation),refundedCredits:0,pendingReview:true,requiredCredits:totalCredits,availableCredits:available,subscriptionPeriodRevoked:true};
  }
  const ledgerId=totalCredits>0?randomUUID():null;
  if(totalCredits>0){
    db.prepare("INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES(?,?,'adjust_admin','admin',?,'invoice_refund',?,?,?,?)")
      .run(ledgerId,invoice.user_id,-totalCredits,invoice.id,refundKey,JSON.stringify({actorId,reason:input.reason,externalRefundReference:input.externalRefundReference,invoiceId:String(invoice.id),direction:"subscription_refund_debit"}),now.getTime());
    db.prepare("UPDATE credit_ledger SET balance_after=? WHERE id=?").run(available-totalCredits,ledgerId);
  }
  const finalMeta={...meta,refund:{status:"recorded_externally",reference:input.externalRefundReference,reason:input.reason,createdBy:oldRefund?.createdBy??actorId,
    finalizedBy:actorId,recordedAt:now.toISOString(),ledgerId,creditsReversed:totalCredits,amountCents:Number(invoice.amount_cents),subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,entitlementRevoked:true}};
  db.prepare("UPDATE invoices SET meta_json=? WHERE id=? AND status='paid'").run(JSON.stringify(finalMeta),invoice.id);
  db.prepare("UPDATE support_refund_requests SET status='refunded',external_refund_reference=?,refunded_by=?,refunded_at=?,updated_at=? WHERE ticket_id=? AND invoice_id=?")
    .run(input.externalRefundReference,actorId,now.getTime(),now.getTime(),ticketId,invoice.id);
  db.prepare("UPDATE support_tickets SET status='resolved',updated_at=? WHERE id=?").run(now.getTime(),ticketId);
  db.prepare("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=?,ledger_id=?,updated_at=? WHERE invoice_id=?").run(actorId,ledgerId,now.getTime(),invoice.id);
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'invoice.subscription_refund_recorded','invoice',?,?,?)")
    .run(randomUUID(),actorId,invoice.id,JSON.stringify({subscriptionId,periodStart:periodStartIso,periodEnd:periodEndIso,creditsReversed:totalCredits,refundLedgerId:ledgerId,externalRefundReference:input.externalRefundReference,reason:input.reason}),now.getTime());
  return {idempotent:false,refundedCredits:totalCredits,subscriptionPeriodRevoked:true};
}

admin.post("/invoices/:id/refund", requirePermission("billing:manage"), async (c) => {
  const invoiceId = c.req.param("id");
  const rid = c.res.headers.get("x-request-id");
  const requestId = rid ? { requestId: rid } : {};
  if (!z.string().uuid().safeParse(invoiceId).success) {
    return c.json({ ok: false, error: "invalid_input", ...requestId }, 400);
  }
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) {
    return bodyRes.error === "payload_too_large"
      ? jsonErrorResponse(c, bodyRes.error)
      : c.json({ ok: false, error: "invalid_input", ...requestId }, 400);
  }
  const parsed = z.object({
    ticketId: z.string().uuid(),
    externalRefundReference: z.string().trim().min(6).max(200),
    reason: z.string().trim().min(3).max(500),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...requestId }, 400);

  const actorId = c.get("user").id;
  const now = new Date();
  const idempotencyKey = `invoice-refund:${invoiceId}`;
  const refundLedgerId = randomUUID();
  const metadata = {
    reason: parsed.data.reason,
    externalRefundReference: parsed.data.externalRefundReference,
    actorId,
    invoiceId,
    direction: "refund_debit",
  };
  const parseMeta = (value: unknown): Record<string, any> => {
    if (value && typeof value === "object") return value as Record<string, any>;
    if (typeof value === "string" && value) {
      try { const parsedMeta = JSON.parse(value); return parsedMeta && typeof parsedMeta === "object" ? parsedMeta : {}; }
      catch { return {}; }
    }
    return {};
  };
  try {
    let result: { idempotent: boolean; refundedCredits: number; pendingReview?: boolean; requiredCredits?: number; availableCredits?: number };
    if (isPg()) {
      result = await tx(async (cx) => {
        const ticket = (await cx.query("SELECT id,user_id FROM support_tickets WHERE id=$1 FOR UPDATE", [parsed.data.ticketId])).rows[0];
        if (!ticket) throw new Error("refund_ticket_approval_required");
        const approvedRequest = (await cx.query("SELECT status,invoice_id,user_id,external_refund_reference FROM support_refund_requests WHERE ticket_id=$1 FOR UPDATE", [parsed.data.ticketId])).rows[0];
        if (!approvedRequest || String(approvedRequest.invoice_id) !== invoiceId || String(approvedRequest.user_id) !== String(ticket.user_id)
          || !["approved","refund_pending_credit_review","refunded"].includes(String(approvedRequest.status))) throw new Error("refund_ticket_approval_required");
        if (approvedRequest.status === "refunded" && approvedRequest.external_refund_reference !== parsed.data.externalRefundReference) throw new Error("refund_idempotency_payload_mismatch");
        const locked = await cx.query("SELECT * FROM invoices WHERE id=$1 FOR UPDATE", [invoiceId]);
        const invoice = locked.rows[0];
        if (!invoice) throw new Error("invoice_not_found");
        if (String(invoice.user_id) !== String(ticket.user_id)) throw new Error("refund_ticket_approval_required");
        if (invoice.kind === "subscription") {
          return await recordSubscriptionInvoiceRefundPg(cx, invoice, parsed.data.ticketId, actorId, now, parsed.data, parseMeta);
        }
        if (invoice.kind !== "credits" || invoice.provider !== "qvapay" || !invoice.provider_invoice_id) {
          throw new Error("invoice_refund_not_supported");
        }
        if (invoice.status !== "paid") throw new Error("invoice_not_paid");
        if (String(invoice.currency).toUpperCase() !== "USD" || !Number.isSafeInteger(Number(invoice.amount_cents)) || Number(invoice.amount_cents) <= 0) {
          throw new Error("invoice_refund_amount_not_supported");
        }
        const invoiceMeta = parseMeta(invoice.meta_json);
        const credits = Number(invoiceMeta.credits ?? invoiceMeta.expectedCredits);
        if (!Number.isSafeInteger(credits) || credits <= 0) throw new Error("invoice_credit_metadata_invalid");

        const account = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [invoice.user_id]);
        if (account.rowCount !== 1) throw new Error("invoice_user_not_found");
        const financialCase = (await cx.query("SELECT case_type,status,external_reference,reason,support_ticket_id FROM invoice_financial_cases WHERE invoice_id=$1 FOR UPDATE", [invoiceId])).rows[0];
        if (financialCase) {
          if (financialCase.case_type !== "refund" || financialCase.external_reference !== parsed.data.externalRefundReference
            || financialCase.reason !== parsed.data.reason || String(financialCase.support_ticket_id ?? "") !== parsed.data.ticketId
            || !["approved","pending_credit_review","recorded_externally"].includes(String(financialCase.status))) throw new Error("invoice_financial_case_conflict");
        } else {
          await cx.query("INSERT INTO invoice_financial_cases(invoice_id,case_type,status,external_reference,reason,support_ticket_id,created_by,updated_by,created_at,updated_at) VALUES($1,'refund','approved',$2,$3,$4,$5,$5,$6,$6)",
            [invoiceId,parsed.data.externalRefundReference,parsed.data.reason,parsed.data.ticketId,actorId,now]);
        }

        const existing = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [idempotencyKey],
        )).rows[0];
        if (existing) {
          const oldMeta = parseMeta(existing.meta_json);
          if (String(existing.user_id) !== String(invoice.user_id) || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== -credits
            || existing.ref_type !== "invoice_refund" || String(existing.ref_id) !== invoiceId
            || oldMeta.actorId !== actorId || oldMeta.reason !== parsed.data.reason
            || oldMeta.externalRefundReference !== parsed.data.externalRefundReference) {
            throw new Error("refund_idempotency_payload_mismatch");
          }
          await cx.query("UPDATE support_refund_requests SET status='refunded',external_refund_reference=$1,refunded_by=$2,refunded_at=COALESCE(refunded_at,$3),updated_at=$3 WHERE ticket_id=$4 AND invoice_id=$5", [parsed.data.externalRefundReference,actorId,now,parsed.data.ticketId,invoiceId]);
          await cx.query("UPDATE support_tickets SET status='resolved',updated_at=$1 WHERE id=$2", [now,parsed.data.ticketId]);
          await cx.query("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=$1,ledger_id=$2,updated_at=$3 WHERE invoice_id=$4", [actorId,existing.id,now,invoiceId]);
          return { idempotent: true, refundedCredits: credits };
        }

        const refundCase = invoiceMeta.refund && typeof invoiceMeta.refund === "object" ? invoiceMeta.refund : null;
        if (refundCase && refundCase.status !== "pending_credit_review") throw new Error("invoice_refund_already_recorded");
        if (refundCase && (refundCase.reference !== parsed.data.externalRefundReference || refundCase.reason !== parsed.data.reason)) {
          throw new Error("refund_idempotency_payload_mismatch");
        }

        const grant = (await cx.query(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1 LIMIT 1",
          [`qvapay:${invoice.provider_invoice_id}`],
        )).rows[0];
        if (!grant || String(grant.user_id) !== String(invoice.user_id) || grant.type !== "grant_purchase"
          || grant.source !== "purchase" || Number(grant.amount) !== credits
          || grant.ref_type !== "invoice" || String(grant.ref_id) !== invoiceId) {
          throw new Error("invoice_credit_grant_mismatch");
        }

        const balance = await cx.query(
          `SELECT COALESCE(SUM(CASE
             WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
             WHEN type IN ('reserve','purchase_plan') THEN -amount
             ELSE 0 END),0)::bigint AS balance
           FROM credit_ledger WHERE user_id=$1`,
          [invoice.user_id],
        );
        const available = Number(balance.rows[0]?.balance ?? 0);
        if (!Number.isSafeInteger(available) || available < 0) throw new Error("ledger_balance_invariant_failed");
        if (available < credits) {
          if (!refundCase) {
            const pendingMeta = {
              ...invoiceMeta,
              refund: {
                status: "pending_credit_review",
                reference: parsed.data.externalRefundReference,
                reason: parsed.data.reason,
                createdBy: actorId,
                recordedAt: now.toISOString(),
                requiredCredits: credits,
                availableCredits: available,
                amountCents: Number(invoice.amount_cents),
              },
            };
            const pendingUpdate = await cx.query("UPDATE invoices SET meta_json=$1::jsonb WHERE id=$2 AND status='paid'", [JSON.stringify(pendingMeta), invoiceId]);
            if (pendingUpdate.rowCount !== 1) throw new Error("invoice_refund_state_conflict");
            await cx.query("UPDATE support_refund_requests SET status='refund_pending_credit_review',external_refund_reference=$1,updated_at=$2 WHERE ticket_id=$3 AND invoice_id=$4", [parsed.data.externalRefundReference,now,parsed.data.ticketId,invoiceId]);
            await cx.query("UPDATE invoice_financial_cases SET status='pending_credit_review',updated_by=$1,updated_at=$2 WHERE invoice_id=$3", [actorId,now,invoiceId]);
            await cx.query(
              `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
               VALUES($1,$2,'invoice.refund_pending_credit_review','invoice',$3,$4::jsonb,$5)`,
              [randomUUID(), actorId, invoiceId, JSON.stringify({
                userId: invoice.user_id, amountCents: Number(invoice.amount_cents),
                requiredCredits: credits, availableCredits: available,
                externalRefundReference: parsed.data.externalRefundReference, reason: parsed.data.reason,
              }), now],
            );
          }
          return { idempotent: Boolean(refundCase), refundedCredits: 0, pendingReview: true, requiredCredits: credits, availableCredits: available };
        }

        await cx.query(
          `INSERT INTO credit_ledger
            (id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES($1,$2,'adjust_admin','admin',$3,'invoice_refund',$4,$5,$6::jsonb,$7)`,
          [refundLedgerId, invoice.user_id, -credits, invoiceId, idempotencyKey, JSON.stringify(metadata), now],
        );
        const balanceAfter = available - credits;
        await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2", [balanceAfter, refundLedgerId]);
        const updatedMeta = {
          ...invoiceMeta,
          refund: {
            status: "recorded_externally",
            reference: parsed.data.externalRefundReference,
            reason: parsed.data.reason,
            createdBy: refundCase?.createdBy ?? actorId,
            finalizedBy: actorId,
            recordedAt: now.toISOString(),
            ledgerId: refundLedgerId,
            creditsReversed: credits,
            amountCents: Number(invoice.amount_cents),
          },
        };
        const invoiceUpdate = await cx.query("UPDATE invoices SET meta_json=$1::jsonb WHERE id=$2 AND status='paid'", [JSON.stringify(updatedMeta), invoiceId]);
        if (invoiceUpdate.rowCount !== 1) throw new Error("invoice_refund_state_conflict");
        await cx.query("UPDATE support_refund_requests SET status='refunded',external_refund_reference=$1,refunded_by=$2,refunded_at=$3,updated_at=$3 WHERE ticket_id=$4 AND invoice_id=$5", [parsed.data.externalRefundReference,actorId,now,parsed.data.ticketId,invoiceId]);
        await cx.query("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=$1,ledger_id=$2,updated_at=$3 WHERE invoice_id=$4", [actorId,refundLedgerId,now,invoiceId]);
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'invoice.refund_recorded','invoice',$3,$4::jsonb,$5)`,
          [randomUUID(), actorId, invoiceId, JSON.stringify({
            userId: invoice.user_id, provider: invoice.provider, amountCents: Number(invoice.amount_cents),
            creditsReversed: credits, originalGrantLedgerId: grant.id, refundLedgerId,
            externalRefundReference: parsed.data.externalRefundReference, reason: parsed.data.reason,
            idempotencyKey,
          }), now],
        );
        return { idempotent: false, refundedCredits: credits };
      });
    } else {
      result = state.sqlite.transaction(() => {
        const ticket = state.sqlite.prepare("SELECT id,user_id AS userId FROM support_tickets WHERE id=?").get(parsed.data.ticketId) as any;
        if (!ticket) throw new Error("refund_ticket_approval_required");
        const approvedRequest = state.sqlite.prepare("SELECT status,invoice_id AS invoiceId,user_id AS userId,external_refund_reference AS externalRefundReference FROM support_refund_requests WHERE ticket_id=?").get(parsed.data.ticketId) as any;
        if (!approvedRequest || String(approvedRequest.invoiceId) !== invoiceId || String(approvedRequest.userId) !== String(ticket.userId)
          || !["approved","refund_pending_credit_review","refunded"].includes(String(approvedRequest.status))) throw new Error("refund_ticket_approval_required");
        if (approvedRequest.status === "refunded" && approvedRequest.externalRefundReference !== parsed.data.externalRefundReference) throw new Error("refund_idempotency_payload_mismatch");
        const invoice = state.sqlite.prepare("SELECT * FROM invoices WHERE id=?").get(invoiceId) as any;
        if (!invoice) throw new Error("invoice_not_found");
        if (String(invoice.user_id) !== String(ticket.userId)) throw new Error("refund_ticket_approval_required");
        if (invoice.kind === "subscription") {
          return recordSubscriptionInvoiceRefundSqlite(state.sqlite, invoice, parsed.data.ticketId, actorId, now, parsed.data, parseMeta);
        }
        if (invoice.kind !== "credits" || invoice.provider !== "qvapay" || !invoice.provider_invoice_id) {
          throw new Error("invoice_refund_not_supported");
        }
        if (invoice.status !== "paid") throw new Error("invoice_not_paid");
        if (String(invoice.currency).toUpperCase() !== "USD" || !Number.isSafeInteger(Number(invoice.amount_cents)) || Number(invoice.amount_cents) <= 0) {
          throw new Error("invoice_refund_amount_not_supported");
        }
        const invoiceMeta = parseMeta(invoice.meta_json);
        const credits = Number(invoiceMeta.credits ?? invoiceMeta.expectedCredits);
        if (!Number.isSafeInteger(credits) || credits <= 0) throw new Error("invoice_credit_metadata_invalid");
        const account = state.sqlite.prepare("SELECT id FROM users WHERE id=?").get(invoice.user_id);
        if (!account) throw new Error("invoice_user_not_found");
        const financialCase = state.sqlite.prepare("SELECT case_type,status,external_reference,reason,support_ticket_id FROM invoice_financial_cases WHERE invoice_id=?").get(invoiceId) as any;
        if (financialCase) {
          if (financialCase.case_type !== "refund" || financialCase.external_reference !== parsed.data.externalRefundReference
            || financialCase.reason !== parsed.data.reason || String(financialCase.support_ticket_id ?? "") !== parsed.data.ticketId
            || !["approved","pending_credit_review","recorded_externally"].includes(String(financialCase.status))) throw new Error("invoice_financial_case_conflict");
        } else {
          state.sqlite.prepare("INSERT INTO invoice_financial_cases(invoice_id,case_type,status,external_reference,reason,support_ticket_id,created_by,updated_by,created_at,updated_at) VALUES(?,'refund','approved',?,?,?,?,?,?,?)")
            .run(invoiceId,parsed.data.externalRefundReference,parsed.data.reason,parsed.data.ticketId,actorId,actorId,now.getTime(),now.getTime());
        }

        const existing = state.sqlite.prepare(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=? LIMIT 1",
        ).get(idempotencyKey) as any;
        if (existing) {
          const oldMeta = parseMeta(existing.meta_json);
          if (String(existing.user_id) !== String(invoice.user_id) || existing.type !== "adjust_admin"
            || existing.source !== "admin" || Number(existing.amount) !== -credits
            || existing.ref_type !== "invoice_refund" || String(existing.ref_id) !== invoiceId
            || oldMeta.actorId !== actorId || oldMeta.reason !== parsed.data.reason
            || oldMeta.externalRefundReference !== parsed.data.externalRefundReference) {
            throw new Error("refund_idempotency_payload_mismatch");
          }
          state.sqlite.prepare("UPDATE support_refund_requests SET status='refunded',external_refund_reference=?,refunded_by=?,refunded_at=COALESCE(refunded_at,?),updated_at=? WHERE ticket_id=? AND invoice_id=?")
            .run(parsed.data.externalRefundReference,actorId,now.getTime(),now.getTime(),parsed.data.ticketId,invoiceId);
          state.sqlite.prepare("UPDATE support_tickets SET status='resolved',updated_at=? WHERE id=?").run(now.getTime(),parsed.data.ticketId);
          state.sqlite.prepare("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=?,ledger_id=?,updated_at=? WHERE invoice_id=?").run(actorId,existing.id,now.getTime(),invoiceId);
          return { idempotent: true, refundedCredits: credits };
        }

        const refundCase = invoiceMeta.refund && typeof invoiceMeta.refund === "object" ? invoiceMeta.refund : null;
        if (refundCase && refundCase.status !== "pending_credit_review") throw new Error("invoice_refund_already_recorded");
        if (refundCase && (refundCase.reference !== parsed.data.externalRefundReference || refundCase.reason !== parsed.data.reason)) {
          throw new Error("refund_idempotency_payload_mismatch");
        }

        const grant = state.sqlite.prepare(
          "SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=? LIMIT 1",
        ).get(`qvapay:${invoice.provider_invoice_id}`) as any;
        if (!grant || String(grant.user_id) !== String(invoice.user_id) || grant.type !== "grant_purchase"
          || grant.source !== "purchase" || Number(grant.amount) !== credits
          || grant.ref_type !== "invoice" || String(grant.ref_id) !== invoiceId) {
          throw new Error("invoice_credit_grant_mismatch");
        }

        const balanceRow = state.sqlite.prepare(
          `SELECT COALESCE(SUM(CASE
             WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
             WHEN type IN ('reserve','purchase_plan') THEN -amount
             ELSE 0 END),0) AS balance
           FROM credit_ledger WHERE user_id=?`,
        ).get(invoice.user_id) as any;
        const available = Number(balanceRow?.balance ?? 0);
        if (!Number.isSafeInteger(available) || available < 0) throw new Error("ledger_balance_invariant_failed");
        if (available < credits) {
          if (!refundCase) {
            const pendingMeta = {
              ...invoiceMeta,
              refund: {
                status: "pending_credit_review",
                reference: parsed.data.externalRefundReference,
                reason: parsed.data.reason,
                createdBy: actorId,
                recordedAt: now.toISOString(),
                requiredCredits: credits,
                availableCredits: available,
                amountCents: Number(invoice.amount_cents),
              },
            };
            const pendingUpdate = state.sqlite.prepare("UPDATE invoices SET meta_json=? WHERE id=? AND status='paid'")
              .run(JSON.stringify(pendingMeta), invoiceId);
            if (Number(pendingUpdate.changes ?? 0) !== 1) throw new Error("invoice_refund_state_conflict");
            state.sqlite.prepare("UPDATE support_refund_requests SET status='refund_pending_credit_review',external_refund_reference=?,updated_at=? WHERE ticket_id=? AND invoice_id=?").run(parsed.data.externalRefundReference,now.getTime(),parsed.data.ticketId,invoiceId);
            state.sqlite.prepare("UPDATE invoice_financial_cases SET status='pending_credit_review',updated_by=?,updated_at=? WHERE invoice_id=?").run(actorId,now.getTime(),invoiceId);
            state.sqlite.prepare(
              `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
               VALUES(?,?,'invoice.refund_pending_credit_review','invoice',?,?,?)`,
            ).run(randomUUID(), actorId, invoiceId, JSON.stringify({
              userId: invoice.user_id, amountCents: Number(invoice.amount_cents),
              requiredCredits: credits, availableCredits: available,
              externalRefundReference: parsed.data.externalRefundReference, reason: parsed.data.reason,
            }), now.getTime());
          }
          return { idempotent: Boolean(refundCase), refundedCredits: 0, pendingReview: true, requiredCredits: credits, availableCredits: available };
        }

        state.sqlite.prepare(
          `INSERT INTO credit_ledger
            (id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES(?,?,'adjust_admin','admin',?,'invoice_refund',?,?,?,?)`,
        ).run(refundLedgerId, invoice.user_id, -credits, invoiceId, idempotencyKey, JSON.stringify(metadata), now.getTime());
        state.sqlite.prepare("UPDATE credit_ledger SET balance_after=? WHERE id=?").run(available - credits, refundLedgerId);
        const updatedMeta = {
          ...invoiceMeta,
          refund: {
            status: "recorded_externally",
            reference: parsed.data.externalRefundReference,
            reason: parsed.data.reason,
            actorId,
            recordedAt: now.toISOString(),
            ledgerId: refundLedgerId,
            creditsReversed: credits,
            amountCents: Number(invoice.amount_cents),
          },
        };
        const invoiceUpdate = state.sqlite.prepare("UPDATE invoices SET meta_json=? WHERE id=? AND status='paid'")
          .run(JSON.stringify(updatedMeta), invoiceId);
        if (Number(invoiceUpdate.changes ?? 0) !== 1) throw new Error("invoice_refund_state_conflict");
        state.sqlite.prepare("UPDATE support_refund_requests SET status='refunded',external_refund_reference=?,refunded_by=?,refunded_at=?,updated_at=? WHERE ticket_id=? AND invoice_id=?").run(parsed.data.externalRefundReference,actorId,now.getTime(),now.getTime(),parsed.data.ticketId,invoiceId);
        state.sqlite.prepare("UPDATE invoice_financial_cases SET status='recorded_externally',updated_by=?,ledger_id=?,updated_at=? WHERE invoice_id=?").run(actorId,refundLedgerId,now.getTime(),invoiceId);
        state.sqlite.prepare(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES(?,?,'invoice.refund_recorded','invoice',?,?,?)`,
        ).run(randomUUID(), actorId, invoiceId, JSON.stringify({
          userId: invoice.user_id, provider: invoice.provider, amountCents: Number(invoice.amount_cents),
          creditsReversed: credits, originalGrantLedgerId: grant.id, refundLedgerId,
          externalRefundReference: parsed.data.externalRefundReference, reason: parsed.data.reason,
          idempotencyKey,
        }), now.getTime());
        return { idempotent: false, refundedCredits: credits };
      }).immediate();
    }
    return c.json({ ok: true, ...result, invoiceId, refundReference: parsed.data.externalRefundReference, ...requestId }, result.pendingReview ? 202 : 200);
  } catch (error) {
    const code = String((error as Error)?.message ?? "");
    const status = code === "invoice_not_found" || code === "invoice_user_not_found" ? 404
      : code === "invoice_refund_not_supported" || code === "invoice_not_paid"
        || code === "subscription_refund_period_unverifiable" || code === "subscription_refund_subscription_mismatch"
        || code === "subscription_refund_payment_receipt_ambiguous" || code === "subscription_refund_payment_receipt_mismatch"
        || code === "subscription_refund_initial_grant_mismatch" || code === "subscription_refund_period_invoice_ambiguous"
        || code === "subscription_refund_annual_grant_mismatch" || code === "subscription_refund_annual_grant_ambiguous"
        || code === "subscription_refund_credit_total_invalid" || code === "subscription_refund_revocation_conflict"
        || code === "subscription_refund_ledger_missing" || code === "invoice_financial_case_conflict" || code === "invoice_credit_metadata_invalid" || code === "invoice_credit_grant_mismatch"
        || code === "invoice_refund_amount_not_supported" || code === "invoice_refund_state_conflict"
        || code === "invoice_refund_already_recorded" || code === "refund_idempotency_payload_mismatch" ? 409 : 500;
    if (status === 500) throw error;
    return c.json({ ok: false, error: code, ...requestId }, status);
  }
});


admin.get("/financial-cases", requirePermission("billing:manage"), async (c) => {
  const rawLimit=Number(c.req.query("limit")||100);
  if(!Number.isInteger(rawLimit)||rawLimit<1||rawLimit>200)return c.json({ok:false,error:"invalid_limit"},400);
  const cases=isPg()
    ? (await pg().query(`SELECT f.invoice_id AS "invoiceId",f.case_type AS "caseType",f.status,
        f.external_reference AS "externalReference",f.reason,f.evidence_reference AS "evidenceReference",
        f.ledger_id AS "ledgerId",f.updated_at AS "updatedAt",
        (SELECT COUNT(*)::int FROM invoice_financial_case_events ev WHERE ev.invoice_id=f.invoice_id) AS "eventCount"
       FROM invoice_financial_cases f ORDER BY f.updated_at DESC LIMIT $1`,[rawLimit])).rows
    : state.sqlite.prepare(`SELECT f.invoice_id AS invoiceId,f.case_type AS caseType,f.status,
        f.external_reference AS externalReference,f.reason,f.evidence_reference AS evidenceReference,
        f.ledger_id AS ledgerId,f.updated_at AS updatedAt,
        (SELECT COUNT(*) FROM invoice_financial_case_events ev WHERE ev.invoice_id=f.invoice_id) AS eventCount
       FROM invoice_financial_cases f ORDER BY f.updated_at DESC LIMIT ?`).all(rawLimit);
  return c.json({ok:true,cases});
});

admin.get("/invoices/:id/financial-case", requirePermission("billing:manage"), async (c) => {
  const invoiceId=c.req.param("id");
  if(!z.string().uuid().safeParse(invoiceId).success)return c.json({ok:false,error:"invalid_input"},400);
  const invoice=isPg()
    ? (await pg().query("SELECT id,kind,status FROM invoices WHERE id=$1",[invoiceId])).rows[0]
    : state.sqlite.prepare("SELECT id,kind,status FROM invoices WHERE id=?").get(invoiceId) as any;
  if(!invoice)return c.json({ok:false,error:"invoice_not_found"},404);
  const financialCase=isPg()
    ? (await pg().query("SELECT invoice_id AS \"invoiceId\",case_type AS \"caseType\",status,external_reference AS \"externalReference\",reason,evidence_reference AS \"evidenceReference\",created_at AS \"createdAt\",updated_at AS \"updatedAt\",ledger_id AS \"ledgerId\" FROM invoice_financial_cases WHERE invoice_id=$1",[invoiceId])).rows[0] ?? null
    : state.sqlite.prepare("SELECT invoice_id AS invoiceId,case_type AS caseType,status,external_reference AS externalReference,reason,evidence_reference AS evidenceReference,created_at AS createdAt,updated_at AS updatedAt,ledger_id AS ledgerId FROM invoice_financial_cases WHERE invoice_id=?").get(invoiceId) ?? null;
  const events=isPg()
    ? (await pg().query("SELECT id,event_type AS \"eventType\",external_reference AS \"externalReference\",reason,evidence_reference AS \"evidenceReference\",actor_id AS \"actorId\",metadata_json AS \"metadataJson\",created_at AS \"createdAt\" FROM invoice_financial_case_events WHERE invoice_id=$1 ORDER BY created_at,id",[invoiceId])).rows
    : state.sqlite.prepare("SELECT id,event_type AS eventType,external_reference AS externalReference,reason,evidence_reference AS evidenceReference,actor_id AS actorId,metadata_json AS metadataJson,created_at AS createdAt FROM invoice_financial_case_events WHERE invoice_id=? ORDER BY created_at,id").all(invoiceId);
  return c.json({ok:true,invoice,financialCase,events});
});

admin.post("/invoices/:id/chargeback", requirePermission("billing:manage"), async (c) => {
  const invoiceId=c.req.param("id");
  const requestId=c.res.headers.get("x-request-id")?{requestId:c.res.headers.get("x-request-id")}:{};
  if(!z.string().uuid().safeParse(invoiceId).success)return c.json({ok:false,error:"invalid_input",...requestId},400);
  const body=await readJsonBodySafe(c);
  if(!body.ok)return c.json({ok:false,error:"invalid_input",...requestId},400);
  const parsed=z.object({
    decision:z.enum(["open","won","lost"]),
    externalReference:z.string().trim().min(6).max(200),
    reason:z.string().trim().min(3).max(1000),
    evidenceReference:z.string().trim().min(6).max(500),
  }).strict().safeParse(body.data);
  if(!parsed.success)return c.json({ok:false,error:"invalid_input",...requestId},400);
  const actorId=c.get("user").id,now=new Date(),nowMs=now.getTime();
  const parseMeta=(v:unknown):Record<string,any>=>{
    if(v&&typeof v==="object")return v as Record<string,any>;
    if(typeof v==="string"&&v){try{const x=JSON.parse(v);return x&&typeof x==="object"?x:{};}catch{}}
    return {};
  };
  const lossKey="chargeback-loss:"+invoiceId;
  try{
    const apply=async(cx:any,sqlite=false)=>{
      const invoice=sqlite
        ? cx.prepare("SELECT * FROM invoices WHERE id=?").get(invoiceId)
        : (await cx.query("SELECT * FROM invoices WHERE id=$1 FOR UPDATE",[invoiceId])).rows[0];
      if(!invoice)throw new Error("invoice_not_found");
      if(invoice.status!=="paid")throw new Error("invoice_not_paid");
      if(String(invoice.currency).toUpperCase()!=="USD"||!Number.isSafeInteger(Number(invoice.amount_cents))||Number(invoice.amount_cents)<=0)throw new Error("chargeback_invoice_amount_not_supported");
      if(invoice.kind==="credits"&&(invoice.provider!=="qvapay"||!invoice.provider_invoice_id))throw new Error("chargeback_invoice_not_supported");
      if(invoice.kind==="subscription"&&!["qvapay","trust_wallet"].includes(String(invoice.provider)))throw new Error("chargeback_invoice_not_supported");
      let financialCase=sqlite
        ? cx.prepare("SELECT * FROM invoice_financial_cases WHERE invoice_id=?").get(invoiceId)
        : (await cx.query("SELECT * FROM invoice_financial_cases WHERE invoice_id=$1 FOR UPDATE",[invoiceId])).rows[0];
      if(parsed.data.decision==="open"&&!financialCase){
        const legacyMeta=parseMeta(invoice.meta_json);
        const hasLegacyRefund=Boolean(legacyMeta.refund&&typeof legacyMeta.refund==="object");
        const refundLedger=sqlite
          ? cx.prepare("SELECT id FROM credit_ledger WHERE idempotency_key IN (?,?) LIMIT 1").get("invoice-refund:"+invoiceId,"subscription-invoice-refund:"+invoiceId)
          : (await cx.query("SELECT id FROM credit_ledger WHERE idempotency_key=ANY($1::text[]) LIMIT 1",[["invoice-refund:"+invoiceId,"subscription-invoice-refund:"+invoiceId]])).rows[0];
        const oldRevocation=sqlite
          ? cx.prepare("SELECT invoice_id FROM subscription_period_revocations WHERE invoice_id=?").get(invoiceId)
          : (await cx.query("SELECT invoice_id FROM subscription_period_revocations WHERE invoice_id=$1",[invoiceId])).rows[0];
        if(hasLegacyRefund||refundLedger||oldRevocation)throw new Error("invoice_financial_case_conflict");
      }
      if(parsed.data.decision==="open"){
        if(financialCase){
          if(financialCase.case_type!=="chargeback"||financialCase.status!=="chargeback_open"||financialCase.external_reference!==parsed.data.externalReference)throw new Error("invoice_financial_case_conflict");
          if(sqlite)cx.prepare("UPDATE invoice_financial_cases SET reason=?,evidence_reference=?,updated_by=?,updated_at=? WHERE invoice_id=?").run(parsed.data.reason,parsed.data.evidenceReference??null,actorId,nowMs,invoiceId);
          else await cx.query("UPDATE invoice_financial_cases SET reason=$1,evidence_reference=$2,updated_by=$3,updated_at=$4 WHERE invoice_id=$5",[parsed.data.reason,parsed.data.evidenceReference??null,actorId,now,invoiceId]);
        }else{
          if(sqlite)cx.prepare("INSERT INTO invoice_financial_cases(invoice_id,case_type,status,external_reference,reason,evidence_reference,created_by,updated_by,created_at,updated_at) VALUES(?,'chargeback','chargeback_open',?,?,?,?,?,?,?)").run(invoiceId,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,actorId,nowMs,nowMs);
          else await cx.query("INSERT INTO invoice_financial_cases(invoice_id,case_type,status,external_reference,reason,evidence_reference,created_by,updated_by,created_at,updated_at) VALUES($1,'chargeback','chargeback_open',$2,$3,$4,$5,$5,$6,$6)",[invoiceId,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,now]);
        }
        const eventId=randomUUID();
        if(sqlite)cx.prepare("INSERT INTO invoice_financial_case_events(id,invoice_id,event_type,external_reference,reason,evidence_reference,actor_id,metadata_json,created_at) VALUES(?,?,'opened',?,?,?,?,?,?)").run(eventId,invoiceId,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,JSON.stringify({decision:"open"}),nowMs);
        else await cx.query("INSERT INTO invoice_financial_case_events(id,invoice_id,event_type,external_reference,reason,evidence_reference,actor_id,metadata_json,created_at) VALUES($1,$2,'opened',$3,$4,$5,$6,$7::jsonb,$8)",[eventId,invoiceId,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,JSON.stringify({decision:"open"}),now]);
        const openAudit={externalReference:parsed.data.externalReference,reason:parsed.data.reason,evidenceReference:parsed.data.evidenceReference??null};
        if(sqlite)cx.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'invoice.chargeback_opened','invoice',?,?,?)").run(randomUUID(),actorId,invoiceId,JSON.stringify(openAudit),nowMs);
        else await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice.chargeback_opened','invoice',$3,$4::jsonb,$5)",[randomUUID(),actorId,invoiceId,JSON.stringify(openAudit),now]);
        return {status:"chargeback_open",idempotent:false,creditsReversed:0};
      }
      if(!financialCase||financialCase.case_type!=="chargeback"||financialCase.external_reference!==parsed.data.externalReference)throw new Error("chargeback_case_not_open");
      if(parsed.data.decision==="won"){
        if(financialCase.status==="chargeback_won")return {status:"chargeback_won",idempotent:true,creditsReversed:0};
        if(financialCase.status!=="chargeback_open")throw new Error("chargeback_case_not_open");
        if(sqlite)cx.prepare("UPDATE invoice_financial_cases SET status='chargeback_won',reason=?,updated_by=?,updated_at=? WHERE invoice_id=?").run(parsed.data.reason,actorId,nowMs,invoiceId);
        else await cx.query("UPDATE invoice_financial_cases SET status='chargeback_won',reason=$1,updated_by=$2,updated_at=$3 WHERE invoice_id=$4",[parsed.data.reason,actorId,now,invoiceId]);
        const eventId=randomUUID();
        if(sqlite)cx.prepare("INSERT INTO invoice_financial_case_events(id,invoice_id,event_type,external_reference,reason,evidence_reference,actor_id,metadata_json,created_at) VALUES(?,?,'chargeback_won',?,?,?,?,?,?)").run(eventId,invoiceId,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,JSON.stringify({creditsReversed:0}),nowMs);
        else await cx.query("INSERT INTO invoice_financial_case_events(id,invoice_id,event_type,external_reference,reason,evidence_reference,actor_id,metadata_json,created_at) VALUES($1,$2,'chargeback_won',$3,$4,$5,$6,$7::jsonb,$8)",[eventId,invoiceId,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,JSON.stringify({creditsReversed:0}),now]);
        const wonAudit={externalReference:parsed.data.externalReference,reason:parsed.data.reason,creditsReversed:0};
        if(sqlite)cx.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'invoice.chargeback_won','invoice',?,?,?)").run(randomUUID(),actorId,invoiceId,JSON.stringify(wonAudit),nowMs);
        else await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'invoice.chargeback_won','invoice',$3,$4::jsonb,$5)",[randomUUID(),actorId,invoiceId,JSON.stringify(wonAudit),now]);
        return {status:"chargeback_won",idempotent:false,creditsReversed:0};
      }
      if(financialCase.status==="chargeback_lost")return {status:"chargeback_lost",idempotent:true,creditsReversed:0};
      if(!["chargeback_open","pending_credit_review","chargeback_lost"].includes(String(financialCase.status)))throw new Error("chargeback_case_not_open");
      const account=sqlite?cx.prepare("SELECT id FROM users WHERE id=?").get(invoice.user_id):(await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[invoice.user_id])).rows[0];
      if(!account)throw new Error("invoice_user_not_found");
      let credits=0,subscriptionPeriod:any=null;
      if(invoice.kind==="credits"){
        if(invoice.provider!=="qvapay"||!invoice.provider_invoice_id)throw new Error("chargeback_invoice_not_supported");
        const im=parseMeta(invoice.meta_json),expected=Number(im.credits??im.expectedCredits);
        if(!Number.isSafeInteger(expected)||expected<=0)throw new Error("invoice_credit_metadata_invalid");
        const grant=sqlite?cx.prepare("SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=?").get("qvapay:"+invoice.provider_invoice_id):(await cx.query("SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1",["qvapay:"+invoice.provider_invoice_id])).rows[0];
        if(!grant||String(grant.user_id)!==String(invoice.user_id)||grant.type!=="grant_purchase"||grant.source!=="purchase"||Number(grant.amount)!==expected||grant.ref_type!=="invoice"||String(grant.ref_id)!==invoiceId)throw new Error("invoice_credit_grant_mismatch");
        credits=expected;
      }else if(invoice.kind==="subscription"){
        const im=parseMeta(invoice.meta_json),subscriptionId=String(im.subscriptionId??""),startIso=String(im.periodStart??""),endIso=String(im.periodEnd??"");
        const start=new Date(startIso),end=new Date(endIso);
        if(!z.string().uuid().safeParse(subscriptionId).success||!Number.isFinite(start.getTime())||!Number.isFinite(end.getTime())||end<=start||start.toISOString()!==startIso||end.toISOString()!==endIso)throw new Error("subscription_refund_period_unverifiable");
        const sub=sqlite?cx.prepare("SELECT id FROM subscriptions WHERE id=? AND user_id=?").get(subscriptionId,invoice.user_id):(await cx.query("SELECT id FROM subscriptions WHERE id=$1 AND user_id=$2 FOR UPDATE",[subscriptionId,invoice.user_id])).rows[0];
        if(!sub)throw new Error("subscription_refund_subscription_mismatch");
        let grantKey="";
        if(invoice.provider==="qvapay"&&invoice.provider_invoice_id)grantKey="qvapay:"+invoice.provider_invoice_id;
        else if(invoice.provider==="trust_wallet"){
          const receipts=sqlite?cx.prepare("SELECT network,tx_hash FROM crypto_payment_receipts WHERE invoice_id=? AND user_id=? AND status='confirmed'").all(invoiceId,invoice.user_id):(await cx.query("SELECT network,tx_hash FROM crypto_payment_receipts WHERE invoice_id=$1 AND user_id=$2 AND status='confirmed'",[invoiceId,invoice.user_id])).rows;
          if(receipts.length!==1)throw new Error("subscription_refund_payment_receipt_ambiguous");
          grantKey="trust_wallet:"+receipts[0].network+":"+String(receipts[0].tx_hash).toLowerCase();
          if(String((im.crypto??{}).txHash??"").toLowerCase()!==String(receipts[0].tx_hash).toLowerCase())throw new Error("subscription_refund_payment_receipt_mismatch");
        }else throw new Error("chargeback_invoice_not_supported");
        const initial=Number(im.credits??im.expectedCredits??0);
        if(!Number.isSafeInteger(initial)||initial<0)throw new Error("invoice_credit_metadata_invalid");
        const grant=sqlite?cx.prepare("SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=?").get(grantKey):(await cx.query("SELECT id,user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1",[grantKey])).rows[0];
        if((initial>0&&!grant)||(grant&&(String(grant.user_id)!==String(invoice.user_id)||grant.type!=="grant_subscription"||grant.source!=="subscription"||Number(grant.amount)!==initial||grant.ref_type!=="subscription"||String(grant.ref_id)!==subscriptionId)))throw new Error("subscription_refund_initial_grant_mismatch");
        credits=initial;
        const terms=sqlite?cx.prepare("SELECT id FROM invoices WHERE kind='subscription' AND status='paid' AND json_extract(meta_json,'$.subscriptionId')=? AND json_extract(meta_json,'$.periodStart')=? AND json_extract(meta_json,'$.periodEnd')=?").all(subscriptionId,startIso,endIso):(await cx.query("SELECT id FROM invoices WHERE kind='subscription' AND status='paid' AND meta_json->>'subscriptionId'=$1 AND meta_json->>'periodStart'=$2 AND meta_json->>'periodEnd'=$3",[subscriptionId,startIso,endIso])).rows;
        if(terms.length!==1||String(terms[0].id)!==invoiceId)throw new Error("subscription_refund_period_invoice_ambiguous");
        const grants=sqlite?cx.prepare("SELECT amount,meta_json FROM credit_ledger WHERE user_id=? AND type='grant_subscription' AND source='subscription' AND ref_type='subscription' AND ref_id=?").all(invoice.user_id,subscriptionId):(await cx.query("SELECT amount,meta_json FROM credit_ledger WHERE user_id=$1 AND type='grant_subscription' AND source='subscription' AND ref_type='subscription' AND ref_id=$2",[invoice.user_id,subscriptionId])).rows;
        for(const g of grants){const gm=parseMeta(g.meta_json);if(gm.annual!==true)continue;const same=String(gm.annualTermStart??"")===startIso&&String(gm.annualTermEnd??"")===endIso;if(gm.sourceInvoiceId===invoiceId){if(!same||!Number.isSafeInteger(Number(g.amount))||Number(g.amount)<=0)throw new Error("subscription_refund_annual_grant_mismatch");credits+=Number(g.amount);}else if(same)throw new Error("subscription_refund_annual_grant_ambiguous");}
        const revRef="chargeback:"+parsed.data.externalReference;
        const existingRev=sqlite?cx.prepare("SELECT subscription_id,user_id,period_start,period_end,reason,external_refund_reference FROM subscription_period_revocations WHERE invoice_id=?").get(invoiceId):(await cx.query("SELECT subscription_id,user_id,period_start,period_end,reason,external_refund_reference FROM subscription_period_revocations WHERE invoice_id=$1 FOR UPDATE",[invoiceId])).rows[0];
        if(existingRev&&(String(existingRev.subscription_id)!==subscriptionId||String(existingRev.user_id)!==String(invoice.user_id)||new Date(existingRev.period_start).getTime()!==start.getTime()||new Date(existingRev.period_end).getTime()!==end.getTime()||existingRev.reason!==parsed.data.reason||existingRev.external_refund_reference!==revRef))throw new Error("subscription_refund_revocation_conflict");
        if(!existingRev){if(sqlite)cx.prepare("INSERT INTO subscription_period_revocations(invoice_id,subscription_id,user_id,period_start,period_end,reason,external_refund_reference,revoked_by,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(invoiceId,subscriptionId,invoice.user_id,start.getTime(),end.getTime(),parsed.data.reason,revRef,actorId,nowMs);else await cx.query("INSERT INTO subscription_period_revocations(invoice_id,subscription_id,user_id,period_start,period_end,reason,external_refund_reference,revoked_by,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",[invoiceId,subscriptionId,invoice.user_id,start,end,parsed.data.reason,revRef,actorId,now]);}
        subscriptionPeriod={subscriptionId,periodStart:startIso,periodEnd:endIso};
      }else throw new Error("chargeback_invoice_not_supported");
      if(!Number.isSafeInteger(credits)||credits<0)throw new Error("chargeback_credit_total_invalid");
      const bal=sqlite?cx.prepare("SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0) AS balance FROM credit_ledger WHERE user_id=?").get(invoice.user_id):(await cx.query("SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS balance FROM credit_ledger WHERE user_id=$1",[invoice.user_id])).rows[0];
      const available=Number(bal?.balance??0);
      if(!Number.isSafeInteger(available)||available<0)throw new Error("ledger_balance_invariant_failed");
      const existingLedger=sqlite?cx.prepare("SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=?").get(lossKey):(await cx.query("SELECT id,user_id,type,source,amount,ref_type,ref_id,meta_json FROM credit_ledger WHERE idempotency_key=$1",[lossKey])).rows[0];
      let ledgerId=existingLedger?.id??null;
      if(existingLedger){const lm=parseMeta(existingLedger.meta_json);if(String(existingLedger.user_id)!==String(invoice.user_id)||existingLedger.type!=="adjust_admin"||existingLedger.source!=="admin"||Number(existingLedger.amount)!==-credits||existingLedger.ref_type!=="invoice_chargeback"||String(existingLedger.ref_id)!==invoiceId||lm.externalReference!==parsed.data.externalReference)throw new Error("chargeback_idempotency_conflict");}
      else if(available>=credits&&credits>0){ledgerId=randomUUID();const lm={actorId,externalReference:parsed.data.externalReference,reason:parsed.data.reason,invoiceId,direction:"chargeback_loss_debit"};if(sqlite){cx.prepare("INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES(?,?,'adjust_admin','admin',?,'invoice_chargeback',?,?,?,?)").run(ledgerId,invoice.user_id,-credits,invoiceId,lossKey,JSON.stringify(lm),nowMs);cx.prepare("UPDATE credit_ledger SET balance_after=? WHERE id=?").run(available-credits,ledgerId);}else{await cx.query("INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'adjust_admin','admin',$3,'invoice_chargeback',$4,$5,$6::jsonb,$7)",[ledgerId,invoice.user_id,-credits,invoiceId,lossKey,JSON.stringify(lm),now]);await cx.query("UPDATE credit_ledger SET balance_after=$1 WHERE id=$2",[available-credits,ledgerId]);}}
      const pending=credits>0&&!ledgerId;
      if(sqlite)cx.prepare("UPDATE invoice_financial_cases SET status=?,reason=?,evidence_reference=?,updated_by=?,ledger_id=?,updated_at=? WHERE invoice_id=?").run(pending?"pending_credit_review":"chargeback_lost",parsed.data.reason,parsed.data.evidenceReference??null,actorId,ledgerId,nowMs,invoiceId);
      else await cx.query("UPDATE invoice_financial_cases SET status=$1,reason=$2,evidence_reference=$3,updated_by=$4,ledger_id=$5,updated_at=$6 WHERE invoice_id=$7",[pending?"pending_credit_review":"chargeback_lost",parsed.data.reason,parsed.data.evidenceReference??null,actorId,ledgerId,now,invoiceId]);
      const eventId=randomUUID(),eventType=pending?"chargeback_lost":"chargeback_lost";
      const eventMeta={creditsReversed:ledgerId?credits:0,requiredCredits:credits,availableCredits:available,pendingCreditReview:pending,ledgerId,subscriptionPeriod};
      if(sqlite)cx.prepare("INSERT INTO invoice_financial_case_events(id,invoice_id,event_type,external_reference,reason,evidence_reference,actor_id,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)").run(eventId,invoiceId,eventType,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,JSON.stringify(eventMeta),nowMs);
      else await cx.query("INSERT INTO invoice_financial_case_events(id,invoice_id,event_type,external_reference,reason,evidence_reference,actor_id,metadata_json,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)",[eventId,invoiceId,eventType,parsed.data.externalReference,parsed.data.reason,parsed.data.evidenceReference??null,actorId,JSON.stringify(eventMeta),now]);
      const auditId=randomUUID(),auditMeta={decision:"lost",externalReference:parsed.data.externalReference,reason:parsed.data.reason,creditsReversed:ledgerId?credits:0,requiredCredits:credits,availableCredits:available,pendingCreditReview:pending,ledgerId,subscriptionPeriod};
      if(sqlite)cx.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,'invoice',?,?,?)").run(auditId,actorId,pending?"invoice.chargeback_lost_pending_credit_review":"invoice.chargeback_lost","invoice",invoiceId,JSON.stringify(auditMeta),nowMs);
      else await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,$3,'invoice',$4,$5::jsonb,$6)",[auditId,actorId,pending?"invoice.chargeback_lost_pending_credit_review":"invoice.chargeback_lost",invoiceId,JSON.stringify(auditMeta),now]);
      return {status:pending?"pending_credit_review":"chargeback_lost",idempotent:Boolean(existingLedger),creditsReversed:ledgerId?credits:0,requiredCredits:credits,availableCredits:available,pendingCreditReview:pending,subscriptionPeriodRevoked:Boolean(subscriptionPeriod)};
    };
    let result:any;
    if(isPg()) result=await tx(cx=>apply(cx,false));
    else {
      state.sqlite.exec("BEGIN IMMEDIATE");
      try { result=await apply(state.sqlite,true); state.sqlite.exec("COMMIT"); }
      catch(error) { state.sqlite.exec("ROLLBACK"); throw error; }
    }
    return c.json({ok:true,invoiceId,decision:parsed.data.decision,...result,...requestId},result.pendingCreditReview?202:200);
  }catch(error){
    const code=String((error as Error)?.message??"");
    const conflict=["invoice_not_paid","invoice_financial_case_conflict","chargeback_case_not_open","chargeback_invoice_not_supported","chargeback_invoice_amount_not_supported","invoice_credit_metadata_invalid","invoice_credit_grant_mismatch","subscription_refund_period_unverifiable","subscription_refund_subscription_mismatch","subscription_refund_payment_receipt_ambiguous","subscription_refund_payment_receipt_mismatch","subscription_refund_initial_grant_mismatch","subscription_refund_period_invoice_ambiguous","subscription_refund_annual_grant_mismatch","subscription_refund_annual_grant_ambiguous","subscription_refund_revocation_conflict","chargeback_credit_total_invalid","chargeback_idempotency_conflict","ledger_balance_invariant_failed"].includes(code);
    if(code==="invoice_not_found")return c.json({ok:false,error:code,...requestId},404);
    if(conflict)return c.json({ok:false,error:code,...requestId},409);
    throw error;
  }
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

// Administrative incident register. Records are persisted in the platform database
// and are intentionally separate from the immutable audit log.
admin.get("/incidents", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
    return c.json({ ok: false, error: "invalid_limit" }, 400);
  }
  if (isPg()) {
    const rows = (await pg().query(
      `SELECT i.id,i.title,i.severity,i.status,i.description,i.source,
        i.created_by AS "createdBy",u.email AS "createdByEmail",
        i.created_at AS "createdAt",i.updated_at AS "updatedAt",i.resolved_at AS "resolvedAt"
       FROM admin_incidents i
       LEFT JOIN users u ON u.id=i.created_by
       ORDER BY i.updated_at DESC,i.id DESC LIMIT $1`,
      [rawLimit],
    )).rows;
    return c.json({ ok: true, incidents: rows });
  }
  const rows = state.sqlite.prepare(
    `SELECT i.id,i.title,i.severity,i.status,i.description,i.source,
      i.created_by AS createdBy,u.email AS createdByEmail,
      i.created_at AS createdAt,i.updated_at AS updatedAt,i.resolved_at AS resolvedAt
     FROM admin_incidents i
     LEFT JOIN users u ON u.id=i.created_by
     ORDER BY i.updated_at DESC,i.id DESC LIMIT ?`,
  ).all(rawLimit);
  return c.json({ ok: true, incidents: rows });
});

admin.post("/incidents", requirePermission("admin:write"), async (c) => {
  const parsed = z.object({
    title: z.string().trim().min(5).max(200),
    severity: z.enum(["low","medium","high","critical"]).default("medium"),
    description: z.string().trim().min(1).max(10000),
    source: z.string().trim().min(1).max(120).default("admin"),
  }).safeParse(await readJsonBodySafe(c));
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);

  const actor = c.get("user");
  const id = randomUUID();
  const now = new Date();
  if (isPg()) {
    await pg().query(
      `INSERT INTO admin_incidents
        (id,title,severity,status,description,source,created_by,created_at,updated_at)
       VALUES ($1,$2,$3,'open',$4,$5,$6,$7,$7)`,
      [id, parsed.data.title, parsed.data.severity, parsed.data.description, parsed.data.source, actor.id, now],
    );
  } else {
    const ts = Date.now();
    state.sqlite.prepare(
      `INSERT INTO admin_incidents
       (id,title,severity,status,description,source,created_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(id, parsed.data.title, parsed.data.severity, "open", parsed.data.description, parsed.data.source, actor.id, ts, ts);
  }
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log (id,actor_user_id,action,target_type,target_id,meta_json,created_at)
       VALUES ($1,$2,'incident.created','admin_incident',$3,$4,$5)`,
      [randomUUID(), actor.id, id, JSON.stringify({ severity: parsed.data.severity, source: parsed.data.source }), now],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: actor.id, action: "incident.created",
      targetType: "admin_incident", targetId: id,
      metaJson: JSON.stringify({ severity: parsed.data.severity, source: parsed.data.source }),
      createdAt: now.getTime(),
    }).run();
  }
  return c.json({ ok: true, id, status: "open" }, 201);
});

admin.patch("/incidents/:id", requirePermission("admin:write"), async (c) => {
  const id = c.req.param("id");
  if (!id || id.length > 128) return c.json({ ok: false, error: "invalid_id" }, 400);
  const parsed = z.object({
    title: z.string().trim().min(5).max(200).optional(),
    severity: z.enum(["low","medium","high","critical"]).optional(),
    status: z.enum(["open","investigating","resolved"]).optional(),
    description: z.string().trim().min(1).max(10000).optional(),
  }).safeParse(await readJsonBodySafe(c));
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return c.json({ ok: false, error: "invalid_input" }, 400);
  }

  const current = isPg()
    ? (await pg().query("SELECT id FROM admin_incidents WHERE id=$1 LIMIT 1", [id])).rows[0]
    : state.sqlite.prepare("SELECT id FROM admin_incidents WHERE id=? LIMIT 1").get(id);
  if (!current) return c.json({ ok: false, error: "incident_not_found" }, 404);

  const status = parsed.data.status;
  const resolvedAt = status === "resolved" ? new Date() : status ? null : undefined;
  if (isPg()) {
    const sets: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, value: unknown) => { sets.push(sql); values.push(value); };
    if (parsed.data.title !== undefined) add(`title=${values.length + 1}`, parsed.data.title);
    if (parsed.data.severity !== undefined) add(`severity=${values.length + 1}`, parsed.data.severity);
    if (parsed.data.status !== undefined) add(`status=${values.length + 1}`, parsed.data.status);
    if (parsed.data.description !== undefined) add(`description=${values.length + 1}`, parsed.data.description);
    if (resolvedAt !== undefined) add(`resolved_at=${values.length + 1}`, resolvedAt);
    add(`updated_at=${values.length + 1}`, new Date());
    values.push(id);
    await pg().query(`UPDATE admin_incidents SET ${sets.join(",")} WHERE id=${values.length} `, values);
  } else {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (parsed.data.title !== undefined) { sets.push("title=?"); values.push(parsed.data.title); }
    if (parsed.data.severity !== undefined) { sets.push("severity=?"); values.push(parsed.data.severity); }
    if (parsed.data.status !== undefined) { sets.push("status=?"); values.push(parsed.data.status); }
    if (parsed.data.description !== undefined) { sets.push("description=?"); values.push(parsed.data.description); }
    if (resolvedAt !== undefined) { sets.push("resolved_at=?"); values.push(resolvedAt ? resolvedAt.getTime() : null); }
    sets.push("updated_at=?"); values.push(Date.now()); values.push(id);
    state.sqlite.prepare(`UPDATE admin_incidents SET ${sets.join(",")} WHERE id=?`).run(...values);
  }
  const actor = c.get("user");
  const auditMeta = { fields: Object.keys(parsed.data), status: parsed.data.status ?? null };
  if (isPg()) {
    await pg().query(
      `INSERT INTO audit_log (id,actor_user_id,action,target_type,target_id,meta_json,created_at)
       VALUES ($1,$2,'incident.updated','admin_incident',$3,$4,$5)`,
      [randomUUID(), actor.id, id, JSON.stringify(auditMeta), new Date()],
    );
  } else {
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: actor.id, action: "incident.updated",
      targetType: "admin_incident", targetId: id, metaJson: JSON.stringify(auditMeta),
      createdAt: Date.now(),
    }).run();
  }
  return c.json({ ok: true, id });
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
admin.get("/security/ip-blocks", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query(
        `SELECT b.id,b.ip,b.reason,b.created_at AS "createdAt",b.created_by AS "createdBy",u.email AS "createdByEmail"
         FROM admin_ip_blocks b LEFT JOIN users u ON u.id=b.created_by
         ORDER BY b.created_at DESC,b.id DESC LIMIT $1`,
        [rawLimit],
      )).rows
    : state.sqlite.prepare(
        `SELECT b.id,b.ip,b.reason,b.created_at AS createdAt,b.created_by AS createdBy,u.email AS createdByEmail
         FROM admin_ip_blocks b LEFT JOIN users u ON u.id=b.created_by
         ORDER BY b.created_at DESC,b.id DESC LIMIT ?`,
      ).all(rawLimit);
  return c.json({ ok: true, blocks: rows });
});

admin.post("/security/ip-blocks", requirePermission("admin:write"), async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    ip: z.string().trim().max(64),
    reason: z.string().trim().min(3).max(500),
  }).strict().safeParse(body.data);
  if (!parsed.success || isIP(parsed.data.ip) === 0) return c.json({ ok: false, error: "invalid_ip" }, 400);
  const id = randomUUID();
  const now = new Date();
  try {
    if (isPg()) {
      await pg().query(
        `INSERT INTO admin_ip_blocks(id,ip,reason,created_by,created_at) VALUES($1,$2,$3,$4,$5)`,
        [id, parsed.data.ip, parsed.data.reason, c.get("user").id, now],
      );
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'security.ip_block.created','admin_ip_block',$3,$4::jsonb,$5)`,
        [randomUUID(),c.get("user").id,id,JSON.stringify({ ip: parsed.data.ip, reason: parsed.data.reason }),now],
      );
    } else {
      state.sqlite.transaction(() => {
        state.sqlite.prepare(
          `INSERT INTO admin_ip_blocks(id,ip,reason,created_by,created_at) VALUES(?,?,?,?,?)`,
        ).run(id, parsed.data.ip, parsed.data.reason, c.get("user").id, now.getTime());
        state.sqlite.prepare(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)`,
        ).run(randomUUID(),c.get("user").id,"security.ip_block.created","admin_ip_block",id,JSON.stringify({ ip: parsed.data.ip, reason: parsed.data.reason }),now.getTime());
      }).immediate();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/unique|duplicate/i.test(message)) return c.json({ ok: false, error: "ip_already_blocked" }, 409);
    throw error;
  }
  return c.json({ ok: true, block: { id, ip: parsed.data.ip, reason: parsed.data.reason, createdAt: now } }, 201);
});

admin.delete("/security/ip-blocks/:id", requirePermission("admin:write"), async (c) => {
  const id = c.req.param("id");
  if (!id || id.length > 128) return c.json({ ok: false, error: "invalid_id" }, 400);
  const now = new Date();
  if (isPg()) {
    const result = await pg().query("DELETE FROM admin_ip_blocks WHERE id=$1 RETURNING id,ip", [id]);
    const row = result.rows[0];
    if (!row) return c.json({ ok: false, error: "ip_block_not_found" }, 404);
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
       VALUES($1,$2,'security.ip_block.removed','admin_ip_block',$3,$4::jsonb,$5)`,
      [randomUUID(),c.get("user").id,id,JSON.stringify({ ip: row.ip }),now],
    );
    return c.json({ ok: true, id });
  }
  const row = state.sqlite.prepare("SELECT id,ip FROM admin_ip_blocks WHERE id=?").get(id) as any;
  if (!row) return c.json({ ok: false, error: "ip_block_not_found" }, 404);
  state.sqlite.transaction(() => {
    state.sqlite.prepare("DELETE FROM admin_ip_blocks WHERE id=?").run(id);
    state.sqlite.prepare(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)`,
    ).run(randomUUID(),c.get("user").id,"security.ip_block.removed","admin_ip_block",id,JSON.stringify({ ip: row.ip }),now.getTime());
  }).immediate();
  return c.json({ ok: true, id });
});

admin.get("/security/login-attempts", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT id,email,ip,ok,created_at AS \"createdAt\" FROM login_attempts WHERE ok=FALSE ORDER BY created_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT id,email,ip,ok,created_at AS createdAt FROM login_attempts WHERE ok=0 ORDER BY created_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, attempts: rows });
});



const toIso = (v: unknown): string | null => { if (v == null) return null; const d = v instanceof Date ? v : new Date(typeof v === "number" ? v : String(v)); return Number.isFinite(d.getTime()) ? d.toISOString() : null; };

admin.get("/settings", requirePermission("admin:read"), async (c) => {
  if (isPg()) {
    const row = (await pg().query(
      "SELECT id,maintenance_enabled,maintenance_message,updated_by,updated_at FROM admin_settings WHERE id='global' LIMIT 1",
    )).rows[0];
    return c.json({ ok: true, settings: row ? {
      id: row.id,
      maintenanceEnabled: row.maintenance_enabled === true,
      maintenanceMessage: row.maintenance_message,
      updatedBy: row.updated_by ?? null,
      updatedAt: toIso(row.updated_at),
    } : null });
  }
  const row = state.sqlite.prepare(
    "SELECT id,maintenance_enabled,maintenance_message,updated_by,updated_at FROM admin_settings WHERE id='global' LIMIT 1",
  ).get() as any;
  return c.json({ ok: true, settings: row ? {
    id: row.id,
    maintenanceEnabled: row.maintenance_enabled === 1,
    maintenanceMessage: row.maintenance_message,
    updatedBy: row.updated_by ?? null,
    updatedAt: toIso(row.updated_at),
  } : null });
});

admin.patch("/settings", requirePermission("admin:write"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    maintenanceEnabled: z.boolean(),
    maintenanceMessage: z.string().trim().min(1).max(500),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const now = new Date();

  if (isPg()) {
    const result = await tx(async (cx) => {
    const upserted = await cx.query(
      `INSERT INTO admin_settings(id,maintenance_enabled,maintenance_message,updated_by,updated_at)
       VALUES('global',$1,$2,$3,$4)
       ON CONFLICT(id) DO UPDATE SET
         maintenance_enabled=EXCLUDED.maintenance_enabled,
         maintenance_message=EXCLUDED.maintenance_message,
         updated_by=EXCLUDED.updated_by,
         updated_at=EXCLUDED.updated_at
       RETURNING id,maintenance_enabled,maintenance_message,updated_by,updated_at`,
      [parsed.data.maintenanceEnabled, parsed.data.maintenanceMessage, userId, now],
    );
    await cx.query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
       VALUES($1,$2,'admin.settings.updated','admin_settings','global',$3::jsonb,$4)`,
      [randomUUID(), userId, JSON.stringify(parsed.data), now],
    );
    return upserted;
    });
    // Invalidate only after the commit so a concurrent reader cannot re-cache the old value.
    invalidateAdminRuntimeSettingsCache();
    return c.json({ ok: true, settings: {
      id: result.rows[0].id,
      maintenanceEnabled: result.rows[0].maintenance_enabled === true,
      maintenanceMessage: result.rows[0].maintenance_message,
      updatedBy: result.rows[0].updated_by,
      updatedAt: toIso(result.rows[0].updated_at),
    }});
  }

  const result = state.sqlite.transaction(() => {
    state.sqlite.prepare(
      `INSERT INTO admin_settings(id,maintenance_enabled,maintenance_message,updated_by,updated_at)
       VALUES('global',?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET
         maintenance_enabled=excluded.maintenance_enabled,
         maintenance_message=excluded.maintenance_message,
         updated_by=excluded.updated_by,
         updated_at=excluded.updated_at`,
    ).run(parsed.data.maintenanceEnabled ? 1 : 0, parsed.data.maintenanceMessage, userId, Date.now());
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), userId, "admin.settings.updated", "admin_settings", "global", JSON.stringify(parsed.data), Date.now());
    return state.sqlite.prepare(
      "SELECT id,maintenance_enabled,maintenance_message,updated_by,updated_at FROM admin_settings WHERE id='global'",
    ).get() as any;
  }).immediate();
  invalidateAdminRuntimeSettingsCache();

  return c.json({ ok: true, settings: {
    id: result.id,
    maintenanceEnabled: result.maintenance_enabled === 1,
    maintenanceMessage: result.maintenance_message,
    updatedBy: result.updated_by,
    updatedAt: toIso(result.updated_at),
  }});
});

admin.get("/users/search", requirePermission("admin:read"), async (c) => {
  const q = String(c.req.query("q") ?? "").trim().slice(0, 120);
  const limit = Math.min(100, Math.max(1, Number(c.req.query("limit")) || 100));
  const offset = Math.min(100000, Math.max(0, Number(c.req.query("offset")) || 0));
  if (isPg()) {
    const pattern = `%${q}%`;
    const [rows, count] = await Promise.all([
      pg().query(
        `SELECT id,email,role,status FROM users
         WHERE ($1 = '' OR email ILIKE $2 OR id::text ILIKE $2)
         ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
        [q, pattern, limit, offset],
      ),
      pg().query(
        `SELECT COUNT(*)::int AS total FROM users
         WHERE ($1 = '' OR email ILIKE $2 OR id::text ILIKE $2)`,
        [q, pattern],
      ),
    ]);
    return c.json({ ok: true, items: rows.rows, total: Number(count.rows[0]?.total ?? 0), limit, offset });
  }
  const pattern = `%${q}%`;
  const items = state.sqlite.prepare(
    `SELECT id,email,role,status FROM users
     WHERE (? = '' OR email LIKE ? COLLATE NOCASE OR id LIKE ? COLLATE NOCASE)
     ORDER BY created_at DESC LIMIT ? OFFSET ?`,
  ).all(q, pattern, pattern, limit, offset);
  const total = state.sqlite.prepare(
    `SELECT COUNT(*) AS total FROM users
     WHERE (? = '' OR email LIKE ? COLLATE NOCASE OR id LIKE ? COLLATE NOCASE)`,
  ).get(q, pattern, pattern) as { total: number };
  return c.json({ ok: true, items, total: Number(total.total), limit, offset });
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
    const series = (await pg().query(
      "WITH calendar AS (SELECT generate_series(CURRENT_DATE - (($1::int - 1) * INTERVAL '1 day'), CURRENT_DATE, INTERVAL '1 day')::date AS day) " +
      "SELECT calendar.day::text AS d, " +
      "(SELECT COUNT(*)::int FROM users u WHERE u.created_at >= calendar.day AND u.created_at < calendar.day + INTERVAL '1 day') AS users, " +
      "(SELECT COUNT(*)::int FROM gpu_jobs j WHERE j.created_at >= calendar.day AND j.created_at < calendar.day + INTERVAL '1 day') AS inf, " +
      "(SELECT COALESCE(SUM(i.amount_cents),0)::bigint FROM invoices i WHERE i.status='paid' AND i.paid_at >= calendar.day AND i.paid_at < calendar.day + INTERVAL '1 day') AS \"revenueCents\" " +
      "FROM calendar ORDER BY calendar.day", [days]
    )).rows;
    const byModel = (await pg().query("SELECT COALESCE(request_json->'req'->>'providerModelId', 'auto-model') AS name, COUNT(*)::int AS calls, COALESCE(SUM(consumed_credits),0)::bigint AS credits FROM gpu_jobs WHERE status='succeeded' AND settled_at >= NOW() - ($1::int * INTERVAL '1 day') GROUP BY 1 ORDER BY credits DESC LIMIT 8", [days])).rows;
    return c.json({
      ok: true, stats, series, byModel,
      users: (await pg().query(`SELECT u.id,u.email,u.role,u.status,u.email_verified_at,u.created_at, (SELECT COALESCE(SUM(CASE WHEN l.type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN l.amount WHEN l.type IN ('reserve','purchase_plan') THEN -l.amount ELSE 0 END),0)::bigint FROM credit_ledger l WHERE l.user_id=u.id) AS credits, (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id=u.id) AS "lastLoginAt" FROM users u ORDER BY u.created_at DESC LIMIT 100`)).rows,
       plans: await list("plans"), offers: await list("plan_offers"), subscriptions: await list("subscriptions"), invoices: await list("invoices"), jobs: await list("gpu_jobs"), audit: (await pg().query("SELECT a.*, actor.email AS \"actorEmail\" FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id ORDER BY a.created_at DESC LIMIT 100")).rows,
    });
  }
  const cutoff = Date.now() - days * 86400_000;
  const stats = state.sqlite.prepare(
    `SELECT
      (SELECT COUNT(*) FROM users) AS users,
      (SELECT COUNT(*) FROM users WHERE status='active') AS active,
      (SELECT COUNT(*) FROM users WHERE created_at >= @cutoff) AS newUsers,
      (SELECT COALESCE(SUM(amount_cents),0) FROM invoices WHERE status='paid' AND paid_at >= @cutoff) AS revenueCents,
      (SELECT COUNT(*) FROM gpu_jobs WHERE created_at >= @cutoff) AS inferences,
      (SELECT COALESCE(SUM(consumed_credits),0) FROM gpu_jobs WHERE status='succeeded' AND settled_at >= @cutoff) AS credits,
      (SELECT COALESCE(SUM(CASE WHEN p.interval='year' THEN p.price_cents / 12.0 ELSE p.price_cents END),0)
        FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.status='active') AS mrrCents`,
  ).get({ cutoff });
  const series = state.sqlite.prepare(
    "WITH RECURSIVE calendar(day) AS (" +
    "SELECT date('now', '-' || (@days - 1) || ' days') UNION ALL " +
    "SELECT date(day, '+1 day') FROM calendar WHERE day < date('now')) " +
    "SELECT calendar.day AS d, " +
    "(SELECT COUNT(*) FROM users u WHERE date(u.created_at)=calendar.day) AS users, " +
    "(SELECT COUNT(*) FROM gpu_jobs j WHERE date(j.created_at)=calendar.day) AS inf, " +
    "(SELECT COALESCE(SUM(i.amount_cents),0) FROM invoices i WHERE i.status='paid' AND date(i.paid_at)=calendar.day) AS revenueCents " +
    "FROM calendar ORDER BY calendar.day"
  ).all({ days });
  const byModel = state.sqlite.prepare("SELECT COALESCE(json_extract(request_json, '$.req.providerModelId'), 'auto-model') AS name, COUNT(*) AS calls, COALESCE(SUM(consumed_credits),0) AS credits FROM gpu_jobs WHERE status='succeeded' AND settled_at >= @cutoff GROUP BY 1 ORDER BY credits DESC LIMIT 8").all({ cutoff });
  return c.json({
    ok: true, stats, series, byModel,
    users: state.sqlite.prepare("SELECT u.id,u.email,u.role,u.status,u.email_verified_at AS emailVerifiedAt,u.created_at AS createdAt, (SELECT COALESCE(SUM(CASE WHEN l.type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN l.amount WHEN l.type IN ('reserve','purchase_plan') THEN -l.amount ELSE 0 END),0) FROM credit_ledger l WHERE l.user_id=u.id) AS credits, (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id=u.id) AS lastLoginAt FROM users u ORDER BY u.created_at DESC LIMIT 100").all(),
    plans: state.db.select().from(plans).orderBy(desc(plans.createdAt)).all(),
    offers: state.db.select().from(planOffers).orderBy(desc(planOffers.createdAt)).all(),
    subscriptions: state.db.select().from(subscriptions).orderBy(desc(subscriptions.createdAt)).limit(100).all(),
    invoices: state.db.select().from(invoices).orderBy(desc(invoices.createdAt)).limit(100).all(),
    jobs: state.db.select().from(gpuJobs).orderBy(desc(gpuJobs.createdAt)).limit(100).all(),
    audit: state.sqlite.prepare("SELECT a.*, a.created_at AS createdAt, a.actor_user_id AS actorUserId, a.target_type AS targetType, a.target_id AS targetId, a.meta_json AS metaJson, actor.email AS actorEmail FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id ORDER BY a.created_at DESC LIMIT 100").all(),
  });
});

// Model enable/disable management. The provider catalog stays the source of truth for
// which models exist; an override can only disable (or restore) a catalog model, and a
// missing override always means "enabled". Model IDs may contain "/" so the ID travels
// in the body instead of the path.
admin.get("/models", requirePermission("admin:read"), async (c) => {
  let overrides;
  try {
    overrides = await listModelOverrides();
  } catch {
    return c.json({ ok: false, error: "model_overrides_unavailable" }, 503);
  }
  const byId = new Map(overrides.map((o) => [o.modelId, o]));
  let catalog: any[] | null = null;
  try {
    catalog = await getNanoGptModelCatalog();
  } catch {
    catalog = null;
  }
  const models = (catalog ?? []).map((m: any) => {
    const override = byId.get(m.id) ?? null;
    return { ...m, enabled: override ? override.enabled : true, override };
  });
  const catalogIds = new Set((catalog ?? []).map((m: any) => m.id));
  return c.json({
    ok: true,
    provider: "nanogpt",
    catalogAvailable: catalog !== null,
    models,
    // Persisted overrides that cannot be matched to the live catalog (removed upstream, or catalog unavailable).
    unmatchedOverrides: overrides.filter((o) => !catalogIds.has(o.modelId)),
  });
});

admin.put("/models", requirePermission("admin:write"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    modelId: z.string().trim().min(1).max(180),
    enabled: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const { modelId, enabled } = parsed.data;
  const reason = parsed.data.reason || null;
  if (modelId === AUTO_MODEL_ID) return c.json({ ok: false, error: "auto_model_cannot_be_overridden" }, 400);

  let existing;
  try {
    existing = (await listModelOverrides()).find((o) => o.modelId === modelId) ?? null;
  } catch {
    return c.json({ ok: false, error: "model_overrides_unavailable" }, 503);
  }

  // Unknown IDs are never accepted. Only a catalog model may get a new override; restoring
  // an already persisted override stays possible even if the model left the catalog.
  const restoringExisting = enabled && existing !== null;
  if (!restoringExisting) {
    let inCatalog = false;
    try {
      inCatalog = (await getNanoGptModelCatalog()).some((m: any) => m.id === modelId);
    } catch {
      return c.json({ ok: false, error: "model_catalog_unavailable" }, 503);
    }
    if (!inCatalog) return c.json({ ok: false, error: "model_not_in_catalog" }, 404);
  }

  const actorId = c.get("user").id;
  const now = new Date();
  const previousEnabled = existing ? existing.enabled : true;
  if (previousEnabled === enabled) {
    return c.json({ ok: true, changed: false, model: { id: modelId, enabled, override: existing } });
  }
  const action = enabled ? "admin.model.enabled" : "admin.model.disabled";
  const meta = JSON.stringify({ modelId, enabled, previousEnabled, reason });

  if (isPg()) {
    await tx(async (cx) => {
      await cx.query(
        `INSERT INTO admin_model_overrides(model_id,enabled,reason,updated_by,updated_at) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(model_id) DO UPDATE SET enabled=EXCLUDED.enabled, reason=EXCLUDED.reason, updated_by=EXCLUDED.updated_by, updated_at=EXCLUDED.updated_at`,
        [modelId, enabled, reason, actorId, now],
      );
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,$3,'model',$4,$5::jsonb,$6)`,
        [randomUUID(), actorId, action, modelId, meta, now],
      );
    });
  } else {
    state.sqlite.transaction(() => {
      state.sqlite.prepare(
        `INSERT INTO admin_model_overrides(model_id,enabled,reason,updated_by,updated_at) VALUES(?,?,?,?,?)
         ON CONFLICT(model_id) DO UPDATE SET enabled=excluded.enabled, reason=excluded.reason, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
      ).run(modelId, enabled ? 1 : 0, reason, actorId, now.getTime());
      state.sqlite.prepare(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)`,
      ).run(randomUUID(), actorId, action, "model", modelId, meta, now.getTime());
    }).immediate();
  }
  return c.json({
    ok: true, changed: true,
    model: { id: modelId, enabled, override: { modelId, enabled, reason, updatedBy: actorId, updatedAt: now.toISOString() } },
  });
});
