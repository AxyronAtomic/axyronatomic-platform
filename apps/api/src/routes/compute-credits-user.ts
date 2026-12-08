import { Hono } from "hono";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { computeCreditsEnabled } from "../lib/compute-flags.ts";
import { getComputeCreditAccount } from "../lib/compute-credits.ts";

export const computeCreditsUser = new Hono<Authed>();
computeCreditsUser.use("*", requireAuth);

function error(c: any, status: number, code: string) {
  const requestId = c.res.headers.get("x-request-id") || undefined;
  return c.json({ ok: false, error: code, ...(requestId ? { requestId } : {}) }, status);
}

computeCreditsUser.get("/", async (c) => {
  if (!computeCreditsEnabled()) {
    return error(c, 503, "compute_credits_disabled");
  }
  try {
    const account = await getComputeCreditAccount(c.get("user").id);
    return c.json({
      ok: true,
      credits: {
        balance: account.balance,
        updatedAtMs: account.updatedAtMs,
        ledger: account.ledger.map((entry) => ({
          id: entry.id,
          entryType: entry.entryType,
          amount: entry.amount,
          balanceAfter: entry.balanceAfter,
          reason: entry.reason,
          createdAtMs: entry.createdAtMs,
        })),
        rewards: account.rewards.map((reward) => ({
          id: reward.id,
          amount: reward.amount,
          status: reward.status,
          reason: reward.reason,
          creditedAtMs: reward.creditedAtMs,
          rejectedAtMs: reward.rejectedAtMs,
          reversedAtMs: reward.reversedAtMs,
          createdAtMs: reward.createdAtMs,
          updatedAtMs: reward.updatedAtMs,
        })),
      },
    });
  } catch {
    return error(c, 503, "compute_credits_unavailable");
  }
});