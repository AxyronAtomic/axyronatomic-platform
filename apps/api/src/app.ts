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
import { openApiLite } from "./openapi.ts";
import { system } from "./routes/system.ts";
import { aeeContracts } from "./routes/aee-contracts.ts";
import { aeeGovernance } from "./routes/aee-governance.ts";
import { aeeOrchestration } from "./routes/aee-orchestration.ts";
import { core } from "./routes/core.ts";
import { coreAdmin } from "./routes/core-admin.ts";
import { support, adminSupport } from "./routes/support.ts";
import { rateLimit } from "./middleware/rate-limit.ts";
import { requestLog } from "./middleware/request-log.ts";
import { bodyLimit } from "./middleware/body-limit.ts";
import { isProductionEnvironment } from "./lib/env.ts";
import { modelArtifactSummary } from "./lib/model.ts";
import { getNanoGptModelCatalog } from "./lib/gpu.ts";
import { filterEnabledModels, getDisabledModelIds } from "./lib/model-overrides.ts";
import { getAdminRuntimeSettings } from "./lib/admin-settings.ts";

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
const configuredCorsOrigins = (process.env.CORS_ORIGIN || (isProductionEnvironment() ? "https://axyronatomic.com" : "*"))
  .split(",").map((origin) => origin.trim()).filter(Boolean);
const corsOrigins = configuredCorsOrigins.includes("*")
  ? "*"
  : Array.from(new Set([...configuredCorsOrigins, "https://admin.axyronatomic.com"]));
app.use("/api/*", cors({
  origin: corsOrigins,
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
app.use("/api/webhooks/*", rateLimit({ bucket: "webhooks", limit: process.env.APP_ENV === "test" ? 10000 : 60, windowMs: 60_000 }));
app.use("/api/gpu-bridge/worker/*", rateLimit({ bucket: "gpu-worker", limit: 120, windowMs: 60_000 }));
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
app.get("/api/inference/status", (c) => {
  const model = modelArtifactSummary();
  const providerEnabled = /^(1|true|yes)$/i.test(process.env.ALLOW_PAID_GPU_EXECUTION || "");
  const workerSessionConfigured = Boolean(process.env.GPU_BRIDGE_WORKER_SESSION_ID?.trim());
  const runtimeConfigured = Boolean(
    process.env.INFERENCE_RUNTIME_URL?.trim() &&
    (process.env.AXYRON_RUNTIME_BEARER_TOKEN?.trim().length ?? 0) >= 32,
  );
  const runtimeReady = model.validation === "valid" && providerEnabled && workerSessionConfigured && runtimeConfigured;
  return c.json({
    ok: true,
    integration: runtimeReady ? "native_gpu_worker_wired" : "pending",
    paidExecutionAuthorized: providerEnabled,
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
      configured: providerEnabled && workerSessionConfigured && runtimeConfigured,
      realAdapter: workerSessionConfigured,
      lifecycle: runtimeReady ? "native_gpu_worker_wired" : "not_ready",
    },
    streaming: "not_validated",
    message: runtimeReady
      ? "Authorized native AXYRON model, GPU worker session, private runtime URL and bearer authentication are wired. Execution remains fail-closed on worker/runtime errors; no simulated responses."
      : "Private inference remains fail-closed until the authorized native GPU worker and private runtime are configured. No public/demo inference and no simulated responses.",
  });
});
app.get("/api/openapi.json", (c) => c.json(openApiLite));
app.route("/api/auth", auth);
app.route("/api/billing", billing);
app.route("/api/core", core);
app.route("/api/admin/core", coreAdmin);
app.route("/api/admin/support", adminSupport);
app.route("/api/support", support);
app.route("/api/chat", chat);
app.route("/api/inference", inference);
app.route("/api/admin", admin);
app.route("/api/admin/gpu-bridge", gpuBridge);
app.route("/api/gpu-bridge/worker", gpuBridgeWorker);
app.route("/api/webhooks", webhooks);
app.notFound((c) => c.json({ ok: false, error: "not_found", ...(c.res.headers.get("x-request-id") ? { requestId: c.res.headers.get("x-request-id") } : {}) }, 404));
