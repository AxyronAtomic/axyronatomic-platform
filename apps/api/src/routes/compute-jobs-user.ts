import { Hono } from "hono";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { computeFreeQuotaEnabled, computeJobsEnabled, computeUserJobsEnabled } from "../lib/compute-flags.ts";
import {
  computeFreeQuotaPolicy,
  getComputeFreeQuotaStatus,
  resolveComputePlan,
} from "../lib/compute-free-quotas.ts";
import {
  createComputeJob,
  getComputeJob,
  listComputeJobEvents,
} from "../lib/compute-jobs.ts";

export const computeUserJobs = new Hono<Authed>();
computeUserJobs.use("*", requireAuth);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MODEL_ID = /^[a-z0-9][a-z0-9._-]{1,63}$/;

function rid(c: any): string | undefined {
  return c.res.headers.get("x-request-id") || undefined;
}

function error(c: any, status: number, code: string, extra: Record<string, unknown> = {}) {
  return c.json({ ok: false, error: code, ...extra, ...(rid(c) ? { requestId: rid(c) } : {}) }, status);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function has(body: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function text(value: unknown, min: number, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length >= min && trimmed.length <= max ? trimmed : null;
}

function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : undefined;
}

computeUserJobs.get("/quota", async (c) => {
  const user = c.get("user");
  try {
    const plan = await resolveComputePlan(user.id);
    if (plan !== "free") {
      return c.json({
        ok: true,
        plan,
        quota: {
          enabled: false,
          policyConfigured: false,
          exhausted: false,
          exhaustedWindow: null,
          daily: null,
          monthly: null,
        },
      });
    }
    const enabled = computeFreeQuotaEnabled();
    const policy = computeFreeQuotaPolicy();
    if (!enabled || policy === null) {
      return c.json({
        ok: true,
        plan,
        quota: {
          enabled,
          policyConfigured: policy !== null,
          exhausted: false,
          exhaustedWindow: null,
          daily: null,
          monthly: null,
        },
      });
    }
    const status = await getComputeFreeQuotaStatus(user.id, policy);
    return c.json({
      ok: true,
      plan,
      quota: {
        enabled: true,
        policyConfigured: true,
        exhausted: status.exhausted,
        exhaustedWindow: status.exhaustedWindow,
        daily: status.daily,
        monthly: status.monthly,
      },
    });
  } catch {
    return error(c, 503, "compute_quota_status_unavailable");
  }
});

computeUserJobs.post("/", async (c) => {
  if (!computeJobsEnabled()) return error(c, 503, "compute_jobs_disabled");
  if (!computeUserJobsEnabled()) return error(c, 503, "compute_user_jobs_disabled");

  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return error(c, 400, parsed.error);
  const body = object(parsed.data);
  if (!body) return error(c, 400, "invalid_job_payload");

  const modelId = text(body.modelId, 2, 64);
  if (!modelId || !MODEL_ID.test(modelId)) return error(c, 400, "invalid_job_model_id");
  const request = object(body.request);
  if (!request) return error(c, 400, "invalid_job_request");
  const idempotencyKey = has(body, "idempotencyKey") ? optionalText(body.idempotencyKey, 128) : null;
  if (idempotencyKey === undefined) return error(c, 400, "invalid_job_idempotency_key");

  const user = c.get("user");
  let plan: "free" | "paid" | "none";
  try {
    plan = await resolveComputePlan(user.id);
  } catch {
    return error(c, 503, "compute_plan_unavailable");
  }
  if (plan === "none") return error(c, 403, "compute_free_plan_required");
  if (plan === "paid") return error(c, 409, "compute_plan_not_supported");
  if (!computeFreeQuotaEnabled()) return error(c, 503, "compute_free_quota_disabled");
  const policy = computeFreeQuotaPolicy();
  if (!policy) return error(c, 503, "compute_free_quota_policy_unavailable");

  const created = await createComputeJob({
    userId: user.id,
    modelId,
    request,
    idempotencyKey: idempotencyKey ?? null,
    priority: 0,
    maxAttempts: 1,
    freeQuota: policy,
  });
  if (!created.ok) {
    if (created.error === "model_not_found") return error(c, 404, "compute_job_model_not_found");
    if (created.error === "model_not_approved") return error(c, 409, "compute_job_model_not_approved");
    if (created.error === "model_runtime_unavailable") return error(c, 409, "compute_job_model_runtime_unavailable");
    if (created.error === "invalid_request") return error(c, 400, "compute_job_invalid_request");
    if (created.error === "quota_exceeded") {
      return error(c, 429, "compute_free_quota_exceeded", { window: created.window ?? null });
    }
    if (created.error === "quota_unavailable") return error(c, 503, "compute_quota_unavailable");
    if (created.error === "conflict") return error(c, 409, "compute_job_conflict");
    return error(c, 503, "compute_job_unavailable");
  }
  return c.json({ ok: true, job: created.job, idempotent: created.idempotent }, created.idempotent ? 200 : 201);
});

computeUserJobs.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_job_id");
  const user = c.get("user");
  try {
    const job = await getComputeJob(id);
    if (!job || job.userId !== user.id) return error(c, 404, "compute_job_not_found");
    return c.json({ ok: true, job, events: await listComputeJobEvents(id, 50) });
  } catch {
    return error(c, 503, "compute_job_unavailable");
  }
});
