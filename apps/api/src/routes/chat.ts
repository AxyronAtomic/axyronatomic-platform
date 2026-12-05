import { Hono } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { conversations, createReservedInferenceJob, gpuJobs, messages, workerSessions } from "@axyron/db";
import { state } from "../lib/state.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { getNanoGptModelCatalog, isNanoGptDefinitiveRejection, makeOrchestrator } from "../lib/gpu.ts";
import { getNanoGptEngineCatalog } from "../lib/model-engine-catalog.ts";
import { getAuthorizedModelConfig } from "../lib/model.ts";
import { filterEnabledModels, getDisabledModelIds, isModelEnabled } from "../lib/model-overrides.ts";
import { isPg, ledger, pg, tx } from "../lib/db.ts";
import { prepareChatThroughAtomicLayers } from "../lib/atomic-layers.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import { recordInferenceEvent } from "../lib/inference-observability.ts";

export const chat = new Hono<Authed>();
chat.use("*", requireAuth);

chat.get("/models", async (c) => {
  try {
    const models = filterEnabledModels(await getNanoGptModelCatalog(), await getDisabledModelIds());
    const engineCatalog = await getNanoGptEngineCatalog(models);
    return c.json({ ok: true, provider: "nanogpt", models: [
      { id: "auto-model", name: "Selección automática", provider: null, pricing: null, capabilities: {}, automatic: true },
      ...models,
    ], engineCatalog });
  } catch {
    return c.json({ ok: false, error: "model_catalog_unavailable" }, 503);
  }
});

chat.get("/conversations", async (c) => {
  const userId = c.get("user").id;
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM conversations WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 200`, [userId]);
    return c.json({ ok: true, conversations: r.rows });
  }
  return c.json({ ok: true, conversations: state.db.select().from(conversations).where(eq(conversations.userId, userId)).orderBy(desc(conversations.createdAt), desc(conversations.id)).limit(200).all() });
});

chat.post("/conversations", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (bodyRes.ok === false) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const body = (bodyRes.data ?? {}) as unknown;
  const title = z.object({ title: z.string().min(1).max(120).optional() }).safeParse(body);
  const t = title.success && title.data.title ? title.data.title : "Nueva conversación";
  const id = randomUUID(); const now = new Date(); const userId = c.get("user").id;
  const idempotencyKey = c.req.header("Idempotency-Key");
  if (idempotencyKey !== undefined && !validIdempotencyKey(idempotencyKey)) {
    return c.json({ ok: false, error: "invalid_idempotency_key" }, 400);
  }
  const requestHash = idempotencyKey
    ? createHash("sha256").update(JSON.stringify({ title: t })).digest("hex")
    : null;
  if (idempotencyKey) {
    const existing = isPg()
      ? (await pg().query(`SELECT id,title,request_hash FROM conversations WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1`, [userId, idempotencyKey])).rows[0]
      : state.db.select({ id: conversations.id, title: conversations.title, requestHash: conversations.requestHash })
          .from(conversations).where(and(eq(conversations.userId, userId), eq(conversations.idempotencyKey, idempotencyKey))).get();
    if (existing) {
      const storedHash = (existing as any).request_hash ?? (existing as any).requestHash;
      if (storedHash !== requestHash) return c.json({ ok: false, error: "idempotency_key_reused_with_different_request" }, 409);
      return c.json({ ok: true, conversation: { id: existing.id, title: existing.title }, idempotentReplay: true }, 200);
    }
  }
  try {
    if (isPg()) {
      await pg().query(`INSERT INTO conversations(id,user_id,title,idempotency_key,request_hash,created_at) VALUES($1,$2,$3,$4,$5,$6)`,
        [id, userId, t, idempotencyKey ?? null, requestHash, now]);
    } else {
      state.db.insert(conversations).values({ id, userId, title: t, idempotencyKey: idempotencyKey ?? null, requestHash, createdAt: now }).run();
    }
  } catch (error) {
    if (idempotencyKey) {
      const existing = isPg()
        ? (await pg().query(`SELECT id,title,request_hash FROM conversations WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1`, [userId, idempotencyKey])).rows[0]
        : state.db.select({ id: conversations.id, title: conversations.title, requestHash: conversations.requestHash })
            .from(conversations).where(and(eq(conversations.userId, userId), eq(conversations.idempotencyKey, idempotencyKey))).get();
      if (existing) {
        const storedHash = (existing as any).request_hash ?? (existing as any).requestHash;
        if (storedHash === requestHash) return c.json({ ok: true, conversation: { id: existing.id, title: existing.title }, idempotentReplay: true }, 200);
        return c.json({ ok: false, error: "idempotency_key_reused_with_different_request" }, 409);
      }
    }
    throw error;
  }
  return c.json({ ok: true, conversation: { id, title: t }, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});

function coreUsagePeriodStart(period: unknown, now: Date): Date | null {
  const start = new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
  if (period === "day") return start;
  if (period === "week") {
    start.setUTCDate(start.getUTCDate()-((start.getUTCDay()+6)%7));
    return start;
  }
  if (period === "month") return new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  return null;
}

function mergeCoreUsageLimits(planRaw: unknown, overrideRaw: unknown): Record<string, any> {
  const parse = (value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
    if (typeof value === "string") { try { const parsed=JSON.parse(value); if(parsed && typeof parsed==="object" && !Array.isArray(parsed)) return parsed; } catch {} }
    return {};
  };
  const plan=parse(planRaw), override=parse(overrideRaw);
  const out={...plan};
  for(const key of ["modelCostUsdPerPeriod"]) {
    if(typeof override[key]==="number" && Number.isFinite(override[key])) {
      out[key]=Math.min(typeof plan[key]==="number" && Number.isFinite(plan[key]) ? plan[key] : 0,override[key]);
    }
  }
  if(plan.period!=="day" && plan.period!=="week" && plan.period!=="month") out.period="month";
  return out;
}

async function enforceCoreInferenceUsage(userId: string, estimatedCredits: number): Promise<{ok:true}|{ok:false;error:string;status:number}> {
  const now=new Date();
  const entitlement=isPg()
    ? (await pg().query(
        `SELECT s.plan_id FROM subscriptions s
         JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=true
         WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end>NOW()
           AND s.plan_id<>'00000000-0000-4000-8000-000000000011'
           AND NOT EXISTS (
             SELECT 1 FROM subscription_period_revocations r
             WHERE r.subscription_id=s.id AND NOW()>=r.period_start AND NOW()<r.period_end
           )
         ORDER BY s.current_period_end DESC LIMIT 1`,[userId],
      )).rows[0]
    : state.sqlite.prepare(
        `SELECT s.plan_id FROM subscriptions s
         JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=1
         WHERE s.user_id=? AND s.status='active' AND s.current_period_end>?
           AND s.plan_id<>'00000000-0000-4000-8000-000000000011'
           AND NOT EXISTS (
             SELECT 1 FROM subscription_period_revocations r
             WHERE r.subscription_id=s.id AND ? >= r.period_start AND ? < r.period_end
           )
         ORDER BY s.current_period_end DESC LIMIT 1`,
      ).get(userId,now.getTime(),now.getTime(),now.getTime()) as any;
  if(!entitlement) return {ok:false,error:"active_core_subscription_required",status:403};
  const [plan,user] = isPg()
    ? await Promise.all([
        pg().query("SELECT limits_json FROM core_plan_limits WHERE plan_id=$1 LIMIT 1",[entitlement.plan_id]),
        pg().query("SELECT limits_json FROM core_user_limit_overrides WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>$2) LIMIT 1",[userId,now]),
      ])
    : [
        {rows:[state.sqlite.prepare("SELECT limits_json FROM core_plan_limits WHERE plan_id=? LIMIT 1").get(entitlement.plan_id) as any]},
        {rows:[state.sqlite.prepare("SELECT limits_json FROM core_user_limit_overrides WHERE user_id=? AND (expires_at IS NULL OR expires_at>?) LIMIT 1").get(userId,now.getTime()) as any]},
      ];
  const limits=mergeCoreUsageLimits(plan.rows[0]?.limits_json,user.rows[0]?.limits_json);
  const periodStart=coreUsagePeriodStart(limits.period,now);
  const costLimit=Number(limits.modelCostUsdPerPeriod);
  const requestCostCeiling=Number(process.env.NANOGPT_MAX_COST_USD_PER_REQUEST);
  if(!periodStart || !Number.isFinite(costLimit) || costLimit<=0
    || !Number.isFinite(requestCostCeiling) || requestCostCeiling<=0) {
    return {ok:false,error:"core_model_usage_limits_not_configured",status:403};
  }
  const usage=isPg()
    ? (await pg().query(
        `SELECT
          COALESCE(SUM(CASE WHEN j.status='succeeded' THEN COALESCE(j.consumed_credits,0)
            WHEN j.status IN ('reserved','queued','running') THEN COALESCE(j.reserved_credits,0) ELSE 0 END),0)::bigint AS credits,
          COALESCE(SUM(CASE WHEN j.status='succeeded'
            THEN COALESCE(NULLIF(j.result_json::jsonb->>'providerCostUsd','')::numeric,
                          NULLIF(j.result_json::jsonb->>'costUsd','')::numeric,$3::numeric)
            ELSE $3::numeric END),0)::numeric AS model_cost
         FROM gpu_jobs j
         JOIN conversations cv ON cv.id=(j.request_json::jsonb->>'conversationId')
         WHERE j.user_id=$1 AND cv.title LIKE 'AXYRON-CORE %' AND j.created_at>=$2`,
        [userId,periodStart,requestCostCeiling],
      )).rows[0]
    : state.sqlite.prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN j.status='succeeded' THEN COALESCE(j.consumed_credits,0)
            WHEN j.status IN ('reserved','queued','running') THEN COALESCE(j.reserved_credits,0) ELSE 0 END),0) AS credits,
          COALESCE(SUM(CASE WHEN j.status='succeeded'
            THEN COALESCE(CAST(json_extract(j.result_json,'$.providerCostUsd') AS REAL),
                          CAST(json_extract(j.result_json,'$.costUsd') AS REAL),?)
            ELSE ? END),0) AS model_cost
         FROM gpu_jobs j
         JOIN conversations cv ON cv.id=json_extract(j.request_json,'$.conversationId')
         WHERE j.user_id=? AND cv.title LIKE 'AXYRON-CORE %' AND j.created_at>=?`,
      ).get(requestCostCeiling,requestCostCeiling,userId,periodStart.getTime()) as any;
  if(Number(usage?.model_cost ?? 0)+requestCostCeiling>costLimit) return {ok:false,error:"core_period_model_cost_limit_reached",status:429};
  return {ok:true};
}

async function getConv(userId: string, convId: string) {
  if (isPg()) return (await pg().query(`SELECT * FROM conversations WHERE id=$1 AND user_id=$2 LIMIT 1`, [convId, userId])).rows[0] || null;
  return state.db.select().from(conversations).where(and(eq(conversations.id, convId), eq(conversations.userId, userId))).get() || null;
}

/**
 * Returns the prior user/assistant turns for prompt context. Assistant messages tied
 * to a GPU job are included only after that job succeeded, so queued/failed placeholders
 * are never presented to the model as prior answers.
 */
async function loadConversationHistory(userId: string, convId: string, limit = 20) {
  const rows = isPg()
    ? (await pg().query(
        `SELECT m.role, m.content FROM messages m
           JOIN conversations c ON c.id=m.conversation_id AND c.user_id=$3
           LEFT JOIN gpu_jobs j ON j.id=m.gpu_job_id
          WHERE m.conversation_id=$1 AND m.role IN ('user','assistant')
            AND (m.gpu_job_id IS NULL OR j.status='succeeded')
          ORDER BY m.created_at DESC, m.id DESC LIMIT $2`,
        [convId, limit, userId],
      )).rows
    : state.db.select({ role: messages.role, content: messages.content })
        .from(messages)
        .innerJoin(conversations, eq(messages.conversationId, conversations.id))
        .leftJoin(gpuJobs, eq(messages.gpuJobId, gpuJobs.id))
        .where(and(
          eq(messages.conversationId, convId),
          eq(conversations.userId, userId),
          or(isNull(messages.gpuJobId), eq(gpuJobs.status, "succeeded")),
        ))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(limit).all();
  return rows
    .filter((row: any) => (row.role === "user" || row.role === "assistant")
      && typeof row.content === "string" && row.content.trim())
    .map((row: any) => ({ role: row.role as "user" | "assistant", content: String(row.content) }))
    .reverse();
}

function validIdempotencyKey(value: string | undefined): value is string {
  return typeof value === "string" && value.length >= 8 && value.length <= 128
    && /^[A-Za-z0-9._:-]+$/.test(value);
}

function chatRequestHash(input: { conversationId: string; content: string; modelId: string; maxTokens: number; temperature: number }) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

async function findChatSubmission(userId: string, key: string) {
  if (isPg()) {
    const result = await pg().query(
      `SELECT id, status, request_hash FROM gpu_jobs WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1`,
      [userId, key],
    );
    return result.rows[0] || null;
  }
  return state.db.select({ id: gpuJobs.id, status: gpuJobs.status, requestHash: gpuJobs.requestHash })
    .from(gpuJobs).where(and(eq(gpuJobs.userId, userId), eq(gpuJobs.idempotencyKey, key))).get() || null;
}

async function findSubmissionRecovery(userId: string, key: string) {
  if (isPg()) {
    const result = await pg().query(
      `SELECT id,status,request_json FROM gpu_jobs WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1`,
      [userId, key],
    );
    const job = result.rows[0];
    if (!job) {
      const conversationKey = "conv-" + createHash("sha256").update(key).digest("hex");
      const conversation = await pg().query(
        `SELECT id FROM conversations WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1`,
        [userId, conversationKey],
      );
      const conversationId = conversation.rows[0]?.id ?? null;
      return conversationId
        ? { jobId: null, status: "conversation_created", conversationId, messageId: null }
        : null;
    }
    const request = typeof job.request_json === "string"
      ? JSON.parse(job.request_json)
      : job.request_json;
    const conversationId = typeof request?.conversationId === "string" ? request.conversationId : null;
    let assistantMessageId: string | null = null;
    let assistantContent: string | null = null;
    if (conversationId) {
      const message = await pg().query(
        `SELECT id,content FROM messages WHERE conversation_id=$1 AND gpu_job_id=$2 AND role='assistant' ORDER BY created_at DESC,id DESC LIMIT 1`,
        [conversationId, job.id],
      );
      assistantMessageId = message.rows[0]?.id ?? null;
      assistantContent = message.rows[0]?.content ?? null;
    }
    return {
      jobId: job.id,
      status: job.status,
      conversationId,
      messageId: assistantMessageId,
      ...(job.status === "succeeded" && assistantMessageId ? { content: assistantContent } : {}),
    };
  }
  const job = state.db.select({
    id: gpuJobs.id, status: gpuJobs.status, requestJson: gpuJobs.requestJson,
  }).from(gpuJobs)
    .where(and(eq(gpuJobs.userId, userId), eq(gpuJobs.idempotencyKey, key))).get();
  if (!job) {
    const conversationKey = "conv-" + createHash("sha256").update(key).digest("hex");
    const conversation = state.db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.userId, userId), eq(conversations.idempotencyKey, conversationKey))).get();
    return conversation
      ? { jobId: null, status: "conversation_created", conversationId: conversation.id, messageId: null }
      : null;
  }
  let request: any = null;
  try {
    request = typeof job.requestJson === "string" ? JSON.parse(job.requestJson) : job.requestJson;
  } catch {
    return { jobId: job.id, status: job.status, conversationId: null, messageId: null };
  }
  const conversationId = typeof request?.conversationId === "string" ? request.conversationId : null;
  const message = conversationId ? state.db.select({ id: messages.id, content: messages.content }).from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.gpuJobId, job.id), eq(messages.role, "assistant"))).get() : null;
  return {
    jobId: job.id,
    status: job.status,
    conversationId,
    messageId: message?.id ?? null,
    ...(job.status === "succeeded" && message?.id ? { content: message.content ?? null } : {}),
  };
}

chat.get("/submissions/:key", async (c) => {
  const key = c.req.param("key");
  if (!validIdempotencyKey(key)) return c.json({ ok: false, error: "invalid_idempotency_key" }, 400);
  const submission = await findSubmissionRecovery(c.get("user").id, key);
  if (!submission) return c.json({ ok: false, error: "submission_not_found" }, 404);
  return c.json({
    ok: true,
    ...submission,
    terminal: ["succeeded", "failed", "canceled"].includes(submission.status),
  }, 200);
});

async function replayChatSubmission(userId: string, conversationId: string, key: string, requestHash: string) {
  const job = await findChatSubmission(userId, key);
  if (!job) return null;
  const storedHash = (job as any).request_hash ?? (job as any).requestHash;
  if (storedHash !== requestHash) {
    return { status: 409, body: { ok: false, error: "idempotency_key_reused_with_different_request" } };
  }
  let assistantMessageId: string | null = null;
  if (isPg()) {
    const result = await pg().query(
      `SELECT id FROM messages WHERE conversation_id=$1 AND gpu_job_id=$2 AND role='assistant' ORDER BY created_at DESC, id DESC LIMIT 1`,
      [conversationId, job.id],
    );
    assistantMessageId = result.rows[0]?.id ?? null;
  } else {
    const result = state.db.select({ id: messages.id }).from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.gpuJobId, job.id), eq(messages.role, "assistant")))
      .get();
    assistantMessageId = result?.id ?? null;
  }
  const completed = job.status === "succeeded" && Boolean(assistantMessageId);
  return {
    status: 202,
    body: {
      ok: true,
      ...(assistantMessageId ? { messageId: assistantMessageId } : {}),
      jobId: job.id,
      conversationId,
      inference: completed ? "completed" : ["failed", "canceled"].includes(job.status) ? "failed" : "submitted",
      idempotentReplay: true,
    },
  };
}

chat.post("/conversations/:id/messages", async (c) => {
  const userId = c.get("user").id; const convId = c.req.param("id");
  if (!z.string().uuid().safeParse(convId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const conv = await getConv(userId, convId);
  if (!conv) return c.json({ ok: false, error: "not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ content: z.string().min(1).max(65536), modelId: z.string().min(1).max(180).optional(), maxTokens: z.number().int().min(1).max(8192).optional(), temperature: z.number().gt(0).max(2).optional() }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const selectedModelId = parsed.data.modelId || "auto-model";
  const idempotencyKeyHeader = c.req.header("Idempotency-Key");
  if (idempotencyKeyHeader !== undefined && !validIdempotencyKey(idempotencyKeyHeader)) {
    return c.json({ ok: false, error: "invalid_idempotency_key" }, 400);
  }
  const idempotencyKey = idempotencyKeyHeader;
  const requestHash = idempotencyKey ? chatRequestHash({
    conversationId: convId,
    content: parsed.data.content,
    modelId: selectedModelId,
    maxTokens: parsed.data.maxTokens ?? 256,
    temperature: parsed.data.temperature ?? 0.2,
  }) : null;
  if (idempotencyKey && requestHash) {
    const replay = await replayChatSubmission(userId, convId, idempotencyKey, requestHash);
    if (replay) return c.json(replay.body, replay.status as any);
  }
  let selectedNanoGptModel: any = null;
  if (selectedModelId !== "auto-model") {
    try {
      const catalog = await getNanoGptModelCatalog();
      selectedNanoGptModel = catalog.find((model: any) => model.id === selectedModelId) ?? null;
      if (!selectedNanoGptModel) {
        return c.json({ ok: false, error: "model_not_available", inference: "not_started" }, 400);
      }
    } catch {
      return c.json({ ok: false, error: "model_catalog_unavailable", inference: "not_started" }, 503);
    }
    // Administrative overrides are enforced server-side so a stale or hand-built request cannot
    // bypass the UI. If the policy cannot be read, fail closed rather than run a possibly disabled model.
    try {
      if (!isModelEnabled(selectedModelId, await getDisabledModelIds())) {
        return c.json({ ok: false, error: "model_disabled", inference: "not_started" }, 403);
      }
    } catch {
      return c.json({ ok: false, error: "model_policy_unavailable", inference: "not_started" }, 503);
    }
  }
  const requestedMaxTokens = parsed.data.maxTokens ?? 256;
  const nanoGptOutputCeiling = Math.min(
    8192,
    Number.isSafeInteger(Number(selectedNanoGptModel?.maxOutputTokens)) && Number(selectedNanoGptModel?.maxOutputTokens) > 0
      ? Number(selectedNanoGptModel.maxOutputTokens)
      : 8192,
  );
  const effectiveMaxTokens = selectedNanoGptModel
    ? Math.min(requestedMaxTokens, nanoGptOutputCeiling)
    : Math.min(requestedMaxTokens, 256);
  if (!selectedNanoGptModel && parsed.data.content.length > 16384) {
    return c.json({ ok: false, error: "native_model_prompt_limit_exceeded", inference: "not_started" }, 400);
  }
  const user = c.get("user");
  const history = await loadConversationHistory(user.id, convId);
  const prepared = prepareChatThroughAtomicLayers({ actor: { id: user.id, role: String(user.role), status: String(user.status) }, userMessage: parsed.data.content, conversationId: convId, history });
  if (!prepared.ok || !prepared.prompt) {
    return c.json({ ok: false, error: prepared.error?.code ?? "layer_pipeline_rejected", inference: "not_started", detail: prepared.error?.detail ?? "unknown_layer_failure", traceId: prepared.traceId }, (prepared.error?.status ?? 400) as 400);
  }
  const layerMeta = { route: prepared.routeTarget, ragGrounded: prepared.ragGrounded, cacheHit: prepared.cacheHit };

  const now = new Date(); const msgId = randomUUID();

  const orchestrator = makeOrchestrator();
  const authorizedModel = getAuthorizedModelConfig();
  const req = {
    userId,
    modelRef: authorizedModel.ref,
    modelRevision: authorizedModel.revision,
    modelSha256: authorizedModel.sha256 || "",
    ...(selectedModelId !== "auto-model" ? { providerModelId: selectedModelId } : {}),
    prompt: prepared.prompt,
    maxTokens: effectiveMaxTokens,
    temperature: parsed.data.temperature ?? 0.2,
  };
  const v = orchestrator.validate(req);
  if (v) return c.json({ ok: false, error: v, inference: "not_started", traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const quote = await orchestrator.select(req);
  const testAdapterOverride = (process.env.APP_ENV === "test" || process.env.NODE_ENV === "test")
    && !/^(prod|production)$/i.test(process.env.APP_ENV || process.env.NODE_ENV || "")
    && Boolean((globalThis as any).__axyronTestGpuAdapter);
  const paidGpuAuthorized = /^(1|true|yes)$/i.test(process.env.ALLOW_PAID_GPU_EXECUTION || "") || testAdapterOverride;
  if (quote && !paidGpuAuthorized) {
    return c.json({ ok: false, error: "paid_execution_not_authorized", inference: "not_started", traceId: prepared.traceId, layers: layerMeta }, 403);
  }
  const estimated = Math.max(1, quote?.estimatedCredits || 1);
  if (String(conv.title || "").startsWith("AXYRON-CORE ")) {
    const coreUsage = await enforceCoreInferenceUsage(userId, estimated);
    if (!coreUsage.ok) return c.json({ ok: false, error: coreUsage.error, inference: "not_started", traceId: prepared.traceId, layers: layerMeta }, coreUsage.status as any);
  }
  const L = ledger();
  const balance = await L.getBalance(userId);
  if (balance < estimated) return c.json({ ok: false, error: "insufficient_credits", balance, inference: "not_started", traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 402);
  if (!quote) {
    if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES($1,$2,'user',$3,$4)`, [msgId, convId, parsed.data.content, now]);
    else state.db.insert(messages).values({ id: msgId, conversationId: convId, role: "user", content: parsed.data.content, createdAt: now }).run();
    const assistantId = randomUUID();
    const text = "No hay proveedor GPU compatible/configurado para AxyronAtomic-v1.0-APEX-AEE. No se generan respuestas simuladas.";
    if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES($1,$2,'assistant',$3,$4)`, [assistantId, convId, text, new Date()]);
    else state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content: text, createdAt: new Date() }).run();
    return c.json({ ok: true, messageId: assistantId, inference: "not_configured", reason: "no_compatible_provider", balance, traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 202);
  }

  const jobId = randomUUID();
  const requestJson = JSON.stringify({ conversationId: convId, messageId: msgId, req, traceId: prepared.traceId, layers: { route: prepared.routeTarget, ragGrounded: prepared.ragGrounded, cacheHit: prepared.cacheHit } });
  let reservationBalance = balance;
  try {
    if (isPg()) {
      const created = await createReservedInferenceJob(pg(), {
        jobId,
        userId,
        provider: quote.provider,
        estimatedCredits: estimated,
        requestJson,
        idempotencyKey: idempotencyKey ?? null,
        requestHash,
      });
      reservationBalance = created.balance;
      if (created.deduped && idempotencyKey && requestHash) {
        const replay = await replayChatSubmission(userId, convId, idempotencyKey, requestHash);
        if (replay) return c.json(replay.body, replay.status as any);
      }
    } else {
      state.db.insert(gpuJobs).values({
        id: jobId, userId, status: "reserved", provider: quote.provider,
        estimatedCostCredits: estimated, reservedCredits: estimated, requestJson,
        idempotencyKey: idempotencyKey ?? null, requestHash,
        createdAt: now, updatedAt: now,
      }).run();
      try {
        await L.reserveCredits(userId, estimated, jobId);
        reservationBalance = await L.getBalance(userId);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (reason === "insufficient_credits") {
          state.db.update(gpuJobs).set({ status: "failed", error: "reserve_failed", updatedAt: new Date() })
            .where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
          throw error;
        }
        state.db.update(gpuJobs).set({ error: "credit_reservation_outcome_unknown", updatedAt: new Date() })
          .where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
        throw error;
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason === "insufficient_credits") {
      return c.json({ ok: false, error: "insufficient_credits", inference: "not_started", traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 402);
    }
    if (isPg()) {
      // PostgreSQL job creation + credit reservation are one ACID transaction.
      // Do not attempt a compensating write after an unknown commit outcome.
      return c.json({ ok: false, error: "credit_reservation_outcome_unknown", inference: "pending_reconciliation", jobId, traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
    }
    return c.json({ ok: false, error: "credit_reservation_failed", inference: "not_started", traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 503);
  }

  // Persist only after validation and reservation succeed; rejected attempts must not create orphan history.
  if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES($1,$2,'user',$3,$4)`, [msgId, convId, parsed.data.content, now]);
  else state.db.insert(messages).values({ id: msgId, conversationId: convId, role: "user", content: parsed.data.content, createdAt: now }).run();

  // When an explicitly configured inference worker session exists, route the paid job
  // directly to the durable worker queue instead of pretending an external provider
  // submission occurred. The worker session is the authorization boundary.
  const internalWorkerSessionId = process.env.GPU_BRIDGE_WORKER_SESSION_ID?.trim();
  if (internalWorkerSessionId && !req.providerModelId) {
    const workerReady = isPg()
      ? (await pg().query(`SELECT id FROM worker_sessions WHERE id=$1 AND provider='gpu.ai' AND status='active' AND token_hash IS NOT NULL AND token_revoked_at IS NULL AND (token_expires_at IS NULL OR token_expires_at > NOW())`, [internalWorkerSessionId])).rowCount === 1
      : (() => { const w = state.db.select().from(workerSessions).where(and(eq(workerSessions.id, internalWorkerSessionId), eq(workerSessions.provider, "gpu.ai"), eq(workerSessions.status, "active"))).get(); return !!w?.tokenHash && !w.tokenRevokedAt && (!w.tokenExpiresAt || new Date(w.tokenExpiresAt).getTime() > Date.now()); })();
    if (!workerReady) {
      await L.releaseInference(userId, jobId, estimated, "failed", "inference_worker_session_unavailable");
      return c.json({ ok: false, error: "inference_worker_session_unavailable", jobId, inference: "blocked_or_pending", traceId: prepared.traceId, layers: layerMeta }, 503);
    }
    let queued = false;
    if (isPg()) {
      const updated = await pg().query(
        `UPDATE gpu_jobs SET status='queued', provider='gpu.ai', worker_session_id=$1, queued_at=NOW(), last_provider_status='worker_queued', updated_at=NOW() WHERE id=$2 AND user_id=$3 AND status='reserved'`,
        [internalWorkerSessionId, jobId, userId],
      );
      queued = updated.rowCount === 1;
    } else {
      const updated = state.db.update(gpuJobs).set({
        status: "queued", provider: "gpu.ai", workerSessionId: internalWorkerSessionId,
        queuedAt: new Date(), lastProviderStatus: "worker_queued", updatedAt: new Date(),
      }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
      queued = Number((updated as any)?.changes ?? (updated as any)?.rowCount ?? 0) === 1;
    }
    if (!queued) {
      // A concurrent worker/recovery transition won the state race. Do not
      // report a queued job or create a misleading assistant placeholder.
      // Keep the reservation intact because the worker may already own it.
      return c.json({
        ok: false, error: "inference_queue_state_conflict",
        inference: "pending_reconciliation", jobId,
        balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta,
      }, 409);
    }
    const assistantId = randomUUID();
    const content = "Inferencia privada AxyronAtomic-v1.0-APEX-AEE en cola para el worker GPU autorizado. Créditos reservados; liquidación pendiente del resultado real.";
    if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5)`, [assistantId, convId, content, jobId, new Date()]);
    else state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
    await recordInferenceEvent({
      action: "inference.queued", jobId, userId,
      meta: { provider: "gpu.ai", model: req.providerModelId || req.modelRef, estimatedCredits: estimated, workerSessionId: internalWorkerSessionId },
    });
    return c.json({ ok: true, messageId: assistantId, jobId, inference: "queued", billing: "reserved_pending_confirmed_result", provider: "gpu.ai", workerSessionId: internalWorkerSessionId, balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta }, 202);
  }

  let run: Awaited<ReturnType<typeof orchestrator.run>>;
  try {
    run = await orchestrator.run(req, estimated);
  } catch {
    // A transport/provider error is ambiguous: the provider may have accepted the
    // request before the response was lost. Keep the reservation and non-terminal
    // job so recovery cannot refund credits while an external workload may still run.
    if (isPg()) await pg().query(
      `UPDATE gpu_jobs SET error='provider_submission_outcome_unknown', updated_at=now() WHERE id=$1 AND user_id=$2 AND status='reserved'`,
      [jobId, userId],
    );
    else state.db.update(gpuJobs).set({ error: "provider_submission_outcome_unknown", updatedAt: new Date() })
      .where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.status, "reserved"))).run();
    const assistantId = randomUUID();
    const content = "No se pudo confirmar el resultado del envío al proveedor GPU. La reserva de créditos se mantiene hasta verificar si el proveedor aceptó o rechazó el trabajo.";
    if (isPg()) await pg().query(
      `INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5)`,
      [assistantId, convId, content, jobId, new Date()],
    );
    else state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
    return c.json({ ok: false, error: "provider_submission_outcome_unknown", inference: "pending_reconciliation", jobId, messageId: assistantId, balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 502);
  }
  if (run.status === "unknown" && isNanoGptDefinitiveRejection(run.errorCode)) {
    // A definitive provider rejection (for example HTTP 400/401/403/404/422)
    // means no billable completion was returned. Persist the rejection first,
    // then release exactly the reserved credits. Never retry the paid POST
    // automatically because transport ambiguity can otherwise double-charge.
    const rejectionRecord = {
      provider: run.provider,
      providerJobId: run.providerJobId,
      requestId: run.requestId,
      errorCode: run.errorCode,
      usage: run.usage,
      billableResultConfirmed: false,
    };
    if (isPg()) await pg().query(
      `UPDATE gpu_jobs SET status='failed', error=$1, result_json=$2::jsonb,
       last_provider_status='provider_rejected', updated_at=NOW()
       WHERE id=$3 AND user_id=$4 AND status='reserved'`,
      [run.errorCode || "provider_rejected", JSON.stringify(rejectionRecord), jobId, userId],
    );
    else state.db.update(gpuJobs).set({
      status: "failed",
      error: run.errorCode || "provider_rejected",
      resultJson: JSON.stringify(rejectionRecord),
      lastProviderStatus: "provider_rejected",
      updatedAt: new Date(),
    }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
    await L.releaseInference(userId, jobId, estimated, "failed", run.errorCode || "provider_rejected");
    await recordInferenceEvent({
      action: "inference.released", jobId, userId,
      meta: { provider: run.provider, reason: run.errorCode || "provider_rejected", definitiveProviderRejection: true, estimatedCredits: estimated },
    });
    return c.json({
      ok: false, error: run.errorCode || "provider_rejected", inference: "failed", jobId,
      balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta,
      ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}),
    }, 502);
  }

  if (run.status === "unknown") {
    const reconciliationRecord = {
      provider: run.provider,
      providerJobId: run.providerJobId,
      requestId: run.requestId,
      costUsd: run.costUsd,
      usage: run.usage,
      errorCode: run.errorCode,
      billingLookupRequired: Boolean(run.requestId),
    };
    const error = run.requestId ? "provider_billing_reconciliation_required" : "provider_submission_outcome_unknown";
    if (isPg()) await pg().query(
      `UPDATE gpu_jobs SET error=$1, result_json=$2::jsonb,
       last_provider_status=$3, updated_at=NOW()
       WHERE id=$4 AND user_id=$5 AND status='reserved'`,
      [error, JSON.stringify(reconciliationRecord), run.requestId ? "provider_billing_reconciliation_required" : "provider_submission_outcome_unknown", jobId, userId],
    );
    else state.db.update(gpuJobs).set({
      error,
      resultJson: JSON.stringify(reconciliationRecord),
      lastProviderStatus: run.requestId ? "provider_billing_reconciliation_required" : "provider_submission_outcome_unknown",
      updatedAt: new Date(),
    }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
    await recordInferenceEvent({
      action: "inference.reconciliation_required", jobId, userId,
      meta: { provider: run.provider, providerJobId: run.providerJobId, error, requestId: run.requestId },
    });
    return c.json({
      ok: false, error, inference: "pending_reconciliation", jobId,
      ...(run.requestId ? { providerRequestId: run.requestId } : {}),
      balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta,
      ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}),
    }, 502);
  }

  if (run.status === "submitted" && run.completed && run.output) {
    const output = run.output as any;
    const text = typeof output?.text === "string" ? output.text.trim() : "";
    const consumed = Number(run.consumedCredits ?? estimated);
    if (!text) {
      await L.releaseInference(userId, jobId, estimated, "failed", "provider_empty_result");
      return c.json({ ok: false, error: "provider_empty_result", inference: "failed", jobId, traceId: prepared.traceId, layers: layerMeta }, 502);
    }
    // Never silently cap actual provider spend to the reservation. If the receipt
    // exceeds the reserved ceiling or is malformed, preserve the reservation and
    // require reconciliation instead of undercharging the customer.
    if (!Number.isSafeInteger(consumed) || consumed < 0 || consumed > estimated) {
      const reason = "provider_cost_exceeds_reserved_ceiling";
      const reconciliationRecord = {
        provider: run.provider,
        providerJobId: run.providerJobId,
        requestId: output?.requestId,
        costUsd: output?.costUsd,
        consumedCredits: consumed,
        reservedCredits: estimated,
        usage: output?.usage,
      };
      if (isPg()) await pg().query(
        `UPDATE gpu_jobs SET error=$1, result_json=$2::jsonb, last_provider_status='cost_reconciliation_required', updated_at=NOW() WHERE id=$3 AND user_id=$4 AND status='reserved'`,
        [reason, JSON.stringify(reconciliationRecord), jobId, userId],
      );
      else state.db.update(gpuJobs).set({
        error: reason,
        resultJson: JSON.stringify(reconciliationRecord),
        lastProviderStatus: "cost_reconciliation_required",
        updatedAt: new Date(),
      }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
      return c.json({ ok: false, error: reason, inference: "pending_reconciliation", jobId, balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta }, 502);
    }
    const settled = await L.settleInference(userId, jobId, consumed, estimated, {
      result: { text, provider: run.provider, providerJobId: run.providerJobId, requestId: output?.requestId, confirmed: true, modelRef: output?.model || req.providerModelId || process.env.NANOGPT_MODEL || "auto-model", usage: output?.usage, costUsd: output?.costUsd,
        providerCostUsd: output?.providerCostUsd,
        axyronChargeUsd: output?.axyronChargeUsd },
      providerStatus: "succeeded",
    });
    const assistantId = randomUUID();
    if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5)`, [assistantId, convId, text, jobId, new Date()]);
    else state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content: text, gpuJobId: jobId, createdAt: new Date() }).run();
    await recordInferenceEvent({
      action: "inference.completed", jobId, userId,
      meta: { provider: run.provider, providerJobId: run.providerJobId, model: req.providerModelId || req.modelRef, consumedCredits: settled.consumed, estimatedCredits: estimated },
    });
    return c.json({ ok: true, messageId: assistantId, jobId, conversationId: convId, inference: "completed", billing: "settled_confirmed_result", provider: run.provider, providerJobId: run.providerJobId, consumedCredits: settled.consumed, balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta }, 200);
  }

  if (run.status !== "submitted") {
    await L.releaseInference(userId, jobId, estimated, "failed", run.reason);
    await recordInferenceEvent({
      action: "inference.released", jobId, userId,
      meta: { provider: run.provider, reason: run.reason, estimatedCredits: estimated },
    });
    const assistantId = randomUUID();
    const content = run.reason === "paid_execution_not_authorized"
      ? "Inferencia no ejecutada: proveedor configurado pero ejecución pagada no autorizada (ALLOW_PAID_GPU_EXECUTION=false). Créditos reservados liberados."
      : `Inferencia privada AxyronAtomic-v1.0-APEX-AEE no disponible (${run.reason}). No se generan respuestas simuladas. Créditos reservados liberados.`;
    if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5)`, [assistantId, convId, content, jobId, new Date()]);
    else state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
    return c.json({ ok: true, messageId: assistantId, jobId, inference: "blocked_or_pending", reason: run.reason, balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 202);
  }

  // No confirmed real result yet: keep reservation; mark submitted/queued. Settlement happens only after confirmed result.
  // The conditional transition prevents a late provider response from overwriting
  // a terminal state already recorded by a concurrent callback/reconciliation.
  let queued = false;
  if (isPg()) {
    const updated = await pg().query(
      `UPDATE gpu_jobs SET status='queued', provider=$1, provider_job_id=$2, error=$6, updated_at=$3
        WHERE id=$4 AND user_id=$5 AND status='reserved'`,
      [run.provider, run.providerJobId ?? null, new Date(), jobId, userId, run.providerJobId ? null : "provider_submission_missing_reference"],
    );
    queued = updated.rowCount === 1;
  } else {
    const updated = state.db.update(gpuJobs).set({
      status: "queued", provider: run.provider, providerJobId: run.providerJobId ?? null,
      error: run.providerJobId ? null : "provider_submission_missing_reference", updatedAt: new Date(),
    }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, "reserved"))).run();
    queued = Number((updated as any)?.changes ?? (updated as any)?.rowCount ?? 0) === 1;
  }
  if (!queued) {
    // Submission may have succeeded, so never release the reservation on a
    // failed local state transition. Leave reconciliation to inspect provider state.
    return c.json({
      ok: false, error: "inference_submission_state_conflict",
      inference: "pending_reconciliation", jobId,
      balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  }
  const assistantId = randomUUID();
  const content = `Trabajo enviado a ${run.provider} (job ${run.providerJobId}). Resultado real pendiente de confirmación; créditos reservados, no liquidados.`;
  if (isPg()) await pg().query(`INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at) VALUES($1,$2,'assistant',$3,$4,$5)`, [assistantId, convId, content, jobId, new Date()]);
  else state.db.insert(messages).values({ id: assistantId, conversationId: convId, role: "assistant", content, gpuJobId: jobId, createdAt: new Date() }).run();
  await recordInferenceEvent({
    action: "inference.submitted", jobId, userId,
    meta: { provider: run.provider, providerJobId: run.providerJobId, model: req.providerModelId || req.modelRef, estimatedCredits: estimated },
  });
  return c.json({ ok: true, messageId: assistantId, jobId, inference: "submitted", billing: "reserved_pending_confirmed_result", provider: run.provider, providerJobId: run.providerJobId, balance: await L.getBalance(userId), traceId: prepared.traceId, layers: layerMeta, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 202);
});

chat.get("/conversations/:id/messages", async (c) => {
  const userId = c.get("user").id; const convId = c.req.param("id");
  if (!z.string().uuid().safeParse(convId).success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (!(await getConv(userId, convId))) return c.json({ ok: false, error: "not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
  if (isPg()) {
    const r = await pg().query(`SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at ASC, id ASC LIMIT 500`, [convId]);
    return c.json({ ok: true, messages: r.rows });
  }
  return c.json({ ok: true, messages: state.db.select().from(messages).where(eq(messages.conversationId, convId)).orderBy(asc(messages.createdAt), asc(messages.id)).limit(500).all() });
});
