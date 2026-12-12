import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { APP_NAME } from "@axyron/shared";
import { auth } from "./routes/auth.ts";
import { billing } from "./routes/billing.ts";
import { chat } from "./routes/chat.ts";
import { inference } from "./routes/inference.ts";
import { admin } from "./routes/admin.ts";
import { webhooks } from "./routes/webhooks.ts";
import { gpuBridge } from "./routes/gpu-bridge.ts";
import { gpuBridgeWorker } from "./routes/gpu-bridge-worker.ts";
import { computeEnrollment } from "./routes/compute-enrollment.ts";
import { computeNodes } from "./routes/compute-nodes.ts";
import { computeWorker } from "./routes/compute-worker.ts";
import { computeModels } from "./routes/compute-models.ts";
import { computeUserJobs } from "./routes/compute-jobs-user.ts";
import { computeAdmin } from "./routes/compute-admin.ts";
import { computeCreditsAdmin } from "./routes/compute-credits-admin.ts";
import { computeCreditsUser } from "./routes/compute-credits-user.ts";
import { modelEngineCredentials } from "./routes/model-engine-credentials.ts";
import { openApiLite } from "./openapi.ts";
import { system } from "./routes/system.ts";
import { aeeContracts } from "./routes/aee-contracts.ts";
import { aeeGovernance } from "./routes/aee-governance.ts";
import { aeeOrchestration } from "./routes/aee-orchestration.ts";
import { core } from "./routes/core.ts";
import { coreAdmin } from "./routes/core-admin.ts";
import { coreCapabilities } from "./routes/core-capabilities.ts";
import { coreCapabilitiesAdmin } from "./routes/core-capabilities-admin.ts";
import { railwayCloud } from "./routes/railway-cloud.ts";
import { support, adminSupport } from "./routes/support.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { requestLog } from "./middleware/request-log.ts";
import { bodyLimit } from "./middleware/body-limit.ts";
import { isProductionEnvironment } from "./lib/env.ts";
import { modelArtifactSummary } from "./lib/model.ts";
import { getNanoGptModelCatalog } from "./lib/gpu.ts";
import { filterEnabledModels, getDisabledModelIds } from "./lib/model-overrides.ts";
import { getAdminRuntimeSettings } from "./lib/admin-settings.ts";
import { state } from "./lib/state.ts";
import { isPg, pg } from "./lib/db.ts";
import { heartbeatTimeoutMs, workerConnectionState } from "./lib/inference-observability.ts";

export const app = new Hono();
app.use("/api/*", async (c, next) => {
  const incoming = c.req.header("x-request-id") || "";
  const requestId = /^[A-Za-z0-9._:-]{8,128}$/.test(incoming) ? incoming : randomUUID();
  c.header("x-request-id", requestId);
  c.header("strict-transport-security", "max-age=31536000; includeSubDomains");
  c.header("x-content-type-options", "nosniff");
  c.header("x-frame-options", "DENY");
  c.header("referrer-policy", "no-referrer");
  c.header("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=()");
  c.header("cache-control", "no-store");
  c.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  c.header("x-permitted-cross-domain-policies", "none");
  await next();
});
app.use("/api/*", async (c, next) => {
  const path = c.req.path;
  const publicDuringMaintenance =
    path === "/api/health" ||
    path === "/api/system/live" ||
    path === "/api/system/ready" ||
    path === "/api/openapi.json" ||
    path === "/api/core/release/public-key" ||
    path.startsWith("/api/auth/") ||
    path.startsWith("/api/admin/");
  if (!publicDuringMaintenance) {
    const settings = await getAdminRuntimeSettings();
    if (settings.maintenanceEnabled) {
      return c.json({
        ok: false,
        error: "maintenance_mode",
        message: settings.maintenanceMessage,
        ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}),
      }, 503, { "retry-after": "300" });
    }
  }
  await next();
});
app.use("/api/*", requestLog);
app.onError((err, c) => {
  const requestId = c.res.headers.get("x-request-id") || c.req.header("x-request-id") || undefined;
  const safe = err instanceof Error ? err.message : "unknown_error";
  console.error(JSON.stringify({
    level: "error",
    event: "api.unhandled_error",
    requestId,
    method: c.req.method,
    path: c.req.path,
    message: safe.slice(0, 300),
  }));
  return c.json({ ok: false, error: "internal_error", ...(requestId ? { requestId } : {}) }, 500);
});
const production = isProductionEnvironment();
function configuredCorsOriginList(env: Record<string, string | undefined> = process.env) {
  const productionNow = isProductionEnvironment(env);
  const configured = (env.CORS_ORIGIN || (productionNow ? "https://axyronatomic.com" : "*"))
    .split(",").map((origin) => origin.trim()).filter(Boolean);
  return productionNow
    ? Array.from(new Set([
        ...configured.filter((origin) =>
          origin !== "*" &&
          /^https:\/\//i.test(origin) &&
          !/[\\s\\n\\r]/.test(origin),
        ),
        "https://axyronatomic.com",
        "https://admin.axyronatomic.com",
      ]))
    : configured.includes("*")
      ? "*"
      : Array.from(new Set([...configured, "https://admin.axyronatomic.com"]));
}
app.use("/api/*", cors({
  // Resolve the origin at request time so production policy cannot be bypassed
  // by stale module-load environment state and security regressions can exercise
  // the same policy in-process.
  origin: (origin) => {
    const allowed = configuredCorsOriginList();
    if (allowed === "*" || allowed.includes(origin)) return origin;
    return undefined;
  },
  allowHeaders: ["authorization", "content-type", "x-qvapay-signature", "x-signature", "x-qvapay-timestamp", "x-request-id", "idempotency-key"],
  allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
  exposeHeaders: ["x-request-id", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-window", "retry-after"],
}));
app.use("/api/*", bodyLimit(Number(process.env.API_MAX_BODY_BYTES || 1_000_000), {
  "/api/gpu-bridge/worker/transfers/part": 8_000_000,
}));
app.use("/api/*", rateLimit({ bucket: "api", limit: process.env.APP_ENV === "test" ? 10000 : 300, windowMs: 60_000 }));
app.use("/api/auth/login", rateLimit({ bucket: "auth-login", limit: process.env.APP_ENV === "test" ? 1000 : 10, windowMs: 15 * 60_000 }));
app.use("/api/auth/register", rateLimit({ bucket: "auth-register", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/auth/email-verification/request", rateLimit({ bucket: "email-verification-request", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/auth/password-reset/*", rateLimit({ bucket: "password-reset", limit: process.env.APP_ENV === "test" ? 1000 : 5, windowMs: 60 * 60_000 }));
app.use("/api/auth/oauth/*", rateLimit({ bucket: "auth-oauth", limit: process.env.APP_ENV === "test" ? 1000 : 20, windowMs: 60_000 }));
app.use("/api/core/oauth/*", rateLimit({ bucket: "core-oauth", limit: process.env.APP_ENV === "test" ? 1000 : 10, windowMs: 60_000 }));
app.use("/api/webhooks/*", rateLimit({ bucket: "webhooks", limit: process.env.APP_ENV === "test" ? 10000 : 60, windowMs: 60_000 }));
app.use("/api/gpu-bridge/worker/*", rateLimit({ bucket: "gpu-worker", limit: 120, windowMs: 60_000 }));
app.use("/api/model-engine/credentials", rateLimit({ bucket: "model-engine-credentials", limit: process.env.APP_ENV === "test" ? 1000 : 30, windowMs: 60_000 }));
app.use("/api/model-engine/credentials/*", rateLimit({ bucket: "model-engine-credentials", limit: process.env.APP_ENV === "test" ? 1000 : 30, windowMs: 60_000 }));
app.use("/api/compute/enrollment/*", rateLimit({ bucket: "compute-enrollment", limit: process.env.APP_ENV === "test" ? 1000 : 12, windowMs: 60_000 }));
app.use("/api/compute/nodes/*", rateLimit({ bucket: "compute-node-credentials", limit: process.env.APP_ENV === "test" ? 1000 : 30, windowMs: 60_000 }));
app.use("/api/compute/worker/*", rateLimit({ bucket: "compute-worker", limit: process.env.APP_ENV === "test" ? 1000 : 240, windowMs: 60_000 }));
app.get("/api/health", (c) => c.json({ ok: true, service: APP_NAME, status: process.env.APP_ENV || process.env.NODE_ENV || "unknown" }));

// Public landing-page catalog: expose only display-safe model metadata and customer prices.
app.get("/api/public/models", async (c) => {
  try {
    const catalog = filterEnabledModels(await getNanoGptModelCatalog(), await getDisabledModelIds());
    const models = catalog.map((model: any) => ({
      id: model.id,
      name: model.name,
      contextLength: model.contextLength,
      pricing: model.customerPricing ? {
        inputPerMillion: model.customerPricing.inputPerMillion,
        outputPerMillion: model.customerPricing.outputPerMillion,
        cacheReadPer1k: model.customerPricing.cacheReadPer1k,
        cacheWritePer1k: model.customerPricing.cacheWritePer1k,
        currency: model.customerPricing.currency,
      } : null,
    }));
    return c.json({ ok: true, count: models.length, models, updatedAt: new Date().toISOString() });
  } catch {
    return c.json({ ok: false, error: "model_catalog_unavailable" }, 503);
  }
});

app.route("/api/system", system);
app.route("/api/aee", aeeContracts);
app.route("/api/aee/governance", aeeGovernance);
app.route("/api/aee/orchestration", aeeOrchestration);
app.get("/api/inference/status", async (c) => {
  const model = modelArtifactSummary();
  const providerEnabled = /^(1|true|yes)$/i.test(process.env.ALLOW_PAID_GPU_EXECUTION || "");
  const configuredSessionId = process.env.GPU_BRIDGE_WORKER_SESSION_ID?.trim() || "";
  const workerSessionConfigured = Boolean(configuredSessionId);
  const runtimeConfigured = Boolean(
    process.env.INFERENCE_RUNTIME_URL?.trim() &&
    (process.env.AXYRON_RUNTIME_BEARER_TOKEN?.trim().length ?? 0) >= 32,
  );
  const timeoutMs = heartbeatTimeoutMs();

  let workers: any[] = [];
  let workerQueryError = false;
  try {
    const columns = `id,status,last_heartbeat_at AS "lastHeartbeatAt",token_revoked_at AS "tokenRevokedAt"`;
    if (isPg()) {
      const result = configuredSessionId
        ? await pg().query(`SELECT ${columns} FROM worker_sessions WHERE id=$1`, [configuredSessionId])
        : await pg().query(`SELECT ${columns} FROM worker_sessions WHERE provider='gpu.ai'`);
      workers = result.rows;
    } else {
      workers = configuredSessionId
        ? state.sqlite.prepare(`SELECT ${columns} FROM worker_sessions WHERE id=?`).all(configuredSessionId)
        : state.sqlite.prepare(`SELECT ${columns} FROM worker_sessions WHERE provider='gpu.ai'`).all();
    }
  } catch {
    // Readiness must not fabricate a worker state when the database is unavailable.
    workerQueryError = true;
  }

  const now = Date.now();
  const configuredWorker = configuredSessionId ? workers[0] : undefined;
  const connections = workers.map((worker) => workerConnectionState(worker, now, timeoutMs));
  const workerConnection = workerQueryError
    ? "unknown"
    : workerSessionConfigured
      ? (configuredWorker ? workerConnectionState(configuredWorker, now, timeoutMs) : "unknown")
      : workers.length === 0
        ? "none"
        : connections.includes("connected")
          ? "connected"
          : connections.includes("stale")
            ? "stale"
            : "disconnected";
  const connectedSessions = connections.filter((value) => value === "connected").length;
  const directRuntimeReady = model.validation === "valid" && providerEnabled && runtimeConfigured;
  const workerQueueReady = providerEnabled && workerSessionConfigured && workerConnection === "connected";
  const canExecute = directRuntimeReady || workerQueueReady;
  const inferenceState = canExecute
    ? "ready"
    : workerSessionConfigured && workerConnection !== "connected"
      ? "worker_disconnected"
      : "not_configured";

  return c.json({
    ok: true,
    integration: canExecute ? "native_gpu_worker_wired" : "pending",
    paidExecutionAuthorized: providerEnabled,
    worker: {
      configured: workerSessionConfigured,
      connection: workerConnection,
      connected: workerConnection === "connected",
      connectedSessions,
      sessionsObserved: workers.length,
      lastHeartbeatAt: configuredWorker?.lastHeartbeatAt ?? null,
      heartbeatTimeoutMinutes: timeoutMs / 60_000,
    },
    inference: {
      state: inferenceState,
      canExecute,
      mode: workerQueueReady ? "gpu_worker_queue" : directRuntimeReady ? "direct_runtime" : "not_ready",
    },
    model: {
      id: model.ref,
      revision: model.revision,
      architecture: "axyron_atomic_moe",
      format: model.format,
      runtime: model.runtime,
      initialization: "random",
      training: "checkpoint_verified",
      pretrainedBase: null,
      lineage: "independent",
      artifact: model.artifact,
      artifactConfig: model.validation,
      contextLength: model.contextLength,
      maxTokens: model.maxTokens,
    },
    provider: {
      configured: canExecute,
      realAdapter: workerSessionConfigured,
      lifecycle: canExecute ? "native_gpu_worker_wired" : "not_ready",
    },
    streaming: "not_validated",
    message: canExecute
      ? "Authorized native AXYRON model and a connected GPU worker/runtime are wired. Execution remains fail-closed on worker/runtime errors; no simulated responses."
      : workerSessionConfigured && workerConnection !== "connected"
        ? "A GPU worker session is configured but its heartbeat is not current. Inference stays fail-closed until the worker reconnects."
        : "Private inference remains fail-closed until the authorized native GPU worker and private runtime are configured. No public/demo inference and no simulated responses.",
  });
});
app.get("/api/openapi.json", (c) => c.json(openApiLite));
app.route("/api/auth", auth);
app.route("/api/billing", billing);
app.route("/api/core", core);
app.route("/api/core/capabilities", coreCapabilities);
app.route("/api/admin/core/capabilities", coreCapabilitiesAdmin);
app.route("/api/admin/core", coreAdmin);
app.route("/api/admin/cloud", railwayCloud);
app.route("/api/cloud", railwayCloud);
app.route("/api/admin/support", adminSupport);
app.route("/api/support", support);
app.route("/api/chat", chat);
app.route("/api/inference", inference);
// Register the more specific rewards mount first. computeAdmin uses a catch-all
// middleware on /api/admin/compute; reversing this order would run both audit
// middlewares for reward requests.
app.route("/api/admin/compute/rewards", computeCreditsAdmin);
app.route("/api/admin/compute", computeAdmin);
app.route("/api/admin", admin);
app.route("/api/admin/gpu-bridge", gpuBridge);
app.route("/api/gpu-bridge/worker", gpuBridgeWorker);
app.route("/api/compute/enrollment", computeEnrollment);
app.route("/api/compute/nodes", computeNodes);
app.route("/api/compute/worker", computeWorker);
app.route("/api/compute/models", computeModels);
app.route("/api/compute/jobs", computeUserJobs);
app.route("/api/compute/credits", computeCreditsUser);
app.route("/api/model-engine", modelEngineCredentials);
app.route("/api/webhooks", webhooks);
app.notFound((c) => c.json({ ok: false, error: "not_found", ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}) }, 404));
