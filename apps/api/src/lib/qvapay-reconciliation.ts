import type { Pool } from "pg";
import { createHmac, randomUUID } from "node:crypto";
import { QvaPayClient, qvapayAuthFromEnv } from "@axyron/payments";
import { webhooks } from "../routes/webhooks.ts";

const DEFAULT_INTERVAL_MS = 60_000;
const DEFAULT_POLL_DELAY_MS = 300_000;
const DEFAULT_BATCH_SIZE = 10;
const MAX_BACKOFF_MS = 3_600_000;

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

function safeError(value: unknown): string {
  return (value instanceof Error ? value.message : String(value))
    .replace(/[\r\n\t]+/g, " ")
    .slice(0, 300);
}

export interface QvaPayReconciliationRunner {
  start(): void;
  stopAndWait(): Promise<void>;
}

/**
 * Polls locally pending merchant invoices against QvaPay's authenticated detail
 * endpoint. Provider state is never trusted until UUID, remote_id and amount
 * match the immutable local invoice snapshot. Terminal state is then routed
 * through the same atomic webhook processor used by signed provider callbacks.
 *
 * PostgreSQL row leases make this safe across multiple API replicas.
 */
export function createQvaPayReconciliationRunner(
  pool: Pool,
  env: Record<string, string | undefined> = process.env,
): QvaPayReconciliationRunner | null {
  if (!enabled(env.AXYRON_QVAPAY_RECONCILIATION_ENABLED)) return null;
  const auth = qvapayAuthFromEnv(env);
  if (!auth || auth.mode !== "app") throw new Error("qvapay_reconciliation_requires_app_credentials");
  // Capture the narrowed secret before entering nested async functions; TypeScript
  // does not preserve the union narrowing for the captured auth object in closures.
  const appSecret = auth.appSecret;

  const intervalMs = Number(env.AXYRON_QVAPAY_RECONCILIATION_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);
  const pollDelayMs = Number(env.AXYRON_QVAPAY_RECONCILIATION_POLL_DELAY_MS ?? DEFAULT_POLL_DELAY_MS);
  const batchSize = Number(env.AXYRON_QVAPAY_RECONCILIATION_BATCH_SIZE ?? DEFAULT_BATCH_SIZE);
  // A batch is processed sequentially. The lease must cover the worst-case
  // provider timeout for every claimed invoice, plus DB/webhook settlement time,
  // otherwise a second replica could reclaim later items while this batch runs.
  const providerTimeoutMs = 15_000;
  const leaseMs = Math.max(30_000, intervalMs * 2, batchSize * (providerTimeoutMs + 5_000) + 30_000);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 15_000 || intervalMs > 3_600_000) throw new Error("invalid_qvapay_reconciliation_interval");
  if (!Number.isSafeInteger(pollDelayMs) || pollDelayMs < 60_000 || pollDelayMs > 86_400_000) throw new Error("invalid_qvapay_reconciliation_poll_delay");
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 50) throw new Error("invalid_qvapay_reconciliation_batch_size");

  const client = new QvaPayClient({ baseUrl: env.QVPAY_API_BASE, auth, timeoutMs: providerTimeoutMs });
  const owner = "qvapay-reconcile-" + randomUUID();
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  let stopped = false;

  async function claimBatch(): Promise<Array<{ invoice_id: string; provider_invoice_id: string; amount_cents: number; attempts: number }>> {
    const cx = await pool.connect();
    try {
      await cx.query("BEGIN");
      await cx.query(
        `INSERT INTO qvapay_reconciliation_state(invoice_id,status,next_attempt_at,created_at,updated_at)
         SELECT i.id,'pending',now(),now(),now()
         FROM invoices i
         WHERE i.provider='qvapay' AND i.status IN ('pending','canceled') AND i.provider_invoice_id IS NOT NULL
         ON CONFLICT(invoice_id) DO NOTHING`,
      );
      // Settlement and queue-state updates are separate transactions because the
      // webhook processor owns the atomic invoice/ledger boundary. If the process
      // stops after the webhook commits but before this worker marks the row,
      // recover the stale queue entry from the authoritative paid invoice state.
      await cx.query(
        `UPDATE qvapay_reconciliation_state s
         SET status='reconciled',provider_status='paid',last_checked_at=now(),
             reconciled_at=COALESCE(s.reconciled_at,now()),last_error=NULL,
             lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
         FROM invoices i
         WHERE s.invoice_id=i.id AND s.status IN ('pending','attention')
           AND i.provider='qvapay' AND i.status='paid'`,
      );
      const claimed = await cx.query(`
        WITH candidates AS (
           SELECT s.invoice_id
           FROM qvapay_reconciliation_state s
           JOIN invoices i ON i.id=s.invoice_id
           WHERE s.status='pending'
             AND s.next_attempt_at<=now()
             AND (s.lease_expires_at IS NULL OR s.lease_expires_at<=now())
             AND i.provider='qvapay' AND i.status IN ('pending','canceled')
             AND i.provider_invoice_id IS NOT NULL
           ORDER BY s.next_attempt_at ASC,s.invoice_id ASC
           LIMIT $1
           FOR UPDATE OF s SKIP LOCKED
         )
         UPDATE qvapay_reconciliation_state s
         SET lease_owner=$2,lease_expires_at=now()+($3::bigint * interval '1 millisecond'),
             attempts=s.attempts+1,updated_at=now()
         FROM candidates c,invoices i
         WHERE s.invoice_id=c.invoice_id AND i.id=s.invoice_id
         RETURNING s.invoice_id,i.provider_invoice_id,i.amount_cents,s.attempts`,
        [batchSize, owner, leaseMs],
      );
      await cx.query("COMMIT");
      return claimed.rows as Array<{ invoice_id: string; provider_invoice_id: string; amount_cents: number; attempts: number }>;
    } catch (error) {
      try { await cx.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      cx.release();
    }
  }

  async function updateState(invoiceId: string, patch: {
    status: "pending" | "reconciled" | "attention";
    providerStatus?: string | null;
    error?: string | null;
    delayMs?: number;
  }) {
    await pool.query(
      `UPDATE qvapay_reconciliation_state
       SET status=$3,provider_status=$4,last_error=$5,
           next_attempt_at=CASE WHEN $3='pending' THEN now()+($6::bigint * interval '1 millisecond') ELSE next_attempt_at END,
           last_checked_at=now(),reconciled_at=CASE WHEN $3='reconciled' THEN now() ELSE reconciled_at END,
           lease_owner=NULL,lease_expires_at=NULL,updated_at=now()
       WHERE invoice_id=$1 AND lease_owner=$2`,
      [invoiceId, owner, patch.status, patch.providerStatus ?? null, patch.error ?? null, patch.delayMs ?? pollDelayMs],
    );
  }

  async function processOne(invoice: { invoice_id: string; provider_invoice_id: string; amount_cents: number; attempts: number }) {
    let response: any;
    try {
      response = await client.getTransactionV2(invoice.provider_invoice_id);
    } catch (error) {
      const delay = Math.min(MAX_BACKOFF_MS, 15_000 * (2 ** Math.min(8, Math.max(0, invoice.attempts - 1))));
      await updateState(invoice.invoice_id, { status: "pending", error: "provider_request_failed:" + safeError(error), delayMs: delay });
      return { checked: 1, reconciled: 0, attention: 0, pending: 1, failed: 1 };
    }
    if (!response.ok) {
      await updateState(invoice.invoice_id, { status: "pending", error: "provider_http_" + response.status, delayMs: Math.min(MAX_BACKOFF_MS, 15_000 * (2 ** Math.min(8, Math.max(0, invoice.attempts - 1)))) });
      return { checked: 1, reconciled: 0, attention: 0, pending: 1, failed: 1 };
    }

    const transaction = response.data?.transaction as Record<string, unknown> | undefined;
    const providerStatus = typeof transaction?.status === "string" ? transaction.status.trim().toLowerCase() : "";
    const amount = Number(transaction?.amount);
    const identityMatches = transaction
      && String(transaction.uuid ?? "") === invoice.provider_invoice_id
      && String(transaction.remote_id ?? "") === invoice.invoice_id;
    if (!identityMatches || !["pending", "paid", "cancelled"].includes(providerStatus)
      || !Number.isFinite(amount) || Math.round(amount * 100) !== Number(invoice.amount_cents)) {
      await updateState(invoice.invoice_id, {
        status: "attention",
        providerStatus: providerStatus || null,
        error: "provider_identity_status_or_amount_mismatch",
      });
      return { checked: 1, reconciled: 0, attention: 1, pending: 0, failed: 0 };
    }

    if (providerStatus === "pending") {
      await updateState(invoice.invoice_id, { status: "pending", providerStatus, error: null });
      return { checked: 1, reconciled: 0, attention: 0, pending: 1, failed: 0 };
    }

    const payload = JSON.stringify({
      transaction_uuid: invoice.provider_invoice_id,
      remote_id: invoice.invoice_id,
      status: providerStatus,
      amount: String(transaction.amount),
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = "sha256=" + createHmac("sha256", appSecret).update(payload).digest("hex");
    const applied = await webhooks.request("/qvapay", {
      method: "POST",
      headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": timestamp },
      body: payload,
    });
    const result = await applied.json().catch(() => ({})) as { ok?: boolean; error?: string };
    if (!applied.ok || result.ok !== true) {
      await updateState(invoice.invoice_id, {
        status: "attention",
        providerStatus,
        error: "verified_provider_state_not_applied:" + String(result.error ?? applied.status),
      });
      return { checked: 1, reconciled: 0, attention: 1, pending: 0, failed: 0 };
    }

    await updateState(invoice.invoice_id, { status: "reconciled", providerStatus, error: null });
    return { checked: 1, reconciled: 1, attention: 0, pending: 0, failed: 0 };
  }

  async function tick() {
    if (running || stopped) return;
    running = true;
    try {
      const batch = await claimBatch();
      const totals = { checked: 0, reconciled: 0, attention: 0, pending: 0, failed: 0 };
      for (const invoice of batch) {
        if (stopped) break;
        try {
          const result = await processOne(invoice);
          for (const key of Object.keys(totals) as Array<keyof typeof totals>) totals[key] += result[key];
        } catch (error) {
          await updateState(invoice.invoice_id, { status: "pending", error: "reconciliation_worker_error:" + safeError(error) }).catch(() => {});
          totals.checked++;
          totals.failed++;
        }
      }
      if (totals.checked) console.info("qvapay_reconciliation_tick", { owner, ...totals });
    } catch (error) {
      console.error("qvapay_reconciliation_worker_failed", { owner, error: safeError(error) });
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref();
      void tick();
    },
    async stopAndWait() {
      stopped = true;
      if (timer) { clearInterval(timer); timer = undefined; }
      while (running) await new Promise(resolve => setTimeout(resolve, 25));
    },
  };
}
