#!/usr/bin/env node
/**
 * Reconcile QvaPay invoices whose createInvoice response was lost.
 *
 * Requires PostgreSQL (DATABASE_URL) and merchant app credentials. The provider
 * lookup-by-remote_id path is deployment-specific: set QVAPAY_REMOTE_LOOKUP_PATH
 * to a path template containing {remote_id} only after confirming it in the
 * current QvaPay merchant documentation. Without it the script refuses to run
 * (exit 2) instead of guessing an endpoint.
 */
import { randomUUID } from "node:crypto";
import { QvaPayClient, qvapayAuthFromEnv } from "@axyron/payments";
import { initState, closeState, getPg } from "../apps/api/src/lib/state.ts";
import { applyQvaPayInvoiceEventPg } from "../apps/api/src/lib/qvapay-events.ts";
import { reconcileQvaPayOrphans, type QvaPayRemoteInvoice } from "../apps/api/src/lib/qvapay-reconcile.ts";

function fail(message: string, code = 2): never {
  console.error(JSON.stringify({ level: "error", event: "qvapay_reconcile_not_configured", message }));
  process.exit(code);
}

const databaseUrl = process.env.DATABASE_URL || "";
if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) fail("DATABASE_URL must point to PostgreSQL");
const auth = qvapayAuthFromEnv(process.env as Record<string, string | undefined>);
if (!auth) fail("QvaPay credentials are not configured");
const lookupTemplate = process.env.QVAPAY_REMOTE_LOOKUP_PATH?.trim();
if (!lookupTemplate || !lookupTemplate.includes("{remote_id}")) {
  fail("QVAPAY_REMOTE_LOOKUP_PATH must contain {remote_id} (confirm the endpoint in QvaPay docs)");
}

await initState();
const pool = getPg();
const client = new QvaPayClient({ baseUrl: process.env.QVAPAY_API_BASE, auth });

const lock = await pool.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", ["qvapay-reconcile"]);
if (!lock.rows[0]?.ok) {
  console.error(JSON.stringify({ level: "error", event: "qvapay_reconcile_already_running" }));
  await closeState();
  process.exit(3);
}

try {
  const summary = await reconcileQvaPayOrphans({
    listOrphans: async ({ olderThan, limit }) => {
      const r = await pool.query(
        `SELECT id, created_at, meta_json->>'providerStatus' AS provider_status
         FROM invoices
         WHERE provider='qvapay' AND status='pending' AND provider_invoice_id IS NULL
           AND created_at < $1
           AND meta_json->>'providerStatus' IN ('provider_request_started','provider_error_ambiguous','provider_response_missing_uuid')
         ORDER BY created_at ASC LIMIT $2`,
        [olderThan, limit],
      );
      return r.rows.map((row: any) => ({ id: String(row.id), createdAt: new Date(row.created_at), providerStatus: row.provider_status ?? null }));
    },
    lookupByRemoteId: async (remoteId): Promise<QvaPayRemoteInvoice | null> => {
      const path = lookupTemplate.replace("{remote_id}", encodeURIComponent(remoteId));
      const res = await client.request<Record<string, any>>("POST", path);
      if (!res.ok) return null;
      const d = res.data?.data ?? res.data ?? null;
      if (!d) return null;
      return { transaction_uuid: d.transaction_uuid ?? d.uuid, status: d.status, amount: d.amount };
    },
    apply: (event) => applyQvaPayInvoiceEventPg(event),
    cancel: async (invoiceId) => {
      const now = new Date();
      const r = await pool.query(
        `UPDATE invoices SET status='canceled' WHERE id=$1 AND status='pending' AND provider_invoice_id IS NULL RETURNING id`,
        [invoiceId],
      );
      if (r.rowCount === 1) {
        await pool.query(
          `INSERT INTO audit_log(id,action,target_type,target_id,meta_json,created_at) VALUES($1,'qvapay.reconcile.canceled','invoice',$2,$3::jsonb,$4)`,
          [randomUUID(), invoiceId, JSON.stringify({ reason: "provider_invoice_not_found_after_24h" }), now],
        );
      }
    },
    limit: Number(process.env.QVAPAY_RECONCILE_LIMIT ?? 100),
  });
  console.log(JSON.stringify({ level: "info", event: "qvapay_reconcile_complete", ...summary }));
  process.exitCode = summary.errors > 0 ? 1 : 0;
} catch (error) {
  console.error(JSON.stringify({ level: "error", event: "qvapay_reconcile_failed", message: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
} finally {
  await pool.query("SELECT pg_advisory_unlock(hashtext($1))", ["qvapay-reconcile"]).catch(() => {});
  await closeState();
}
