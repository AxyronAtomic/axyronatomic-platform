import type { Pool } from "pg";
import { ledgerApi } from "@axyron/db";

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30;
const YEAR_DAYS = 365;

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

export interface AnnualCreditGrantRunner {
  start(): void;
  stopAndWait(): Promise<void>;
}

/**
 * Annual plans treat includedCredits as the monthly allowance.
 * A paid annual subscription receives one allowance for period 0 at settlement,
 * then one allowance every 30 days while the annual subscription is active.
 * The ledger idempotency key is the durable period boundary, so multiple API
 * instances can run this maintenance safely.
 */
export async function grantDueAnnualCredits(
  pool: Pool,
  nowMs = Date.now(),
  limit = 100,
): Promise<{ scanned: number; granted: number; deduped: number; skipped: number }> {
  const now = new Date(nowMs);
  const result = await pool.query<{
    id: string;
    user_id: string;
    plan_id: string;
    created_at: Date | string;
    current_period_end: Date | string;
    included_credits: string | number;
  }>(
    "SELECT s.id,s.user_id,s.plan_id,s.created_at,s.current_period_end,p.included_credits " +
    "FROM subscriptions s JOIN plans p ON p.id=s.plan_id " +
    "WHERE s.status='active' AND lower(p.interval)='year' AND p.included_credits>0 " +
    "AND s.current_period_end>$1 ORDER BY s.current_period_end ASC,s.id ASC LIMIT $2",
    [now, limit],
  );

  const L = ledgerApi(pool);
  let granted = 0;
  let deduped = 0;
  let skipped = 0;

  for (const sub of result.rows) {
    const createdMs = sub.created_at instanceof Date
      ? sub.created_at.getTime()
      : Date.parse(String(sub.created_at));
    const endMs = sub.current_period_end instanceof Date
      ? sub.current_period_end.getTime()
      : Date.parse(String(sub.current_period_end));
    const credits = Number(sub.included_credits);
    if (!Number.isSafeInteger(createdMs) || !Number.isSafeInteger(endMs) ||
        !Number.isSafeInteger(credits) || credits <= 0 || endMs <= createdMs) {
      skipped++;
      continue;
    }

    // Twelve monthly allowances belong to each paid 365-day annual term.
    const elapsed = Math.max(0, nowMs - createdMs);
    const termIndex = Math.floor(elapsed / (YEAR_DAYS * DAY_MS));
    const termStartMs = createdMs + termIndex * YEAR_DAYS * DAY_MS;
    const termEndMs = Math.min(endMs, termStartMs + YEAR_DAYS * DAY_MS);
    const currentMonth = Math.floor((nowMs - termStartMs) / (MONTH_DAYS * DAY_MS));
    const maxMonth = Math.min(11, Math.floor((termEndMs - termStartMs) / (MONTH_DAYS * DAY_MS)) - 1);

    if (currentMonth < 0 || maxMonth < 0) {
      skipped++;
      continue;
    }

    // Month 0 is granted atomically by the payment webhook. Maintenance starts at month 1;
    for (let month = 1; month <= Math.min(currentMonth, maxMonth); month++) {
      const periodStart = new Date(termStartMs + month * MONTH_DAYS * DAY_MS);
      const key = "annual-sub-grant:" + sub.id + ":" + termIndex + ":" + month;
      const grant = await L.addLedger({
        userId: String(sub.user_id),
        type: "grant_subscription",
        source: "subscription",
        amount: credits,
        refType: "subscription",
        refId: String(sub.id),
        idempotencyKey: key,
        meta: { annual: true, planId: String(sub.plan_id), termIndex, monthIndex: month, periodStart: periodStart.toISOString(), periodDays: MONTH_DAYS },
      });
      if (grant.deduped) deduped++;
      else granted++;
    }
  }

  return { scanned: result.rows.length, granted, deduped, skipped };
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