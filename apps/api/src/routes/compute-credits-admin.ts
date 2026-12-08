import { Hono } from "hono";
import { requireAuth, requireAdmin, requirePermission, type Authed } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import { computeCreditsEnabled } from "../lib/compute-flags.ts";
import {
  COMPUTE_CREDIT_MAX_REWARD,
  creditComputeCreditReward,
  createComputeCreditReward,
  getComputeCreditReward,
  listComputeCreditRewards,
  rejectComputeCreditReward,
  reverseComputeCreditReward,
  type ComputeCreditRewardStatus,
} from "../lib/compute-credits.ts";

export const computeCreditsAdmin = new Hono<Authed>();
computeCreditsAdmin.use("*", requireAuth, requireAdmin, auditAdminAccess);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REWARD_STATUSES = new Set<ComputeCreditRewardStatus>(["pending", "credited", "rejected", "reversed"]);

function rid(c: any): string | undefined {
  return c.res.headers.get("x-request-id") || undefined;
}

function error(c: any, status: number, code: string) {
  return c.json({ ok: false, error: code, ...(rid(c) ? { requestId: rid(c) } : {}) }, status);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function has(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= max ? trimmed : undefined;
}

function mapRewardError(c: any, code: string) {
  if (code === "not_found") return error(c, 404, "compute_reward_not_found");
  if (code === "job_not_verified") return error(c, 409, "compute_reward_job_not_verified");
  if (code === "job_not_assigned") return error(c, 409, "compute_reward_job_not_assigned");
  if (code === "invalid_state") return error(c, 409, "compute_reward_invalid_state");
  if (code === "insufficient_balance") return error(c, 409, "compute_reward_insufficient_balance");
  if (code === "conflict") return error(c, 409, "compute_reward_conflict");
  return error(c, 503, "compute_reward_unavailable");
}

computeCreditsAdmin.post("/", requirePermission("admin:write"), async (c) => {
  if (!computeCreditsEnabled()) return error(c, 503, "compute_credits_disabled");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return jsonErrorResponse(c, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_reward_payload");

  const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  if (!UUID.test(jobId)) return error(c, 400, "invalid_reward_job_id");
  const amount = typeof body.amount === "number" ? body.amount : Number.NaN;
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > COMPUTE_CREDIT_MAX_REWARD) {
    return error(c, 400, "invalid_reward_amount");
  }
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) return error(c, 400, "invalid_reward_reason");
  const idempotencyKey = has(body, "idempotencyKey") ? optionalText(body.idempotencyKey, 128) : null;
  if (idempotencyKey === undefined) return error(c, 400, "invalid_reward_idempotency_key");

  const result = await createComputeCreditReward({
    adminUserId: c.get("user").id,
    jobId,
    amount,
    reason,
    idempotencyKey,
  });
  if (!result.ok) return mapRewardError(c, result.error);
  return c.json({ ok: true, reward: result.reward, idempotent: result.idempotent }, result.idempotent ? 200 : 201);
});

computeCreditsAdmin.get("/", async (c) => {
  if (!computeCreditsEnabled()) return error(c, 503, "compute_credits_disabled");
  const statusRaw = c.req.query("status");
  if (statusRaw && !REWARD_STATUSES.has(statusRaw as ComputeCreditRewardStatus)) {
    return error(c, 400, "invalid_reward_status");
  }
  const userId = c.req.query("userId") || null;
  if (userId && !UUID.test(userId)) return error(c, 400, "invalid_reward_user_id");
  const jobId = c.req.query("jobId") || null;
  if (jobId && !UUID.test(jobId)) return error(c, 400, "invalid_reward_job_id");
  const limitRaw = Number(c.req.query("limit") ?? 100);
  const limit = Number.isSafeInteger(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 100;
  try {
    const rewards = await listComputeCreditRewards({
      status: (statusRaw as ComputeCreditRewardStatus) || null,
      userId,
      jobId,
      limit,
    });
    return c.json({ ok: true, rewards });
  } catch {
    return error(c, 503, "compute_rewards_unavailable");
  }
});

computeCreditsAdmin.get("/:id", async (c) => {
  if (!computeCreditsEnabled()) return error(c, 503, "compute_credits_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_reward_id");
  const reward = await getComputeCreditReward(id);
  if (!reward.ok) {
    return reward.error === "not_found"
      ? error(c, 404, "compute_reward_not_found")
      : error(c, 503, "compute_reward_unavailable");
  }
  return c.json({ ok: true, reward: reward.reward });
});

computeCreditsAdmin.post("/:id/credit", requirePermission("admin:write"), async (c) => {
  if (!computeCreditsEnabled()) return error(c, 503, "compute_credits_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_reward_id");
  const result = await creditComputeCreditReward(id, c.get("user").id);
  if (!result.ok) return mapRewardError(c, result.error);
  return c.json({ ok: true, reward: result.reward, idempotent: result.idempotent });
});

computeCreditsAdmin.post("/:id/reject", requirePermission("admin:write"), async (c) => {
  if (!computeCreditsEnabled()) return error(c, 503, "compute_credits_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_reward_id");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return jsonErrorResponse(c, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_reward_payload");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) return error(c, 400, "invalid_reward_reason");
  const result = await rejectComputeCreditReward(id, c.get("user").id, reason);
  if (!result.ok) return mapRewardError(c, result.error);
  return c.json({ ok: true, reward: result.reward, idempotent: result.idempotent });
});

computeCreditsAdmin.post("/:id/reverse", requirePermission("admin:write"), async (c) => {
  if (!computeCreditsEnabled()) return error(c, 503, "compute_credits_disabled");
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_reward_id");
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return jsonErrorResponse(c, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_reward_payload");
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 1 || reason.length > 500) return error(c, 400, "invalid_reward_reason");
  const result = await reverseComputeCreditReward(id, c.get("user").id, reason);
  if (!result.ok) return mapRewardError(c, result.error);
  return c.json({ ok: true, reward: result.reward, idempotent: result.idempotent });
});