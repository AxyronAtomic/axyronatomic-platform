import type { Pool } from "pg";

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30;
const YEAR_DAYS = 365;

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

function timestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(String(value));
}

export interface AnnualCreditGrantRunner {
  start(): void;
  stopAndWait(): Promise<void>;
}

/**
 * Annual plans treat includedCredits as the monthly allowance.
 * Every grant is committed with a fresh, locked subscription-state check.
 * The users row serializes balance changes; the subscription row serializes
 * grants against cancellation/expiry. Both locks are held until the ledger
 * entry commits, so a cancellation cannot race a stale candidate snapshot.
 */
export async function grantDueAnnualCredits(
  pool: Pool,
  nowMs = Date.now(),
  limit = 100,
): Promise<{ scanned: number; granted: number; deduped: number; skipped: number }> {
  const now = new Date(nowMs);
  const candidates = await pool.query<{ id: string; user_id: string; current_period_end: Date | string }>(
    `SELECT DISTINCT s.id,s.user_id,s.current_period_end
     FROM subscriptions s
     JOIN plans p ON p.id=s.plan_id
     CROSS JOIN LATERAL generate_series(
       1,
       LEAST(11, GREATEST(0, FLOOR(
         EXTRACT(EPOCH FROM ($1::timestamptz - (s.current_period_end - INTERVAL '365 days'))) / 2592000
       )))::int
     ) AS due(month_index)
     WHERE s.status='active' AND lower(p.interval)='year' AND p.included_credits>0
       AND s.current_period_end>$1
       AND NOT EXISTS (
         SELECT 1 FROM credit_ledger l
         WHERE l.idempotency_key =
           'annual-sub-grant:' || s.id || ':' ||
           (FLOOR(EXTRACT(EPOCH FROM s.current_period_end) * 1000)::bigint - 31536000000::bigint)::text ||
           ':' || due.month_index::text
       )
     ORDER BY s.current_period_end ASC,s.id ASC
     LIMIT $2`,
    [now, limit],
  );

  let granted = 0;
  let deduped = 0;
  let skipped = 0;

  for (const candidate of candidates.rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Match the balance-changing ledger's lock order: user first, then
      // subscription. Cancellation only needs the subscription lock.
      const user = await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [candidate.user_id]);
      if (user.rowCount !== 1) {
        await client.query("ROLLBACK");
        skipped++;
        continue;
      }

      const locked = await client.query<{
        id: string;
        user_id: string;
        plan_id: string;
        status: string;
        created_at: Date | string;
        current_period_end: Date | string;
        included_credits: string | number;
        interval: string;
      }>(
        `SELECT s.id,s.user_id,s.plan_id,s.status,s.created_at,s.current_period_end,
                p.included_credits,p.interval
         FROM subscriptions s JOIN plans p ON p.id=s.plan_id
         WHERE s.id=$1 AND s.user_id=$2
         FOR UPDATE OF s`,
        [candidate.id, candidate.user_id],
      );
      const sub = locked.rows[0];
      if (!sub || sub.status !== "active" || String(sub.interval).toLowerCase() !== "year"
        || timestamp(sub.current_period_end) <= nowMs) {
        await client.query("ROLLBACK");
        skipped++;
        continue;
      }

      const createdMs = timestamp(sub.created_at);
      const endMs = timestamp(sub.current_period_end);
      const credits = Number(sub.included_credits);
      if (!Number.isSafeInteger(createdMs) || !Number.isSafeInteger(endMs)
        || !Number.isSafeInteger(credits) || credits <= 0 || endMs <= createdMs) {
        await client.query("ROLLBACK");
        skipped++;
        continue;
      }

      // The renewal webhook extends current_period_end from max(old end, paidAt).
      // Therefore end - 365 days is the authoritative start of the currently paid
      // annual term, including early and late renewals. Anchoring to created_at
      // would shift late renewals backwards and could grant month 1 twice: once
      // in the paid renewal webhook and again in this monthly grant runner.
      const termStartMs = endMs - YEAR_DAYS * DAY_MS;
      const termIndex = Math.max(0, Math.floor((termStartMs - createdMs) / (YEAR_DAYS * DAY_MS)));
      const termEndMs = endMs;
      const periodStartIso = new Date(termStartMs).toISOString();
      const periodEndIso = new Date(termEndMs).toISOString();
      // A refund/chargeback must be able to trace every monthly grant to the
      // exact paid invoice that funded this annual term. Never guess from the
      // subscription ID: it spans multiple renewals.
      const sourceInvoices = await client.query<{ id: string }>(
        `SELECT id FROM invoices
         WHERE kind='subscription' AND status='paid'
           AND meta_json->>'subscriptionId'=$1
           AND meta_json->>'periodStart'=$2
           AND meta_json->>'periodEnd'=$3
           AND NOT EXISTS (
             SELECT 1 FROM subscription_period_revocations r WHERE r.invoice_id=invoices.id
           )
         ORDER BY paid_at DESC,id DESC LIMIT 2`,
        [sub.id, periodStartIso, periodEndIso],
      );
      if (sourceInvoices.rowCount !== 1) {
        await client.query("ROLLBACK");
        skipped++;
        continue;
      }
      const sourceInvoiceId = String(sourceInvoices.rows[0].id);
      const currentMonth = Math.floor((nowMs - termStartMs) / (MONTH_DAYS * DAY_MS));
      const maxMonth = Math.min(11, Math.floor((termEndMs - termStartMs) / (MONTH_DAYS * DAY_MS)) - 1);

      if (currentMonth < 1 || maxMonth < 1) {
        await client.query("ROLLBACK");
        skipped++;
        continue;
      }

      let subGranted = 0;
      let subDeduped = 0;
      for (let month = 1; month <= Math.min(currentMonth, maxMonth); month++) {
        const periodStart = new Date(termStartMs + month * MONTH_DAYS * DAY_MS);
        const key = "annual-sub-grant:" + sub.id + ":" + termStartMs + ":" + month;
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO credit_ledger
             (id,user_id,type,source,amount,balance_after,ref_type,ref_id,idempotency_key,meta_json,created_at)
           VALUES(gen_random_uuid(),$1,'grant_subscription','subscription',$2,NULL,'subscription',$3,$4,$5::jsonb,$6)
           ON CONFLICT (idempotency_key) DO NOTHING
           RETURNING id`,
          [sub.user_id, credits, sub.id, key,
            JSON.stringify({ annual: true, planId: String(sub.plan_id), termIndex, monthIndex: month,
              periodStart: periodStart.toISOString(), annualTermStart: new Date(termStartMs).toISOString(),
              periodDays: MONTH_DAYS, sourceInvoiceId, annualTermEnd: new Date(termEndMs).toISOString() }), now],
        );

        if (inserted.rowCount === 1) {
          const balanceResult = await client.query<{ balance: string | number }>(
            `SELECT COALESCE(SUM(CASE
               WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount
               WHEN type IN ('reserve','purchase_plan') THEN -amount
               ELSE 0 END),0)::bigint AS balance
             FROM credit_ledger WHERE user_id=$1`,
            [sub.user_id],
          );
          const balance = Number(balanceResult.rows[0]?.balance ?? 0);
          if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("annual_credit_ledger_balance_invariant_failed");
          await client.query("UPDATE credit_ledger SET balance_after=$2 WHERE id=$1", [inserted.rows[0].id, balance]);
          subGranted++;
        } else {
          const existing = await client.query<{
            user_id: string; type: string; source: string; amount: string | number;
            ref_type: string | null; ref_id: string | null;
          }>(
            "SELECT user_id,type,source,amount,ref_type,ref_id FROM credit_ledger WHERE idempotency_key=$1",
            [key],
          );
          const row = existing.rows[0];
          if (!row || row.user_id !== sub.user_id || row.type !== "grant_subscription"
            || row.source !== "subscription" || Number(row.amount) !== credits
            || row.ref_type !== "subscription" || row.ref_id !== sub.id) {
            throw new Error("annual_credit_grant_idempotency_conflict");
          }
          subDeduped++;
        }
      }

      await client.query("COMMIT");
      granted += subGranted;
      deduped += subDeduped;
      if (subGranted + subDeduped === 0) skipped++;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      throw error;
    } finally {
      client.release();
    }
  }

  return { scanned: candidates.rows.length, granted, deduped, skipped };
}

export function createAnnualCreditGrantRunner(
  pool: Pool,
  env: Record<string, string | undefined> = process.env,
): AnnualCreditGrantRunner | null {
  if (!enabled(env.AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED)) return null;
  const intervalMs = Number(env.AXYRON_ANNUAL_CREDIT_GRANTS_INTERVAL_MS ?? 60_000);
  const limit = Number(env.AXYRON_ANNUAL_CREDIT_GRANTS_LIMIT ?? 100);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 10_000 || intervalMs > 3_600_000) throw new Error("invalid_annual_credit_grant_interval");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error("invalid_annual_credit_grant_limit");

  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  const owner = env.AXYRON_ANNUAL_CREDIT_GRANTS_OWNER?.trim() || "api-annual-credit-grants";
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await grantDueAnnualCredits(pool, Date.now(), limit);
      if (result.scanned || result.granted || result.deduped) console.info("annual_credit_grant_tick", { owner, ...result });
    } catch (error) {
      console.error("annual_credit_grant_failed", { owner, error: error instanceof Error ? error.message : String(error) });
    } finally { running = false; }
  };
  return {
    start() { if (!timer) { timer = setInterval(() => { void tick(); }, intervalMs); timer.unref(); void tick(); } },
    async stopAndWait() { if (timer) { clearInterval(timer); timer = undefined; } while (running) await new Promise(resolve => setTimeout(resolve, 25)); },
  };
}